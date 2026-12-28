package com.dreader;

import com.dreader.dto.TtsVoiceDto;
import com.dreader.service.EdgeGecToken;
import com.dreader.service.EdgeTtsService;
import com.dreader.service.StorageService;
import com.dreader.service.TtsService;
import com.dreader.service.VoiceCatalog;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class TtsServiceTest {

    @Mock
    private StorageService storageService;

    @Mock
    private EdgeTtsService edgeTtsService;

    @InjectMocks
    private TtsService ttsService;

    @Test
    @DisplayName("VoiceCatalog: Tất cả giọng trong danh mục đều là nữ, hợp lệ và map alias cũ chính xác")
    void testVoiceCatalogFemaleVoicesAndAliases() {
        List<TtsVoiceDto> voices = VoiceCatalog.getAllVoiceDtos();
        assertTrue(voices.size() >= 7, "Phải có ít nhất 7 giọng nữ (6 Edge Neural + 1 Google)");
        assertTrue(voices.stream().allMatch(v -> "female".equals(v.getGender())),
                "Mọi giọng đọc phải là giọng nữ");

        assertEquals("edge-hoaimy", VoiceCatalog.resolve("vi-VN-HoaiMyNeural").getId());
        assertEquals("edge-emma-vi", VoiceCatalog.resolve("en-US-EmmaMultilingualNeural").getId());
        assertEquals("edge-thalita-vi", VoiceCatalog.resolve("pt-BR-ThalitaMultilingualNeural").getId());
        assertEquals("edge-ava-vi", VoiceCatalog.resolve("en-US-AvaMultilingualNeural").getId());
        assertEquals("google-translate-vi", VoiceCatalog.resolve("google-vi-online").getId());
        assertEquals("google-translate-vi", VoiceCatalog.resolve("unknown-voice").getId());
    }

    @Test
    @DisplayName("EdgeGecToken: Sinh token v2 đúng định dạng <16-hex>-<64-hex>")
    void testEdgeGecTokenFormat() {
        String token = EdgeGecToken.generateCurrentToken();
        assertNotNull(token);
        assertTrue(token.matches("^[0-9A-F]{16}-[0-9A-F]{64}$"),
                "Token phải khớp định dạng v2 <16-hex>-<64-hex>: " + token);
    }

    @Test
    @DisplayName("EdgeTtsService: Escape XML chỉ escape &, <, > và giữ nguyên dấu nháy")
    void testEdgeSsmlEscaping() {
        String raw = "Anh nói: \"A & B < C > D\" và 'O'Brien'\u0007";
        String escaped = EdgeTtsService.sanitizeForSsml(raw);
        assertEquals("Anh nói: \"A &amp; B &lt; C &gt; D\" và 'O'Brien'", escaped);
        assertFalse(escaped.contains("&quot;"));
        assertFalse(escaped.contains("&apos;"));
    }

    @Test
    @DisplayName("TtsService: Tổng hợp giọng Edge Neural, cache vào RAM và Disk, gọi lần 2 đạt 0 network call")
    void testEdgeVoiceSynthesisAndCaching(@TempDir Path tempDir) throws Exception {
        when(storageService.getTtsCachePath()).thenReturn(tempDir);
        byte[] fakeMp3 = new byte[1024];
        for (int i = 0; i < fakeMp3.length; i++) fakeMp3[i] = (byte) (i & 0xFF);

        when(edgeTtsService.synthesize(eq("Xin chào thế giới."), any(VoiceCatalog.VoiceProfile.class), eq(1.0f)))
                .thenReturn(fakeMp3);

        TtsService.TtsResult first = ttsService.synthesize("Xin chào thế giới.", "vi", "edge-hoaimy", 1.0f);
        assertNotNull(first);
        assertFalse(first.isFallbackUsed());
        assertEquals("edge-hoaimy", first.getActualVoiceId());
        assertEquals("edge-neural", first.getEngineName());
        assertArrayEquals(fakeMp3, first.getAudioBytes());

        // Gọi lần 2 phải hit RAM cache ngay lập tức, không gọi lại edgeTtsService
        TtsService.TtsResult second = ttsService.synthesize("Xin chào thế giới.", "vi", "edge-hoaimy", 1.0f);
        assertArrayEquals(fakeMp3, second.getAudioBytes());
        verify(edgeTtsService, times(1)).synthesize(anyString(), any(), anyFloat());

        // Phải có đúng 1 file mp3 trên disk cache
        long mp3Count = Files.list(tempDir).filter(p -> p.toString().endsWith(".mp3")).count();
        assertEquals(1, mp3Count);
    }

    @Test
    @DisplayName("TtsService: Khác giọng hoặc khác pitch cho ra cache key độc lập, Google giữ nguyên key cũ")
    void testCacheKeyIsolationAndBackwardCompatibility() {
        VoiceCatalog.VoiceProfile google = VoiceCatalog.resolve("google-translate-vi");
        VoiceCatalog.VoiceProfile hoaimy = VoiceCatalog.resolve("edge-hoaimy");
        VoiceCatalog.VoiceProfile emma = VoiceCatalog.resolve("edge-emma-vi");

        String kGoogle = TtsService.buildCacheKey(google, "vi", 1.0f, "Xin chào");
        String kHoaimyDefault = TtsService.buildCacheKey(hoaimy, "vi", 1.0f, "Xin chào");
        String kHoaimyHigher = TtsService.buildCacheKey(hoaimy, "vi", 1.1f, "Xin chào");
        String kEmma = TtsService.buildCacheKey(emma, "vi", 1.0f, "Xin chào");

        assertNotEquals(kGoogle, kHoaimyDefault);
        assertNotEquals(kHoaimyDefault, kHoaimyHigher);
        assertNotEquals(kHoaimyDefault, kEmma);
    }

    @Test
    @DisplayName("TtsService: Khi Edge lỗi, tự động fallback êm ái sang Google cache mà không làm bẩn cache giọng Edge")
    void testFallbackDoesNotPoisonEdgeCache(@TempDir Path tempDir) throws Exception {
        when(storageService.getTtsCachePath()).thenReturn(tempDir);
        byte[] googleCachedBytes = new byte[800];
        for (int i = 0; i < googleCachedBytes.length; i++) googleCachedBytes[i] = 0x55;

        // Đặt sẵn file cache của Google trên đĩa
        String googleKey = TtsService.buildCacheKey(VoiceCatalog.resolve("google-translate-vi"), "vi", 1.0f, "Câu thử dự phòng");
        Files.write(tempDir.resolve(googleKey + ".mp3"), googleCachedBytes);

        // Giả lập Edge gặp lỗi mạng
        when(edgeTtsService.synthesize(eq("Câu thử dự phòng"), any(), eq(1.0f)))
                .thenThrow(new RuntimeException("Simulated network drop"));

        TtsService.TtsResult res = ttsService.synthesize("Câu thử dự phòng", "vi", "edge-emma-vi", 1.0f);
        assertTrue(res.isFallbackUsed(), "Phải đánh dấu đã dùng fallback");
        assertEquals("google-translate-vi", res.getActualVoiceId());
        assertArrayEquals(googleCachedBytes, res.getAudioBytes());

        // Kiểm tra file cache của giọng Edge KHÔNG bị tạo bằng dữ liệu Google
        String edgeKey = TtsService.buildCacheKey(VoiceCatalog.resolve("edge-emma-vi"), "vi", 1.0f, "Câu thử dự phòng");
        assertFalse(Files.exists(tempDir.resolve(edgeKey + ".mp3")),
                "Không được lưu audio fallback Google vào cache dưới khóa của giọng Edge");
    }

    @Test
    @DisplayName("TtsService: Khi giọng Edge chính lỗi, ưu tiên chuyển sang giọng Neural dự phòng trước khi fallback Google")
    void testNeuralFailoverBeforeGoogleFallback(@TempDir Path tempDir) throws Exception {
        when(storageService.getTtsCachePath()).thenReturn(tempDir);
        byte[] backupNeuralBytes = new byte[900];
        for (int i = 0; i < backupNeuralBytes.length; i++) backupNeuralBytes[i] = 0x33;

        VoiceCatalog.VoiceProfile hoaimy = VoiceCatalog.resolve("edge-hoaimy");
        VoiceCatalog.VoiceProfile emma = VoiceCatalog.resolve("edge-emma-vi");

        when(edgeTtsService.synthesize(eq("Câu thử dự phòng Neural"), eq(hoaimy), eq(1.0f)))
                .thenThrow(new EdgeTtsService.VoiceDegradedException("Simulated degraded model"));
        when(edgeTtsService.synthesize(eq("Câu thử dự phòng Neural"), eq(emma), eq(1.0f)))
                .thenReturn(backupNeuralBytes);

        TtsService.TtsResult res = ttsService.synthesize("Câu thử dự phòng Neural", "vi", "edge-hoaimy", 1.0f);
        assertTrue(res.isFallbackUsed());
        assertEquals("edge-emma-vi", res.getActualVoiceId());
        assertEquals("edge-neural", res.getEngineName());
        assertArrayEquals(backupNeuralBytes, res.getAudioBytes());

        // Không được làm bẩn cache dưới key của edge-hoaimy, nhưng cache dưới key của edge-emma-vi
        String hoaimyKey = TtsService.buildCacheKey(hoaimy, "vi", 1.0f, "Câu thử dự phòng Neural");
        String emmaKey = TtsService.buildCacheKey(emma, "vi", 1.0f, "Câu thử dự phòng Neural");
        assertFalse(Files.exists(tempDir.resolve(hoaimyKey + ".mp3")));
        assertTrue(Files.exists(tempDir.resolve(emmaKey + ".mp3")));
    }
}
