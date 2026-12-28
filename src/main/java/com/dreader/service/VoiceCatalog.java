package com.dreader.service;

import com.dreader.dto.TtsVoiceDto;

import java.util.*;

/**
 * Single source of truth for all server-side Vietnamese female TTS voices.
 */
public final class VoiceCatalog {

    public static final String GOOGLE_VI_ID = "google-translate-vi";
    public static final String DEFAULT_EDGE_ID = "edge-emma-vi";

    public static final String PREVIEW_SAMPLE_TEXT =
            "Xin chào bạn, chúc bạn có những phút giây nghe truyện thật thư giãn và êm ái cùng D Reader.";

    public enum EngineType {
        EDGE_NEURAL,
        GOOGLE_TTS
    }

    public static final class VoiceProfile {
        private final String id;
        private final String name;
        private final String description;
        private final EngineType engine;
        private final String styleTag;
        private final String group;
        private final boolean recommended;
        private final String edgeVoiceName;
        private final String edgeLocale;
        private final int basePitchHz;
        private final int baseRatePercent;
        private final String fallbackEdgeVoiceId;

        public VoiceProfile(String id, String name, String description, EngineType engine,
                            String styleTag, String group, boolean recommended,
                            String edgeVoiceName, String edgeLocale,
                            int basePitchHz, int baseRatePercent, String fallbackEdgeVoiceId) {
            this.id = id;
            this.name = name;
            this.description = description;
            this.engine = engine;
            this.styleTag = styleTag;
            this.group = group;
            this.recommended = recommended;
            this.edgeVoiceName = edgeVoiceName;
            this.edgeLocale = edgeLocale;
            this.basePitchHz = basePitchHz;
            this.baseRatePercent = baseRatePercent;
            this.fallbackEdgeVoiceId = fallbackEdgeVoiceId;
        }

        public String getId() { return id; }
        public String getName() { return name; }
        public String getDescription() { return description; }
        public EngineType getEngine() { return engine; }
        public String getStyleTag() { return styleTag; }
        public String getGroup() { return group; }
        public boolean isRecommended() { return recommended; }
        public String getEdgeVoiceName() { return edgeVoiceName; }
        public String getEdgeLocale() { return edgeLocale; }
        public int getBasePitchHz() { return basePitchHz; }
        public int getBaseRatePercent() { return baseRatePercent; }
        public String getFallbackEdgeVoiceId() { return fallbackEdgeVoiceId; }

        public boolean isEdge() {
            return engine == EngineType.EDGE_NEURAL;
        }

        public TtsVoiceDto toDto() {
            return new TtsVoiceDto(
                    id,
                    name,
                    description,
                    engine == EngineType.EDGE_NEURAL ? "edge-neural" : "google",
                    "female",
                    styleTag,
                    group,
                    recommended
            );
        }
    }

