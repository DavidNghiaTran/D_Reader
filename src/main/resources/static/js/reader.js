/**
 * D_Reader — Reader Module v3.0
 * Features: Zen mode, 2-tab sidebar, full keyboard shortcuts,
 *           scrolled-doc / paginated modes, iframe CSS injection,
 *           MediaSession API, keepalive progress save.
 */
const Reader = {
    bookId: null,
    book: null,
    rendition: null,
    bookData: null,
    currentCfi: '',
    currentHref: '',
    currentChapterTitle: '',
    progressPercentage: 0,
    saveProgressTimeout: null,
    sessionStartTime: null,
    isTtsNavigating: false,
    clickReadTimeout: null,
    bookmarks: [],
    readMode: 'scrolled-doc',
    zenMode: false,
    THEME_MAP: {
        dark:  { bg: '#11131a', text: '#e2e8f0', heading: '#c7d2fe', highlight: 'rgba(129,140,248,0.28)', border: 'rgba(148,163,184,0.14)' },
        light: { bg: '#f8f9fa', text: '#27272a', heading: '#1e293b', highlight: 'rgba(250,204,21,0.38)', border: 'rgba(0,0,0,0.08)' },
        sepia: { bg: '#f4ecd8', text: '#433422', heading: '#2c1e10', highlight: 'rgba(217,119,6,0.28)', border: 'rgba(59,46,30,0.12)' },
        mint:  { bg: '#cce8cf', text: '#1b2e1e', heading: '#0f1f12', highlight: 'rgba(132,169,83,0.35)', border: 'rgba(40,54,24,0.12)' },
        green: { bg: '#cce8cf', text: '#1b2e1e', heading: '#0f1f12', highlight: 'rgba(132,169,83,0.35)', border: 'rgba(40,54,24,0.12)' },
    },
    settings: {
        theme: 'dark',
        fontSize: 22,
        fontFamily: 'sans-serif',
        lineHeight: 1.8,
        ttsRate: 1.0,
        ttsPitch: 1.0,
        ttsVolume: 1.0,
        voiceUri: 'google-translate-vi',
        autoScroll: true,
        autoContinue: true,
        highlightEnabled: true,
        contentWidth: 'wide',
    },

    init() {
        this.bindEvents();
        this.initDisplayPopover();
        this.loadSettings();
        this.initReplaceRulesModal();
    },

    bindEvents() {
        // Back to library
        document.getElementById('btnBackToLibrary')?.addEventListener('click', () => {
            this.flushSaveProgress();
            if (window.TTSEngine && typeof window.TTSEngine.hardReset === 'function') {
                window.TTSEngine.hardReset();
            } else if (typeof TTS !== 'undefined' && TTS.stop) {
                TTS.stop();
            }
            this.exitZenMode();
            const topBar = document.getElementById('topReadingProgress');
            if (topBar) topBar.style.width = '0%';
            const badgeEl = document.getElementById('currentChapterBadge');
            if (badgeEl) badgeEl.style.display = 'none';
            const dreaderBadge = document.getElementById('dreader-current-chapter-badge');
            if (dreaderBadge) dreaderBadge.style.display = 'none';

            // Hủy triệt để rendition và bookData cũ tránh xung đột sách
            try {
                if (this.rendition) {
                    this.rendition.destroy();
                    this.rendition = null;
                }
                if (this.bookData) {
                    this.bookData.destroy();
                    this.bookData = null;
                }
            } catch (e) {
                console.warn('Lỗi dọn dẹp rendition/bookData:', e);
            }
            this.book = null;
            this.bookId = null;
            const viewer = document.getElementById('viewer');
            if (viewer) viewer.innerHTML = '';

            App.switchView('libraryView');
            Library.loadBooks();
        });

        // Flush progress on hide/unload
        window.addEventListener('pagehide', () => this.flushSaveProgress(true));
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') this.flushSaveProgress(true);
        });

        // TOC sidebar toggle
        document.getElementById('btnToggleToc')?.addEventListener('click', (e) => {
            e.stopPropagation();
            document.getElementById('tocSidebar')?.classList.toggle('active');
        });

        document.getElementById('btnCloseToc')?.addEventListener('click', (e) => {
            e.stopPropagation();
            document.getElementById('tocSidebar')?.classList.remove('active');
        });

        // Close sidebar on outside click
        document.addEventListener('click', (e) => {
            const sidebar = document.getElementById('tocSidebar');
            const btnToc = document.getElementById('btnToggleToc');
            if (sidebar?.classList.contains('active')) {
                if (!sidebar.contains(e.target) && !btnToc?.contains(e.target)) {
                    sidebar.classList.remove('active');
                }
            }
        });

        // 2-Tab switching
        document.querySelectorAll('.toc-tab').forEach(tab => {
            tab.addEventListener('click', () => {
                document.querySelectorAll('.toc-tab').forEach(t => t.classList.remove('active'));
                document.querySelectorAll('.toc-panel').forEach(p => p.classList.remove('active'));
                tab.classList.add('active');
                const panelId = tab.dataset.panel;
                document.getElementById(panelId)?.classList.add('active');
            });
        });

        // TOC search filter
        document.getElementById('inputTocSearch')?.addEventListener('input', (e) => {
            const q = e.target.value.toLowerCase().trim();
            document.querySelectorAll('#tocList .toc-item').forEach(li => {
                li.style.display = li.textContent.toLowerCase().includes(q) ? '' : 'none';
            });
        });

        // Theme
        document.getElementById('selectTheme')?.addEventListener('change', (e) => {
            this.setTheme(e.target.value);
            this.saveSettings();
        });

        // Font family
        document.getElementById('selectFont')?.addEventListener('change', (e) => {
            this.updateFontFamily(e.target.value);
        });

        // Font size
        document.getElementById('btnFontLess')?.addEventListener('click', () => {
            this.setFontSize((this.settings.fontSize || 22) - 2);
        });
        document.getElementById('btnFontMore')?.addEventListener('click', () => {
            this.setFontSize((this.settings.fontSize || 22) + 2);
        });

        // Read mode (scrolled-doc / paginated)
        document.getElementById('selectReadMode')?.addEventListener('change', (e) => {
            this.readMode = e.target.value;
            this.syncDisplayPopoverState();
            this.saveSettings();
            if (this.bookId) this.rebuildRendition();
        });

        // Content width (standard / wide / full)
        document.getElementById('selectContentWidth')?.addEventListener('change', (e) => {
            this.setContentWidth(e.target.value);
            this.saveSettings();
        });

        // Navigation buttons
        document.getElementById('prevPageBtn')?.addEventListener('click', () => this.prevPage());
        document.getElementById('nextPageBtn')?.addEventListener('click', () => this.nextPage());

        // Bookmark
        document.getElementById('btnAddBookmark')?.addEventListener('click', () => this.addBookmark());

        // Zen Mode & Fullscreen
        document.getElementById('btnToggleZen')?.addEventListener('click', () => this.toggleZenMode());
        document.getElementById('btnFullscreen')?.addEventListener('click', () => this.toggleFullscreen());

        // Minimize / Expand Floating Audio Bar
        document.getElementById('btnToggleMiniAudio')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleAudioBarMinimize();
        });
        document.getElementById('ttsBar')?.addEventListener('click', (e) => {
            const bar = document.getElementById('ttsBar');
            if (bar?.classList.contains('minimized')) {
                this.toggleAudioBarMinimize(false);
            }
        });

        // Auto-hide top bars on scroll (and restore on scroll up or mouse near top edge)
        let lastScrollY = window.scrollY;
        window.addEventListener('scroll', () => {
            if (App.currentView !== 'readerView') return;
            const currentScrollY = window.scrollY;
            const isScrollingDown = currentScrollY > lastScrollY && currentScrollY > 60;
            this.handleTopBarsVisibility(isScrollingDown);
            lastScrollY = currentScrollY;
        }, { passive: true });

        document.addEventListener('mousemove', (e) => {
            if (App.currentView !== 'readerView') return;
            if (e.clientY < 60) {
                this.handleTopBarsVisibility(false);
            }
        });

        // Keyboard shortcuts
        document.addEventListener('keydown', (e) => this.handleKeyNavigation(e));
    },

    async loadSettings() {
        try {
            const res = await fetch('/api/settings');
            if (res.ok) {
                const data = await res.json();
                this.settings = { ...this.settings, ...data };
                this.applySettingsToUi();
            }
        } catch (e) {
            console.error('Failed to load settings', e);
        }
    },

    applySettingsToUi() {
        const theme = this.settings.theme || 'dark';
        document.documentElement.setAttribute('data-theme', theme);

        const themeSelect = document.getElementById('selectTheme');
        if (themeSelect) themeSelect.value = theme;

        const fontType = localStorage.getItem('dreader_font') || this.settings.fontFamily || 'sans-serif';
        this.settings.fontFamily = fontType;
        const fontSelect = document.getElementById('selectFont');
        if (fontSelect) fontSelect.value = fontType;

        const savedSize = parseInt(localStorage.getItem('dreader_size'), 10) || this.settings.fontSize || 22;
        this.settings.fontSize = savedSize;
        const fontDisplay = document.getElementById('fontSizeDisplay');
        if (fontDisplay) fontDisplay.textContent = `${this.settings.fontSize}px`;

        const viewport = document.getElementById('viewer') || document.getElementById('reader-viewport');
        if (viewport) {
            viewport.style.setProperty('--reader-font-family', this.getFontFamilyCss(this.settings.fontFamily));
            viewport.style.setProperty('--reader-font-size', `${this.settings.fontSize}px`);
        }

        if (this.settings.flowMode) {
            this.readMode = this.settings.flowMode;
            const modeSelect = document.getElementById('selectReadMode');
            if (modeSelect) modeSelect.value = this.settings.flowMode;
        }

        if (typeof TTSEngine !== 'undefined' && TTSEngine.syncControlsFromSettings) {
            TTSEngine.syncControlsFromSettings();
        }

        const savedWidth = localStorage.getItem('dreader_content_width') || this.settings.contentWidth || 'wide';
        this.setContentWidth(savedWidth);
        this.syncDisplayPopoverState();

        const savedAudioMin = localStorage.getItem('dreader_audio_minimized') === 'true';
        if (savedAudioMin) {
            this.toggleAudioBarMinimize(true);
        }
    },

    initDisplayPopover() {
        const btn = document.getElementById('btnDisplaySettings');
        const popover = document.getElementById('displaySettingsPopover');
        const btnClose = document.getElementById('btnCloseDisplayPopover');
        if (!btn || !popover) return;

        const closePopover = () => {
            popover.classList.remove('active');
            btn.classList.remove('active');
        };

        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = !popover.classList.contains('active');
            popover.classList.toggle('active', willOpen);
            btn.classList.toggle('active', willOpen);
            if (willOpen) this.syncDisplayPopoverState();
        });

        btnClose?.addEventListener('click', (e) => {
            e.stopPropagation();
            closePopover();
        });

        popover.addEventListener('click', (e) => e.stopPropagation());
        document.addEventListener('click', (e) => {
            if (popover.classList.contains('active') && !popover.contains(e.target) && !btn.contains(e.target)) {
                closePopover();
            }
        });

        const bindChoiceGroup = (selector, dataAttr, selectId) => {
            popover.querySelectorAll(selector).forEach(choiceBtn => {
                choiceBtn.addEventListener('click', () => {
                    const val = choiceBtn.dataset[dataAttr];
                    const select = document.getElementById(selectId);
                    if (select && val) {
                        select.value = val;
                        select.dispatchEvent(new Event('change'));
                    }
                    this.syncDisplayPopoverState();
                });
            });
        };

        bindChoiceGroup('.theme-swatch-btn', 'theme', 'selectTheme');
        bindChoiceGroup('.font-choice-btn', 'font', 'selectFont');
        bindChoiceGroup('.flow-choice-btn', 'flow', 'selectReadMode');
        bindChoiceGroup('.width-choice-btn', 'width', 'selectContentWidth');
    },

    syncDisplayPopoverState() {
        const popover = document.getElementById('displaySettingsPopover');
        if (!popover) return;
        const theme = this.settings.theme || 'dark';
        const font = this.settings.fontFamily || 'sans-serif';
        const flow = this.readMode || 'scrolled-doc';
        const width = this.settings.contentWidth || 'wide';

        popover.querySelectorAll('.theme-swatch-btn').forEach(b => b.classList.toggle('active', b.dataset.theme === theme));
        popover.querySelectorAll('.font-choice-btn').forEach(b => b.classList.toggle('active', b.dataset.font === font));
        popover.querySelectorAll('.flow-choice-btn').forEach(b => b.classList.toggle('active', b.dataset.flow === flow));
        popover.querySelectorAll('.width-choice-btn').forEach(b => b.classList.toggle('active', b.dataset.width === width));
    },

    getFontFamilyCss(fontType) {
        const fontMap = {
            'sans-serif': "'Be Vietnam Pro', system-ui, -apple-system, sans-serif",
            'serif': "'Literata', 'Merriweather', Georgia, serif",
            'lora': "'Lora', Georgia, serif"
        };
        return fontMap[fontType] || fontMap['serif'];
    },

    updateFontFamily(fontType) {
        this.settings.fontFamily = fontType || 'sans-serif';
        const fontCss = this.getFontFamilyCss(this.settings.fontFamily);
        const viewport = document.getElementById('viewer') || document.getElementById('reader-viewport');
        if (viewport) {
            viewport.style.setProperty('--reader-font-family', fontCss);
        }
        localStorage.setItem('dreader_font', this.settings.fontFamily);
        this.syncDisplayPopoverState();
        this.applyRenditionTheme();
        if (this.rendition) {
            try {
                const contents = this.rendition.getContents();
                contents.forEach(c => this.injectIframeStyles(c));
            } catch (e) { }
        }
        this.saveSettings();
    },

    getContentWidthConfig() {
        const widthConfig = {
            standard: { viewerMax: '820px', bodyMax: '820px', padding: '44px clamp(24px, 4vw, 56px) 160px', columns: 1 },
            wide: { viewerMax: '1040px', bodyMax: '1040px', padding: '44px clamp(24px, 4.5vw, 64px) 160px', columns: 1 },
            extra: { viewerMax: '1320px', bodyMax: '1320px', padding: '44px clamp(24px, 4.5vw, 64px) 160px', columns: 1 },
            full: { viewerMax: '96vw', bodyMax: '94vw', padding: '44px clamp(24px, 4vw, 56px) 160px', columns: 1 },
            columns: { viewerMax: '1420px', bodyMax: '1380px', padding: '44px 48px 160px', columns: 2 }
        };
        return widthConfig[this.settings.contentWidth || 'wide'] || widthConfig.wide;
    },

    setContentWidth(widthMode) {
        this.settings.contentWidth = widthMode || 'wide';
        localStorage.setItem('dreader_content_width', this.settings.contentWidth);
        const cfg = this.getContentWidthConfig();
        document.documentElement.style.setProperty('--reader-max-width', cfg.viewerMax);
        const viewport = document.getElementById('viewer') || document.getElementById('reader-viewport');
        if (viewport) {
            viewport.style.setProperty('--reader-max-width', cfg.viewerMax);
        }

        const select = document.getElementById('selectContentWidth');
        if (select) select.value = this.settings.contentWidth;
        this.syncDisplayPopoverState();

        this.applyRenditionTheme();
        if (this.rendition) {
            try {
                const contents = this.rendition.getContents();
                contents.forEach(c => this.injectIframeStyles(c));
                this.rendition.resize();
            } catch (e) { }
        }
    },

    async saveSettings() {
        try {
            await fetch('/api/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    theme: this.settings.theme,
                    fontSize: this.settings.fontSize,
                    fontFamily: this.settings.fontFamily,
                    lineHeight: this.settings.lineHeight,
                    ttsRate: this.settings.ttsRate,
                    ttsPitch: this.settings.ttsPitch,
                    ttsVolume: this.settings.ttsVolume,
                    voiceUri: this.settings.voiceUri,
                    voiceName: this.settings.voiceName,
                    voiceLang: this.settings.voiceLang || 'vi-VN',
                    autoScroll: this.settings.autoScroll,
                    autoContinue: this.settings.autoContinue,
                    highlightEnabled: this.settings.highlightEnabled,
                    flowMode: this.readMode,
                    contentWidth: this.settings.contentWidth,
                })
            });
        } catch (e) {
            console.error('Save settings error', e);
        }
    },

    async loadBook(bookId, autoPlayTts = false) {
        // 1. Dọn dẹp triệt để TTS và bộ nhớ sách cũ trước khi nạp sách mới
        if (window.TTSEngine && typeof window.TTSEngine.hardReset === 'function') {
            window.TTSEngine.hardReset();
        } else if (typeof TTS !== 'undefined' && TTS.stop) {
            TTS.stop();
        }

        try {
            if (this.rendition) {
                this.rendition.destroy();
                this.rendition = null;
            }
            if (this.bookData) {
                this.bookData.destroy();
                this.bookData = null;
            }
        } catch (e) {
            console.warn('Lỗi giải phóng sách cũ:', e);
        }

        this.bookId = bookId;
        this.sessionStartTime = Date.now();
        this.currentCfi = '';
        this.currentHref = '';

        const viewer = document.getElementById('viewer');
        if (!viewer) return;
        viewer.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-secondary);gap:0.75rem;font-size:0.95rem;"><i class="ri-loader-4-line ri-spin" style="font-size:1.75rem;color:var(--accent);"></i>Đang nạp nội dung sách...</div>';

        // Show TTS bar
        const ttsBar = document.getElementById('ttsBar');
        if (ttsBar) ttsBar.classList.remove('tts-hidden');

        // Làm ấm kết nối giọng đọc Neural ở nền để khi bấm Play hoặc đổi giọng phát nhanh hơn
        if (typeof TTSEngine !== 'undefined' && TTSEngine.warmup) {
            TTSEngine.warmup();
        }

        try {
            const res = await fetch(`/api/books/${bookId}`);
            if (!res.ok) throw new Error('Không thể tải thông tin sách');
            this.book = await res.json();

            const titleElem = document.getElementById('currentBookTitle');
            if (titleElem) {
                titleElem.textContent = this.book.title;
                titleElem.title = this.book.title;
            }

            this.currentChapterTitle = this.book.chapterTitle || '';

            const topBar = document.getElementById('topReadingProgress');
            if (topBar && this.book?.progressPercentage) {
                topBar.style.width = `${Number(this.book.progressPercentage).toFixed(1)}%`;
            }

            const ttsLabel = document.getElementById('ttsBookLabel');
            if (ttsLabel) ttsLabel.textContent = this.book.title;

            // Load EPUB as ArrayBuffer
            const resFile = await fetch(`/api/books/${bookId}/file`);
            if (!resFile.ok) throw new Error('Không thể tải tệp EPUB từ server');
            const arrayBuffer = await resFile.arrayBuffer();

            const ePubFactory = (typeof ePub === 'function') ? ePub : (window.ePub?.default ?? window.ePub);
            this.bookData = ePubFactory(arrayBuffer);

            viewer.innerHTML = '';

            await this.buildRendition(viewer);

            // Navigate to saved CFI or start
            const targetCfi = this.book.currentCfi?.trim() || undefined;
            await this.rendition.display(targetCfi);

            // Load TOC
            this.loadAndRenderToc();

            // Load bookmarks
            this.loadBookmarks();

            // Generate locations for progress % & tạo bí danh spineByHref chống lỗi No Section Found
            this.bookData.ready
                .then(() => {
                    if (this.bookData?.spine?.spineItems) {
                        this.bookData.spine.spineItems.forEach((si, idx) => {
                            if (si.href) {
                                const raw = si.href;
                                const base = raw.split('/').pop();
                                const decoded = decodeURI(raw);
                                const decodedBase = decodeURI(base);
                                this.bookData.spine.spineByHref[raw] = idx;
                                this.bookData.spine.spineByHref[base] = idx;
                                this.bookData.spine.spineByHref[decoded] = idx;
                                this.bookData.spine.spineByHref[decodedBase] = idx;
                                this.bookData.spine.spineByHref['OEBPS/' + base] = idx;
                                this.bookData.spine.spineByHref['OPS/' + base] = idx;
                                this.bookData.spine.spineByHref['/' + raw] = idx;
                                this.bookData.spine.spineByHref['./' + raw] = idx;
                            }
                        });
                    }
                    return this.bookData.locations.generate(1000);
                })
                .then(() => this.updateProgressFromLocation())
                .catch(() => { });

            this.bindRenditionEvents();

            // Setup MediaSession
            this.setupMediaSession();

            if (autoPlayTts) {
                setTimeout(() => {
                    TTSEngine.start();
                }, 800);
            }

        } catch (err) {
            console.error(err);
            viewer.innerHTML = `<div style="color:var(--danger);padding:2rem;text-align:center;"><i class="ri-error-warning-line" style="font-size:2rem;display:block;margin-bottom:1rem;"></i>Lỗi nạp sách: ${err.message}</div>`;
        }
    },

    /**
     * Làm sạch và đồng bộ cấu trúc HTML từ bất kỳ nguồn EPUB nào
     * @param {string} rawHtml - Chuỗi HTML thô trích xuất từ file EPUB
     * @returns {string} - Chuỗi HTML sạch, chuẩn hóa cho việc đọc chữ
     */
    normalizeEpubContent(rawHtml) {
        if (!rawHtml || typeof rawHtml !== 'string') return rawHtml || '';

        // 1. Chuyển đổi các thẻ <br><br> liên tiếp (thường gặp ở EPUB truyện chữ) thành thẻ đóng/mở <p>
        let preProcessed = rawHtml.replace(/(<br\s*\/?>\s*){2,}/gi, '</p><p>');

        const parser = new DOMParser();
        const doc = parser.parseFromString(preProcessed, 'text/html');

        // 2. Xóa toàn bộ thẻ gây nhiễu giao diện từ file EPUB gốc
        const forbiddenTags = doc.querySelectorAll('style, link, meta, script, font, center');
        forbiddenTags.forEach(tag => {
            if (tag.tagName.toLowerCase() === 'font' || tag.tagName.toLowerCase() === 'center') {
                // Giữ lại chữ bên trong thẻ <font> hoặc <center>, chỉ xóa vỏ thẻ
                tag.replaceWith(...tag.childNodes);
            } else {
                tag.remove();
            }
        });

        // 3. Xóa sạch inline style, class, id, face, size trên TẤT CẢ các phần tử
        const allElements = doc.body.querySelectorAll('*');
        const attrsToRemove = ['style', 'class', 'face', 'size', 'color', 'align', 'bgcolor', 'width'];

        allElements.forEach(el => {
            attrsToRemove.forEach(attr => el.removeAttribute(attr));

            // Chuyển các thẻ <div> chứa text đơn thuần thành thẻ <p> để đồng bộ khoảng cách đoạn
            if (el.tagName.toLowerCase() === 'div' && !el.querySelector('p, div, h1, h2, h3, table')) {
                const p = doc.createElement('p');
                p.innerHTML = el.innerHTML;
                el.replaceWith(p);
            }
        });

        // 4. Loại bỏ các đoạn văn rỗng và khoảng trắng thừa (&nbsp; đầu dòng không đồng nhất)
        doc.body.querySelectorAll('p, span').forEach(el => {
            // Xóa khoảng trắng cứng (\u00A0) và dấu cách thừa ở đầu/cuối đoạn
            const cleanText = el.textContent.replace(/^[\s\u00A0\u3000]+|[\s\u00A0\u3000]+$/g, '');
            // Giữ lại span/p nếu có ảnh/svg HOẶC có id/name dùng làm anchor chuyển chương
            if (!cleanText && !el.querySelector('img, svg') && !el.id && !el.getAttribute('name')) {
                el.remove();
            } else if (el.children.length === 0 && cleanText) {
                el.textContent = cleanText;
            }
        });

        // 5. Nhận diện tự động tiêu đề chương nếu file EPUB không dùng thẻ <h1>/<h2>
        const firstParagraph = doc.body.querySelector('p');
        if (firstParagraph && /^(Chương|Hồi|Quyển|Chapter)\s+\d+/i.test(firstParagraph.textContent.trim())) {
            const h2 = doc.createElement('h2');
            h2.className = 'chapter-title';
            h2.textContent = firstParagraph.textContent.trim();
            firstParagraph.replaceWith(h2);
        } else {
            const existingHeading = doc.body.querySelector('h1, h2, h3');
            if (existingHeading) {
                existingHeading.classList.add('chapter-title');
            }
        }

        return doc.body.innerHTML;
    },

    async buildRendition(viewer) {
        const flow = this.readMode || 'scrolled-doc';
        document.getElementById('readerView')?.setAttribute('data-read-mode', flow);
        this.rendition = this.bookData.renderTo('viewer', {
            manager: 'default',
            flow: flow,
            width: '100%',
            height: '100%',
            ...(flow === 'paginated' ? { spread: 'auto' } : {})
        });

        // Hook xử lý nội dung chương trước và khi render lên màn hình
        this.rendition.hooks.content.register((contents) => {
            // 1. Xóa toàn bộ thẻ style/link trong head của iframe EPUB gốc
            try {
                contents.document.head.querySelectorAll('link[rel="stylesheet"], style').forEach(el => el.remove());
            } catch (e) { }

            // 2. Làm sạch và chuẩn hóa toàn bộ HTML từ EPUB (lột style, font rác, br br, &nbsp;)
            try {
                if (contents.document.body) {
                    contents.document.body.innerHTML = this.normalizeEpubContent(contents.document.body.innerHTML);
                }
            } catch (e) {
                console.error('Lỗi chuẩn hóa nội dung EPUB:', e);
            }

            // 3. Bơm hệ thống CSS Variables & phông chữ chuẩn vào iframe
            this.injectIframeStyles(contents);

            // 4. Gắn các sự kiện cuộn, chuột và bàn phím tương tác
            this.attachIframeInteractions(contents);
        });

        this.applyRenditionTheme();
    },

    /** Gắn tương tác cuộn, phím tắt và chỉ báo tiến độ vào iframe */
    attachIframeInteractions(contents) {
        if (!contents || !contents.window || !contents.document) return;

        let lastIframeScrollY = 0;
        contents.window.addEventListener('scroll', () => {
            if (App.currentView !== 'readerView') return;
            const currentY = contents.window.scrollY;
            const isScrollingDown = currentY > lastIframeScrollY && currentY > 60;
            this.handleTopBarsVisibility(isScrollingDown);

            // Cập nhật Reading Progress Bar mỏng trên đầu màn hình theo độ cuộn chương
            const scrollHeight = contents.document.body.scrollHeight - contents.window.innerHeight;
            if (scrollHeight > 0) {
                const scrollPct = Math.min(100, Math.max(0, (currentY / scrollHeight) * 100));
                const topBar = document.getElementById('topReadingProgress');
                if (topBar) {
                    topBar.style.width = `${scrollPct.toFixed(1)}%`;
                }
            }

            // Đồng bộ tên chương đang đọc và vị trí TOC khi cuộn
            clearTimeout(this._scrollTocSyncTimer);
            this._scrollTocSyncTimer = setTimeout(() => {
                this.syncTocActiveState();
            }, 180);

            lastIframeScrollY = currentY;
        }, { passive: true });

        contents.document.addEventListener('mousemove', (e) => {
            if (App.currentView !== 'readerView') return;
            if (e.clientY < 60) {
                this.handleTopBarsVisibility(false);
            }
        });

        contents.document.addEventListener('keydown', (e) => this.handleKeyNavigation(e));
    },

    /** Điều khiển ẩn/hiện thanh Header và Toolbar khi cuộn đọc */
    handleTopBarsVisibility(hide) {
        if (this.zenMode && !hide) return;
        const topBars = document.querySelectorAll('.app-header, .reader-toolbar');
        topBars.forEach(bar => {
            bar.classList.toggle('top-bars-hidden', !!hide);
        });
    },

    /** Cuộn trang mượt mà theo tỷ lệ chiều cao (mặc định 85%) */
    scrollPage(direction = 1) {
        try {
            const contents = this.rendition?.getContents();
            if (contents && contents.length > 0) {
                const win = contents[0].window;
                const amount = win.innerHeight * 0.85 * direction;
                win.scrollBy({ top: amount, behavior: 'smooth' });
                return;
            }
        } catch (e) { }
        window.scrollBy({ top: window.innerHeight * 0.85 * direction, behavior: 'smooth' });
    },

    /** Xử lý phím tắt chuyên dụng cho việc đọc sách */
    handleKeyNavigation(e) {
        if (App.currentView !== 'readerView') return;
        const tag = (document.activeElement?.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

        switch (e.key) {
            case 'ArrowLeft':
                e.preventDefault();
                this.prevPage();
                break;
            case 'ArrowRight':
                e.preventDefault();
                this.nextPage();
                break;
            case ' ':
                e.preventDefault();
                if (typeof TTSEngine !== 'undefined' && (TTSEngine.status === 'PLAYING' || TTSEngine.status === 'PAUSED')) {
                    TTSEngine.togglePlayPause();
                } else {
                    this.scrollPage(e.shiftKey ? -1 : 1);
                }
                break;
            case 'b':
            case 'B':
                e.preventDefault();
                this.addBookmark();
                break;
            case 'm':
            case 'M':
                e.preventDefault();
                document.getElementById('tocSidebar')?.classList.toggle('active');
                break;
            case 'f':
            case 'F':
                e.preventDefault();
                this.toggleFullscreen();
                break;
            case 'z':
            case 'Z':
                e.preventDefault();
                this.toggleZenMode();
                break;
            case 'Escape':
                document.getElementById('tocSidebar')?.classList.remove('active');
                if (this.zenMode) this.exitZenMode();
                break;
        }
    },

    /** Thu gọn / Mở rộng thanh Audio khi người dùng muốn đọc chữ tĩnh */
    toggleAudioBarMinimize(forceState) {
        const ttsBar = document.getElementById('ttsBar');
        if (!ttsBar) return;
        const isMin = typeof forceState === 'boolean' ? forceState : !ttsBar.classList.contains('minimized');
        ttsBar.classList.toggle('minimized', isMin);
        localStorage.setItem('dreader_audio_minimized', isMin ? 'true' : 'false');

        const miniBtn = document.getElementById('btnToggleMiniAudio');
        if (miniBtn) {
            miniBtn.innerHTML = isMin
                ? '<i class="ri-headphone-line"></i>'
                : '<i class="ri-arrow-down-s-line"></i>';
            miniBtn.title = isMin ? 'Mở rộng thanh Audio (🎧)' : 'Thu gọn thanh Audio';
        }
    },

    /** Rebuild rendition when read mode changes (preserves CFI position) */
    async rebuildRendition() {
        const saveCfi = this.currentCfi;
        const viewer = document.getElementById('viewer');
        if (!viewer || !this.bookData) return;

        if (this.rendition) {
            try { this.rendition.destroy(); } catch (e) { }
        }
        viewer.innerHTML = '';

        await this.buildRendition(viewer);
        await this.rendition.display(saveCfi || undefined);

        this.loadAndRenderToc();
        this.bindRenditionEvents();
    },

    bindRenditionEvents() {
        if (!this.rendition) return;

        this.rendition.on('relocated', (location) => {
            this.currentCfi = location.start.cfi;
            this.updateProgressFromLocation();
            this.debouncedSaveProgress();

            if (this.currentHref !== location.start.href) {
                this.currentHref = location.start.href;
                if (typeof location.start.index !== 'undefined' && location.start.index > 0) {
                    this._lastClickedSpineIndex = location.start.index;
                }
                this.syncTocActiveState();
                if (!this._isNavigatingChapter && typeof TTSEngine !== 'undefined' && !this.isTtsNavigating) {
                    TTSEngine.invalidateSentenceCache?.();
                    TTSEngine.clearAudioBlobCache?.();
                    if (TTSEngine.status === 'PLAYING' || TTSEngine.status === 'LOADING') {
                        TTSEngine.onPageNavigated();
                    } else if (TTSEngine.status === 'PAUSED') {
                        TTSEngine.stop();
                    }
                }
            } else {
                this.syncTocActiveState();
            }
        });

        this.rendition.on('click', (e, contents) => this.handleReaderClick(e, contents));
    },

    /** Inject font / theme styles into the EPUB iframe */
    injectIframeStyles(contents) {
        const theme = this.settings.theme || 'dark';
        const t = this.THEME_MAP[theme] || this.THEME_MAP.dark;
        const fontFamily = this.getFontFamilyCss(this.settings.fontFamily);
        const cfg = this.getContentWidthConfig();

        // Nhúng phông chữ Google Fonts trực tiếp vào head của iframe
        const fontLinkId = 'dreader-google-fonts';
        if (!contents.document.getElementById(fontLinkId)) {
            const fontLink = contents.document.createElement('link');
            fontLink.id = fontLinkId;
            fontLink.rel = 'stylesheet';
            fontLink.href = 'https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:ital,wght@0,400;0,500;0,600;1,400&family=Literata:ital,opsz,wght@0,7..72,400;0,7..72,600;1,7..72,400&family=Lora:ital,wght@0,400;0,600;1,400&family=Merriweather:ital,wght@0,400;0,700;1,400&display=swap';
            contents.document.head.appendChild(fontLink);
        }

        contents.document.body.classList.add('reader-content');
        if (cfg.columns === 2) {
            contents.document.body.classList.add('two-column');
        } else {
            contents.document.body.classList.remove('two-column');
        }

        // Bơm stylesheet hoàn chỉnh với CSS Variables & ÉP ĐỒNG BỘ 100%
        const styleId = 'dreader-injected-styles';
        let styleEl = contents.document.getElementById(styleId);
        if (!styleEl) {
            styleEl = contents.document.createElement('style');
            styleEl.id = styleId;
            contents.document.head.appendChild(styleEl);
        }

        const isPaginated = (this.readMode === 'paginated');
        const bodyWidthRule = isPaginated ? '100%' : 'min(var(--reader-max-width), 100%)';
        const bodyPaddingRule = isPaginated ? '28px 40px 96px 40px' : cfg.padding;
        const scrollThumb = (theme === 'dark') ? 'rgba(148, 163, 184, 0.25)' : 'rgba(15, 23, 42, 0.22)';
        const scrollThumbHover = (theme === 'dark') ? 'rgba(148, 163, 184, 0.45)' : 'rgba(15, 23, 42, 0.4)';

        styleEl.textContent = `
            :root, html, body {
                --reader-font-family: ${fontFamily};
                --reader-font-size: ${this.settings.fontSize || 22}px;
                --reader-line-height: ${this.settings.lineHeight || 1.8};
                --reader-para-spacing: 0.9em;
                --reader-max-width: ${cfg.bodyMax};
                --reader-text-indent: 1.5em;
                --reader-bg: ${t.bg};
                --reader-text: ${t.text};
                --reader-heading: ${t.heading};
                --tts-highlight-bg: ${t.highlight};
            }
            html {
                box-sizing: border-box !important;
                background-color: var(--reader-bg) !important;
                color: var(--reader-text) !important;
                width: 100% !important;
                max-width: 100% !important;
                margin: 0 !important;
                padding: 0 !important;
                overflow-x: hidden !important;
            }
            body {
                box-sizing: border-box !important;
                background-color: var(--reader-bg) !important;
                color: var(--reader-text) !important;
                font-family: var(--reader-font-family) !important;
                font-size: var(--reader-font-size) !important;
                line-height: var(--reader-line-height) !important;
                width: 100% !important;
                max-width: ${bodyWidthRule} !important;
                margin: 0 auto !important;
                padding: ${bodyPaddingRule} !important;
                overflow-x: hidden !important;
                word-wrap: break-word !important;
                overflow-wrap: break-word !important;
            }
            body.two-column {
                column-count: 2 !important;
                column-gap: 60px !important;
                column-rule: 1px solid ${t.border} !important;
            }
            body *:not(h1):not(h2):not(h3):not(.tts-karaoke-highlight) {
                font-family: inherit !important;
                font-size: inherit !important;
                line-height: inherit !important;
                color: inherit !important;
                background-color: transparent !important;
            }
            p {
                margin-top: 0 !important;
                margin-bottom: var(--reader-para-spacing) !important;
                text-align: justify !important;
                text-indent: var(--reader-text-indent) !important;
                letter-spacing: 0.01em !important;
            }
            h1, h2, h3, .chapter-title {
                display: block !important;
                font-family: var(--reader-font-family) !important;
                font-size: calc(var(--reader-font-size) * 1.35) !important;
                line-height: 1.4 !important;
                color: var(--reader-heading) !important;
                font-weight: 700 !important;
                text-align: center !important;
                text-indent: 0 !important;
                margin-top: 2rem !important;
                margin-bottom: 1.5rem !important;
                scroll-margin-top: 85px !important;
                padding-top: 16px !important;
                padding-bottom: 0.75rem !important;
                border-bottom: 1px solid ${t.border} !important;
                page-break-before: always !important;
                clear: both !important;
                column-span: all !important;
            }
            img, svg {
                max-width: 100% !important;
                height: auto !important;
                display: block !important;
                margin: 1.5em auto !important;
            }
            a {
                color: var(--reader-heading) !important;
                text-decoration: underline !important;
            }
            .tts-karaoke-highlight {
                background-color: #facc15 !important;
                color: #0f172a !important;
                font-weight: inherit !important; /* Không đổi sang bold để tránh làm giãn chữ rớt dòng */
                border-radius: 4px !important;
                box-shadow: 0 0 0 2px #facc15 !important; /* Dùng box-shadow thay cho padding để không chiếm diện tích DOM */
                transition: background-color 0.2s ease !important;
            }
            ::-webkit-scrollbar {
                width: 7px !important;
                height: 7px !important;
            }
            ::-webkit-scrollbar-track {
                background: transparent !important;
            }
            ::-webkit-scrollbar-thumb {
                background: ${scrollThumb} !important;
                border-radius: 999px !important;
            }
            ::-webkit-scrollbar-thumb:hover {
                background: ${scrollThumbHover} !important;
            }
        `;
    },

    applyRenditionTheme() {
        if (!this.rendition) return;
        const theme = this.settings.theme || 'dark';
        const t = this.THEME_MAP[theme] || this.THEME_MAP.dark;
        const fontFamily = this.getFontFamilyCss(this.settings.fontFamily);
        const cfg = this.getContentWidthConfig();
        const isPaginated = (this.readMode === 'paginated');

        this.rendition.themes.register('custom', {
            'html': {
                'box-sizing': 'border-box !important',
                'background-color': `${t.bg} !important`,
                'color': `${t.text} !important`,
                'width': '100% !important',
                'max-width': '100% !important',
                'margin': '0 !important',
            },
            'body': {
                'box-sizing': 'border-box !important',
                'background-color': `${t.bg} !important`,
                'color': `${t.text} !important`,
                'font-family': `${fontFamily} !important`,
                'font-size': `${this.settings.fontSize || 22}px !important`,
                'line-height': `${this.settings.lineHeight || 1.8} !important`,
                'width': '100% !important',
                'max-width': `${isPaginated ? '100%' : cfg.bodyMax} !important`,
                'margin': '0 auto !important',
                'padding': `${isPaginated ? '28px 40px 96px 40px' : cfg.padding} !important`,
                'overflow-x': 'hidden !important',
                'word-wrap': 'break-word !important',
                'overflow-wrap': 'break-word !important',
            },
            'body *:not(h1):not(h2):not(h3):not(.tts-karaoke-highlight)': {
                'color': `${t.text} !important`,
                'background': 'transparent !important',
                'max-width': '100% !important',
                'box-sizing': 'border-box !important',
                'word-wrap': 'break-word !important',
                'overflow-wrap': 'break-word !important',
            },
        });
        this.rendition.themes.select('custom');
    },

    setTheme(theme) {
        this.settings.theme = theme;
        document.documentElement.setAttribute('data-theme', theme);
        const viewport = document.getElementById('viewer') || document.getElementById('reader-viewport');
        if (viewport) {
            viewport.setAttribute('data-theme', theme);
        }
        this.syncDisplayPopoverState();
        this.applyRenditionTheme();
        // Re-inject iframe styles for current content
        if (this.rendition) {
            try {
                const contents = this.rendition.getContents();
                contents.forEach(c => this.injectIframeStyles(c));
            } catch (e) { }
        }
    },

    setFontSize(size) {
        this.settings.fontSize = Math.min(40, Math.max(14, size));
        const display = document.getElementById('fontSizeDisplay');
        if (display) display.textContent = `${this.settings.fontSize}px`;
        const viewport = document.getElementById('viewer') || document.getElementById('reader-viewport');
        if (viewport) {
            viewport.style.setProperty('--reader-font-size', `${this.settings.fontSize}px`);
        }
        localStorage.setItem('dreader_size', this.settings.fontSize);
        this.applyRenditionTheme();
        if (this.rendition) {
            try {
                const contents = this.rendition.getContents();
                contents.forEach(c => this.injectIframeStyles(c));
            } catch (e) { }
        }
        this.saveSettings();
    },

    /** Load TOC from backend API with fallback to epub.js navigation */
    async loadAndRenderToc() {
        try {
            if (this.bookId) {
                const res = await fetch(`/api/books/${this.bookId}/toc`);
                if (res.ok) {
                    const apiToc = await res.json();
                    if (Array.isArray(apiToc) && apiToc.length > 2) {
                        const list = apiToc.map(c => ({ label: c.title, href: c.href }));
                        this.renderTocList(list);
                        return;
                    }
                }
            }
        } catch (e) {
            console.warn('Backend TOC fetch failed, falling back to epub.js:', e);
        }

        if (this.bookData?.loaded?.navigation) {
            this.bookData.loaded.navigation
                .then(toc => this.renderToc(toc))
                .catch(() => this.renderToc(null));
        } else {
            this.renderToc(null);
        }
    },

    /** Render Table of Contents with full recursive subitems & fallback */
    async renderToc(toc) {
        // 1. Đệ quy làm phẳng toàn bộ mục lục bao gồm subitems / children lồng nhau
        function flattenItems(items, depth = 0) {
            let list = [];
            if (!items || !items.length) return list;
            items.forEach(it => {
                const label = (it.label || it.title || '').replace(/\s+/g, ' ').trim();
                const href = (it.href || '').trim();
                const sub = it.subitems || it.children || [];
                const hasSub = Array.isArray(sub) && sub.length > 0;

                const isWrapper = hasSub && (/^(mục\s*lục|table\s*of\s*contents|contents|toc|navigation)$/i.test(label) || (depth === 0 && label.length > 50));

                if (!isWrapper && label && href) {
                    list.push({ label, href, id: it.id, depth });
                }

                if (hasSub) {
                    list = list.concat(flattenItems(sub, depth + 1));
                }
            });
            return list;
        }

        let flatList = [];
        if (toc && toc.toc && toc.toc.length > 0) {
            flatList = flattenItems(toc.toc);
        } else if (Array.isArray(toc) && toc.length > 0) {
            flatList = flattenItems(toc);
        }

        // 2. Nếu sau khi làm phẳng vẫn <= 2 mục, tự động quét fallback từ HTML Mục lục hoặc Spine
        if (flatList.length <= 2 && this.bookData) {
            flatList = await this.recoverTocFromSpineOrHtml(flatList);
        }

        this.renderTocList(flatList);
    },

    renderTocList(flatList) {
        const container = document.getElementById('tocList');
        if (!container) return;
        container.innerHTML = '';

        if (!flatList || !flatList.length) {
            container.innerHTML = '<li class="toc-item" style="color:var(--text-muted);">Không có mục lục</li>';
            return;
        }

        // Lọc bỏ các mục bìa/wrapper nếu danh sách có nhiều hơn 2 chương thật
        const realChapters = flatList.filter(it =>
            !/^(mục\s*lục|table\s*of\s*contents|contents|toc|navigation)$/i.test(it.label) &&
            !/(?:titlepage|title-page|cover|biatruoc)/i.test(it.href)
        );
        const listToRender = realChapters.length > 2 ? realChapters : flatList;

        // Lưu lại danh sách chương để dùng cho next/prev chapter
        this.tocChapters = listToRender;

        // Render ra giao diện
        listToRender.forEach((item, idx) => {
            const li = document.createElement('li');
            li.className = 'toc-item';
            li.textContent = item.label;
            li.dataset.href = item.href;
            li.title = item.label;

            li.addEventListener('click', (e) => {
                e.stopPropagation();
                this.navigateToChapter(item, idx);
                document.getElementById('tocSidebar')?.classList.remove('active');
            });
            container.appendChild(li);
        });

        // Đánh dấu active cho chương hiện tại nếu có
        this.syncTocActiveState();

        // 4. Nếu mở sách lần đầu (chưa có CFI lưu) và đang ở trang bìa, tự động nhảy vào Chương 1
        const targetCfi = this.book?.currentCfi?.trim();
        if (!targetCfi && listToRender.length > 0) {
            const firstChap = listToRender.find(it => /(?:chương|hồi|chapter)\s*0*1(?![0-9])/i.test(it.label)) || listToRender[0];
            if (firstChap && firstChap.href) {
                setTimeout(() => {
                    const firstEl = Array.from(container.children).find(el => el.dataset.href === firstChap.href);
                    if (firstEl) {
                        firstEl.click();
                    } else {
                        this.rendition.display(firstChap.href);
                    }
                }, 400);
            }
        }
    },


    async navigateToChapter(item, tocIndex = -1) {
        if (!item || !item.href || !this.rendition) return;

        const wasTtsActive = typeof TTSEngine !== 'undefined'
            && (TTSEngine.status === 'PLAYING' || TTSEngine.status === 'LOADING')
            && !this.isTtsNavigating;

        // Dừng & xóa cache TTS của chương cũ ngay lập tức để không bao giờ đọc nhầm chương cũ
        if (typeof TTSEngine !== 'undefined' && !this.isTtsNavigating) {
            TTSEngine.cancelPendingNavStart?.();
            TTSEngine.invalidateSentenceCache?.();
            TTSEngine.clearAudioBlobCache?.();
            if (TTSEngine.status !== 'IDLE' && TTSEngine.status !== 'STOPPED') {
                TTSEngine.stop();
            }
        }

        this._isNavigatingChapter = true;
        try {
            if (typeof tocIndex === 'number' && tocIndex >= 0) {
                this._currentTocIndex = tocIndex;
            } else if (this.tocChapters) {
                this._currentTocIndex = this.tocChapters.findIndex(c => c.href === item.href);
            }

            this.currentChapterTitle = item.label;

            // Cập nhật active highlight trong sidebar
            const container = document.getElementById('tocList');
            let activeEl = null;
            if (container) {
                container.querySelectorAll('.toc-item').forEach(el => el.classList.remove('active'));
                activeEl = (this._currentTocIndex >= 0 && container.children[this._currentTocIndex])
                    ? container.children[this._currentTocIndex]
                    : container.querySelector(`[data-href="${CSS.escape(item.href)}"]`);
                if (activeEl) {
                    activeEl.classList.add('active');
                    activeEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                }
            }

            window.onDReaderChapterNavigated?.(item.label, item.href, activeEl, this._currentTocIndex);

            const rawHref = item.href;
            const [filePath, hash] = rawHref.split('#');

            // Tìm spine item tương ứng: Ưu tiên so khớp toàn bộ đường dẫn để không nhầm 2/index_split_070 với 1/index_split_070
            const normPath = decodeURIComponent(filePath).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
            let spineItem = this.bookData?.spine?.spineItems?.find(si => {
                if (!si.href) return false;
                const siNorm = decodeURIComponent(si.href).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
                return siNorm === normPath || ('/' + siNorm).endsWith('/' + normPath) || ('/' + normPath).endsWith('/' + siNorm);
            });

            if (!spineItem) {
                const fileBase = normPath.split('/').pop();
                spineItem = this.bookData?.spine?.spineItems?.find(si => {
                    if (!si.href) return false;
                    const siBase = decodeURIComponent(si.href).split('/').pop().toLowerCase();
                    return siBase === fileBase;
                });
            }

            const targetHref = spineItem ? spineItem.href : filePath;
            this._lastClickedSpineIndex = spineItem ? spineItem.index : -1;
            this._lastClickedHref = rawHref;

            // Xác định file hiện tại trong viewport theo toàn bộ đường dẫn
            const currentLoc = this.rendition.currentLocation();
            const currentSpineNorm = currentLoc?.start?.href ? decodeURIComponent(currentLoc.start.href).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() : '';
            const targetNorm = spineItem ? decodeURIComponent(spineItem.href).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() : normPath;

            if (currentSpineNorm !== targetNorm) {
                // Nạp section/file mới
                await this.rendition.display(targetHref);
                this.currentHref = this.rendition.currentLocation()?.start?.href || targetHref;
            }

            // Sau đó cuộn mượt đến đúng vị trí chương (theo hash id hoặc tiêu đề)
            this.scrollToChapterLocation(hash || '', item.label);

            if (typeof TTSEngine !== 'undefined') {
                TTSEngine.invalidateSentenceCache?.();
                if (wasTtsActive && !this.isTtsNavigating) {
                    TTSEngine.scheduleNavStart?.(320);
                }
            }
        } finally {
            this._isNavigatingChapter = false;
        }
    },

    scrollToChapterLocation(hash, chapterTitle) {
        let attempts = 0;
        const tryScroll = () => {
            attempts++;
            const iframes = document.querySelectorAll('#viewer iframe, .epub-container iframe, iframe');
            for (const iframe of iframes) {
                let doc;
                try { doc = iframe.contentDocument || iframe.contentWindow?.document; } catch (e) { continue; }
                if (!doc || !doc.body || doc.body.children.length === 0) continue;

                let targetEl = null;

                // 1. Tìm theo ID (hash id)
                if (hash) {
                    targetEl = doc.getElementById(hash) || doc.querySelector(`[id="${hash}"]`) || doc.querySelector(`[name="${hash}"]`);
                }

                // 2. Nếu không tìm thấy, tìm theo tiêu đề chương (h1, h2, h3, chapter-title)
                if (!targetEl && chapterTitle) {
                    const cleanTitle = chapterTitle.replace(/\s+/g, ' ').trim();
                    const m = cleanTitle.match(/(?:chương|hồi|phần|chapter|tiết)\s*0*(\d+)(?![0-9])/i)
                        || cleanTitle.match(/^0*(\d+)[\s:.\-–—]/);
                    if (m) {
                        const chapNum = m[1];
                        const regex = new RegExp('(?:chương|hồi|phần|chapter|tiết)\\s*0*' + chapNum + '(?![0-9])', 'i');
                        const candidates = doc.querySelectorAll('h1, h2, h3, h4, .chapter-title, p');
                        for (const el of candidates) {
                            if (el.children.length > 5) continue;
                            const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
                            if (text && regex.test(text)) {
                                targetEl = el;
                                break;
                            }
                        }
                    }
                }

                if (targetEl) {
                    targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    const win = iframe.contentWindow || window;
                    setTimeout(() => {
                        try { win.scrollBy({ top: -85, behavior: 'instant' }); } catch (e) { }
                    }, 80);
                    return true;
                }
            }

            if (attempts < 16) {
                setTimeout(tryScroll, 100);
            }
            return false;
        };

        setTimeout(tryScroll, 60);
    },

    async recoverTocFromSpineOrHtml(existingList) {
        const result = [];
        const seenHrefs = new Set();
        const add = (label, href) => {
            const l = (label || '').replace(/\s+/g, ' ').trim();
            const h = (href || '').trim();
            if (!l || !h || seenHrefs.has(h + '_' + l)) return;
            seenHrefs.add(h + '_' + l);
            result.push({ label: l, href: h });
        };

        const spineItems = this.bookData?.spine?.spineItems;
        if (!spineItems || !spineItems.length) return existingList;

        // Quét các file HTML Mục lục trong spine
        const tocCandidates = spineItems.filter((item, idx) =>
            idx < 6 || /toc|mucluc|muc-luc|contents|nav/i.test(item.href || '') || /toc|contents|nav/i.test(item.idref || '')
        );

        for (const sec of tocCandidates) {
            try {
                let doc = null;
                try {
                    doc = await this.bookData.load(sec.href);
                } catch (e) {
                    doc = await sec.load(this.bookData.load.bind(this.bookData));
                }
                const root = doc?.ownerDocument || doc;
                if (!root) continue;
                const links = root.querySelectorAll('a[href]');
                if (links.length > 3) {
                    const secDir = sec.href.includes('/') ? sec.href.substring(0, sec.href.lastIndexOf('/') + 1) : '';
                    links.forEach(a => {
                        const rawHref = a.getAttribute('href');
                        const text = (a.textContent || '').trim();
                        if (!rawHref || rawHref.startsWith('http') || rawHref.startsWith('mailto:') || !text) return;

                        let resolvedHref = rawHref;
                        if (!rawHref.startsWith('/') && !rawHref.startsWith('#') && secDir) {
                            const parts = (secDir + rawHref).split('/');
                            const stack = [];
                            for (const p of parts) {
                                if (p === '.' || p === '') continue;
                                if (p === '..') stack.pop();
                                else stack.push(p);
                            }
                            resolvedHref = stack.join('/');
                        } else if (rawHref.startsWith('#')) {
                            resolvedHref = sec.href + rawHref;
                        }
                        add(text, resolvedHref);
                    });
                    if (result.length > 3) return result;
                }
            } catch (e) { }
        }

        // Quét từng section trong spine theo thứ tự
        if (result.length <= 2 && spineItems.length > 1) {
            for (let i = 0; i < Math.min(spineItems.length, 1000); i++) {
                const sec = spineItems[i];
                let title = '';
                try {
                    let doc = null;
                    try {
                        doc = await this.bookData.load(sec.href);
                    } catch (e) {
                        doc = await sec.load(this.bookData.load.bind(this.bookData));
                    }
                    const root = doc?.ownerDocument || doc;
                    if (root) {
                        const firstHeading = root.querySelector('h1, h2, h3, title, .chapter-title');
                        if (firstHeading && firstHeading.textContent.trim()) {
                            title = firstHeading.textContent.replace(/\s+/g, ' ').trim();
                        }
                    }
                } catch (e) { }
                if (!title || title.toLowerCase() === 'untitled') {
                    title = `Chương ${i + 1}`;
                }
                add(title, sec.href);
            }
        }

        return result.length > existingList.length ? result : existingList;
    },

    syncTocActiveState() {
        const tocItems = Array.from(document.querySelectorAll('#tocList .toc-item'));
        if (!tocItems.length) return;

        // 1. Thử nhận diện chương theo vị trí cuộn thực tế trong iframe
        const iframe = document.querySelector('#viewer iframe, .epub-container iframe, iframe');
        const doc = iframe ? (iframe.contentDocument || iframe.contentWindow?.document) : null;
        const win = iframe ? (iframe.contentWindow || window) : window;

        if (doc && doc.body) {
            const scrollY = win.scrollY || doc.documentElement.scrollTop || doc.body.scrollTop || 0;
            const headings = Array.from(doc.querySelectorAll('h1, h2, h3, .chapter-title, [id^="filepos"]'));
            let currentHeading = null;

            for (const h of headings) {
                const top = h.offsetTop || (h.getBoundingClientRect().top + scrollY);
                if (top <= scrollY + 120) {
                    currentHeading = h;
                } else {
                    break;
                }
            }

            if (currentHeading) {
                const hId = currentHeading.id || currentHeading.getAttribute('name');
                if (hId) {
                    const matchedById = tocItems.find(li => (li.dataset.href || '').includes('#' + hId));
                    if (matchedById) {
                        tocItems.forEach(li => li.classList.toggle('active', li === matchedById));
                        this.currentChapterTitle = matchedById.textContent.trim();
                        this._currentTocIndex = tocItems.indexOf(matchedById);
                        return;
                    }
                }

                const hText = (currentHeading.textContent || '').replace(/\s+/g, ' ').trim();
                const mNum = hText.match(/(?:chương|hồi|phần|chapter|tiết)\s*0*(\d+)(?![0-9])/i);
                if (mNum) {
                    const chapNum = mNum[1];
                    const regex = new RegExp('(?:chương|hồi|phần|chapter|tiết)\\s*0*' + chapNum + '(?![0-9])', 'i');
                    const matchedByNum = tocItems.find(li => regex.test(li.textContent || ''));
                    if (matchedByNum) {
                        tocItems.forEach(li => li.classList.toggle('active', li === matchedByNum));
                        this.currentChapterTitle = matchedByNum.textContent.trim();
                        this._currentTocIndex = tocItems.indexOf(matchedByNum);
                        return;
                    }
                }
            }
        }

        // 2. Giữ nguyên chương đã chọn gần nhất nếu vẫn trong cùng file
        if (typeof this._currentTocIndex === 'number' && this._currentTocIndex >= 0 && tocItems[this._currentTocIndex]) {
            const curItem = tocItems[this._currentTocIndex];
            const itemBase = (curItem.dataset.href || '').split('#')[0].split('/').pop().toLowerCase();
            const curBase = (this.currentHref || '').split('#')[0].split('/').pop().toLowerCase();
            if (itemBase === curBase) {
                tocItems.forEach(li => li.classList.toggle('active', li === curItem));
                this.currentChapterTitle = curItem.textContent.trim();
                return;
            }
        }

        // 3. Fallback: khớp theo file href
        if (this.currentHref) {
            const baseHref = this.currentHref.split('#')[0].split('/').pop().toLowerCase();
            const matched = tocItems.find(li => {
                const liBase = (li.dataset.href || '').split('#')[0].split('/').pop().toLowerCase();
                return liBase === baseHref;
            });
            if (matched) {
                tocItems.forEach(li => li.classList.toggle('active', li === matched));
                this.currentChapterTitle = matched.textContent.trim();
                this._currentTocIndex = tocItems.indexOf(matched);
            }
        }
    },

    /** Load bookmarks from API */
    async loadBookmarks() {
        try {
            const res = await fetch(`/api/bookmarks/book/${this.bookId}`);
            if (res.ok) {
                this.bookmarks = await res.json();
                this.renderBookmarks();
            }
        } catch (e) {
            console.error('Failed to load bookmarks', e);
        }
    },

    renderBookmarks() {
        const container = document.getElementById('bookmarkList');
        if (!container) return;
        container.innerHTML = '';

        if (this.bookmarks.length === 0) {
            container.innerHTML = '<li class="toc-item" style="color:var(--text-muted);"><i class="ri-bookmark-line" style="margin-right:0.4rem;"></i>Chưa có dấu trang</li>';
            return;
        }

        this.bookmarks.forEach(bm => {
            const li = document.createElement('li');
            li.className = 'toc-item';
            li.style.display = 'flex';
            li.style.alignItems = 'flex-start';
            li.style.gap = '0.5rem';

            const colorMap = { yellow: '#FBBF24', green: '#34D399', pink: '#F472B6', default: 'var(--accent)' };
            const dotColor = colorMap[bm.color] || colorMap.default;

            li.innerHTML = `
                <span style="width:8px;height:8px;border-radius:50%;background:${dotColor};flex-shrink:0;margin-top:0.4rem;"></span>
                <div style="flex:1;min-width:0;">
                    <div style="font-weight:600;font-size:0.85rem;">${App.escapeHtml(bm.name)}</div>
                    ${bm.chapterTitle ? `<div style="font-size:0.72rem;color:var(--text-muted);">${App.escapeHtml(bm.chapterTitle)}</div>` : ''}
                    ${bm.selectedText ? `<div style="font-size:0.72rem;color:var(--text-secondary);font-style:italic;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;">"${App.escapeHtml(bm.selectedText.substring(0, 60))}…"</div>` : ''}
                </div>
                <button class="btn-close-toc" style="flex-shrink:0;" title="Xóa dấu trang">
                    <i class="ri-delete-bin-line" style="color:var(--danger);"></i>
                </button>
            `;

            li.addEventListener('click', () => this.rendition?.display(bm.cfi));

            li.querySelector('button')?.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (confirm('Xóa dấu trang này?')) {
                    await fetch(`/api/bookmarks/${bm.id}`, { method: 'DELETE' });
                    this.loadBookmarks();
                }
            });

            container.appendChild(li);
        });
    },

    async addBookmark() {
        if (!this.currentCfi || !this.bookId) return;

        const name = prompt('Nhập tên cho dấu trang:', 'Dấu trang mới');
        if (!name) return;

        const chapterTitle = document.querySelector('#tocList .toc-item.active')?.textContent?.trim() || '';

        // Grab the first visible sentence as selectedText
        let selectedText = '';
        try {
            const contents = this.rendition?.getContents();
            if (contents?.length) {
                const body = contents[0].document.body;
                selectedText = (body?.innerText || '').trim().substring(0, 150);
            }
        } catch (e) { }

        try {
            await fetch('/api/bookmarks', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    bookId: this.bookId,
                    name,
                    cfi: this.currentCfi,
                    chapterTitle,
                    selectedText,
                    color: 'yellow',
                })
            });
            App.showToast('Đã thêm dấu trang!', 'success');
            this.loadBookmarks();
            // Switch to bookmark tab
            document.getElementById('tabBookmark')?.click();
            document.getElementById('tocSidebar')?.classList.add('active');
        } catch (e) {
            App.showToast('Lỗi thêm dấu trang', 'error');
        }
    },

    getActiveIframeDoc() {
        try {
            const contents = this.rendition?.getContents();
            if (contents && contents.length > 0) {
                const normalize = (p) => {
                    if (!p) return '';
                    try {
                        return decodeURIComponent(p.split('#')[0]).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
                    } catch (e) {
                        return p.split('#')[0].replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
                    }
                };
                const curNorm = normalize(this.currentHref);
                const curBase = curNorm.split('/').pop();

                if (curNorm) {
                    const matched = contents.find(c => {
                        const docText = c?.document?.body?.innerText || c?.document?.body?.textContent || '';
                        if (!docText.trim()) return false;
                        const sNorm = normalize(c?.section?.href || '');
                        if (!sNorm) return false;
                        return sNorm === curNorm
                            || ('/' + sNorm).endsWith('/' + curNorm)
                            || ('/' + curNorm).endsWith('/' + sNorm)
                            || (curBase && sNorm.split('/').pop() === curBase);
                    });
                    if (matched && matched.document) return matched.document;
                }

                for (let i = contents.length - 1; i >= 0; i--) {
                    const c = contents[i];
                    const docText = c?.document?.body?.innerText || c?.document?.body?.textContent || '';
                    if (docText.trim()) return c.document;
                }
            }
        } catch (e) { }

        try {
            const iframes = document.querySelectorAll('#viewer iframe, .epub-container iframe');
            for (let i = iframes.length - 1; i >= 0; i--) {
                const doc = iframes[i].contentDocument || iframes[i].contentWindow?.document;
                const docText = doc?.body?.innerText || doc?.body?.textContent || '';
                if (docText.trim()) return doc;
            }
        } catch (e) { }
        return null;
    },

    getCurrentIframeDoc() {
        return this.getActiveIframeDoc();
    },

    /** Click-to-read functionality with 220ms debounce, selection cleaning and DOM normalization */
    handleReaderClick(e, contents = null) {
        try {
            const doc = e?.target?.ownerDocument || contents?.document || this.getActiveIframeDoc();
            if (!doc) return;

            // Bỏ qua nếu người dùng đang bôi đen một đoạn văn dài để tạo Bookmark (nhưng double-click luôn đọc)
            const selection = (doc.defaultView || window).getSelection();
            if ((e.detail || 1) < 2 && selection && selection.toString().trim().length > 25) return;

            // Hủy mọi lệnh tự động đọc sau khi chuyển chương đang chờ
            if (window.TTSEngine && typeof TTSEngine.cancelPendingNavStart === 'function') {
                TTSEngine.cancelPendingNavStart();
            }

            // Chặn việc ấn đúp chuột bắn 2 lệnh start() liên tiếp cách nhau vài chục ms
            if (this.clickReadTimeout) {
                clearTimeout(this.clickReadTimeout);
                this.clickReadTimeout = null;
            }

            const clientX = e.clientX;
            const clientY = e.clientY;
            const targetEl = e.target;

            this.clickReadTimeout = setTimeout(() => {
                this.clickReadTimeout = null;

                // 1. Xóa vệt bôi đen từ do thao tác double-click tạo ra
                try {
                    const sel = (doc.defaultView || window).getSelection();
                    if (sel) sel.removeAllRanges();
                    if (window.getSelection) window.getSelection().removeAllRanges();
                } catch (err) { }

                // 2. Gỡ highlight cũ và normalize() toàn bộ đoạn văn TRƯỚC KHI tính offset click
                if (window.TTSEngine && typeof TTSEngine.clearHighlight === 'function') {
                    TTSEngine.clearHighlight(doc);
                } else if (window.TTSEngine && typeof TTSEngine.removeHighlight === 'function') {
                    TTSEngine.removeHighlight(doc);
                }

                // 3. Lúc này TextNode đã nguyên vẹn 100%, mới lấy tọa độ ký tự nơi click
                this.handleParagraphClickToSpeak(doc, targetEl, clientX, clientY);
            }, 220); // Đợi 220ms để gom cú click đúp thành 1 lần kích hoạt duy nhất
        } catch (err) {
            console.error('Click-to-read error', err);
        }
    },

    handleParagraphClickToSpeak(doc, targetEl, clientX, clientY) {
        try {
            const blockEl = targetEl?.closest?.('p, h1, h2, h3, h4, h5, h6, li, blockquote, div') || targetEl;
            const paragraphText = (blockEl?.innerText || blockEl?.textContent || '').replace(/\s+/g, ' ').trim();

            let node = null, offset = 0;
            if (doc.caretPositionFromPoint) {
                const pos = doc.caretPositionFromPoint(clientX, clientY);
                if (pos) { node = pos.offsetNode; offset = pos.offset; }
            } else if (doc.caretRangeFromPoint) {
                const range = doc.caretRangeFromPoint(clientX, clientY);
                if (range) { node = range.startContainer; offset = range.startOffset; }
            }

            let snippet = '';
            if (node?.nodeType === 3) {
                const rawVal = node.nodeValue || '';
                let sliceStart = offset;
                if (rawVal.slice(offset).trim().length <= 2) {
                    sliceStart = Math.max(0, offset - 25);
                    const spaceIdx = sliceStart > 0 ? rawVal.indexOf(' ', sliceStart) : -1;
                    if (spaceIdx > sliceStart && spaceIdx < offset) {
                        sliceStart = spaceIdx + 1;
                    }
                }
                snippet = rawVal.slice(sliceStart);
                let sibling = node.nextSibling;
                while (snippet.trim().length < 30 && sibling) {
                    snippet += sibling.textContent || '';
                    sibling = sibling.nextSibling;
                }
                snippet = snippet.replace(/\s+/g, ' ').trim();
            }

            const startText = snippet.length > 2 ? snippet : paragraphText.substring(0, 60);
            if (startText.length > 2) {
                TTSEngine.start(startText, paragraphText);
            }
        } catch (err) {
            console.error('Click-to-speak error', err);
        }
    },

    prevPage() {
        this.rendition?.prev();
    },

    nextPage(fromTts = false) {
        if (!this.rendition) return Promise.resolve();
        if (fromTts) this.isTtsNavigating = true;
        return Promise.resolve(this.rendition.next()).finally(() => {
            if (fromTts) this.isTtsNavigating = false;
        });
    },

    prevChapter() {
        if (!this.rendition || !this.bookData) return Promise.resolve(false);

        // 1. Chuyển lùi theo danh sách TOC nếu có
        if (this.tocChapters && this.tocChapters.length > 0) {
            let currentTocIdx = -1;
            if (typeof this._currentTocIndex === 'number' && this._currentTocIndex >= 0) {
                currentTocIdx = this._currentTocIndex;
            } else {
                const activeLi = document.querySelector('#tocList .toc-item.active');
                if (activeLi && activeLi.dataset.href) {
                    currentTocIdx = this.tocChapters.findIndex(c => c.href === activeLi.dataset.href);
                }
            }

            if (currentTocIdx < 0 && this.currentChapterTitle) {
                const cleanCur = this.currentChapterTitle.toLowerCase().trim();
                const curNum = (cleanCur.match(/(?:chương|hồi|chapter)\s*0*(\d+)/i) || [])[1];
                currentTocIdx = this.tocChapters.findIndex(c => (c.label || '').toLowerCase().trim() === cleanCur);
                if (currentTocIdx < 0 && curNum) {
                    currentTocIdx = this.tocChapters.findIndex(c => ((c.label || '').match(/(?:chương|hồi|chapter)\s*0*(\d+)/i) || [])[1] === curNum);
                }
            }

            if (currentTocIdx > 0) {
                const prevItem = this.tocChapters[currentTocIdx - 1];
                return this.navigateToChapter(prevItem, currentTocIdx - 1).then(() => true);
            }
        }

        // 2. Fallback chuyển theo spine
        const loc = this.rendition.currentLocation();
        if (loc?.start && loc.start.index > 0) {
            const prevItem = this.bookData.spine.get(loc.start.index - 1);
            if (prevItem) {
                return Promise.resolve(this.rendition.display(prevItem.href)).then(() => true);
            }
        }
        return Promise.resolve(false);
    },

    nextChapter(fromTts = false) {
        if (!this.rendition || !this.bookData) return Promise.resolve(false);
        if (fromTts) this.isTtsNavigating = true;

        // 1. Chuyển tiếp theo danh sách TOC (áp dụng chuẩn cho cả file gộp nhiều chương và chương đơn)
        if (this.tocChapters && this.tocChapters.length > 0) {
            let currentTocIdx = -1;
            if (typeof this._currentTocIndex === 'number' && this._currentTocIndex >= 0) {
                currentTocIdx = this._currentTocIndex;
            } else {
                const activeLi = document.querySelector('#tocList .toc-item.active');
                if (activeLi && activeLi.dataset.href) {
                    currentTocIdx = this.tocChapters.findIndex(c => c.href === activeLi.dataset.href);
                }
            }

            if (currentTocIdx < 0 && this.currentChapterTitle) {
                const cleanCur = this.currentChapterTitle.toLowerCase().trim();
                const curNum = (cleanCur.match(/(?:chương|hồi|chapter)\s*0*(\d+)/i) || [])[1];
                currentTocIdx = this.tocChapters.findIndex(c => (c.label || '').toLowerCase().trim() === cleanCur);
                if (currentTocIdx < 0 && curNum) {
                    currentTocIdx = this.tocChapters.findIndex(c => ((c.label || '').match(/(?:chương|hồi|chapter)\s*0*(\d+)/i) || [])[1] === curNum);
                }
            }

            if (currentTocIdx >= 0 && currentTocIdx + 1 < this.tocChapters.length) {
                const nextItem = this.tocChapters[currentTocIdx + 1];
                return this.navigateToChapter(nextItem, currentTocIdx + 1)
                    .then(() => true)
                    .finally(() => { if (fromTts) this.isTtsNavigating = false; });
            } else if (currentTocIdx >= this.tocChapters.length - 1) {
                // Đã đọc hết toàn bộ các chương trong mục lục
                if (fromTts) this.isTtsNavigating = false;
                return Promise.resolve(false);
            }
        }

        // 2. Fallback theo spine nếu sách không có TOC
        const spineItems = this.bookData.spine.spineItems;
        const totalSpine = spineItems ? spineItems.length : 0;
        const loc = this.rendition.currentLocation();
        let currentIndex = (loc?.start && typeof loc.start.index !== 'undefined') ? loc.start.index : -1;
        if (currentIndex < 0 && typeof this._lastClickedSpineIndex === 'number') {
            currentIndex = this._lastClickedSpineIndex;
        }

        if (currentIndex >= 0 && currentIndex + 1 < totalSpine) {
            const nextIndex = currentIndex + 1;
            const spineItem = this.bookData.spine.get(nextIndex);
            if (spineItem) {
                this._lastClickedSpineIndex = nextIndex;
                return Promise.resolve(this.rendition.display(spineItem.href))
                    .then(() => true)
                    .finally(() => { if (fromTts) this.isTtsNavigating = false; });
            }
        }

        if (fromTts) this.isTtsNavigating = false;
        return Promise.resolve(false);
    },

    updateProgressFromLocation() {
        if (!this.rendition || !this.bookData) return;
        const loc = this.rendition.currentLocation();
        if (loc?.start) {
            this.currentCfi = loc.start.cfi;

            // Ưu tiên tính tiến độ chính xác theo: (chương hiện tại + 1) / tổng số chương
            let calcPct = null;
            if (this.tocChapters && this.tocChapters.length > 0) {
                let chapIdx = (typeof this._currentTocIndex === 'number' && this._currentTocIndex >= 0)
                    ? this._currentTocIndex
                    : 0;
                const total = this.tocChapters.length;
                calcPct = Math.min(100, Math.max(0, ((chapIdx + 1) / total) * 100));
            }

            if (calcPct != null) {
                this.progressPercentage = Number(calcPct.toFixed(2));
            } else if (this.bookData.locations && this.bookData.locations.length() > 0) {
                const pct = this.bookData.locations.percentageFromCfi(this.currentCfi);
                if (!isNaN(pct)) {
                    this.progressPercentage = Math.min(100, Math.max(0, Number((pct * 100).toFixed(2))));
                }
            }

            const topBar = document.getElementById('topReadingProgress');
            if (topBar) {
                topBar.style.width = `${this.progressPercentage.toFixed(1)}%`;
            }
        }
    },

    debouncedSaveProgress() {
        // 1. Lưu ngay vào localStorage tức thì để không bao giờ bị mất nếu tab/app đóng đột ngột
        if (this.bookId && this.currentCfi) {
            const loc = this.rendition?.currentLocation();
            const chapterIndex = (typeof this._currentTocIndex === 'number' && this._currentTocIndex >= 0)
                ? (this._currentTocIndex + 1)
                : ((loc?.start && typeof loc.start.index !== 'undefined') ? (loc.start.index + 1) : null);
            const activeToc = document.querySelector('#tocList .toc-item.active');
            const chapterTitle = this.currentChapterTitle || activeToc?.textContent?.trim() || '';
            const immediateData = {
                cfi: this.currentCfi,
                percentage: this.progressPercentage,
                chapterTitle,
                chapterIndex,
                updatedAt: Date.now()
            };
            try {
                localStorage.setItem(`dreader_progress_${this.bookId}`, JSON.stringify(immediateData));
            } catch (e) { }
        }

        // 2. Debounce ghi vào MySQL 3500ms để tránh lock DB và spam API
        if (this.saveProgressTimeout) clearTimeout(this.saveProgressTimeout);
        this.saveProgressTimeout = setTimeout(() => this.saveProgress(), 3500);
    },

    flushSaveProgress(isKeepalive = false) {
        if (this.saveProgressTimeout) {
            clearTimeout(this.saveProgressTimeout);
            this.saveProgressTimeout = null;
        }
        this.saveProgress(isKeepalive);
    },

    async saveProgress(isKeepalive = false) {
        if (!this.bookId || !this.currentCfi) return;

        let readingTimeSeconds = 0;
        if (this.sessionStartTime) {
            readingTimeSeconds = Math.floor((Date.now() - this.sessionStartTime) / 1000);
            this.sessionStartTime = Date.now();
        }

        const activeToc = document.querySelector('#tocList .toc-item.active');
        const chapterTitle = this.currentChapterTitle || activeToc?.textContent?.trim() || '';
        const loc = this.rendition?.currentLocation();
        const chapterIndex = (loc?.start && typeof loc.start.index !== 'undefined') ? loc.start.index : null;

        const payload = {
            cfi: this.currentCfi,
            percentage: this.progressPercentage,
            readingTimeSeconds,
            chapterTitle,
            chapterIndex
        };

        try {
            await fetch(`/api/progress/${this.bookId}`, {
                method: 'PUT',
                keepalive: isKeepalive === true,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });

            const indicator = document.getElementById('saveIndicator');
            if (indicator) {
                indicator.style.opacity = '1';
                setTimeout(() => { indicator.style.opacity = '0'; }, 2000);
            }
        } catch (e) {
            console.error('Save progress failed', e);
        }
    },

    // ==========================================
    // BỘ LỌC TỪ & REGEX THAY THẾ (REPLACE RULES)
    // ==========================================
    initReplaceRulesModal() {
        const modal = document.getElementById('modalReplaceRules');
        const btnOpen = document.getElementById('btnOpenReplaceRules');
        const btnClose = document.getElementById('btnCloseReplaceRulesModal');
        const btnCancel = document.getElementById('btnCancelReplaceRules');
        const btnAdd = document.getElementById('btnAddReplaceRule');
        const btnSave = document.getElementById('btnSaveReplaceRules');

        if (!modal) return;

        const closeModal = () => modal.classList.remove('active');
        const openModal = () => {
            this.renderReplaceRulesList();
            modal.classList.add('active');
        };

        btnOpen?.addEventListener('click', openModal);
        btnClose?.addEventListener('click', closeModal);
        btnCancel?.addEventListener('click', closeModal);
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeModal();
        });

        btnAdd?.addEventListener('click', () => {
            const patternInput = document.getElementById('inputReplacePattern');
            const replInput = document.getElementById('inputReplaceReplacement');
            const pattern = patternInput.value.trim();
            const replacement = replInput.value;
            if (!pattern) return;

            const rules = this.getReplaceRules();
            rules.push({ pattern, replacement, flags: 'gi', enabled: true });
            this.setReplaceRules(rules);
            patternInput.value = '';
            replInput.value = '';
            this.renderReplaceRulesList();
        });

        btnSave?.addEventListener('click', async () => {
            const rules = this.getReplaceRules();
            this.settings.replaceRules = JSON.stringify(rules);
            localStorage.setItem('dreader_replace_rules', JSON.stringify(rules));
            await this.saveSettings();
            App.showToast('Đã lưu quy tắc lọc từ thành công!');
            closeModal();
        });
    },

    getReplaceRules() {
        try {
            if (this.settings?.replaceRules) {
                return typeof this.settings.replaceRules === 'string'
                    ? JSON.parse(this.settings.replaceRules)
                    : this.settings.replaceRules;
            }
            const raw = localStorage.getItem('dreader_replace_rules');
            if (raw) return JSON.parse(raw);
        } catch (e) { }
        return [];
    },

    setReplaceRules(rules) {
        if (!this.settings) this.settings = {};
        this.settings.replaceRules = JSON.stringify(rules);
        localStorage.setItem('dreader_replace_rules', JSON.stringify(rules));
    },

    renderReplaceRulesList() {
        const container = document.getElementById('replaceRulesList');
        if (!container) return;
        const rules = this.getReplaceRules();
        if (rules.length === 0) {
            container.innerHTML = '<div style="color:var(--text-muted);font-size:0.85rem;text-align:center;padding:1rem;">Chưa có quy tắc nào. Nhập từ khóa hoặc Regex phía trên để thêm.</div>';
            return;
        }

        container.innerHTML = rules.map((r, i) => `
            <div style="display:flex;align-items:center;justify-content:space-between;padding:0.4rem 0.5rem;border-bottom:1px solid var(--border-color);font-size:0.85rem;">
                <div style="display:flex;align-items:center;gap:0.5rem;overflow:hidden;">
                    <input type="checkbox" ${r.enabled !== false ? 'checked' : ''} onchange="Reader.toggleReplaceRule(${i}, this.checked)">
                    <code style="background:var(--bg-card);padding:2px 6px;border-radius:4px;color:var(--accent);">${App.escapeHtml(r.pattern)}</code>
                    <i class="ri-arrow-right-line" style="color:var(--text-muted);font-size:0.75rem;"></i>
                    <span style="color:var(--text-secondary);">${r.replacement ? App.escapeHtml(r.replacement) : '<em>(xóa)</em>'}</span>
                </div>
                <button class="btn btn-secondary btn-icon" style="padding:2px 6px;color:var(--danger);" onclick="Reader.removeReplaceRule(${i})">
                    <i class="ri-delete-bin-line"></i>
                </button>
            </div>
        `).join('');
    },

    toggleReplaceRule(index, enabled) {
        const rules = this.getReplaceRules();
        if (rules[index]) {
            rules[index].enabled = enabled;
            this.setReplaceRules(rules);
        }
    },

    removeReplaceRule(index) {
        const rules = this.getReplaceRules();
        rules.splice(index, 1);
        this.setReplaceRules(rules);
        this.renderReplaceRulesList();
    },

    /** Media Session API for lock screen / Bluetooth control */
    setupMediaSession() {
        if (!('mediaSession' in navigator)) return;
        navigator.mediaSession.metadata = new MediaMetadata({
            title: this.book?.title || 'D_Reader',
            artist: this.book?.author || 'D_Reader',
            album: 'D_Reader',
            artwork: [{ src: this.book?.coverPath ? `/api/books/${this.bookId}/cover` : '/favicon.ico', sizes: '512x512', type: 'image/png' }]
        });
        navigator.mediaSession.setActionHandler('play', () => TTSEngine.resume());
        navigator.mediaSession.setActionHandler('pause', () => TTSEngine.pause());
        navigator.mediaSession.setActionHandler('previoustrack', () => TTSEngine.prevParagraph?.());
        navigator.mediaSession.setActionHandler('nexttrack', () => TTSEngine.nextParagraph?.());
    },

    /** Zen Mode — auto-hide toolbar */
    toggleZenMode() {
        this.zenMode ? this.exitZenMode() : this.enterZenMode();
    },

    enterZenMode() {
        this.zenMode = true;
        document.getElementById('readerToolbar')?.classList.add('zen-hidden');
        document.getElementById('readerView')?.classList.add('zen-mode');
        const btn = document.getElementById('btnToggleZen');
        if (btn) {
            btn.querySelector('i').className = 'ri-eye-line';
            btn.title = 'Thoát chế độ tập trung (Z)';
        }
        App?.showToast?.('Chế độ tập trung: nhấn Z hoặc Esc để hiện thanh công cụ', 'info');
    },

    exitZenMode() {
        this.zenMode = false;
        document.getElementById('readerToolbar')?.classList.remove('zen-hidden');
        document.getElementById('readerView')?.classList.remove('zen-mode');
        const btn = document.getElementById('btnToggleZen');
        if (btn) {
            btn.querySelector('i').className = 'ri-eye-off-line';
            btn.title = 'Chế độ tập trung (Z)';
        }
    },

    /** Fullscreen API */
    toggleFullscreen() {
        if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen?.();
            document.getElementById('btnFullscreen')?.querySelector('i')
                ?.setAttribute('class', 'ri-fullscreen-exit-line');
        } else {
            document.exitFullscreen?.();
            document.getElementById('btnFullscreen')?.querySelector('i')
                ?.setAttribute('class', 'ri-fullscreen-line');
        }
    },
};

