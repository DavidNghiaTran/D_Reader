/**
 * D_Reader Modular TTS Engine (Edge Neural TTS, Google TTS & Web Speech API)
 * State Machine: IDLE | LOADING | PLAYING | PAUSED | STOPPED | ERROR
 */
const TTSEngine = {
    // Danh sách giọng nữ mặc định đồng bộ với VoiceCatalog.java (hiển thị tức thì 0ms)
    DEFAULT_SERVER_VOICES: [
        {
            id: 'edge-emma-vi',
            name: 'Minh Thư — Nữ Bắc Thanh Thoát',
            description: 'Giọng nữ Neural mềm mại, thanh tao, phát âm tròn vành rõ dấu tiếng Việt, nghe rất êm tai.',
            engine: 'edge-neural',
            gender: 'female',
            styleTag: 'Thanh thoát',
            group: 'neural',
            recommended: true
        },
        {
            id: 'edge-thalita-vi',
            name: 'Thảo Linh — Nữ Trẻ Trung Sáng Rõ',
            description: 'Giọng nữ Neural tươi trẻ, trong sáng và rõ chữ, rất hợp nghe tiểu thuyết hiện đại & ngôn tình.',
            engine: 'edge-neural',
            gender: 'female',
            styleTag: 'Trẻ trung',
            group: 'neural',
            recommended: false
        },
        {
            id: 'edge-ava-vi',
            name: 'Thanh Hà — Nữ Dịu Dàng Trầm Lắng',
            description: 'Giọng nữ Neural ấm áp, điềm đạm và mượt mà, tạo cảm giác thư thái khi nghe truyện dài kỳ.',
            engine: 'edge-neural',
            gender: 'female',
            styleTag: 'Dịu dàng',
            group: 'neural',
            recommended: false
        },
        {
            id: 'edge-hoaimy-warm',
            name: 'Thanh Hà Trầm Ấm — Kể Chuyện Đêm',
            description: 'Sắc thái nữ trầm dịu, khoan thai và sâu lắng, lý tưởng để nghe truyện thư giãn buổi tối.',
            engine: 'edge-neural',
            gender: 'female',
            styleTag: 'Trầm ấm',
            group: 'neural',
            recommended: false
        },
        {
            id: 'edge-hoaimy-sweet',
            name: 'Minh Thư Trong Trẻo — Nhẹ Nhàng',
            description: 'Sắc thái nữ sáng nhẹ, tươi tắn và linh hoạt, nhịp đọc nhanh nhẹn dễ nghe.',
            engine: 'edge-neural',
            gender: 'female',
            styleTag: 'Trong trẻo',
            group: 'neural',
            recommended: false
        },
        {
            id: 'edge-hoaimy',
            name: 'Hoài Mỹ — Nữ Việt Bản Địa',
            description: 'Giọng nữ Việt Nam chuẩn bản địa (tự động chuyển giọng Neural dự phòng nếu máy chủ Microsoft chập chờn).',
            engine: 'edge-neural',
            gender: 'female',
            styleTag: 'Tự nhiên',
            group: 'neural',
            recommended: false
        },
        {
            id: 'google-translate-vi',
            name: 'Google Tiếng Việt — Nữ Chuẩn Siêu Nhanh',
            description: 'Giọng nữ Google kinh điển, phản hồi cực nhanh và độ ổn định cao.',
            engine: 'google',
            gender: 'female',
            styleTag: 'Siêu nhanh',
            group: 'google',
            recommended: false
        }
    ],

    // State
    status: 'IDLE', // IDLE, LOADING, PLAYING, PAUSED, STOPPED, ERROR
    sentences: [],  // [{ id: 0, clean: "...", raw: "..." }]
    currentIndex: 0,
    isTurningPage: false,
    playToken: 0,
    currentBookId: null,

    // Concurrency & Network Control
    currentFetchController: null,
    inFlightFetches: new Map(), // cacheKey -> { promise, controller, index }
    startTimeout: null,
    _navStartTimer: null,
    voiceSwitchTimer: null,
    pitchChangeTimer: null,
    rate: 1.0,
    isPlaying: false,
    isPaused: false,
    lastFallbackNoticeAt: 0,
    lastWarmupAt: 0,

    // Audio Providers
    audioPlayer: null, // HTML5 Audio for Edge Neural / Google TTS
    previewAudio: null, // Audio riêng cho chức năng Nghe thử giọng
    previewFetchController: null,
    isPreviewPlaying: false,
    audioBlobCache: new Map(), // cacheKey -> { blobUrl, index, voiceUri }
    nextAudioCache: { index: -1, blobUrl: null }, // Compatibility fallback
    synth: window.speechSynthesis,
    voices: [],
    serverVoices: [],
    selectedVoiceUri: 'edge-emma-vi',

    // Highlight tracking
    highlightElement: null,
    currentHighlightSpan: null,
    lastHighlightNode: null,
    errorCount: 0,

    // Sleep Timer
    sleepTimerTimeout: null,
    sleepTimerMinutes: 0,
    sleepAfterChapter: false,

    init() {
        this.audioPlayer = new Audio();
        this.previewAudio = new Audio();
        this.serverVoices = [...this.DEFAULT_SERVER_VOICES];

        this.bindEvents();
        this.populateVoiceSelect();
        this.loadServerVoices();
        this.checkTtsStatus();

        if (this.synth && this.synth.onvoiceschanged !== undefined) {
            this.synth.onvoiceschanged = () => this.populateVoiceSelect();
        }
    },

    // Backward compatibility no-op
    initAudioContext() {
        // No-op for compatibility
    },

    async loadServerVoices() {
        try {
            const res = await fetch('/api/tts/voices');
            if (res.ok) {
                const list = await res.json();
                if (Array.isArray(list) && list.length > 0) {
                    this.serverVoices = list;
                    this.populateVoiceSelect();
                }
            }
        } catch (e) {
            // Giữ danh sách mặc định DEFAULT_SERVER_VOICES nếu server chưa phản hồi
        }
    },

    warmup(force = false) {
        if (!this.isEdgeVoice(this.selectedVoiceUri) && !force) return;
        const now = Date.now();
        if (!force && now - this.lastWarmupAt < 30000) return;
        this.lastWarmupAt = now;
        fetch('/api/tts/warmup', { method: 'POST' }).catch(() => {});
    },

    isLocalVoice(voiceUri = this.selectedVoiceUri) {
        return typeof voiceUri === 'string' && voiceUri.startsWith('local:');
    },

    isEdgeVoice(voiceUri = this.selectedVoiceUri) {
        if (!voiceUri || this.isLocalVoice(voiceUri)) return false;
        const found = this.getServerVoiceMeta(voiceUri);
        return found ? found.engine === 'edge-neural' : voiceUri.startsWith('edge-');
    },

    getServerVoiceMeta(voiceUri = this.selectedVoiceUri) {
        const list = (this.serverVoices && this.serverVoices.length) ? this.serverVoices : this.DEFAULT_SERVER_VOICES;
        return list.find(v => v.id === voiceUri) || null;
    },

    normalizeVoiceUri(uri) {
        if (!uri || typeof uri !== 'string') return 'edge-emma-vi';
        const trimmed = uri.trim();
        if (trimmed === 'google-vi-online' || trimmed === 'google') return 'google-translate-vi';
        if (trimmed === 'vi-VN-HoaiMyNeural') return 'edge-hoaimy';
        if (trimmed === 'en-US-EmmaMultilingualNeural') return 'edge-emma-vi';
        if (trimmed === 'pt-BR-ThalitaMultilingualNeural') return 'edge-thalita-vi';
        if (trimmed === 'en-US-AvaMultilingualNeural') return 'edge-ava-vi';
        if (trimmed.startsWith('local:')) return trimmed;
        if (this.getServerVoiceMeta(trimmed)) return trimmed;
        return 'edge-emma-vi';
    },

    getVoiceDisplayName(voiceUri = this.selectedVoiceUri) {
        if (this.isLocalVoice(voiceUri)) {
            const rawUri = voiceUri.replace('local:', '');
            const local = ('speechSynthesis' in window)
                ? window.speechSynthesis.getVoices().find(v => (v.voiceURI || v.name) === rawUri)
                : null;
            return local ? local.name : 'Giọng trình duyệt';
        }
        const meta = this.getServerVoiceMeta(voiceUri);
        return meta ? meta.name : 'Hoài Mỹ';
    },

    getCurrentRate() {
        const rateInput = document.getElementById('inputTtsRate');
        const val = rateInput ? parseFloat(rateInput.value) : (Reader.settings?.ttsRate || this.rate || 1.0);
        return Number.isFinite(val) ? Math.max(0.5, Math.min(4.0, val)) : 1.0;
    },

    getCurrentPitch() {
        const pitchInput = document.getElementById('inputTtsPitch');
        const val = pitchInput ? parseFloat(pitchInput.value) : (Reader.settings?.ttsPitch || 1.0);
        if (!Number.isFinite(val)) return 1.0;
        const clamped = Math.max(0.8, Math.min(1.2, val));
        return Math.round(clamped * 20) / 20;
    },

    getCurrentVolume() {
        const volumeInput = document.getElementById('inputTtsVolume');
        const val = volumeInput ? parseFloat(volumeInput.value) : (Reader.settings?.ttsVolume != null ? Reader.settings.ttsVolume : 1.0);
        return Number.isFinite(val) ? Math.max(0, Math.min(1, val)) : 1.0;
    },

    bindEvents() {
        const btnPlay = document.getElementById('btnTtsPlay');
        const btnStop = document.getElementById('btnTtsStop');
        const voiceSelect = document.getElementById('selectVoice');
        const btnPreview = document.getElementById('btnPreviewVoice');
        const rateInput = document.getElementById('inputTtsRate');
        const pitchInput = document.getElementById('inputTtsPitch');

        if (btnPlay) {
            btnPlay.addEventListener('click', () => {
                this.togglePlayPause();
            });
        }
        if (btnStop) btnStop.addEventListener('click', () => this.stop());

        // Prev / Next sentence
        document.getElementById('btnTtsPrevSentence')?.addEventListener('click', () => this.prevParagraph());
        document.getElementById('btnTtsNextSentence')?.addEventListener('click', () => this.nextParagraph());

        // Sleep Timer
        const sleepBtn = document.getElementById('btnSleepTimer');
        const sleepDropdown = document.getElementById('sleepTimerDropdown');
        if (sleepBtn && sleepDropdown) {
            sleepBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                sleepDropdown.classList.toggle('open');
            });
            document.addEventListener('click', () => sleepDropdown.classList.remove('open'));
            document.querySelectorAll('.sleep-timer-option').forEach(opt => {
                opt.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const minutes = opt.dataset.minutes;
                    this.setSleepTimer(minutes);
                    sleepDropdown.classList.remove('open');
                });
            });
        }

        // Settings Cog Button & Popover
        const btnTogglePopover = document.getElementById('btnTtsSettingsToggle');
        const popover = document.getElementById('ttsSettingsPopover');
        const btnClosePopover = document.getElementById('btnCloseTtsPopover');
        const btnQuickSpeed = document.getElementById('btnQuickSpeed');

        if (btnTogglePopover && popover) {
            btnTogglePopover.addEventListener('click', (e) => {
                e.stopPropagation();
                const willOpen = !popover.classList.contains('active');
                popover.classList.toggle('active', willOpen);
                if (willOpen) {
                    this.checkTtsStatus();
                    this.warmup(true);
                } else {
                    this.stopPreview();
                }
            });
        }

        if (btnClosePopover && popover) {
            btnClosePopover.addEventListener('click', (e) => {
                e.stopPropagation();
                popover.classList.remove('active');
                this.stopPreview();
            });
        }

        if (btnQuickSpeed) {
            btnQuickSpeed.addEventListener('click', (e) => {
                e.stopPropagation();
                const speeds = [1.0, 1.5, 2.0, 3.0];
                const current = Reader.settings.ttsRate || 1.0;
                let nextIdx = speeds.findIndex(s => Math.abs(s - current) < 0.1) + 1;
                if (nextIdx >= speeds.length || nextIdx === 0) nextIdx = 0;
                const nextSpeed = speeds[nextIdx];
                if (rateInput) {
                    rateInput.value = nextSpeed;
                    rateInput.dispatchEvent(new Event('input'));
                }
            });
        }

        // Close popover on outside click
        document.addEventListener('click', (e) => {
            if (popover && popover.classList.contains('active')) {
                if (!popover.contains(e.target) && !btnTogglePopover?.contains(e.target) && !btnQuickSpeed?.contains(e.target)) {
                    popover.classList.remove('active');
                    this.stopPreview();
                }
            }
        });

        if (voiceSelect) {
            voiceSelect.addEventListener('change', (e) => {
                this.changeVoice(e.target.value);
            });
        }

        if (btnPreview) {
            btnPreview.addEventListener('click', (e) => {
                e.stopPropagation();
                this.togglePreviewVoice();
            });
        }

        if (rateInput) {
            rateInput.addEventListener('input', (e) => {
                const rate = parseFloat(e.target.value);
                this.rate = rate;
                const display = document.getElementById('ttsRateDisplay');
                if (display) display.textContent = `${rate.toFixed(1)}x`;
                const qSpeed = document.getElementById('btnQuickSpeed');
                if (qSpeed) qSpeed.textContent = `${rate.toFixed(1)}x`;
                Reader.settings.ttsRate = rate;
                Reader.saveSettings();
                if (this.audioPlayer) {
                    this.audioPlayer.playbackRate = rate;
                }
                this.updateSpeedButtons(rate);
            });
        }

        document.querySelectorAll('.speed-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const speed = parseFloat(btn.dataset.speed);
                if (rateInput) {
                    rateInput.value = speed;
                    rateInput.dispatchEvent(new Event('input'));
                }
            });
        });

        if (pitchInput) {
            pitchInput.addEventListener('input', (e) => {
                const pitch = parseFloat(e.target.value);
                const display = document.getElementById('ttsPitchDisplay');
                if (display) display.textContent = `${pitch.toFixed(2).replace(/0$/, '')}`;
                Reader.settings.ttsPitch = pitch;
                Reader.saveSettings();

                // Nếu đang dùng giọng Edge Neural, dọn nhẹ cache prefetch pitch cũ để câu sau áp dụng cao độ mới mượt mà
                if (this.isEdgeVoice(this.selectedVoiceUri)) {
                    if (this.pitchChangeTimer) clearTimeout(this.pitchChangeTimer);
                    this.pitchChangeTimer = setTimeout(() => {
                        this.pitchChangeTimer = null;
                        this.abortPrefetchFetchesOnly();
                        this.clearAudioBlobCache();
                        if (this.status === 'PLAYING') {
                            this.prefetchWindow(this.currentIndex, this.playToken);
                        }
                    }, 220);
                }
            });
        }

        const volumeInput = document.getElementById('inputTtsVolume');
        if (volumeInput) {
            volumeInput.addEventListener('input', (e) => {
                const volume = parseFloat(e.target.value);
                const display = document.getElementById('ttsVolumeDisplay');
                if (display) display.textContent = `${Math.round(volume * 100)}%`;
                Reader.settings.ttsVolume = volume;
                Reader.saveSettings();
                if (this.audioPlayer) {
                    this.audioPlayer.volume = volume;
                }
                if (this.previewAudio) {
                    this.previewAudio.volume = volume;
                }
            });
        }
    },

    /**
     * Thay đổi giọng đọc tức thì, không lag, không chồng tiếng, không lỗi race-condition.
     */
    changeVoice(newVoiceUri) {
        const normalized = this.normalizeVoiceUri(newVoiceUri);
        const voiceChanged = normalized !== this.selectedVoiceUri;

        this.selectedVoiceUri = normalized;
        const voiceName = this.getVoiceDisplayName(normalized);

        if (window.Reader && Reader.settings) {
            Reader.settings.voiceUri = normalized;
            Reader.settings.voiceName = voiceName;
            Reader.settings.voiceLang = 'vi-VN';
            Reader.saveSettings();
        }

        const select = document.getElementById('selectVoice');
        if (select && select.value !== normalized) {
            select.value = normalized;
        }

        this.updateVoiceDescription();
        this.checkTtsStatus();
        this.stopPreview();

        if (this.isEdgeVoice(normalized)) {
            this.warmup();
        }

        if (!voiceChanged) return;

        // Hủy timer chuyển giọng cũ nếu người dùng lướt chọn nhanh nhiều giọng liên tiếp
        if (this.voiceSwitchTimer) {
            clearTimeout(this.voiceSwitchTimer);
            this.voiceSwitchTimer = null;
        }

        const wasActive = (this.status === 'PLAYING' || this.status === 'LOADING') && !this.isTurningPage;
        const wasPaused = (this.status === 'PAUSED');

        // Hủy sạch toàn bộ fetch & cache blob của giọng cũ (0ms, tránh rò rỉ bộ nhớ & phát nhầm giọng cũ)
        this.abortAllFetches();
        this.clearAudioBlobCache();

        if (wasActive) {
            this.playToken = (this.playToken || 0) + 1;
            const switchToken = this.playToken;

            this.stopAudioElementSilently();
            if (this.synth) {
                try { this.synth.cancel(); } catch (e) {}
            }

            // Giữ nguyên sentences, currentIndex và highlight câu đang đọc để không giật màn hình
            this.errorCount = 0;
            this.setStatus('LOADING');
            const shortLabel = voiceName.split('—')[0].trim();
            this.updateStatusText(`Đang chuyển sang giọng ${shortLabel}...`);

            // Debounce ngắn 120ms giúp lướt chọn nhiều giọng liên tục cực mượt, chỉ tải giọng cuối cùng
            this.voiceSwitchTimer = setTimeout(() => {
                this.voiceSwitchTimer = null;
                if (this.playToken !== switchToken) return;
                if (!this.sentences || this.sentences.length === 0) {
                    this.start();
                    return;
                }
                this.setStatus('PLAYING');
                this.speakSentenceQueue();
            }, 120);
        } else if (wasPaused) {
            // Đang tạm dừng: làm sạch nguồn audio cũ để khi bấm Tiếp tục sẽ phát bằng giọng MỚI
            this.playToken = (this.playToken || 0) + 1;
            this.stopAudioElementSilently();
            if (this.synth) {
                try { this.synth.cancel(); } catch (e) {}
            }
            const shortLabel = voiceName.split('—')[0].trim();
            this.updateStatusText(`Đã chọn giọng ${shortLabel} (Tạm dừng)`);
        }
    },

    /** Nghe thử nhanh 1 câu mẫu của giọng đang chọn mà không ảnh hưởng vị trí đọc */
    async togglePreviewVoice() {
        if (this.isPreviewPlaying) {
            this.stopPreview();
            return;
        }

        const btn = document.getElementById('btnPreviewVoice');
        const voiceUri = this.selectedVoiceUri;

        // Tạm dừng truyện nếu đang đọc để 2 giọng không phát chồng lên nhau
        if (this.status === 'PLAYING') {
            this.pause();
        }

        this.stopPreview();
        this.isPreviewPlaying = true;
        this.updatePreviewButtonState('loading');

        if (this.isLocalVoice(voiceUri)) {
            if (!this.synth) {
                this.stopPreview();
                return;
            }
            try { this.synth.cancel(); } catch (e) {}
            const utt = new SpeechSynthesisUtterance(
                'Xin chào bạn, chúc bạn có những phút giây nghe truyện thật thư giãn cùng D Reader.'
            );
            utt.lang = 'vi-VN';
            utt.rate = Math.min(2.0, this.getCurrentRate());
            utt.pitch = this.getCurrentPitch();
            utt.volume = this.getCurrentVolume();
            const targetUri = voiceUri.replace('local:', '');
            const localVoice = window.speechSynthesis.getVoices().find(v => (v.voiceURI || v.name) === targetUri);
            if (localVoice) utt.voice = localVoice;

            utt.onstart = () => this.updatePreviewButtonState('playing');
            utt.onend = () => this.stopPreview();
            utt.onerror = () => this.stopPreview();
            this.synth.speak(utt);
            return;
        }

        const controller = new AbortController();
        this.previewFetchController = controller;

        try {
            const url = `/api/tts/preview?voice=${encodeURIComponent(voiceUri)}`;
            const res = await fetch(url, { signal: controller.signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const blob = await res.blob();
            if (this.previewFetchController !== controller || !this.isPreviewPlaying) return;

            const blobUrl = URL.createObjectURL(blob);
            this._previewBlobUrl = blobUrl;

            if (!this.previewAudio) this.previewAudio = new Audio();
            this.previewAudio.onended = () => this.stopPreview();
            this.previewAudio.onerror = () => this.stopPreview();
            this.previewAudio.onplaying = () => {
                if (this.isPreviewPlaying) this.updatePreviewButtonState('playing');
            };
            this.previewAudio.src = blobUrl;
            this.previewAudio.volume = this.getCurrentVolume();
            this.previewAudio.playbackRate = 1.0;

            await this.previewAudio.play();
        } catch (err) {
            if (err && err.name !== 'AbortError') {
                console.warn('Preview voice error:', err);
                App?.showToast?.('Chưa thể nghe thử giọng này lúc này, thử lại sau giây lát.', 'info');
            }
            this.stopPreview();
        } finally {
            if (this.previewFetchController === controller) {
                this.previewFetchController = null;
            }
            if (btn && !this.isPreviewPlaying) {
                this.updatePreviewButtonState('idle');
            }
        }
    },

    stopPreview() {
        this.isPreviewPlaying = false;
        if (this.previewFetchController) {
            try { this.previewFetchController.abort(); } catch (e) {}
            this.previewFetchController = null;
        }
        if (this.previewAudio) {
            this.previewAudio.onended = null;
            this.previewAudio.onerror = null;
            this.previewAudio.onplaying = null;
            try { this.previewAudio.pause(); } catch (e) {}
            try { this.previewAudio.removeAttribute('src'); } catch (e) {}
        }
        if (this._previewBlobUrl) {
            try { URL.revokeObjectURL(this._previewBlobUrl); } catch (e) {}
            this._previewBlobUrl = null;
        }
        if (this.isLocalVoice(this.selectedVoiceUri) && this.status !== 'PLAYING' && this.synth) {
            try { this.synth.cancel(); } catch (e) {}
        }
        this.updatePreviewButtonState('idle');
    },

    updatePreviewButtonState(state) {
        const btn = document.getElementById('btnPreviewVoice');
        if (!btn) return;
        btn.classList.remove('playing', 'loading');
        if (state === 'loading') {
            btn.classList.add('loading');
            btn.innerHTML = '<i class="ri-loader-4-line ri-spin"></i>';
            btn.title = 'Đang tải giọng nghe thử...';
        } else if (state === 'playing') {
            btn.classList.add('playing');
            btn.innerHTML = '<i class="ri-stop-circle-line"></i>';
            btn.title = 'Dừng nghe thử';
        } else {
            btn.innerHTML = '<i class="ri-volume-up-line"></i>';
            btn.title = 'Nghe thử giọng đang chọn';
        }
    },

    syncControlsFromSettings() {
        const rateInput = document.getElementById('inputTtsRate');
        if (rateInput && Reader.settings.ttsRate != null) {
            this.rate = Reader.settings.ttsRate;
            rateInput.value = Reader.settings.ttsRate;
            const d = document.getElementById('ttsRateDisplay');
            if (d) d.textContent = `${Reader.settings.ttsRate.toFixed(1)}x`;
            const q = document.getElementById('btnQuickSpeed');
            if (q) q.textContent = `${Reader.settings.ttsRate.toFixed(1)}x`;
            this.updateSpeedButtons(Reader.settings.ttsRate);
        }

        const pitchInput = document.getElementById('inputTtsPitch');
        if (pitchInput && Reader.settings.ttsPitch != null) {
            pitchInput.value = Reader.settings.ttsPitch;
            const d = document.getElementById('ttsPitchDisplay');
            if (d) d.textContent = `${Reader.settings.ttsPitch.toFixed(2).replace(/0$/, '')}`;
        }

        const volumeInput = document.getElementById('inputTtsVolume');
        const volume = Reader.settings.ttsVolume != null ? Reader.settings.ttsVolume : 1.0;
        if (volumeInput) {
            volumeInput.value = volume;
            const d = document.getElementById('ttsVolumeDisplay');
            if (d) d.textContent = `${Math.round(volume * 100)}%`;
        }
        if (this.audioPlayer) {
            this.audioPlayer.volume = volume;
        }
        if (this.previewAudio) {
            this.previewAudio.volume = volume;
        }

        // Đồng bộ giọng đọc đã lưu từ DB
        if (Reader.settings.voiceUri) {
            const normalized = this.normalizeVoiceUri(Reader.settings.voiceUri);
            this.selectedVoiceUri = normalized;
            const select = document.getElementById('selectVoice');
            if (select) {
                select.value = normalized;
                if (!select.value) {
                    this.populateVoiceSelect();
                }
            }
            this.updateVoiceDescription();
            this.checkTtsStatus();
            if (this.isEdgeVoice(normalized)) {
                this.warmup();
            }
        }
    },

    updateSpeedButtons(currentRate) {
        document.querySelectorAll('.speed-btn').forEach(btn => {
            const speed = parseFloat(btn.dataset.speed);
            if (Math.abs(speed - currentRate) < 0.05) {
                btn.classList.add('active');
            } else {
                btn.classList.remove('active');
            }
        });
    },

    populateVoiceSelect() {
        const select = document.getElementById('selectVoice') || document.getElementById('selectTtsVoice');
        if (!select) return;

        const list = (this.serverVoices && this.serverVoices.length) ? this.serverVoices : this.DEFAULT_SERVER_VOICES;
        const neuralVoices = list.filter(v => v.engine === 'edge-neural');
        const googleVoices = list.filter(v => v.engine === 'google');

        select.innerHTML = '';

        // Nhóm 1: Giọng Nữ Neural Mượt Mà (Microsoft Edge Neural)
        if (neuralVoices.length > 0) {
            const grpNeural = document.createElement('optgroup');
            grpNeural.label = '✨ Giọng Nữ Neural Mượt Mà (Khuyên dùng)';
            neuralVoices.forEach(v => {
                const opt = document.createElement('option');
                opt.value = v.id;
                opt.textContent = v.recommended ? `★ ${v.name}` : v.name;
                grpNeural.appendChild(opt);
            });
            select.appendChild(grpNeural);
        }

        // Nhóm 2: Giọng Nữ Google (Siêu nhanh, ổn định)
        if (googleVoices.length > 0) {
            const grpGoogle = document.createElement('optgroup');
            grpGoogle.label = '🌐 Giọng Nữ Google (Siêu nhanh)';
            googleVoices.forEach(v => {
                const opt = document.createElement('option');
                opt.value = v.id;
                opt.textContent = v.name;
                grpGoogle.appendChild(opt);
            });
            select.appendChild(grpGoogle);
        }

        // Nhóm 3: Giọng trình duyệt (Dự phòng khi mất mạng)
        if ('speechSynthesis' in window) {
            const localVoices = window.speechSynthesis.getVoices().filter(
                v => v.lang && v.lang.toLowerCase().includes('vi')
            );
            if (localVoices.length > 0) {
                const grpLocal = document.createElement('optgroup');
                grpLocal.label = '💻 Giọng Trình Duyệt (Ngoại tuyến)';
                localVoices.forEach(v => {
                    const opt = document.createElement('option');
                    opt.value = `local:${v.voiceURI}`;
                    opt.textContent = `${v.name} (Offline)`;
                    grpLocal.appendChild(opt);
                });
                select.appendChild(grpLocal);
            }
        }

        // Ưu tiên giọng đã lưu trong Reader.settings nếu có
        const preferred = (window.Reader && Reader.settings && Reader.settings.voiceUri)
            ? Reader.settings.voiceUri
            : this.selectedVoiceUri;

        this.selectedVoiceUri = this.normalizeVoiceUri(preferred);
        select.value = this.selectedVoiceUri;
        if (!select.value) {
            this.selectedVoiceUri = 'edge-emma-vi';
            select.value = this.selectedVoiceUri;
        }

        this.updateVoiceDescription();
        this.checkTtsStatus();
    },

    updateVoiceDescription() {
        const descEl = document.getElementById('ttsVoiceDesc');
        if (!descEl) return;

        if (this.isLocalVoice(this.selectedVoiceUri)) {
            descEl.textContent = 'Giọng đọc tích hợp sẵn trên trình duyệt, hoạt động ngay cả khi không có mạng.';
            return;
        }
        const meta = this.getServerVoiceMeta(this.selectedVoiceUri);
        descEl.textContent = meta ? meta.description : '';
    },

    loadVoices() {
        this.populateVoiceSelect();
    },

    buildBlobCacheKey(sentenceIndex, voiceUri, pitch) {
        const pitchPart = this.isEdgeVoice(voiceUri) ? pitch.toFixed(2) : '1.00';
        return `${voiceUri}|${pitchPart}|${sentenceIndex}`;
    },

    buildSpeakUrl(cleanText, voiceUri, pitch) {
        let url = `/api/tts/speak?text=${encodeURIComponent(cleanText)}&voice=${encodeURIComponent(voiceUri)}&lang=vi`;
        if (this.isEdgeVoice(voiceUri) && Math.abs(pitch - 1.0) >= 0.01) {
            url += `&pitch=${pitch.toFixed(2)}`;
        }
        return url;
    },

    /**
     * Tải audio 1 câu dưới dạng Blob URL với AbortController + gộp Promise trùng đang chạy.
     * Nếu câu đó đang được prefetch dở, hàm sẽ chờ luôn Promise đó thay vì gửi request mới.
     */
    fetchSentenceAudio(sentenceIndex, voiceUri, pitch, token, isPrefetch = false) {
        if (!this.sentences || sentenceIndex < 0 || sentenceIndex >= this.sentences.length) {
            return Promise.resolve(null);
        }

        const cacheKey = this.buildBlobCacheKey(sentenceIndex, voiceUri, pitch);

        // 1. Có sẵn trong RAM blob cache -> 0ms tức thì
        const cached = this.audioBlobCache.get(cacheKey);
        if (cached && cached.blobUrl) {
            return Promise.resolve({
                blobUrl: cached.blobUrl,
                fallbackUsed: false,
                actualEngine: this.isEdgeVoice(voiceUri) ? 'edge-neural' : 'google',
                actualVoice: voiceUri
            });
        }

        // 2. Đang có request tải dở cho đúng câu + đúng giọng + đúng phiên đọc -> dùng chung Promise!
        const existing = this.inFlightFetches.get(cacheKey);
        if (existing) {
            if (existing.token === token) {
                if (!isPrefetch) existing.isPrefetch = false;
                return existing.promise;
            }
            try { existing.controller.abort(); } catch (e) {}
            this.inFlightFetches.delete(cacheKey);
        }

        const sentObj = this.sentences[sentenceIndex];
        const rawText = sentObj?.clean || sentObj?.text || sentObj?.raw || sentObj;
        const cleanText = this.sanitizeText(typeof rawText === 'string' ? rawText : '');
        if (!cleanText || !/[\p{L}\p{N}]/u.test(cleanText)) {
            return Promise.resolve(null);
        }

        const controller = new AbortController();
        let timedOut = false;
        const timeoutId = setTimeout(() => {
            timedOut = true;
            try { controller.abort(); } catch (e) {}
        }, 15000);
        const url = this.buildSpeakUrl(cleanText, voiceUri, pitch);

        const promise = fetch(url, { signal: controller.signal })
            .then(async (res) => {
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}`);
                }
                const fallbackUsed = res.headers.get('X-TTS-Fallback') === 'true';
                const actualEngine = res.headers.get('X-TTS-Engine') || '';
                const actualVoice = res.headers.get('X-TTS-Voice') || voiceUri;
                const blob = await res.blob();
                if (!blob || blob.size < 200) {
                    throw new Error('Empty audio blob');
                }
                const blobUrl = URL.createObjectURL(blob);

                // Nếu phiên đọc hoặc giọng đọc đã thay đổi trong lúc tải -> thu hồi ngay tránh rò rỉ RAM
                if (token !== this.playToken || voiceUri !== this.selectedVoiceUri) {
                    try { URL.revokeObjectURL(blobUrl); } catch (e) {}
                    return null;
                }

                // Chỉ cache vào RAM nếu không phải audio fallback tạm thời
                if (!fallbackUsed) {
                    const prev = this.audioBlobCache.get(cacheKey);
                    if (prev && prev.blobUrl && prev.blobUrl !== blobUrl) {
                        try { URL.revokeObjectURL(prev.blobUrl); } catch (e) {}
                    }
                    this.audioBlobCache.set(cacheKey, { blobUrl, index: sentenceIndex, voiceUri });
                }

                return { blobUrl, fallbackUsed, actualEngine, actualVoice };
            })
            .catch((err) => {
                if (timedOut) {
                    throw new Error('Request timeout after 15s');
                }
                throw err;
            })
            .finally(() => {
                clearTimeout(timeoutId);
                const entry = this.inFlightFetches.get(cacheKey);
                if (entry && entry.controller === controller) {
                    this.inFlightFetches.delete(cacheKey);
                }
            });

        this.inFlightFetches.set(cacheKey, { promise, controller, index: sentenceIndex, isPrefetch, token });
        return promise;
    },

    // Cửa sổ tải trước thông minh: tải song song 2 câu (tốc độ thường) hoặc 3 câu (tốc độ >= 2.0x)
    prefetchWindow(currentIndex, token) {
        if (this.isLocalVoice(this.selectedVoiceUri)) return;
        if (!this.sentences || !this.sentences.length) return;
        if (token !== this.playToken) return;

        const voiceUri = this.selectedVoiceUri;
        const pitch = this.getCurrentPitch();
        const rate = this.getCurrentRate();
        const lookAhead = rate >= 2.0 ? 3 : 2;

        for (let offset = 1; offset <= lookAhead; offset++) {
            const targetIdx = currentIndex + offset;
            if (targetIdx >= this.sentences.length) break;
            const key = this.buildBlobCacheKey(targetIdx, voiceUri, pitch);
            if (this.audioBlobCache.has(key) || this.inFlightFetches.has(key)) continue;

            this.fetchSentenceAudio(targetIdx, voiceUri, pitch, token, true).catch(() => {});
        }
    },

    // Alias tương thích ngược
    prefetchNextSentence(currentIndex, token) {
        this.prefetchWindow(currentIndex, token);
    },

    prefetchNextSentences(currentIndex, token) {
        this.prefetchWindow(currentIndex, token);
    },

    abortAllFetches() {
        if (this.currentFetchController) {
            try { this.currentFetchController.abort(); } catch (e) {}
            this.currentFetchController = null;
        }
        if (this.inFlightFetches) {
            for (const entry of this.inFlightFetches.values()) {
                try { entry.controller.abort(); } catch (e) {}
            }
            this.inFlightFetches.clear();
        }
        this._prefetchingIndex = null;
    },

    abortPrefetchFetchesOnly() {
        if (!this.inFlightFetches) return;
        for (const [key, entry] of this.inFlightFetches.entries()) {
            if (entry.isPrefetch) {
                try { entry.controller.abort(); } catch (e) {}
                this.inFlightFetches.delete(key);
            }
        }
    },

    stopAudioElementSilently() {
        if (!this.audioPlayer) return;
        this.audioPlayer.onended = null;
        this.audioPlayer.onplaying = null;
        this.audioPlayer.onerror = null;
        this.audioPlayer.onloadedmetadata = null;
        try { this.audioPlayer.pause(); } catch (e) {}
        try { this.audioPlayer.currentTime = 0; } catch (e) {}
        try { this.audioPlayer.removeAttribute('src'); } catch (e) {}
    },

    clearAudioBlobCache() {
        if (this.audioBlobCache) {
            for (const entry of this.audioBlobCache.values()) {
                const url = typeof entry === 'string' ? entry : entry?.blobUrl;
                if (url) {
                    try { URL.revokeObjectURL(url); } catch (e) {}
                }
            }
            this.audioBlobCache.clear();
        }
        if (this.nextAudioCache && this.nextAudioCache.blobUrl) {
            try { URL.revokeObjectURL(this.nextAudioCache.blobUrl); } catch (e) {}
            this.nextAudioCache = { index: -1, blobUrl: null };
        }
    },

    cleanOldAudioBlobs(currentIndex) {
        if (!this.audioBlobCache) return;
        for (const [key, entry] of this.audioBlobCache.entries()) {
            const idx = typeof entry === 'object' ? entry.index : key;
            const url = typeof entry === 'string' ? entry : entry?.blobUrl;
            const wrongVoice = typeof entry === 'object' && entry.voiceUri && entry.voiceUri !== this.selectedVoiceUri;
            if (wrongVoice || idx < currentIndex - 1 || idx > currentIndex + 5) {
                if (url) {
                    try { URL.revokeObjectURL(url); } catch (e) {}
                }
                this.audioBlobCache.delete(key);
            }
        }
    },

    togglePlayPause() {
        this.stopPreview();
        if (this.status === 'PLAYING' || (this.status === 'LOADING' && !this.isTurningPage)) {
            this.pause();
        } else if (this.status === 'PAUSED') {
            this.resume();
        } else {
            this.start();
        }
    },

    abortOutOfWindowFetches(currentIndex) {
        if (!this.inFlightFetches) return;
        for (const [key, entry] of this.inFlightFetches.entries()) {
            if (entry.index < currentIndex || entry.index > currentIndex + 3) {
                try { entry.controller.abort(); } catch (e) {}
                this.inFlightFetches.delete(key);
            }
        }
    },

    /** Jump to previous sentence */
    prevParagraph() {
        if (this.sentences.length === 0) return;
        this.currentIndex = Math.max(0, this.currentIndex - 1);
        this.abortOutOfWindowFetches(this.currentIndex);
        this.cleanOldAudioBlobs(this.currentIndex);
        if (this.status === 'PLAYING' || this.status === 'LOADING') {
            this.stopAudioElementSilently();
            if (this.synth) {
                try { this.synth.cancel(); } catch (e) {}
            }
            this.playToken++;
            this.setStatus('PLAYING');
            this.speakSentenceQueue();
        }
    },

    /** Jump to next sentence */
    nextParagraph() {
        if (this.sentences.length === 0) return;
        this.currentIndex = Math.min(this.sentences.length - 1, this.currentIndex + 1);
        this.abortOutOfWindowFetches(this.currentIndex);
        this.cleanOldAudioBlobs(this.currentIndex);
        if (this.status === 'PLAYING' || this.status === 'LOADING') {
            this.stopAudioElementSilently();
            if (this.synth) {
                try { this.synth.cancel(); } catch (e) {}
            }
            this.playToken++;
            this.setStatus('PLAYING');
            this.speakSentenceQueue();
        }
    },

    /** Sleep Timer — fade out & stop after given minutes */
    setSleepTimer(minutesOrMode) {
        // Clear existing timer
        if (this.sleepTimerTimeout) {
            clearTimeout(this.sleepTimerTimeout);
            this.sleepTimerTimeout = null;
        }
        this.sleepAfterChapter = false;

        const label = document.getElementById('sleepTimerLabel');
        const btn = document.getElementById('btnSleepTimer');

        if (minutesOrMode === '0' || minutesOrMode === 0) {
            if (label) label.textContent = 'Hẹn giờ';
            btn?.classList.remove('active');
            return;
        }

        if (minutesOrMode === 'chapter') {
            this.sleepAfterChapter = true;
            if (label) label.textContent = 'Hết chương';
            btn?.classList.add('active');
            App.showToast('Sẽ tắt TTS sau khi đọc hết chương hiện tại', 'info');
            return;
        }

        const minutes = parseInt(minutesOrMode);
        const ms = minutes * 60 * 1000;
        if (label) label.textContent = `${minutes}p`;
        btn?.classList.add('active');
        App.showToast(`Hẹn giờ tắt sau ${minutes} phút`, 'info');

        this.sleepTimerTimeout = setTimeout(() => {
            this.fadeOutAndStop();
            if (label) label.textContent = 'Hẹn giờ';
            btn?.classList.remove('active');
        }, ms);
    },

    /** Fade volume to 0 over 30 seconds then stop */
    fadeOutAndStop() {
        const steps = 30;
        const interval = 1000;
        let step = 0;
        const originalVolume = this.audioPlayer?.volume ?? 1;

        App.showToast('Hẹn giờ: đang giảm âm lượng...', 'info');

        const fadeInterval = setInterval(() => {
            step++;
            const vol = originalVolume * (1 - step / steps);
            if (this.audioPlayer) this.audioPlayer.volume = Math.max(0, vol);

            if (step >= steps) {
                clearInterval(fadeInterval);
                this.flushSaveProgress?.();
                Reader.flushSaveProgress();
                this.stop();
                // Restore volume
                if (this.audioPlayer) this.audioPlayer.volume = originalVolume;
            }
        }, interval);
    },

    getCurrentChapterKey() {
        try {
            if (window.Reader) {
                const bookKey = Reader.bookId || Reader.book?.id || 'nobook';
                const title = Reader.currentChapterTitle 
                    || document.getElementById('dreader-current-chapter-badge')?.textContent?.trim() 
                    || '';
                const tocActive = document.querySelector('.toc-item.active, #tocList .active');
                const tocHref = tocActive?.dataset?.href || '';
                const spineHref = Reader.currentHref || Reader.rendition?.currentLocation()?.start?.href || '';
                return `book:${bookKey}::${spineHref}::${tocHref}::${title}`;
            }
        } catch (e) {}
        return 'default';
    },

    invalidateSentenceCache() {
        this._cachedChapterKey = null;
        this._cachedSentences = null;
    },

    cancelPendingNavStart() {
        if (this._navStartTimer) {
            clearTimeout(this._navStartTimer);
            this._navStartTimer = null;
        }
    },

    scheduleNavStart(delayMs = 300) {
        this.cancelPendingNavStart();
        const timer = window.unthrottledTimeout || window.setTimeout;
        this._navStartTimer = timer(() => {
            this._navStartTimer = null;
            this.invalidateSentenceCache();
            this.start();
        }, delayMs);
    },

    findSentenceIndexByFragment(sentences, startFragment = null, fallbackParagraph = null) {
        if (!Array.isArray(sentences) || sentences.length === 0) return -1;

        const tryCandidates = (rawText, lengths) => {
            if (!rawText) return -1;
            const cleaned = this.sanitizeText(rawText).replace(/\s+/g, ' ').trim();
            if (!cleaned) return -1;
            const lowerCleaned = cleaned.toLowerCase();
            const candidates = [];

            const addCand = (c) => {
                const trimmed = (c || '').trim().toLowerCase();
                if (trimmed.length >= 6 && !candidates.includes(trimmed)) {
                    candidates.push(trimmed);
                }
            };

            lengths.forEach(len => addCand(lowerCleaned.substring(0, len)));

            const clauses = lowerCleaned.split(/[.!?\n…;]+/).map(s => s.trim()).filter(Boolean);
            if (clauses.length > 0) addCand(clauses[0].substring(0, 22));
            if (clauses.length > 1) addCand(clauses[1].substring(0, 22));

            for (const cand of candidates) {
                const idx = sentences.findIndex(s => (s.clean || '').toLowerCase().includes(cand));
                if (idx !== -1) return idx;
            }
            return -1;
        };

        const fragIdx = tryCandidates(startFragment, [22, 12]);
        if (fragIdx !== -1) return fragIdx;

        if (fallbackParagraph) {
            const paraIdx = tryCandidates(fallbackParagraph, [24, 14]);
            if (paraIdx !== -1) return paraIdx;
        }

        return -1;
    },

    start(startFragment = null, fallbackParagraph = null) {
        this.cancelPendingNavStart();
        this.stopPreview();
        const curBookId = window.Reader?.bookId || window.Reader?.book?.id || null;
        if (this.currentBookId && curBookId && this.currentBookId !== curBookId) {
            this.hardReset();
        }
        this.currentBookId = curBookId;

        if (this.voiceSwitchTimer) {
            clearTimeout(this.voiceSwitchTimer);
            this.voiceSwitchTimer = null;
        }
        this.abortAllFetches();
        this.stopAudioElementSilently();
        if (this.synth) {
            try { this.synth.cancel(); } catch (e) {}
        }

        this.playToken = (this.playToken || 0) + 1;
        const startToken = this.playToken;
        this.setStatus('LOADING');

        if (this.startTimeout) {
            clearTimeout(this.startTimeout);
            this.startTimeout = null;
        }

        const buildSentencesFromLiveDom = (chapterKey) => {
            const pageText = this.extractCurrentPageText();
            if (!pageText || pageText.trim() === '') {
                return { ok: false, reason: 'Không tìm thấy văn bản trên trang' };
            }
            const rawSentences = this.chunkTextIntoSentences(pageText);
            if (rawSentences.length === 0) {
                return { ok: false, reason: 'Không có câu hợp lệ để đọc' };
            }
            this.sentences = rawSentences.map((s, idx) => ({
                id: idx,
                raw: s,
                clean: this.sanitizeText(s)
            })).filter(s => /[\p{L}\p{N}]/u.test(s.clean));

            this._cachedChapterKey = chapterKey;
            this._cachedSentences = this.sentences;
            return { ok: true };
        };

        this.startTimeout = setTimeout(() => {
            this.startTimeout = null;
            if (this.playToken !== startToken) return;

            const chapterKey = this.getCurrentChapterKey();
            let usedCache = false;

            // Kiểm tra xem đã có bộ đệm câu của chương hiện tại chưa -> Tránh TreeWalker lại toàn bộ DOM
            if (this._cachedChapterKey === chapterKey && this._cachedSentences && this._cachedSentences.length > 0) {
                this.sentences = this._cachedSentences;
                usedCache = true;
            } else {
                this.clearAudioBlobCache();
                const built = buildSentencesFromLiveDom(chapterKey);
                if (!built.ok) {
                    this.setStatus('IDLE');
                    this.updateStatusText(built.reason);
                    return;
                }
            }

            this.lastHighlightNode = null;

            if (startFragment || fallbackParagraph) {
                let foundIdx = this.findSentenceIndexByFragment(this.sentences, startFragment, fallbackParagraph);
                // Nếu không khớp trong cache (do vừa đổi chương/tách DOM), ép quét lại văn bản thực tế trong iframe
                if (foundIdx === -1 && usedCache) {
                    this.invalidateSentenceCache();
                    this.clearAudioBlobCache();
                    const rebuilt = buildSentencesFromLiveDom(chapterKey);
                    if (rebuilt.ok) {
                        foundIdx = this.findSentenceIndexByFragment(this.sentences, startFragment, fallbackParagraph);
                    }
                }
                this.currentIndex = foundIdx !== -1 ? foundIdx : this.getVisibleSentenceIndex();
            } else if (this._isAutoAdvancingChapter) {
                this._isAutoAdvancingChapter = false;
                this.currentIndex = 0;
            } else if (typeof this.currentIndex !== 'number' || this.currentIndex < 0 || this.currentIndex >= this.sentences.length) {
                this.currentIndex = this.getVisibleSentenceIndex();
            }

            if (this.playToken !== startToken) return;
            this.setStatus('PLAYING');
            this.speakSentenceQueue();
        }, 80);
    },

    pause() {
        this.cancelPendingNavStart();
        if (this.voiceSwitchTimer) {
            clearTimeout(this.voiceSwitchTimer);
            this.voiceSwitchTimer = null;
        }
        if (this.isLocalVoice(this.selectedVoiceUri)) {
            if (this.synth && this.synth.speaking) {
                this.synth.pause();
            }
        } else {
            if (this.audioPlayer) this.audioPlayer.pause();
        }

        this.setStatus('PAUSED');
        this.updateStatusText('Tạm dừng đọc');
    },

    resume() {
        this.stopPreview();
        const curBookId = window.Reader?.bookId || window.Reader?.book?.id || null;
        if (!this.sentences || this.sentences.length === 0 || (this.currentBookId && curBookId && this.currentBookId !== curBookId)) {
            this.start();
            return;
        }

        if (this.isLocalVoice(this.selectedVoiceUri)) {
            this.setStatus('PLAYING');
            if (this.synth && this.synth.paused) {
                this.synth.resume();
            } else {
                this.speakSentenceQueue();
            }
        } else {
            this.setStatus('PLAYING');
            const hasActiveSrc = this.audioPlayer && this.audioPlayer.getAttribute('src') && this.audioPlayer.src !== window.location.href;
            if (hasActiveSrc) {
                this.audioPlayer.playbackRate = this.getCurrentRate();
                this.audioPlayer.volume = this.getCurrentVolume();
                this.audioPlayer.play().catch(() => this.speakSentenceQueue());
            } else {
                this.speakSentenceQueue();
            }
        }

        this.updateStatusText('Đang đọc...');
    },

    hardReset() {
        // Tăng playToken ngay lập tức để vô hiệu hóa MỌI callback/Promise của lần bấm trước
        this.playToken = (this.playToken || 0) + 1;

        this.cancelPendingNavStart();
        this.stopPreview();
        this.abortAllFetches();

        if (this.startTimeout) {
            clearTimeout(this.startTimeout);
            this.startTimeout = null;
        }
        if (this.voiceSwitchTimer) {
            clearTimeout(this.voiceSwitchTimer);
            this.voiceSwitchTimer = null;
        }
        if (this.pitchChangeTimer) {
            clearTimeout(this.pitchChangeTimer);
            this.pitchChangeTimer = null;
        }

        // Cancel sleep timer on reset
        if (this.sleepTimerTimeout) {
            clearTimeout(this.sleepTimerTimeout);
            this.sleepTimerTimeout = null;
        }
        this.sleepAfterChapter = false;

        this.clearAudioBlobCache();
        this.stopAudioElementSilently();

        if ('speechSynthesis' in window) {
            try { window.speechSynthesis.cancel(); } catch (e) {}
        }

        this.sentences = [];
        this._cachedSentences = null;
        this._cachedChapterKey = null;
        this.currentBookId = null;

        this.isPlaying = false;
        this.isPaused = false;
        this.currentIndex = 0;
        this.isTurningPage = false;
        this.lastHighlightNode = null;
        this.currentHighlightSpan = null;
        this.clearHighlight();

        if ('mediaSession' in navigator) {
            try {
                navigator.mediaSession.playbackState = 'none';
            } catch (e) {}
        }

        this.setStatus('STOPPED');
        this.updateStatusText('Sẵn sàng');
    },

    stop() {
        this.hardReset();
    },

    speakSentenceQueue() {
        if (this.status !== 'PLAYING') return;

        if (this.currentIndex >= this.sentences.length) {
            // Sleep after chapter
            if (this.sleepAfterChapter) {
                this.sleepAfterChapter = false;
                this.fadeOutAndStop();
                return;
            }

            if (Reader.settings.autoContinue !== false && !this.isTurningPage) {
                this.isTurningPage = true;
                this.setStatus('LOADING');
                this.updateStatusText('Tự động chuyển chương tiếp theo...');

                // 1. Xóa sạch cache câu và audio của chương cũ
                this.abortAllFetches();
                this.invalidateSentenceCache();
                this.clearAudioBlobCache();
                this.clearHighlight();
                this.sentences = [];
                this.currentIndex = 0;
                this._isAutoAdvancingChapter = true;

                const previousChapterKey = this.getCurrentChapterKey();

                if (Reader.rendition && typeof Reader.nextChapter === 'function') {
                    Reader.nextChapter(true).then((success) => {
                        this.isTurningPage = false;
                        if (this.status !== 'LOADING') return;
                        if (!success) {
                            this.stop();
                            this.updateStatusText('Đã đọc hết truyện');
                            return;
                        }

                        // Đợi đến khi chương mới được nạp và cô lập trong iframe
                        let checkAttempts = 0;
                        const checkReadyAndStart = () => {
                            checkAttempts++;
                            const newKey = this.getCurrentChapterKey();
                            if (newKey !== previousChapterKey || checkAttempts >= 7) {
                                this.invalidateSentenceCache();
                                this.start();
                            } else {
                                const timer = window.unthrottledTimeout || window.setTimeout;
                                timer(checkReadyAndStart, 100);
                            }
                        };

                        const timer = window.unthrottledTimeout || window.setTimeout;
                        timer(checkReadyAndStart, 250);
                    }).catch(err => {
                        console.error('Error turning page', err);
                        this.stop();
                    });
                } else {
                    this.stop();
                }
            } else if (!this.isTurningPage) {
                this.stop();
            }
            return;
        }

        const sentenceObj = this.sentences[this.currentIndex];
        const cleanedText = sentenceObj.clean;

        if (!cleanedText || !/[\p{L}\p{N}]/u.test(cleanedText)) {
            this.currentIndex++;
            this.speakSentenceQueue();
            return;
        }

        // Highlight câu đang đọc
        if (Reader.settings.highlightEnabled !== false) {
            this.highlightSentence(sentenceObj.raw);
        }

        this.updateStatusText(`Đang đọc câu ${this.currentIndex + 1}/${this.sentences.length}`);

        const rate = this.getCurrentRate();
        const pitch = this.getCurrentPitch();
        const volume = this.getCurrentVolume();
        const voiceUri = this.selectedVoiceUri;
        const currentPlayToken = this.playToken;
        const sentenceIdx = this.currentIndex;

        if (!this.isLocalVoice(voiceUri)) {
            // ✨ Engine Server: Edge Neural TTS & Google TTS — ưu tiên câu hiện tại N trước để không bị prefetch chiếm kết nối
            const currentToken = currentPlayToken;
            const cacheKey = this.buildBlobCacheKey(sentenceIdx, voiceUri, pitch);
            const hasWarmCache = this.audioBlobCache.has(cacheKey);

            if (!hasWarmCache) {
                const shortName = this.getVoiceDisplayName(voiceUri).split('—')[0].trim();
                this.updateStatusText(`Đang tải (${shortName}) câu ${sentenceIdx + 1}/${this.sentences.length}...`);
            }

            const mainFetchPromise = this.fetchSentenceAudio(sentenceIdx, voiceUri, pitch, currentToken, false);

            if (hasWarmCache) {
                // Câu hiện tại đã sẵn sàng trong RAM -> kích hoạt tải trước N+1, N+2 ngay
                this.prefetchWindow(sentenceIdx, currentToken);
            } else if (sentenceIdx + 1 < this.sentences.length) {
                // Cold start: nhường server ưu tiên câu N trước, sau 200ms mới tải trước nhẹ câu N+1
                const timer = window.unthrottledTimeout || window.setTimeout;
                timer(() => {
                    if (this.playToken !== currentToken || this.status !== 'PLAYING') return;
                    const nextKey = this.buildBlobCacheKey(sentenceIdx + 1, voiceUri, pitch);
                    if (!this.audioBlobCache.has(nextKey) && !this.inFlightFetches.has(nextKey)) {
                        this.fetchSentenceAudio(sentenceIdx + 1, voiceUri, pitch, currentToken, true).catch(() => {});
                    }
                }, 200);
            }

            mainFetchPromise
                .then((audioData) => {
                    if (this.playToken !== currentToken || this.status !== 'PLAYING') return;
                    if (!audioData || !audioData.blobUrl) {
                        this.currentIndex++;
                        this.speakSentenceQueue();
                        return;
                    }

                    if (audioData.fallbackUsed && Date.now() - this.lastFallbackNoticeAt > 60000) {
                        this.lastFallbackNoticeAt = Date.now();
                        if (audioData.actualEngine === 'edge-neural') {
                            App?.showToast?.('Giọng này từ Microsoft đang tạm chập chờn, tự động chuyển sang giọng Neural dự phòng để đọc mượt.', 'info');
                        } else {
                            App?.showToast?.('Giọng Neural đang kết nối lại, tạm dùng Google Tiếng Việt để không gián đoạn.', 'info');
                        }
                    }

                    const blobUrl = audioData.blobUrl;
                    const isTemporaryBlob = audioData.fallbackUsed;

                    this.updateStatusText(`Đang đọc câu ${sentenceIdx + 1}/${this.sentences.length}`);

                    // Gỡ handler cũ trước khi gán src mới (chống onerror giả)
                    this.audioPlayer.onended = null;
                    this.audioPlayer.onplaying = null;
                    this.audioPlayer.onerror = null;
                    this.audioPlayer.onloadedmetadata = null;

                    this.audioPlayer.src = blobUrl;
                    this.audioPlayer.playbackRate = this.getCurrentRate();
                    this.audioPlayer.volume = this.getCurrentVolume();

                    this.audioPlayer.onloadedmetadata = () => {
                        if (this.playToken !== currentToken) return;
                        this.audioPlayer.playbackRate = this.getCurrentRate();
                        this.audioPlayer.volume = this.getCurrentVolume();
                    };

                    this.audioPlayer.onplaying = () => {
                        if (this.playToken !== currentToken || this.status !== 'PLAYING') return;
                        this.audioPlayer.playbackRate = this.getCurrentRate();
                        this.audioPlayer.volume = this.getCurrentVolume();
                        this.prefetchWindow(sentenceIdx, currentToken);
                    };

                    this.audioPlayer.onended = () => {
                        if (isTemporaryBlob) {
                            try { URL.revokeObjectURL(blobUrl); } catch (e) {}
                        }
                        if (this.playToken !== currentToken) return;
                        if (this.status !== 'PLAYING') return;
                        this.errorCount = 0;
                        this.cleanOldAudioBlobs(sentenceIdx);
                        this.currentIndex++;
                        this.speakSentenceQueue();
                    };

                    this.audioPlayer.onerror = (e) => {
                        if (isTemporaryBlob) {
                            try { URL.revokeObjectURL(blobUrl); } catch (e) {}
                        }
                        if (this.playToken !== currentToken) return;
                        if (!this.audioPlayer.getAttribute('src')) return;
                        console.error('Audio playback error', e);
                        // Xóa blob hỏng khỏi cache trước khi thử lại
                        this.audioBlobCache.delete(cacheKey);
                        this.handlePlaybackError(currentToken);
                    };

                    const playPromise = this.audioPlayer.play();
                    if (playPromise !== undefined) {
                        playPromise.catch(err => {
                            if (this.playToken !== currentToken) return;
                            if (err && err.name === 'AbortError') return;

                            console.error('Play promise error', err);
                            if (err && err.name === 'NotAllowedError') {
                                this.stop();
                                this.updateStatusText('Trình duyệt chặn phát âm thanh tự động. Hãy nhấn nút Đọc để tiếp tục.');
                            } else {
                                this.audioBlobCache.delete(cacheKey);
                                this.handlePlaybackError(currentToken);
                            }
                        });
                    }
                })
                .catch(err => {
                    if (this.playToken !== currentToken || this.status !== 'PLAYING') return;
                    if (err && err.name === 'AbortError') return;
                    console.error('TTS fetch error:', err);
                    this.handlePlaybackError(currentToken);
                });

        } else {
            // 💻 Engine Local: Web Speech API (Dự phòng ngoại tuyến)
            if (!this.synth) return;
            try { this.synth.cancel(); } catch (e) {}

            const utterance = new SpeechSynthesisUtterance(cleanedText);
            utterance.lang = 'vi-VN';
            utterance.rate = rate;
            utterance.pitch = pitch;
            utterance.volume = volume;

            const targetVoiceUri = voiceUri.replace('local:', '');
            const localVoices = window.speechSynthesis.getVoices();
            const voice = localVoices.find(v => (v.voiceURI || v.name) === targetVoiceUri);
            if (voice) utterance.voice = voice;

            utterance.onstart = () => {
                if (this.playToken !== currentPlayToken) {
                    try { this.synth.cancel(); } catch (e) {}
                    return;
                }
                if (Reader.settings.highlightEnabled !== false) {
                    this.highlightSentence(sentenceObj.raw);
                }
            };

            utterance.onend = () => {
                if (this.playToken !== currentPlayToken) return;
                if (this.status !== 'PLAYING') return;
                this.errorCount = 0;
                this.currentIndex++;
                this.speakSentenceQueue();
            };

            utterance.onerror = (e) => {
                if (this.playToken !== currentPlayToken) return;
                if (e && (e.error === 'canceled' || e.error === 'interrupted')) return;
                console.error('Speech error', e);
                this.errorCount++;
                if (this.errorCount >= 2) {
                    this.errorCount = 0;
                    this.currentIndex++;
                    setTimeout(() => {
                        if (this.status === 'PLAYING' && this.playToken === currentPlayToken) {
                            this.speakSentenceQueue();
                        }
                    }, 300);
                    return;
                }
                setTimeout(() => {
                    if (this.status === 'PLAYING' && this.playToken === currentPlayToken) {
                        this.speakSentenceQueue();
                    }
                }, 500);
            };

            this.synth.speak(utterance);
        }
    },

    handlePlaybackError(currentToken) {
        if (this.playToken !== currentToken || this.status !== 'PLAYING') return;
        this.errorCount++;
        if (this.errorCount >= 2) {
            console.warn(`Lỗi tải câu ${this.currentIndex + 1} sau 2 lần thử lại, tự động lướt qua câu tiếp theo.`);
            this.errorCount = 0;
            this.cleanOldAudioBlobs(this.currentIndex);
            this.currentIndex++;
            setTimeout(() => {
                if (this.status === 'PLAYING' && this.playToken === currentToken) {
                    this.speakSentenceQueue();
                }
            }, 300);
            return;
        }
        this.updateStatusText(`Kết nối gián đoạn, đang thử lại (${this.errorCount}/2)...`);
        setTimeout(() => {
            if (this.status === 'PLAYING' && this.playToken === currentToken) {
                this.speakSentenceQueue();
            }
        }, 700);
    },

    onPageNavigated() {
        this.cancelPendingNavStart();
        this.invalidateSentenceCache?.();
        if (this.status === 'PLAYING' || this.status === 'LOADING') {
            this.stop();
            this.scheduleNavStart(300);
        } else {
            this.stop();
        }
    },

    extractCurrentPageText() {
        if (!Reader.rendition) return '';
        try {
            const activeDoc = Reader.getActiveIframeDoc?.();
            if (activeDoc?.body) {
                const txt = activeDoc.body.innerText || activeDoc.body.textContent || '';
                if (txt.trim().length > 0) return txt;
            }
            const contents = Reader.rendition.getContents();
            if (contents && contents.length > 0) {
                for (let c of contents) {
                    if (c && c.document && c.document.body) {
                        const txt = c.document.body.innerText || c.document.body.textContent || '';
                        if (txt.trim().length > 0) return txt;
                    }
                }
            }
            const iframes = document.querySelectorAll('#viewer iframe');
            for (let iframe of iframes) {
                try {
                    const doc = iframe.contentDocument || iframe.contentWindow.document;
                    if (doc && doc.body) {
                        const txt = doc.body.innerText || doc.body.textContent || '';
                        if (txt.trim().length > 0) return txt;
                    }
                } catch (err) {}
            }
        } catch (e) {
            console.error('Extract text error', e);
        }
        return '';
    },

    getVisibleSentenceIndex() {
        if (!Reader.rendition || !this.sentences || this.sentences.length === 0) return 0;
        try {
            const doc = Reader.getActiveIframeDoc?.() || Reader.rendition.getContents()?.[0]?.document;
            const win = doc?.defaultView || Reader.rendition.getContents()?.[0]?.window;
            if (!doc || !doc.body) return 0;
            
            let scrollY = 0;
            if (win && win.scrollY > 0) {
                scrollY = win.scrollY;
            } else {
                const scroller = document.querySelector('.epub-container') || document.getElementById('viewer');
                if (scroller && scroller.scrollTop > 0) {
                    scrollY = scroller.scrollTop;
                } else {
                    const iframe = document.querySelector('#viewer iframe, .epub-container iframe');
                    if (iframe) {
                        const rect = iframe.getBoundingClientRect();
                        if (rect.top < 0) scrollY = -rect.top;
                    }
                }
            }

            // Nếu người đọc đang ở đầu trang/đầu chương (scrollY <= 50) -> Câu 0 ngay lập tức (0ms)
            if (scrollY <= 50) return 0;

            // Dùng elementFromPoint để tìm phần tử hiển thị trong tầm mắt O(1), không duyệt cây DOM
            const viewW = win?.innerWidth || doc.documentElement?.clientWidth || 800;
            const checkY = Math.min((win?.innerHeight || 600) * 0.3, 200);
            const targetEl = doc.elementFromPoint(Math.floor(viewW / 2), Math.floor(checkY));
            if (targetEl) {
                const targetText = (targetEl.textContent || '').trim();
                if (targetText.length > 5) {
                    const cleanSub = this.sanitizeText(targetText).substring(0, 20);
                    const foundIdx = this.sentences.findIndex(s => s.clean.includes(cleanSub));
                    if (foundIdx !== -1) return foundIdx;
                }
            }

            // Giới hạn duyệt tối đa 35 đoạn văn bản đầu tiên
            const blocks = doc.querySelectorAll('p, h1, h2, h3, h4, div.text, div.content');
            for (let i = 0; i < Math.min(blocks.length, 35); i++) {
                const b = blocks[i];
                const rect = b.getBoundingClientRect();
                if (rect.bottom > 40) {
                    const txt = (b.textContent || '').trim();
                    if (txt.length > 5) {
                        const cleanSub = this.sanitizeText(txt).substring(0, 20);
                        const foundIdx = this.sentences.findIndex(s => s.clean.includes(cleanSub));
                        if (foundIdx !== -1) return foundIdx;
                    }
                }
            }
        } catch (e) {
            console.error('Error finding visible sentence', e);
        }
        return 0;
    },

    chunkTextIntoSentences(text) {
        if (!text) return [];
        const cleanStr = text.replace(/\r\n/g, '\n').replace(/\n+/g, '.\n');
        
        // Tách câu ưu tiên theo dấu chấm câu tự nhiên (. ? ! ; hoặc xuống dòng)
        const rawMajor = cleanStr.split(/(?<=[.!?;\n])\s+/);
        const result = [];
        const MAX_LEN = 120; // 80 - 120 ký tự lý tưởng cho chất lượng âm thanh Google TTS

        for (let major of rawMajor) {
            let trimmed = major.trim();
            if (!trimmed) continue;

            if (trimmed.length <= MAX_LEN) {
                result.push(trimmed);
                continue;
            }

            // Nếu câu dài hơn MAX_LEN, tách theo dấu ngắt nghỉ (, : - —)
            const subClauses = trimmed.split(/(?<=[,:\-—])\s+/);
            let current = '';

            for (let sub of subClauses) {
                sub = sub.trim();
                if (!sub) continue;

                if (current.length + sub.length + 1 <= MAX_LEN) {
                    current = (current ? current + ' ' : '') + sub;
                } else {
                    if (current) result.push(current);

                    if (sub.length <= MAX_LEN) {
                        current = sub;
                    } else {
                        // Trường hợp mệnh đề không có dấu phẩy vẫn dài hơn MAX_LEN
                        const words = sub.split(/\s+/);
                        current = '';
                        for (let w of words) {
                            if ((current + ' ' + w).length <= MAX_LEN) {
                                current = (current ? current + ' ' : '') + w;
                            } else {
                                if (current) result.push(current);
                                current = w;
                            }
                        }
                    }
                }
            }
            if (current) result.push(current);
        }

        return result;
    },

    applyTextFilters(text) {
        if (!text) return '';
        let rules = [];
        try {
            if (typeof Reader !== 'undefined' && Reader.getReplaceRules) {
                rules = Reader.getReplaceRules();
            } else {
                const raw = localStorage.getItem('dreader_replace_rules');
                if (raw) rules = JSON.parse(raw);
            }
        } catch(e) {}

        if (Array.isArray(rules)) {
            for (const r of rules) {
                if (!r || !r.pattern || r.enabled === false) continue;
                try {
                    const regex = new RegExp(r.pattern, r.flags || 'gi');
                    text = text.replace(regex, r.replacement ?? '');
                } catch(e) {
                    text = text.split(r.pattern).join(r.replacement ?? '');
                }
            }
        }
        return text;
    },

    sanitizeText(text) {
        if (!text) return '';
        let cleaned = this.applyTextFilters(text);
        cleaned = cleaned.replace(/<[^>]*>?/gm, '');

        // Bỏ hẳn dấu ngoặc kép/nháy đơn kiểu chữ - không cần đọc thành lời,
        // và là nguyên nhân phổ biến nhất gây lỗi khi đứng sát dấu chấm/phẩy
        // lúc đóng lời thoại (`."`, `,"` rất hay gặp trong truyện).
        cleaned = cleaned.replace(/["“”‘’„‟«»]/g, '');

        // Dấu ba chấm 1 ký tự "…" -> dấu chấm thường
        cleaned = cleaned.replace(/…/g, '.');

        cleaned = cleaned.replace(/\.{2,}/g, '.');
        // Gộp các cụm dấu câu lặp liền nhau (!!, ??, ,,...) về 1 dấu
        cleaned = cleaned.replace(/([!?,;:])\1+/g, '$1');
        // Bỏ khoảng trắng thừa ngay trước dấu câu (phát sinh sau khi xoá dấu ngoặc kép)
        cleaned = cleaned.replace(/\s+([.,!?;:])/g, '$1');

        cleaned = cleaned.replace(/[\*\_\#\~\`\^]/g, '');
        cleaned = cleaned.replace(/\s+/g, ' ').trim();
        return cleaned;
    },

    scrollToHighlight(spanElement) {
        if (typeof window.checkDReaderAutoScroll === 'function') {
            window.checkDReaderAutoScroll();
            return;
        }
        if (!spanElement) return;

        const iframeDoc = spanElement.ownerDocument;
        const iframeWin = iframeDoc ? iframeDoc.defaultView : null;
        const iframeEl = iframeWin ? iframeWin.frameElement : null;

        // Tìm đúng khung chứa có thanh cuộn của epub.js (.epub-container)
        const scrollContainer = document.querySelector('.epub-container') 
                             || document.getElementById('viewer') 
                             || document.scrollingElement;

        if (!iframeEl || !scrollContainer) {
            spanElement.scrollIntoView({ behavior: 'auto', block: 'center' });
            return;
        }

        // Tọa độ của câu đang đọc so với đỉnh của iframe
        const spanRect = spanElement.getBoundingClientRect();
        // Tọa độ của iframe so với màn hình hiện tại (sẽ mang giá trị âm khi cuộn xuống)
        const iframeRect = iframeEl.getBoundingClientRect();
        // Tọa độ của khung đọc sách trên màn hình
        const containerRect = scrollContainer.getBoundingClientRect();

        // Vị trí thực tế (pixel) của câu đang đọc trên màn hình hiển thị của bạn
        const visualTopInContainer = (iframeRect.top + spanRect.top) - containerRect.top;
        const visualBottomInContainer = visualTopInContainer + spanRect.height;

        // Giới hạn vùng an toàn: cách mép trên 80px và cách mép dưới 180px (tránh thanh Audio dưới đáy)
        const topLimit = 80;
        const bottomLimit = containerRect.height - 180;

        // Nếu câu màu vàng vượt xuống dưới vùng an toàn (hoặc bị khuất ở trên) -> Kéo thanh cuộn ngay!
        if (visualBottomInContainer > bottomLimit || visualTopInContainer < topLimit) {
            // Đưa câu đang đọc về vị trí 1/3 phía trên màn hình để mắt dễ theo dõi các câu tiếp theo
            const targetScrollTop = scrollContainer.scrollTop + visualTopInContainer - (containerRect.height * 0.32);

            const rateInput = document.getElementById('inputTtsRate');
            const currentRate = this.rate || (window.Reader && Reader.settings ? Reader.settings.ttsRate : null) || (rateInput ? parseFloat(rateInput.value) : 1.0);

            scrollContainer.scrollTo({
                top: Math.max(0, targetScrollTop),
                // Ở tốc độ cao (>= 2.0x như 3.0x), cuộn tức thì để chữ không bị trôi chậm hơn tiếng
                behavior: (currentRate && currentRate >= 2.0) ? 'auto' : 'smooth'
            });
        }
    },

    scrollToHighlightSafely(spanElement) {
        this.scrollToHighlight(spanElement);
    },

    highlightSentence(sentenceText) {
        this.clearHighlight();
        if (!Reader.rendition) return;

        try {
            const doc = Reader.getActiveIframeDoc?.() || Reader.rendition.getContents()?.[0]?.document;
            if (!doc || !doc.body) return;

            const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, null, false);
            let node;
            const targetSub = sentenceText.substring(0, Math.min(25, sentenceText.length)).trim();

            if (this.lastHighlightNode && doc.contains(this.lastHighlightNode)) {
                while (node = walker.nextNode()) {
                    if (node === this.lastHighlightNode || node.parentNode === this.lastHighlightNode) {
                        break;
                    }
                }
            }

            let found = false;
            while (node = walker.nextNode()) {
                if (node.nodeValue && node.nodeValue.includes(targetSub)) {
                    found = true;
                    break;
                }
            }

            if (!found) {
                const walker2 = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, null, false);
                while (node = walker2.nextNode()) {
                    if (node.nodeValue && node.nodeValue.includes(targetSub)) {
                        found = true;
                        break;
                    }
                }
            }

            if (found && node) {
                const parent = node.parentNode;
                if (parent && parent.nodeName !== 'SCRIPT' && parent.nodeName !== 'STYLE') {
                    // Tách textNode chính xác: chỉ bọc đúng phần chữ của câu hiện tại, không bọc cả đoạn dài
                    const nodeVal = node.nodeValue || '';
                    const startIdx = nodeVal.indexOf(targetSub);
                    let targetNode = node;

                    if (startIdx >= 0) {
                        const matchLen = Math.min(sentenceText.trim().length, nodeVal.length - startIdx);
                        if (startIdx > 0) {
                            targetNode = node.splitText(startIdx);
                        }
                        if (targetNode.nodeValue.length > matchLen) {
                            targetNode.splitText(matchLen);
                        }
                    }

                    const span = doc.createElement('span');
                    span.className = 'tts-karaoke-highlight';

                    parent.replaceChild(span, targetNode);
                    span.appendChild(targetNode);
                    this.highlightElement = span;
                    this.currentHighlightSpan = span;
                    this.lastHighlightNode = span;

                    if (Reader.settings.autoScroll !== false) {
                        this.scrollToHighlight(span);
                    }
                }
            }
        } catch (e) {
            console.error('Highlight error', e);
        }
    },

    clearHighlight(doc) {
        // Ưu tiên 1: Gỡ nhanh chính xác thẻ span đang active (O(1), không duyệt toàn bộ DOM)
        if (this.currentHighlightSpan) {
            const span = this.currentHighlightSpan;
            this.currentHighlightSpan = null;
            this.highlightElement = null;
            try {
                const parent = span.parentNode;
                if (parent) {
                    while (span.firstChild) {
                        parent.insertBefore(span.firstChild, span);
                    }
                    parent.removeChild(span);
                    parent.normalize();
                }
            } catch (e) {}
            return;
        }

        // Ưu tiên 2: Dọn sạch mọi thẻ còn sót lại (khi đổi chương hoặc dừng hẳn)
        const docs = [];
        if (doc && doc.querySelectorAll) {
            docs.push(doc);
        }
        if (window.Reader && Reader.rendition && typeof Reader.rendition.getContents === 'function') {
            try {
                Reader.rendition.getContents().forEach(content => {
                    if (content && content.document && !docs.includes(content.document)) {
                        docs.push(content.document);
                    }
                });
            } catch (e) {}
        }
        try {
            const iframes = document.querySelectorAll('#viewer iframe, .epub-container iframe');
            iframes.forEach(iframe => {
                const idoc = iframe.contentDocument || iframe.contentWindow?.document;
                if (idoc && !docs.includes(idoc)) docs.push(idoc);
            });
        } catch (e) {}
        if (!docs.includes(document)) docs.push(document);

        docs.forEach(targetDoc => {
            try {
                const highlightedNodes = targetDoc.querySelectorAll('.tts-karaoke-highlight');
                highlightedNodes.forEach(span => {
                    span.classList.remove('tts-karaoke-highlight');
                    const parent = span.parentNode;
                    if (parent) {
                        while (span.firstChild) {
                            parent.insertBefore(span.firstChild, span);
                        }
                        parent.removeChild(span);
                        parent.normalize();
                    }
                });
            } catch (e) {
                console.error('Clear highlight error', e);
            }
        });

        this.highlightElement = null;
        this.currentHighlightSpan = null;
    },

    removeHighlight(doc) {
        this.clearHighlight(doc);
    },

    setStatus(newStatus) {
        this.status = newStatus;
        this.isPlaying = (newStatus === 'PLAYING');
        this.isPaused = (newStatus === 'PAUSED');
        this.updateUiState();
        if (newStatus === 'PLAYING' || newStatus === 'LOADING') {
            window.DReaderKeepAlive?.start();
        } else {
            window.DReaderKeepAlive?.stop();
        }
    },

    updateUiState() {
        const btnPlay = document.getElementById('btnTtsPlay');
        if (!btnPlay) return;

        const icon = btnPlay.querySelector('i');
        if (!icon) return;

        if (this.status === 'PLAYING' || (this.status === 'LOADING' && !this.isTurningPage)) {
            icon.className = 'ri-pause-fill';
            btnPlay.title = 'Tạm dừng (Pause)';
        } else {
            icon.className = 'ri-play-fill';
            btnPlay.title = 'Phát (Play)';
        }
    },

    updateStatusText(msg) {
        const statusElem = document.getElementById('ttsStatus');
        if (statusElem) statusElem.textContent = msg;
    },

    async checkTtsStatus() {
        const badge = document.getElementById('ttsEngineStatusBadge');
        if (!badge) return;

        if (this.isLocalVoice(this.selectedVoiceUri)) {
            badge.textContent = '💻 Ngoại tuyến';
            badge.className = 'tts-engine-badge offline';
            return;
        }

        if (this.isEdgeVoice(this.selectedVoiceUri)) {
            const meta = this.getServerVoiceMeta(this.selectedVoiceUri);
            badge.textContent = `✨ Neural • ${meta?.styleTag || 'Mượt mà'}`;
            badge.className = 'tts-engine-badge neural';
            return;
        }

        badge.textContent = '🌐 Google • Siêu nhanh';
        badge.className = 'tts-engine-badge ready';
    }
};

// Aliasing for compatibility
const TTS = TTSEngine;
window.TTS = TTSEngine;
window.TTSEngine = TTSEngine;

/* ==========================================================================
   AUTO-SCROLL CHO D_READER — bám theo câu đang đọc (.tts-karaoke-highlight)
   Nguyên tắc:
   - Thanh cuộn thật của chế độ scrolled-doc là .epub-container (epub.js tạo ra),
     lấy trực tiếp từ Reader.rendition.manager.container, KHÔNG dò đoán.
   - Tính vị trí theo CÂU đang đọc (Range), không theo cả đoạn văn.
   ========================================================================== */
(function initDReaderAutoScroll() {
    let lastSpan = null;
    let rafId = null;

    function getScroller() {
        const mgr = window.Reader && Reader.rendition && Reader.rendition.manager;
        if (mgr && mgr.container) return mgr.container;
        return document.querySelector('#viewer .epub-container') || document.getElementById('viewer');
    }

    // Toạ độ (theo viewport của iframe) của riêng câu đang đọc
    function getSentenceRect(span) {
        try {
            const sent = TTSEngine.sentences[TTSEngine.currentIndex];
            const textNode = span.firstChild;
            if (sent && textNode && textNode.nodeType === 3) {
                const sub = (sent.raw || '').substring(0, 25).trim();
                const start = sub ? textNode.nodeValue.indexOf(sub) : -1;
                if (start >= 0) {
                    const end = Math.min(textNode.nodeValue.length, start + sent.raw.length);
                    const range = span.ownerDocument.createRange();
                    range.setStart(textNode, start);
                    range.setEnd(textNode, end);
                    const rects = range.getClientRects();
                    if (rects.length > 0) {
                        return { top: rects[0].top, bottom: rects[rects.length - 1].bottom };
                    }
                }
            }
        } catch (e) { /* rơi xuống dùng rect của cả span */ }
        const b = span.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom };
    }

    function animateScrollTo(el, targetTop, duration) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
        const startTop = el.scrollTop;
        const delta = targetTop - startTop;
        if (Math.abs(delta) < 2) return;
        if (duration <= 0) { el.scrollTop = targetTop; return; }
        const t0 = performance.now();
        function step(now) {
            const p = Math.min(1, (now - t0) / duration);
            el.scrollTop = startTop + delta * (1 - Math.pow(1 - p, 3));
            rafId = p < 1 ? requestAnimationFrame(step) : null;
        }
        rafId = requestAnimationFrame(step);
    }

    function checkAndScrollToHighlight(force) {
        if (window.Reader && Reader.settings && Reader.settings.autoScroll === false) return;
        if (TTSEngine.status !== 'PLAYING') return;

        const scroller = getScroller();
        if (!scroller) return;

        for (const iframeEl of scroller.querySelectorAll('iframe')) {
            let doc;
            try { doc = iframeEl.contentDocument; } catch (e) { continue; }
            if (!doc) continue;

            const span = doc.querySelector('.tts-karaoke-highlight');
            if (!span) continue;
            if (force !== true && span === lastSpan) return; // câu này đã xử lý rồi
            lastSpan = span;

            const sr = getSentenceRect(span);
            const iframeTop = iframeEl.getBoundingClientRect().top;
            const scrollerTop = scroller.getBoundingClientRect().top;
            const viewH = scroller.clientHeight;

            // Vị trí câu so với mép trên của khung cuộn
            const top = iframeTop + sr.top - scrollerTop;
            const bottom = iframeTop + sr.bottom - scrollerTop;

            // Vùng an toàn theo tỉ lệ: 12% trên - 72% dưới
            if (bottom > viewH * 0.72 || top < viewH * 0.12) {
                const rate = (window.TTSEngine && TTSEngine.rate) || 1;
                const maxTop = Math.max(0, scroller.scrollHeight - viewH);
                const target = Math.min(maxTop, Math.max(0, scroller.scrollTop + top - viewH * 0.30));
                animateScrollTo(scroller, target, rate >= 2 ? 0 : 160);
            }
            return;
        }
    }

    // TTSEngine.scrollToHighlight() sẽ gọi hàm này ngay khi tô câu mới (Event-driven, 0 CPU overhead)
    window.checkDReaderAutoScroll = checkAndScrollToHighlight;
})();

/* ==========================================================================
   BACKGROUND KEEP-ALIVE CHO D_READER (CHỐNG NGẮT KHI CHUYỂN SANG TAB KHÁC)
   ========================================================================== */
(function initDReaderBackgroundKeepAlive() {
    // 1. Tạo Web Worker Timer (Không bao giờ bị Chrome/Edge đóng băng khi ẩn tab)
    const workerCode = `
        const timers = new Map();
        self.onmessage = function(e) {
            const { cmd, id, delay } = e.data;
            if (cmd === 'setTimeout') {
                const ref = setTimeout(() => {
                    timers.delete(id);
                    self.postMessage({ id });
                }, delay || 16);
                timers.set(id, ref);
            } else if (cmd === 'clear') {
                if (timers.has(id)) {
                    clearTimeout(timers.get(id));
                    timers.delete(id);
                }
            }
        };
    `;
    let bgWorker = null;
    const workerCallbacks = new Map();
    let seqId = 1;

    try {
        const blob = new Blob([workerCode], { type: 'application/javascript' });
        bgWorker = new Worker(URL.createObjectURL(blob));
        bgWorker.onmessage = (e) => {
            const cb = workerCallbacks.get(e.data.id);
            if (cb) {
                workerCallbacks.delete(e.data.id);
                try { cb(performance.now()); } catch (err) { console.error(err); }
            }
        };
    } catch (e) {
        console.warn('Web Worker timer not available, fallback to window timers:', e);
    }

    function unthrottledTick(callback, delay = 16) {
        if (bgWorker) {
            const id = seqId++;
            workerCallbacks.set(id, callback);
            bgWorker.postMessage({ cmd: 'setTimeout', id, delay });
            return id;
        }
        return window.setTimeout(() => callback(performance.now()), delay);
    }

    window.unthrottledTimeout = unthrottledTick;

    // 2. Vá requestAnimationFrame & Hàng đợi (Queue) của epub.js khi tab bị ẩn
    const nativeRAF = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : (cb => setTimeout(cb, 16));
    const nativeCAF = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : (id => clearTimeout(id));

    window.requestAnimationFrame = function (callback) {
        if (document.hidden) {
            return unthrottledTick(callback, 16);
        }
        return nativeRAF(callback);
    };

    window.cancelAnimationFrame = function (id) {
        if (bgWorker && workerCallbacks.has(id)) {
            workerCallbacks.delete(id);
            bgWorker.postMessage({ cmd: 'clear', id });
            return;
        }
        clearTimeout(id);
        return nativeCAF(id);
    };

    function patchEpubQueues() {
        const reader = (typeof Reader !== 'undefined' && Reader) ? Reader : window.Reader;
        if (!reader || !reader.rendition) return;

        const customTick = (cb) => window.requestAnimationFrame(cb);
        if (reader.rendition.q) {
            reader.rendition.q.tick = customTick;
        }
        if (reader.rendition.manager && reader.rendition.manager.q) {
            reader.rendition.manager.q.tick = customTick;
        }
    }

    // 3. Tạo luồng âm thanh nền siêu nhỏ (Silent AudioContext) để giữ Tab luôn Active
    let audioCtx = null;
    let silentOsc = null;
    let wakeLockSentinel = null;

    function startSilentKeepAlive() {
        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) return;

            if (!audioCtx) {
                audioCtx = new AudioContextClass();
            }
            if (audioCtx.state === 'suspended') {
                audioCtx.resume();
            }
            if (!silentOsc) {
                silentOsc = audioCtx.createOscillator();
                const gainNode = audioCtx.createGain();
                // Âm lượng gần bằng 0 (tai không nghe thấy nhưng Chrome vẫn tính là đang phát âm thanh)
                gainNode.gain.setValueAtTime(0.0001, audioCtx.currentTime);
                silentOsc.frequency.setValueAtTime(440, audioCtx.currentTime);
                silentOsc.connect(gainNode);
                gainNode.connect(audioCtx.destination);
                silentOsc.start();
            }
        } catch (e) {}

        // Giữ màn hình/CPU không bị hệ thống đưa vào trạng thái ngủ sâu
        if ('wakeLock' in navigator && !wakeLockSentinel && !document.hidden) {
            navigator.wakeLock.request('screen').then(lock => {
                wakeLockSentinel = lock;
                lock.addEventListener('release', () => { wakeLockSentinel = null; });
            }).catch(() => {});
        }
    }

    function stopSilentKeepAlive() {
        try {
            if (silentOsc) {
                silentOsc.stop();
                silentOsc.disconnect();
                silentOsc = null;
            }
            if (wakeLockSentinel) {
                wakeLockSentinel.release().catch(() => {});
                wakeLockSentinel = null;
            }
        } catch (e) {}
    }

    // 4. Đăng ký MediaSession API (Điều khiển qua phím Media bàn phím & giữ quyền phát nền)
    function updateMediaSessionState(isPlaying) {
        if (!('mediaSession' in navigator)) return;
        try {
            navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
            if (isPlaying) {
                const bookTitle = document.querySelector('#currentBookTitle, .current-book-title, #bookTitle')?.textContent?.trim() || 'D_Reader Audio';
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: bookTitle,
                    artist: 'D_Reader TTS',
                    album: 'Đọc truyện nền'
                });

                const engine = (typeof TTSEngine !== 'undefined' && TTSEngine) ? TTSEngine : window.TTSEngine;
                if (engine) {
                    navigator.mediaSession.setActionHandler('play', () => engine.resume && engine.resume());
                    navigator.mediaSession.setActionHandler('pause', () => engine.pause && engine.pause());
                    navigator.mediaSession.setActionHandler('previoustrack', () => (engine.prevParagraph ? engine.prevParagraph() : (engine.prevSentence && engine.prevSentence())));
                    navigator.mediaSession.setActionHandler('nexttrack', () => (engine.nextParagraph ? engine.nextParagraph() : (engine.nextSentence && engine.nextSentence())));
                }
            }
        } catch (e) {}
    }

    // 5. Mở khóa AudioContext ngay khi người dùng bấm nút Play hoặc click vào trang
    ['click', 'keydown', 'touchstart'].forEach(evtName => {
        document.addEventListener(evtName, () => {
            const engine = (typeof TTSEngine !== 'undefined' && TTSEngine) ? TTSEngine : window.TTSEngine;
            if (engine && (engine.status === 'PLAYING' || engine.status === 'LOADING' || engine.isPlaying) && !engine.isPaused) {
                startSilentKeepAlive();
            } else if (audioCtx && audioCtx.state === 'suspended') {
                audioCtx.resume().catch(() => {});
            }
        }, { passive: true });
    });

    // 6. Khi người dùng chuyển sang tab khác (visibilitychange), ép chạy tiếp hàng đợi epub.js
    document.addEventListener('visibilitychange', () => {
        patchEpubQueues();
        const engine = (typeof TTSEngine !== 'undefined' && TTSEngine) ? TTSEngine : window.TTSEngine;
        if (!engine || (!engine.isPlaying && engine.status !== 'LOADING') || engine.isPaused) return;

        startSilentKeepAlive();

        const reader = (typeof Reader !== 'undefined' && Reader) ? Reader : window.Reader;
        if (reader && reader.rendition) {
            if (reader.rendition.q && reader.rendition.q.running) {
                reader.rendition.q.run();
            }
            if (reader.rendition.manager?.q && reader.rendition.manager.q.running) {
                reader.rendition.manager.q.run();
            }
        }
    });

    // 7. Vòng lặp canh gác chạy ngầm mỗi 800ms bằng Web Worker (chỉ chạy khi TTS đang phát/tải)
    let watchdogTimerId = null;

    function backgroundWatchdog() {
        patchEpubQueues();
        const engine = (typeof TTSEngine !== 'undefined' && TTSEngine) ? TTSEngine : window.TTSEngine;

        if (engine && (engine.status === 'PLAYING' || engine.status === 'LOADING' || engine.isPlaying) && !engine.isPaused) {
            startSilentKeepAlive();
            updateMediaSessionState(true);

            // Chống lỗi Chrome tự pause speechSynthesis sau 15 giây ở dưới nền
            if ('speechSynthesis' in window && window.speechSynthesis.speaking && window.speechSynthesis.paused) {
                window.speechSynthesis.resume();
            }

            // Nếu đang ở tab ẩn mà hàng đợi epub.js bị kẹt khi chuyển chương -> Kích hoạt chạy tiếp
            if (document.hidden) {
                const reader = (typeof Reader !== 'undefined' && Reader) ? Reader : window.Reader;
                if (reader && reader.rendition?.q && reader.rendition.q._q && reader.rendition.q._q.length > 0 && !reader.rendition.q.paused) {
                    reader.rendition.q.run();
                }
                if (reader && reader.rendition?.manager?.q && reader.rendition.manager.q._q && reader.rendition.manager.q._q.length > 0 && !reader.rendition.manager.q.paused) {
                    reader.rendition.manager.q.run();
                }
            }

            watchdogTimerId = unthrottledTick(backgroundWatchdog, 800);
        } else {
            watchdogTimerId = null;
            stopSilentKeepAlive();
            updateMediaSessionState(false);
        }
    }

    function startWatchdog() {
        if (watchdogTimerId) return;
        backgroundWatchdog();
    }

    function stopWatchdog() {
        if (watchdogTimerId) {
            if (bgWorker) {
                workerCallbacks.delete(watchdogTimerId);
                bgWorker.postMessage({ cmd: 'clear', id: watchdogTimerId });
            } else {
                clearTimeout(watchdogTimerId);
            }
        }
        watchdogTimerId = null;
        stopSilentKeepAlive();
        updateMediaSessionState(false);
    }

    window.DReaderKeepAlive = { start: startWatchdog, stop: stopWatchdog };
})();
