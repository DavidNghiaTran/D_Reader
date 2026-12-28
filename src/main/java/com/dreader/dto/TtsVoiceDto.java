package com.dreader.dto;

public class TtsVoiceDto {
    private String id;
    private String name;
    private String description;
    private String engine;
    private String gender;
    private String styleTag;
    private String group;
    private boolean recommended;

    public TtsVoiceDto() {}

    public TtsVoiceDto(String id, String name, String description, String engine,
                       String gender, String styleTag, String group, boolean recommended) {
        this.id = id;
        this.name = name;
        this.description = description;
        this.engine = engine;
        this.gender = gender;
        this.styleTag = styleTag;
        this.group = group;
        this.recommended = recommended;
    }

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }

    public String getName() { return name; }
    public void setName(String name) { this.name = name; }

    public String getDescription() { return description; }
    public void setDescription(String description) { this.description = description; }

    public String getEngine() { return engine; }
    public void setEngine(String engine) { this.engine = engine; }

    public String getGender() { return gender; }
    public void setGender(String gender) { this.gender = gender; }

    public String getStyleTag() { return styleTag; }
    public void setStyleTag(String styleTag) { this.styleTag = styleTag; }

    public String getGroup() { return group; }
    public void setGroup(String group) { this.group = group; }

    public boolean isRecommended() { return recommended; }
    public void setRecommended(boolean recommended) { this.recommended = recommended; }
}
