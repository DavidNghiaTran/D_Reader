package com.dreader.service;

import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;

@Service
public class TtsService {

    private static final Logger log = LoggerFactory.getLogger(TtsService.class);
    private static final int MAX_GOOGLE_CHUNK_LENGTH = 180;
    private static final int MAX_EDGE_CHUNK_LENGTH = 500;
    private static final String[] GOOGLE_CLIENTS = { "tw-ob", "gtx", "dict-chrome-ex" };
    private static final long MAX_CACHE_SIZE_BYTES = 500L * 1024 * 1024; // 500MB
    private static final long TARGET_CACHE_SIZE_BYTES = 400L * 1024 * 1024; // 400MB
    private static final long MAX_FILE_AGE_MS = 7L * 24 * 60 * 60 * 1000; // 7 ngày

    public static final class TtsResult {
        private final byte[] audioBytes;
        private final String actualVoiceId;
        private final String engineName;
        private final boolean fallbackUsed;

        public TtsResult(byte[] audioBytes, String actualVoiceId, String engineName, boolean fallbackUsed) {
            this.audioBytes = audioBytes;
            this.actualVoiceId = actualVoiceId;
            this.engineName = engineName;
            this.fallbackUsed = fallbackUsed;
        }

        public byte[] getAudioBytes() {
            return audioBytes;
        }

        public String getActualVoiceId() {
            return actualVoiceId;
        }

        public String getEngineName() {
            return engineName;
        }

        public boolean isFallbackUsed() {
            return fallbackUsed;
        }
    }

    @Autowired
    private StorageService storageService;

