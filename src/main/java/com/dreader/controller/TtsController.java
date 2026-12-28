package com.dreader.controller;

import com.dreader.dto.TtsVoiceDto;
import com.dreader.service.TtsService;
import com.dreader.service.VoiceCatalog;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

@RestController
@RequestMapping("/api/tts")
@CrossOrigin(origins = "*")
public class TtsController {

    @Autowired
    private TtsService ttsService;

    @GetMapping({"", "/speak"})
    public ResponseEntity<byte[]> speak(
            @RequestParam("text") String text,
            @RequestParam(value = "voice", defaultValue = VoiceCatalog.GOOGLE_VI_ID) String voice,
            @RequestParam(value = "lang", defaultValue = "vi") String lang,
            @RequestParam(value = "pitch", defaultValue = "1.0") float pitch) {

        TtsService.TtsResult result = ttsService.synthesize(text, lang, voice, pitch);
        return buildAudioResponse(result, 1, TimeUnit.HOURS);
    }

    @GetMapping("/preview")
    public ResponseEntity<byte[]> preview(
            @RequestParam(value = "voice", defaultValue = VoiceCatalog.DEFAULT_EDGE_ID) String voice) {

        TtsService.TtsResult result = ttsService.synthesizePreview(voice);
        return buildAudioResponse(result, 24, TimeUnit.HOURS);
    }

    @GetMapping("/voices")
    public ResponseEntity<List<TtsVoiceDto>> listVoices() {
        return ResponseEntity.ok(VoiceCatalog.getAllVoiceDtos());
    }

    @GetMapping("/status")
    public ResponseEntity<Map<String, Object>> getStatus() {
        Map<String, Object> status = new LinkedHashMap<>();
        status.put("edgeNeural", ttsService.isEdgeHealthy() ? "READY" : "DEGRADED");
        status.put("googleTts", "READY");
        status.put("voiceCount", VoiceCatalog.getAllProfiles().size());
        status.put("defaultVoice", VoiceCatalog.DEFAULT_EDGE_ID);
        return ResponseEntity.ok(status);
    }

    @PostMapping("/warmup")
    public ResponseEntity<Map<String, String>> warmup() {
        ttsService.warmupEdge();
        return ResponseEntity.accepted().body(Map.of("status", "warming"));
    }

    private ResponseEntity<byte[]> buildAudioResponse(TtsService.TtsResult result, long cacheDuration, TimeUnit unit) {
        byte[] audioBytes = result.getAudioBytes();
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.valueOf("audio/mpeg"));
        headers.setContentLength(audioBytes.length);
        headers.set("X-TTS-Voice", result.getActualVoiceId());
        headers.set("X-TTS-Engine", result.getEngineName());
        headers.set("X-TTS-Fallback", String.valueOf(result.isFallbackUsed()));
        headers.set("Access-Control-Expose-Headers", "X-TTS-Voice, X-TTS-Engine, X-TTS-Fallback");

        if (result.isFallbackUsed()) {
            // Không cho trình duyệt cache vĩnh viễn audio fallback dưới URL của giọng Neural
            headers.setCacheControl(CacheControl.noStore());
        } else {
            headers.setCacheControl(CacheControl.maxAge(cacheDuration, unit).cachePublic());
        }

        return ResponseEntity.ok()
                .headers(headers)
                .body(audioBytes);
    }
}
