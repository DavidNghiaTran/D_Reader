package com.dreader.service;

import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.net.http.WebSocketHandshakeException;
import java.nio.ByteBuffer;
import java.text.SimpleDateFormat;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Microsoft Edge Neural TTS service using a warm persistent WebSocket pool.
 * - Reuses open WebSockets across voices and sentences (eliminating handshake overhead and connection resets).
 * - Supports parallel requests up to MAX_POOL_SIZE (playback + prefetch never block each other).
 * - Calibrates clock drift against server Date header if a 403 handshake ever happens.
 */
@Service
public class EdgeTtsService {

    private static final Logger log = LoggerFactory.getLogger(EdgeTtsService.class);

    private static final String WSS_BASE_URL =
            "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1"
                    + "?TrustedClientToken=" + EdgeGecToken.TRUSTED_CLIENT_TOKEN;
    private static final String CLOCK_SYNC_URL =
            "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list"
                    + "?trustedclienttoken=" + EdgeGecToken.TRUSTED_CLIENT_TOKEN;

    private static final String EDGE_ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
    private static final String EDGE_USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                    + "Chrome/" + EdgeGecToken.CHROMIUM_MAJOR_VERSION + ".0.0.0 Safari/537.36 "
                    + "Edg/" + EdgeGecToken.CHROMIUM_MAJOR_VERSION + ".0.0.0";

    private static final String OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
    private static final int MAX_POOL_SIZE = 6;
    private static final long MAX_IDLE_MS = 25_000L;
    private static final int MAX_ATTEMPTS = 2;
    /** Sau chừng này ms mà chưa có audio -> mở song song thêm 1 kết nối mới (hedged request). */
    private static final long HEDGE_DELAY_MS = 4_500L;
    private static final long MIN_SYNTH_TIMEOUT_SECONDS = 9L;
    private static final long MAX_SYNTH_TIMEOUT_SECONDS = 18L;
    private static final int DEGRADE_FAILURE_THRESHOLD = 2;
    private static final long DEGRADE_COOLDOWN_MS = 120_000L;
    private static final Pattern SHORT_VOICE_PATTERN = Pattern.compile("^([a-z]{2,})-([A-Z]{2,})-(.+Neural)$");

    public static class VoiceDegradedException extends RuntimeException {
        public VoiceDegradedException(String message) {
            super(message);
        }
    }

    private static final class ModelHealth {
        final AtomicInteger consecutiveFailures = new AtomicInteger(0);
        final AtomicLong degradedUntilMs = new AtomicLong(0L);
        final AtomicBoolean probing = new AtomicBoolean(false);
    }

    private static final class SynthOutcome {
        final byte[] audio;
        final PooledSocket socket;

        SynthOutcome(byte[] audio, PooledSocket socket) {
            this.audio = audio;
            this.socket = socket;
        }
    }

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .build();