    private static final List<VoiceProfile> ORDERED_VOICES = List.of(
            new VoiceProfile(
                    "edge-emma-vi",
                    "Minh Thư — Nữ Bắc Thanh Thoát",
                    "Giọng nữ Neural mềm mại, thanh tao, phát âm tròn vành rõ dấu tiếng Việt, nghe rất êm tai.",
                    EngineType.EDGE_NEURAL,
                    "Thanh thoát",
                    "neural",
                    true,
                    "en-US-EmmaMultilingualNeural",
                    "en-US",
                    0,
                    0,
                    "edge-thalita-vi"
            ),
            new VoiceProfile(
                    "edge-thalita-vi",
                    "Thảo Linh — Nữ Trẻ Trung Sáng Rõ",
                    "Giọng nữ Neural tươi trẻ, trong sáng và rõ chữ, rất hợp nghe tiểu thuyết hiện đại & ngôn tình.",
                    EngineType.EDGE_NEURAL,
                    "Trẻ trung",
                    "neural",
                    false,
                    "pt-BR-ThalitaMultilingualNeural",
                    "pt-BR",
                    0,
                    0,
                    "edge-emma-vi"
            ),
            new VoiceProfile(
                    "edge-ava-vi",
                    "Thanh Hà — Nữ Dịu Dàng Trầm Lắng",
                    "Giọng nữ Neural ấm áp, điềm đạm và mượt mà, tạo cảm giác thư thái khi nghe truyện dài kỳ.",
                    EngineType.EDGE_NEURAL,
                    "Dịu dàng",
                    "neural",
                    false,
                    "en-US-AvaMultilingualNeural",
                    "en-US",
                    0,
                    0,
                    "edge-emma-vi"
            ),
            new VoiceProfile(
                    "edge-hoaimy-warm",
                    "Thanh Hà Trầm Ấm — Kể Chuyện Đêm",
                    "Sắc thái nữ trầm dịu, khoan thai và sâu lắng, lý tưởng để nghe truyện thư giãn buổi tối.",
                    EngineType.EDGE_NEURAL,
                    "Trầm ấm",
                    "neural",
                    false,
                    "en-US-AvaMultilingualNeural",
                    "en-US",
                    -6,
                    -4,
                    "edge-emma-vi"
            ),
            new VoiceProfile(
                    "edge-hoaimy-sweet",
                    "Minh Thư Trong Trẻo — Nhẹ Nhàng",
                    "Sắc thái nữ sáng nhẹ, tươi tắn và linh hoạt, nhịp đọc nhanh nhẹn dễ nghe.",
                    EngineType.EDGE_NEURAL,
                    "Trong trẻo",
                    "neural",
                    false,
                    "en-US-EmmaMultilingualNeural",
                    "en-US",
                    8,
                    3,
                    "edge-thalita-vi"
            ),
            new VoiceProfile(
                    "edge-hoaimy",
                    "Hoài Mỹ — Nữ Việt Bản Địa",
                    "Giọng nữ Việt Nam chuẩn bản địa (tự động chuyển giọng Neural dự phòng nếu máy chủ Microsoft chập chờn).",
                    EngineType.EDGE_NEURAL,
                    "Tự nhiên",
                    "neural",
                    false,
                    "vi-VN-HoaiMyNeural",
                    "vi-VN",
                    0,
                    0,
                    "edge-emma-vi"
            ),
            new VoiceProfile(
                    GOOGLE_VI_ID,
                    "Google Tiếng Việt — Nữ Chuẩn Siêu Nhanh",
                    "Giọng nữ Google kinh điển, phản hồi cực nhanh và độ ổn định cao.",
                    EngineType.GOOGLE_TTS,
                    "Siêu nhanh",
                    "google",
                    false,
                    null,
                    "vi",
                    0,
                    0,
                    null
            )
    );

    private static final Map<String, VoiceProfile> BY_ID;
    private static final Map<String, String> LEGACY_ALIASES;

    static {
        Map<String, VoiceProfile> map = new LinkedHashMap<>();
        for (VoiceProfile v : ORDERED_VOICES) {
            map.put(v.getId(), v);
        }
        BY_ID = Collections.unmodifiableMap(map);

        Map<String, String> aliases = new HashMap<>();
        aliases.put("google-vi-online", GOOGLE_VI_ID);
        aliases.put("google", GOOGLE_VI_ID);
        aliases.put("vi-VN-HoaiMyNeural", "edge-hoaimy");
        aliases.put("en-US-EmmaMultilingualNeural", "edge-emma-vi");
        aliases.put("pt-BR-ThalitaMultilingualNeural", "edge-thalita-vi");
        aliases.put("en-US-AvaMultilingualNeural", "edge-ava-vi");
        LEGACY_ALIASES = Collections.unmodifiableMap(aliases);
    }

    private VoiceCatalog() {}

    public static List<VoiceProfile> getAllProfiles() {
        return ORDERED_VOICES;
    }

    public static List<TtsVoiceDto> getAllVoiceDtos() {
        List<TtsVoiceDto> dtos = new ArrayList<>(ORDERED_VOICES.size());
        for (VoiceProfile p : ORDERED_VOICES) {
            dtos.add(p.toDto());
        }
        return dtos;
    }

    public static VoiceProfile resolve(String voiceId) {
        if (voiceId == null || voiceId.isBlank()) {
            return BY_ID.get(GOOGLE_VI_ID);
        }
        String trimmed = voiceId.trim();
        VoiceProfile direct = BY_ID.get(trimmed);
        if (direct != null) {
            return direct;
        }
        String alias = LEGACY_ALIASES.get(trimmed);
        if (alias != null) {
            return BY_ID.get(alias);
        }
        return BY_ID.get(GOOGLE_VI_ID);
    }

    public static boolean isKnownServerVoice(String voiceId) {
        if (voiceId == null || voiceId.isBlank()) return false;
        String trimmed = voiceId.trim();
        return BY_ID.containsKey(trimmed) || LEGACY_ALIASES.containsKey(trimmed);
    }
}