    @Autowired
    private EdgeTtsService edgeTtsService;

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    // Bộ nhớ đệm RAM LRU giữ 350 câu gần nhất để phát siêu nhanh & chuyển giọng
    // không lag
    private final Map<String, byte[]> memoryAudioCache = Collections.synchronizedMap(
            new LinkedHashMap<>(512, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, byte[]> eldest) {
                    return size() > 350;
                }
            });

    // Chống trùng request song song (ví dụ prefetch N+1 trùng lúc user bấm Next
    // sang N+1)
    private final ConcurrentHashMap<String, CompletableFuture<TtsResult>> inFlightRequests = new ConcurrentHashMap<>();

    @PostConstruct
    public void onInit() {
        cleanOldCache();
        if (edgeTtsService != null) {
            edgeTtsService.warmupAsync();
        }
    }

    public void warmupEdge() {
        if (edgeTtsService != null) {
            edgeTtsService.warmupAsync();
        }
    }

    public boolean isEdgeHealthy() {
        return edgeTtsService != null && edgeTtsService.isHealthy();
    }

    /**
     * Legacy method kept for full backward compatibility.
     */
    public byte[] synthesizeGoogleTts(String rawText, String lang) {
        return synthesize(rawText, lang, VoiceCatalog.GOOGLE_VI_ID, 1.0f).getAudioBytes();
    }

    public TtsResult synthesizePreview(String voiceId) {
        return synthesize(VoiceCatalog.PREVIEW_SAMPLE_TEXT, "vi", voiceId, 1.0f);
    }

    public TtsResult synthesize(String rawText, String lang, String voiceId, float pitch) {
        if (rawText == null || rawText.isBlank()) {
            throw new IllegalArgumentException("Văn bản trống");
        }

        String safeLang = (lang == null || lang.isBlank()) ? "vi" : lang.trim();
        String cleanText = rawText.trim();
        VoiceCatalog.VoiceProfile profile = VoiceCatalog.resolve(voiceId);
        float normalizedPitch = normalizePitch(pitch);
        String cacheKey = buildCacheKey(profile, safeLang, normalizedPitch, cleanText);

        // 1. Kiểm tra RAM cache trước (0ms)
        byte[] ramBytes = memoryAudioCache.get(cacheKey);
        if (ramBytes != null && ramBytes.length > 200) {
            return new TtsResult(ramBytes, profile.getId(), engineLabel(profile), false);
        }

        // 2. Kiểm tra Disk cache (storage/tts_cache/)
        byte[] diskBytes = readDiskCache(cacheKey);
        if (diskBytes != null) {
            memoryAudioCache.put(cacheKey, diskBytes);
            return new TtsResult(diskBytes, profile.getId(), engineLabel(profile), false);
        }

        // 3. Gộp các request đang chạy song song cho cùng 1 câu + 1 giọng
        CompletableFuture<TtsResult> newFuture = new CompletableFuture<>();
        CompletableFuture<TtsResult> existing = inFlightRequests.putIfAbsent(cacheKey, newFuture);
        if (existing != null) {
            try {
                return existing.join();
            } catch (CompletionException ce) {
                Throwable cause = ce.getCause();
                if (cause instanceof RuntimeException re)
                    throw re;
                throw new RuntimeException(cause != null ? cause.getMessage() : ce.getMessage(), cause);
            }
        }

        try {
            TtsResult result = executeSynthesis(profile, safeLang, normalizedPitch, cleanText, cacheKey);
            newFuture.complete(result);
            return result;
        } catch (RuntimeException e) {
            newFuture.completeExceptionally(e);
            throw e;
        } catch (Exception e) {
            RuntimeException wrapped = new RuntimeException(e.getMessage(), e);
            newFuture.completeExceptionally(wrapped);
            throw wrapped;
        } finally {
            inFlightRequests.remove(cacheKey, newFuture);
        }
    }

    private TtsResult executeSynthesis(VoiceCatalog.VoiceProfile profile, String lang,
            float normalizedPitch, String cleanText, String cacheKey) {
        if (profile.isEdge() && edgeTtsService != null) {
            try {
                byte[] edgeAudio = synthesizeEdgeChunks(cleanText, profile, normalizedPitch);
                memoryAudioCache.put(cacheKey, edgeAudio);
                writeDiskCache(cacheKey, edgeAudio);
                return new TtsResult(edgeAudio, profile.getId(), "edge-neural", false);
            } catch (Exception primaryErr) {
                // Tier 2: Tự động chuyển sang giọng Neural dự phòng trước khi nghĩ tới Google
                // TTS
                String backupId = profile.getFallbackEdgeVoiceId();
                if (backupId != null && !backupId.equals(profile.getId())) {
                    VoiceCatalog.VoiceProfile backup = VoiceCatalog.resolve(backupId);
                    if (backup != null && backup.isEdge()) {
                        try {
                            String backupKey = buildCacheKey(backup, lang, normalizedPitch, cleanText);
                            byte[] cachedBackup = memoryAudioCache.get(backupKey);
                            if (cachedBackup == null || cachedBackup.length <= 200) {
                                cachedBackup = readDiskCache(backupKey);
                                if (cachedBackup != null) {
                                    memoryAudioCache.put(backupKey, cachedBackup);
                                }
                            }
                            byte[] backupAudio = (cachedBackup != null)
                                    ? cachedBackup
                                    : synthesizeEdgeChunks(cleanText, backup, normalizedPitch);
                            if (cachedBackup == null) {
                                memoryAudioCache.put(backupKey, backupAudio);
                                writeDiskCache(backupKey, backupAudio);
                            }
                            log.info("[TTS] Giọng Edge '{}' tạm lỗi ({}), đã chuyển sang giọng Neural dự phòng '{}'.",
                                    profile.getId(), primaryErr.getMessage(), backup.getId());
                            return new TtsResult(backupAudio, backup.getId(), "edge-neural", true);
                        } catch (Exception backupErr) {
                            log.warn("[TTS] Giọng Neural dự phòng '{}' cũng lỗi ({}), chuyển về Google TTS.",
                                    backup.getId(), backupErr.getMessage());
                        }
                    }
                } else {
                    log.warn(
                            "[TTS] Giọng Edge '{}' tạm lỗi ({}), tự động chuyển dự phòng sang Google TTS để không gián đoạn.",
                            profile.getId(), primaryErr.getMessage());
                }

                // Tier 3: Dự phòng cuối cùng sang Google TTS (KHÔNG lưu cache dưới key của Edge
                // để không làm bẩn cache giọng Edge)
                String googleKey = buildCacheKey(VoiceCatalog.resolve(VoiceCatalog.GOOGLE_VI_ID), lang, 1.0f,
                        cleanText);
                byte[] googleAudio = getOrSynthesizeGoogle(cleanText, lang, googleKey);
                return new TtsResult(googleAudio, VoiceCatalog.GOOGLE_VI_ID, "google", true);
            }
        }

        byte[] googleAudio = getOrSynthesizeGoogle(cleanText, lang, cacheKey);
        return new TtsResult(googleAudio, VoiceCatalog.GOOGLE_VI_ID, "google", false);
    }

    private byte[] synthesizeEdgeChunks(String cleanText, VoiceCatalog.VoiceProfile profile, float normalizedPitch)
            throws Exception {
        List<String> chunks = splitIntoSafeChunks(cleanText, MAX_EDGE_CHUNK_LENGTH);
        if (chunks.size() == 1) {
            return edgeTtsService.synthesize(chunks.get(0), profile, normalizedPitch);
        }
        ByteArrayOutputStream combined = new ByteArrayOutputStream(32 * 1024);
        for (String chunk : chunks) {
            byte[] part = edgeTtsService.synthesize(chunk, profile, normalizedPitch);
            combined.writeBytes(part);
        }
        return combined.toByteArray();
    }

    private byte[] getOrSynthesizeGoogle(String cleanText, String lang, String googleCacheKey) {
        byte[] ram = memoryAudioCache.get(googleCacheKey);
        if (ram != null && ram.length > 200) {
            return ram;
        }
        byte[] disk = readDiskCache(googleCacheKey);
        if (disk != null) {
            memoryAudioCache.put(googleCacheKey, disk);
            return disk;
        }

        List<String> chunks = splitIntoSafeChunks(cleanText, MAX_GOOGLE_CHUNK_LENGTH);
        ByteArrayOutputStream combinedAudio = new ByteArrayOutputStream();
        for (String chunk : chunks) {
            byte[] chunkBytes = fetchGoogleChunkWithRetry(chunk, lang);
            combinedAudio.writeBytes(chunkBytes);
        }

        byte[] result = combinedAudio.toByteArray();
        memoryAudioCache.put(googleCacheKey, result);
        writeDiskCache(googleCacheKey, result);
        return result;
    }

    public static String buildCacheKey(VoiceCatalog.VoiceProfile profile, String lang, float normalizedPitch,
            String cleanText) {
        // Giữ nguyên định dạng hash cũ cho Google TTS để tận dụng 100% disk cache sẵn
        // có trong storage/tts_cache/
        if (!profile.isEdge()) {
            return computeSha256(lang + ":" + cleanText);
        }
        int pitchHz = EdgeTtsService.computeFinalPitchHz(profile.getBasePitchHz(), normalizedPitch);
        String modelName = profile.getEdgeVoiceName() != null ? profile.getEdgeVoiceName() : "";
        if (pitchHz == profile.getBasePitchHz()) {
            return computeSha256(profile.getId() + ":" + modelName + ":" + lang + ":" + cleanText);
        }
        return computeSha256(profile.getId() + ":" + modelName + ":p" + pitchHz + ":" + lang + ":" + cleanText);
    }

    private static float normalizePitch(float pitch) {
        if (Float.isNaN(pitch) || Float.isInfinite(pitch))
            return 1.0f;
        float clamped = Math.max(0.8f, Math.min(1.2f, pitch));
        return Math.round(clamped * 20.0f) / 20.0f; // bước 0.05 khớp thanh trượt UI
    }

    private static String engineLabel(VoiceCatalog.VoiceProfile profile) {
        return profile.isEdge() ? "edge-neural" : "google";
    }

    private byte[] readDiskCache(String fileHash) {
        if (storageService == null)
            return null;
        try {
            Path cacheDir = storageService.getTtsCachePath();
            if (cacheDir == null)
                return null;
            Path cachedFile = cacheDir.resolve(fileHash + ".mp3");
            if (Files.exists(cachedFile)) {
                byte[] bytes = Files.readAllBytes(cachedFile);
                if (bytes.length > 200) {
                    try {
                        cachedFile.toFile().setLastModified(System.currentTimeMillis());
                    } catch (Exception ignored) {
                    }
                    return bytes;
                }
            }
        } catch (IOException ignored) {
        }
        return null;
    }

    private void writeDiskCache(String fileHash, byte[] data) {
        if (storageService == null || data == null || data.length <= 200)
            return;
        try {
            Path cacheDir = storageService.getTtsCachePath();
            if (cacheDir == null)
                return;
            Path cachedFile = cacheDir.resolve(fileHash + ".mp3");
            Files.write(cachedFile, data);
        } catch (IOException e) {
            log.warn("Không thể lưu cache TTS vào file: {}", e.getMessage());
        }
    }

    private byte[] fetchGoogleChunkWithRetry(String chunk, String lang) {
        String encodedText = URLEncoder.encode(chunk, StandardCharsets.UTF_8);
        Exception lastError = null;
        int minValidBytes = Math.min(600, Math.max(250, chunk.length() * 6));

        // Thử lần lượt qua 3 client của Google nếu gặp lỗi mạng hoặc rate-limit
        for (int attempt = 0; attempt < GOOGLE_CLIENTS.length; attempt++) {
            String client = GOOGLE_CLIENTS[attempt];
            String url = String.format(
                    "https://translate.google.com/translate_tts?ie=UTF-8&q=%s&tl=%s&total=1&idx=0&textlen=%d&client=%s",
                    encodedText, lang, chunk.length(), client);

            try {
                HttpRequest request = HttpRequest.newBuilder()
                        .uri(URI.create(url))
                        .timeout(Duration.ofSeconds(10))
                        .header("User-Agent",
                                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
                        .header("Referer", "https://translate.google.com/")
                        .GET()
                        .build();

                HttpResponse<byte[]> response = httpClient.send(request, HttpResponse.BodyHandlers.ofByteArray());
                byte[] body = response.body();

                // Kiểm tra kích thước audio hợp lệ (tránh lỗi HTTP 200 nhưng trả về file
                // rỗng/hỏng)
                if (response.statusCode() == 200 && body != null && body.length >= minValidBytes) {
                    return body;
                }
                lastError = new RuntimeException("Google TTS trả về dữ liệu không hợp lệ (status="
                        + response.statusCode() + ", bytes=" + (body == null ? 0 : body.length) + ")");
            } catch (Exception e) {
                lastError = e;
            }

            // Nghỉ ngắn 250ms trước khi đổi sang client dự phòng
            try {
                Thread.sleep(250L * (attempt + 1));
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }

        throw new RuntimeException(
                "Không thể tải giọng đọc Google sau khi thử lại: " + (lastError != null ? lastError.getMessage() : ""));
    }

    private List<String> splitIntoSafeChunks(String text, int maxLen) {
        if (text.length() <= maxLen) {
            return Collections.singletonList(text);
        }
        List<String> chunks = new ArrayList<>();
        String[] parts = text.split("(?<=[,;:.!?—\\-])\\s+");
        StringBuilder current = new StringBuilder();

        for (String part : parts) {
            if (current.length() + part.length() + 1 <= maxLen) {
                if (!current.isEmpty())
                    current.append(" ");
                current.append(part);
            } else {
                if (!current.isEmpty()) {
                    chunks.add(current.toString());
                    current.setLength(0);
                }
                if (part.length() > maxLen) {
                    String[] words = part.split("\\s+");
                    for (String w : words) {
                        if (current.length() + w.length() + 1 <= maxLen) {
                            if (!current.isEmpty())
                                current.append(" ");
                            current.append(w);
                        } else {
                            if (!current.isEmpty())
                                chunks.add(current.toString());
                            current = new StringBuilder(w);
                        }
                    }
                } else {
                    current.append(part);
                }
            }
        }
        if (!current.isEmpty()) {
            chunks.add(current.toString());
        }
        return chunks;
    }

    private static String computeSha256(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : digest) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (Exception e) {
            return Integer.toHexString(input.hashCode());
        }
    }

    /**
     * Dọn dẹp định kỳ tts_cache (3h sáng hàng ngày hoặc khi khởi động):
     * - Xóa file có lastModified > 7 ngày.
     * - Nếu tổng dung lượng > 500MB, xóa bớt file cũ nhất cho đến khi < 400MB.
     */
    @Scheduled(cron = "0 0 3 * * ?")
    public void cleanOldCache() {
        if (storageService == null)
            return;
        try {
            Path cacheDir = storageService.getTtsCachePath();
            if (cacheDir == null || !Files.exists(cacheDir))
                return;

            File[] files = cacheDir.toFile().listFiles((dir, name) -> name.endsWith(".mp3"));
            if (files == null || files.length == 0)
                return;

            long now = System.currentTimeMillis();
            long totalSize = 0;
            List<File> fileList = new ArrayList<>(Arrays.asList(files));

            Iterator<File> it = fileList.iterator();
            while (it.hasNext()) {
                File f = it.next();
                if (now - f.lastModified() > MAX_FILE_AGE_MS) {
                    f.delete();
                    it.remove();
                } else {
                    totalSize += f.length();
                }
            }

            if (totalSize > MAX_CACHE_SIZE_BYTES) {
                fileList.sort(Comparator.comparingLong(File::lastModified));
                for (File f : fileList) {
                    if (totalSize <= TARGET_CACHE_SIZE_BYTES)
                        break;
                    long sz = f.length();
                    if (f.delete()) {
                        totalSize -= sz;
                    }
                }
            }
            log.info("[TTS Cache Cleaner] Checked cache directory, active size: {} KB", totalSize / 1024);
        } catch (Exception e) {
            log.warn("[TTS Cache Cleaner] Error cleaning cache: {}", e.getMessage());
        }
    }
}