    private final ConcurrentLinkedDeque<PooledSocket> idlePool = new ConcurrentLinkedDeque<>();
    private final ConcurrentHashMap<String, ModelHealth> modelHealthMap = new ConcurrentHashMap<>();
    private final Semaphore concurrencyPermits = new Semaphore(MAX_POOL_SIZE, true);
    private final ExecutorService warmupExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "edge-tts-warmup");
        t.setDaemon(true);
        return t;
    });
    private final ExecutorService attemptExecutor = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "edge-tts-attempt");
        t.setDaemon(true);
        return t;
    });
    private final AtomicBoolean warmupInFlight = new AtomicBoolean(false);
    private final AtomicLong lastClockSyncMs = new AtomicLong(0L);
    private volatile boolean lastSynthesisSucceeded = true;

    public boolean isHealthy() {
        return lastSynthesisSucceeded;
    }

    public boolean isVoiceDegraded(String edgeVoiceName) {
        if (edgeVoiceName == null || edgeVoiceName.isBlank()) return false;
        ModelHealth health = modelHealthMap.get(edgeVoiceName);
        return health != null && System.currentTimeMillis() < health.degradedUntilMs.get();
    }

    /**
     * Pre-opens 1 warm WebSocket in the background so switching to or starting
     * an Edge Neural voice incurs zero handshake wait.
     */
    public void warmupAsync() {
        pruneStaleIdleSockets();
        if (!idlePool.isEmpty()) {
            return;
        }
        if (!warmupInFlight.compareAndSet(false, true)) {
            return;
        }
        warmupExecutor.submit(() -> {
            try {
                if (!idlePool.isEmpty()) return;
                if (!concurrencyPermits.tryAcquire(2, TimeUnit.SECONDS)) return;
                try {
                    PooledSocket sock = openNewSocket();
                    idlePool.offerFirst(sock);
                    log.debug("[EdgeTTS] Warmed up persistent WebSocket connection.");
                } finally {
                    concurrencyPermits.release();
                }
            } catch (Exception e) {
                log.debug("[EdgeTTS] Background warmup skipped: {}", e.getMessage());
            } finally {
                warmupInFlight.set(false);
            }
        });
    }

    public byte[] synthesize(String text, VoiceCatalog.VoiceProfile profile, float userPitchMultiplier) throws Exception {
        if (text == null || text.isBlank()) {
            throw new IllegalArgumentException("Văn bản trống");
        }
        if (profile == null || !profile.isEdge()) {
            throw new IllegalArgumentException("Giọng đọc không thuộc Edge Neural TTS");
        }

        String sanitized = sanitizeForSsml(text);
        if (sanitized.isBlank()) {
            throw new IllegalArgumentException("Văn bản sau khi làm sạch bị trống");
        }

        int finalPitchHz = computeFinalPitchHz(profile.getBasePitchHz(), userPitchMultiplier);
        String pitchAttr = (finalPitchHz >= 0 ? "+" : "") + finalPitchHz + "Hz";
        String rateAttr = (profile.getBaseRatePercent() >= 0 ? "+" : "") + profile.getBaseRatePercent() + "%";
        int minValidBytes = Math.min(600, Math.max(250, sanitized.length() * 8));

        String modelName = profile.getEdgeVoiceName();
        ModelHealth health = modelHealthMap.computeIfAbsent(modelName, k -> new ModelHealth());
        long checkNow = System.currentTimeMillis();
        long until = health.degradedUntilMs.get();
        boolean isProbe = false;

        if (until > 0L) {
            if (checkNow < until) {
                throw new VoiceDegradedException("Giọng Neural '" + modelName + "' đang tạm gián đoạn, chuyển nhanh sang dự phòng");
            }
            if (!health.probing.compareAndSet(false, true)) {
                throw new VoiceDegradedException("Giọng Neural '" + modelName + "' đang kiểm tra kết nối lại, chuyển nhanh sang dự phòng");
            }
            isProbe = true;
        }

        final int effectiveMaxAttempts = isProbe ? 1 : MAX_ATTEMPTS;

        try {
            boolean acquired = concurrencyPermits.tryAcquire(8, TimeUnit.SECONDS);
            if (!acquired) {
                throw new RuntimeException("Hệ thống tổng hợp giọng đang bận, vui lòng thử lại");
            }

            long synthTimeoutSec = Math.max(MIN_SYNTH_TIMEOUT_SECONDS,
                    Math.min(MAX_SYNTH_TIMEOUT_SECONDS, 7L + sanitized.length() / 35L));

            try {
                // Hedged requests: nếu một kết nối bị chậm hoặc reset bất ngờ,
                // mở song song kết nối thứ 2 sau HEDGE_DELAY_MS; lần nào xong trước thì thắng.
                final CompletableFuture<SynthOutcome> winner = new CompletableFuture<>();
                final CopyOnWriteArrayList<PooledSocket> inFlightSockets = new CopyOnWriteArrayList<>();
                final AtomicInteger active = new AtomicInteger(0);
                final AtomicReference<Throwable> lastError = new AtomicReference<>();
                int launched = 0;
                long lastLaunchAt = 0L;

                while (!winner.isDone()) {
                    long now = System.currentTimeMillis();
                    boolean canLaunch = launched < effectiveMaxAttempts;
                    boolean noneActive = active.get() == 0;
                    boolean hedgeDue = launched > 0 && now - lastLaunchAt >= HEDGE_DELAY_MS && active.get() < 2;

                    if (canLaunch && (launched == 0 || noneActive || hedgeDue)) {
                        launched++;
                        lastLaunchAt = now;
                        final int attemptNo = launched;
                        active.incrementAndGet();
                        attemptExecutor.execute(() -> runAttempt(attemptNo, effectiveMaxAttempts, profile, pitchAttr,
                                rateAttr, sanitized, minValidBytes, synthTimeoutSec, winner, inFlightSockets, active, lastError));
                    } else if (!canLaunch && noneActive) {
                        break;
                    }

                    try {
                        winner.get(40, TimeUnit.MILLISECONDS);
                    } catch (TimeoutException ignored) {
                        // tiếp tục vòng lặp
                    } catch (ExecutionException ignored) {
                        break;
                    }
                }

                if (winner.isDone() && !winner.isCompletedExceptionally()) {
                    SynthOutcome outcome = winner.get();
                    for (PooledSocket sock : inFlightSockets) {
                        if (sock != outcome.socket) {
                            sock.closeQuietly();
                        }
                    }
                    health.consecutiveFailures.set(0);
                    health.degradedUntilMs.set(0L);
                    lastSynthesisSucceeded = true;
                    return outcome.audio;
                }

                if (isProbe) {
                    health.degradedUntilMs.set(System.currentTimeMillis() + DEGRADE_COOLDOWN_MS);
                } else {
                    int fails = health.consecutiveFailures.incrementAndGet();
                    if (fails >= DEGRADE_FAILURE_THRESHOLD) {
                        health.degradedUntilMs.set(System.currentTimeMillis() + DEGRADE_COOLDOWN_MS);
                        log.warn("[EdgeTTS] Đánh dấu model '{}' tạm gián đoạn trong {}s sau {} lỗi liên tiếp.",
                                modelName, DEGRADE_COOLDOWN_MS / 1000, fails);
                    }
                }

                lastSynthesisSucceeded = false;
                Throwable err = lastError.get();
                throw new RuntimeException("Không thể kết nối giọng Neural sau " + launched + " lần thử: "
                        + (err != null ? err.getMessage() : "Unknown error"), err);
            } finally {
                concurrencyPermits.release();
            }
        } finally {
            if (isProbe) {
                health.probing.set(false);
            }
        }
    }

    private void runAttempt(int attemptNo, int maxAttempts, VoiceCatalog.VoiceProfile profile, String pitchAttr, String rateAttr,
                            String sanitized, int minValidBytes, long timeoutSec,
                            CompletableFuture<SynthOutcome> winner,
                            CopyOnWriteArrayList<PooledSocket> inFlightSockets,
                            AtomicInteger active,
                            AtomicReference<Throwable> lastError) {
        PooledSocket socket = null;
        boolean didWin = false;
        try {
            if (winner.isDone()) return;
            // Lần đầu dùng socket nóng trong pool; các lần sau luôn mở kết nối mới tinh
            socket = borrowOrOpenSocket(attemptNo > 1);
            inFlightSockets.add(socket);
            if (winner.isDone()) return;
            byte[] audio = socket.synthesizeOnce(
                    profile.getEdgeLocale(),
                    profile.getEdgeVoiceName(),
                    pitchAttr,
                    rateAttr,
                    sanitized,
                    timeoutSec
            );
            if (audio != null && audio.length >= minValidBytes) {
                didWin = winner.complete(new SynthOutcome(audio, socket));
            } else {
                lastError.set(new RuntimeException("Edge TTS trả về audio quá ngắn (" + (audio == null ? 0 : audio.length) + " bytes)"));
            }
        } catch (Exception e) {
            lastError.set(e);
            handlePossibleClockDrift(e);
            if (winner.isDone()) {
                log.debug("[EdgeTTS] Lần {} (voice={}) lỗi muộn sau khi đã có kết quả: {}", attemptNo, profile.getId(), e.toString());
            } else {
                log.warn("[EdgeTTS] Lỗi tổng hợp lần {}/{} (voice={}): {}", attemptNo, maxAttempts, profile.getId(), e.toString());
            }
        } finally {
            if (socket != null) {
                inFlightSockets.remove(socket);
                if (didWin && socket.isAlive() && idlePool.size() < MAX_POOL_SIZE) {
                    socket.touch();
                    idlePool.offerFirst(socket);
                } else {
                    socket.closeQuietly();
                }
            }
            active.decrementAndGet();
        }
    }

    public static int computeFinalPitchHz(int basePitchHz, float userPitchMultiplier) {
        float clamped = Math.max(0.8f, Math.min(1.2f, userPitchMultiplier));
        int deltaHz = Math.round((clamped - 1.0f) * 50.0f); // 0.8 -> -10Hz, 1.0 -> 0Hz, 1.2 -> +10Hz
        int total = basePitchHz + deltaHz;
        return Math.max(-25, Math.min(25, total));
    }

    /**
     * Escapes XML text content strictly per CLAUDE.md §4.12:
     * Only escape &, <, > (NEVER escape " or ' in XML element text content so SSML won't read &quot;/&apos;).
     */
    public static String sanitizeForSsml(String input) {
        if (input == null) return "";
        StringBuilder sb = new StringBuilder(input.length() + 16);
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            if (c <= 0x08 || (c >= 0x0B && c <= 0x0C) || (c >= 0x0E && c <= 0x1F)) {
                sb.append(' ');
            } else if (c == '&') {
                sb.append("&amp;");
            } else if (c == '<') {
                sb.append("&lt;");
            } else if (c == '>') {
                sb.append("&gt;");
            } else {
                sb.append(c);
            }
        }
        return sb.toString().trim();
    }

    private PooledSocket borrowOrOpenSocket(boolean forceFresh) throws Exception {
        pruneStaleIdleSockets();
        if (!forceFresh) {
            PooledSocket candidate;
            while ((candidate = idlePool.pollFirst()) != null) {
                if (candidate.isAlive() && !candidate.isExpired()) {
                    return candidate;
                }
                candidate.closeQuietly();
            }
        }
        return openNewSocket();
    }

    private void pruneStaleIdleSockets() {
        Iterator<PooledSocket> it = idlePool.iterator();
        while (it.hasNext()) {
            PooledSocket sock = it.next();
            if (!sock.isAlive() || sock.isExpired()) {
                it.remove();
                sock.closeQuietly();
            }
        }
    }

    private void handlePossibleClockDrift(Throwable error) {
        Throwable cursor = error;
        while (cursor != null) {
            if (cursor instanceof WebSocketHandshakeException wse) {
                if (wse.getResponse() != null) {
                    wse.getResponse().headers().firstValue("date")
                            .ifPresent(EdgeGecToken::calibrateFromHttpDate);
                    if (wse.getResponse().statusCode() == 403) {
                        syncClockFromServer();
                    }
                }
                return;
            }
            cursor = cursor.getCause();
        }
    }

    private void syncClockFromServer() {
        long now = System.currentTimeMillis();
        long prev = lastClockSyncMs.get();
        if (now - prev < 30_000L || !lastClockSyncMs.compareAndSet(prev, now)) {
            return;
        }
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(CLOCK_SYNC_URL))
                    .method("HEAD", HttpRequest.BodyPublishers.noBody())
                    .header("User-Agent", EDGE_USER_AGENT)
                    .timeout(Duration.ofSeconds(6))
                    .build();
            HttpResponse<Void> resp = httpClient.send(req, HttpResponse.BodyHandlers.discarding());
            resp.headers().firstValue("date").ifPresent(dateStr -> {
                EdgeGecToken.calibrateFromHttpDate(dateStr);
                log.info("[EdgeTTS] Calibrated clock skew from server Date header: {}s",
                        EdgeGecToken.getClockSkewSeconds());
            });
        } catch (Exception e) {
            log.debug("[EdgeTTS] Clock sync failed: {}", e.getMessage());
        }
    }

    private PooledSocket openNewSocket() throws Exception {
        String gec = EdgeGecToken.generateCurrentToken();
        String connId = UUID.randomUUID().toString().replace("-", "");
        String muid = UUID.randomUUID().toString().replace("-", "").toUpperCase(Locale.ROOT);

        String wsUrl = WSS_BASE_URL
                + "&ConnectionId=" + connId
                + "&Sec-MS-GEC=" + gec
                + "&Sec-MS-GEC-Version=" + EdgeGecToken.SEC_MS_GEC_VERSION;

        PooledSocket pooled = new PooledSocket();
        WebSocket ws = httpClient.newWebSocketBuilder()
                .header("Origin", EDGE_ORIGIN)
                .header("User-Agent", EDGE_USER_AGENT)
                .header("Accept-Language", "en-US,en;q=0.9")
                .header("Pragma", "no-cache")
                .header("Cache-Control", "no-cache")
                .header("Cookie", "muid=" + muid + ";")
                .connectTimeout(Duration.ofSeconds(8))
                .buildAsync(URI.create(wsUrl), pooled)
                .get(9, TimeUnit.SECONDS);

        pooled.attach(ws);
        pooled.touch();
        return pooled;
    }

    public static String toCanonicalEdgeVoiceName(String shortName) {
        if (shortName == null || shortName.isBlank()) return shortName;
        Matcher m = SHORT_VOICE_PATTERN.matcher(shortName.trim());
        if (!m.matches()) {
            return shortName;
        }
        String lang = m.group(1);
        String region = m.group(2);
        String name = m.group(3);
        int dash = name.indexOf('-');
        if (dash != -1) {
            region = region + "-" + name.substring(0, dash);
            name = name.substring(dash + 1);
        }
        return "Microsoft Server Speech Text to Speech Voice (" + lang + "-" + region + ", " + name + ")";
    }

    private static String buildConfigMessage() {
        return "X-Timestamp:" + formatTimestamp() + "\r\n"
                + "Content-Type:application/json; charset=utf-8\r\n"
                + "Path:speech.config\r\n\r\n"
                + "{\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":{"
                + "\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"},"
                + "\"outputFormat\":\"" + OUTPUT_FORMAT + "\"}}}}\r\n";
    }

    private static String formatTimestamp() {
        SimpleDateFormat sdf = new SimpleDateFormat(
                "EEE MMM dd yyyy HH:mm:ss 'GMT+0000 (Coordinated Universal Time)'", Locale.US);
        sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
        return sdf.format(new Date());
    }

    @PreDestroy
    public void shutdown() {
        warmupExecutor.shutdownNow();
        attemptExecutor.shutdownNow();
        PooledSocket sock;
        while ((sock = idlePool.pollFirst()) != null) {
            sock.closeQuietly();
        }
    }

    private static final class PooledSocket implements WebSocket.Listener {
        private volatile WebSocket ws;
        private volatile long lastUsedMs = System.currentTimeMillis();
        private volatile boolean broken = false;

        private volatile CompletableFuture<byte[]> activeFuture;
        private volatile ByteArrayOutputStream activeAudio;
        private final StringBuilder textBuffer = new StringBuilder();
        private final ByteArrayOutputStream binaryFrameBuffer = new ByteArrayOutputStream();

        void attach(WebSocket webSocket) {
            this.ws = webSocket;
        }

        void touch() {
            this.lastUsedMs = System.currentTimeMillis();
        }

        boolean isExpired() {
            return System.currentTimeMillis() - lastUsedMs > MAX_IDLE_MS;
        }

        boolean isAlive() {
            return !broken && ws != null && !ws.isInputClosed() && !ws.isOutputClosed();
        }

        byte[] synthesizeOnce(String locale, String edgeVoiceName, String pitchAttr,
                              String rateAttr, String escapedText, long timeoutSec) throws Exception {
            if (!isAlive()) {
                throw new IllegalStateException("WebSocket is closed");
            }
            ByteArrayOutputStream audioOut = new ByteArrayOutputStream(24 * 1024);
            CompletableFuture<byte[]> future = new CompletableFuture<>();
            this.activeAudio = audioOut;
            this.activeFuture = future;

            String reqId = UUID.randomUUID().toString().replace("-", "");
            String canonicalVoice = toCanonicalEdgeVoiceName(edgeVoiceName);
            String ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>"
                    + "<voice name='" + canonicalVoice + "'>"
                    + "<prosody pitch='" + pitchAttr + "' rate='" + rateAttr + "' volume='+0%'>"
                    + escapedText
                    + "</prosody></voice></speak>";

            String ssmlMsg = "X-RequestId:" + reqId + "\r\n"
                    + "Content-Type:application/ssml+xml\r\n"
                    + "X-Timestamp:" + formatTimestamp() + "Z\r\n"
                    + "Path:ssml\r\n\r\n" + ssml;

            try {
                // Mỗi yêu cầu phải gửi lại speech.config, nếu không socket tái sử dụng sẽ không trả audio (treo đến timeout)
                textBuffer.setLength(0);
                binaryFrameBuffer.reset();
                ws.sendText(buildConfigMessage(), true).get(5, TimeUnit.SECONDS);
                ws.sendText(ssmlMsg, true).get(5, TimeUnit.SECONDS);
                return future.get(timeoutSec, TimeUnit.SECONDS);
            } catch (Exception e) {
                broken = true;
                throw e;
            } finally {
                this.activeFuture = null;
                this.activeAudio = null;
            }
        }

        void closeQuietly() {
            broken = true;
            WebSocket socket = this.ws;
            this.ws = null;
            if (socket != null) {
                try {
                    socket.sendClose(WebSocket.NORMAL_CLOSURE, "bye");
                } catch (Exception ignored) {
                    try { socket.abort(); } catch (Exception ignored2) {}
                }
            }
        }

        @Override
        public void onOpen(WebSocket webSocket) {
            webSocket.request(1);
        }

        @Override
        public CompletionStage<?> onText(WebSocket webSocket, CharSequence data, boolean last) {
            textBuffer.append(data);
            if (last) {
                String msg = textBuffer.toString();
                textBuffer.setLength(0);
                if (msg.contains("Path:turn.end")) {
                    CompletableFuture<byte[]> f = activeFuture;
                    ByteArrayOutputStream a = activeAudio;
                    if (f != null && !f.isDone()) {
                        f.complete(a != null ? a.toByteArray() : new byte[0]);
                    }
                }
            }
            webSocket.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onBinary(WebSocket webSocket, ByteBuffer data, boolean last) {
            byte[] chunk = new byte[data.remaining()];
            data.get(chunk);
            binaryFrameBuffer.writeBytes(chunk);
            if (last) {
                byte[] full = binaryFrameBuffer.toByteArray();
                binaryFrameBuffer.reset();
                ByteArrayOutputStream a = activeAudio;
                if (a != null && full.length > 2) {
                    int headerLen = ((full[0] & 0xFF) << 8) | (full[1] & 0xFF);
                    int payloadStart = 2 + headerLen;
                    if (payloadStart < full.length) {
                        a.write(full, payloadStart, full.length - payloadStart);
                    }
                }
            }
            webSocket.request(1);
            return null;
        }

        @Override
        public void onError(WebSocket webSocket, Throwable error) {
            broken = true;
            CompletableFuture<byte[]> f = activeFuture;
            if (f != null && !f.isDone()) {
                f.completeExceptionally(error);
            }
        }

        @Override
        public CompletionStage<?> onClose(WebSocket webSocket, int statusCode, String reason) {
            broken = true;
            CompletableFuture<byte[]> f = activeFuture;
            if (f != null && !f.isDone()) {
                f.completeExceptionally(new RuntimeException(
                        "Edge WebSocket closed early (" + statusCode + "): " + (reason != null ? reason : "")));
            }
            return null;
        }
    }
}
