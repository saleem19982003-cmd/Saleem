document.addEventListener('DOMContentLoaded', () => {
    // -------------------------------------------------------------
    // SALEEM PRODUCTION API CLIENT
    // -------------------------------------------------------------
    const API = {
        baseUrl: '/api',
        getToken() {
            return localStorage.getItem('saleem_token');
        },
        setToken(token) {
            if (token) localStorage.setItem('saleem_token', token);
            else localStorage.removeItem('saleem_token');
        },
        headers(isJson = true) {
            const h = {};
            if (isJson) h['Content-Type'] = 'application/json';
            const token = this.getToken();
            if (token) h['Authorization'] = `Bearer ${token}`;
            return h;
        },
        async fetch(url, options = {}) {
            const isJson = options.body !== undefined && !(typeof FormData !== 'undefined' && options.body instanceof FormData);
            options.headers = { ...this.headers(isJson), ...options.headers };
            try {
                const res = await fetch(`${this.baseUrl}${url}`, options);
                const data = await res.json();
                if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
                return data;
            } catch (e) {
                console.warn(`API request failed [${url}]:`, e);
                throw e;
            }
        }
    };
    window.SaleemAPI = API;

    function safeInitSection(sectionName, initFn) {
        try {
            return initFn();
        } catch (err) {
            console.error(`[Saleem Init] ${sectionName} failed safely without blocking other modules:`, err);
            return null;
        }
    }

    function openSaleemIndexedDB(onReady) {
        try {
            if (typeof indexedDB === 'undefined') return;
            const dbReq = indexedDB.open('SaleemDB', 2);
            dbReq.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('profiles')) {
                    db.createObjectStore('profiles', { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains('userProfile')) {
                    db.createObjectStore('userProfile', { keyPath: 'key' });
                }
            };
            dbReq.onsuccess = (e) => {
                try {
                    onReady(e.target.result);
                } catch (txErr) {
                    console.warn('SaleemDB transaction notice:', txErr?.message || txErr);
                }
            };
        } catch (err) {
            console.warn('SaleemDB open notice:', err?.message || err);
        }
    }

    // -------------------------------------------------------------
    // SHARED MODULE STATE & DOM REFS (HOISTED TO ELIMINATE ALL TDZ)
    // -------------------------------------------------------------
    let activeUiLanguage = (typeof localStorage !== 'undefined' && (localStorage.getItem('saleem_ui_lang') || localStorage.getItem('saleem_user_language'))) || 'en';
    let initialLanguageInitialized = false;

    const LEARNING_DATA_VERSION = '2026-12-06-v7';
    const LEARNING_CACHE_NAME = `saleem-learning-${LEARNING_DATA_VERSION}`;
    const inFlightDatasetRequests = new Map();

    let currentTrack = 'dialect';
    let cultureLessonsData = [];
    const cultureReviewOrigins = new Map();
    const culturePrerequisites = new Map();
    const dialectLessons600 = [];
    const dialectUnits = new Map();
    const dialectUnitsByLang = new Map();
    const dialectLessonMapByLang = new Map();
    const cultureByLang = new Map();
    const lessonUnitSize = 15;
    let dialectTotal = 600;
    let currentLessonOffset = 1;
    let idlePrefetchHandle = null;
    let idlePrefetchIsCallback = false;
    const learningDataState = { dialect: 'loading', culture: 'loading' };

    const btnJump = document.getElementById('btn-jump-lesson');
    const inputJump = document.getElementById('lesson-jump-input');
    const jumpStatus = document.getElementById('lesson-jump-status');
    const continueLearning = document.getElementById('btn-continue-learning');
    const learningReminder = document.getElementById('learning-reminder');
    const learningReminderMessage = document.getElementById('learning-reminder-message');
    const learningReminderContinue = document.getElementById('learning-reminder-continue');
    const learningReminderDismiss = document.getElementById('learning-reminder-dismiss');
    const previousUnit = document.getElementById('btn-previous-unit');
    const nextUnit = document.getElementById('btn-next-unit');
    const btnTrackDialect = document.getElementById('btn-track-dialect');
    const btnTrackCulture = document.getElementById('btn-track-culture');

    const lessonDialogTriggers = new WeakMap();


    // -------------------------------------------------------------
    // SUPABASE ANONYMOUS AUTH CLIENT (PERSISTENT SINGLETON)
    // -------------------------------------------------------------
    const SUPABASE_AUTH_STORAGE_KEY = 'saleem_supabase_auth_session';
    let _supabaseClient = window._saleemSupabaseClient || null;
    let _supabaseInitPromise = null;

    async function getSupabaseSessionHeaders(userId) {
        const client = await getSupabaseClient();
        const { data } = client ? await client.auth.getSession() : {};
        const session = data?.session;
        if (session?.user?.id !== userId || !session?.access_token) {
            throw new Error('A matching Supabase session is required.');
        }
        return { 'X-Supabase-Access-Token': session.access_token };
    }

    async function getSupabaseClient() {
        if (_supabaseClient) return _supabaseClient;
        if (window._saleemSupabaseClient) {
            _supabaseClient = window._saleemSupabaseClient;
            return _supabaseClient;
        }
        if (_supabaseInitPromise) return _supabaseInitPromise;
        _supabaseInitPromise = (async () => {
            try {
                if (!window.supabase?.createClient) {
                    console.warn('Supabase SDK not loaded, anonymous auth unavailable');
                    return null;
                }
                const cfgRes = await fetch('/api/config/public');
                const config = await cfgRes.json();
                if (config.supabase_url && config.supabase_anon_key) {
                    // Explicitly configure session persistence, auto-refresh and storage key
                    _supabaseClient = window.supabase.createClient(config.supabase_url, config.supabase_anon_key, {
                        auth: {
                            persistSession: true,
                            autoRefreshToken: true,
                            detectSessionInUrl: true,
                            storage: window.localStorage,
                            storageKey: SUPABASE_AUTH_STORAGE_KEY
                        }
                    });
                    window._saleemSupabaseClient = _supabaseClient;
                    console.log('Supabase client initialized with persistent auth storage:', SUPABASE_AUTH_STORAGE_KEY);
                    return _supabaseClient;
                }
                console.warn('Supabase not configured on server, using local-only mode');
                return null;
            } catch (e) {
                console.warn('Failed to initialize Supabase client:', e.message);
                return null;
            }
        })();
        return _supabaseInitPromise;
    }

    let _authPromise = null;

    /**
     * Centralized singleton for Supabase Anonymous Authentication.
     * - Guarantees session persistence across reloads (reuses exact same auth.user.id).
     * - Checks active session, user state, and stored session token BEFORE calling signInAnonymously().
     * - Calls signInAnonymously() ONLY when definitively unauthenticated.
     * - In-flight promise locking prevents concurrent sign-ins.
     */
    async function ensureAuthenticatedUser() {
        if (_authPromise) return _authPromise;
        _authPromise = (async () => {
            const existingStoredUid = localStorage.getItem('saleem_supabase_uid');
            const sb = await getSupabaseClient();
            if (sb) {
                try {
                    // Step 1: Check existing restored session
                    const { data: sessionData } = await sb.auth.getSession();
                    if (sessionData?.session?.user?.id) {
                        const uid = sessionData.session.user.id;
                        localStorage.setItem('saleem_supabase_uid', uid);
                        return { uid, source: 'supabase' };
                    }

                    // Step 2: Check current user state
                    const { data: userData } = await sb.auth.getUser().catch(() => ({ data: {} }));
                    if (userData?.user?.id) {
                        const uid = userData.user.id;
                        localStorage.setItem('saleem_supabase_uid', uid);
                        return { uid, source: 'supabase' };
                    }

                    // Step 3: Check stored session object in localStorage for refresh
                    const storedRaw = localStorage.getItem(SUPABASE_AUTH_STORAGE_KEY);
                    if (storedRaw) {
                        try {
                            const parsed = JSON.parse(storedRaw);
                            if (parsed?.refresh_token) {
                                const { data: refreshed } = await sb.auth.refreshSession({ refresh_token: parsed.refresh_token }).catch(() => ({ data: {} }));
                                if (refreshed?.session?.user?.id) {
                                    const uid = refreshed.session.user.id;
                                    localStorage.setItem('saleem_supabase_uid', uid);
                                    return { uid, source: 'supabase' };
                                }
                            }
                            if (parsed?.user?.id) {
                                const uid = parsed.user.id;
                                localStorage.setItem('saleem_supabase_uid', uid);
                                return { uid, source: 'supabase' };
                            }
                        } catch (parseErr) {
                            console.warn('Session parsing fallback:', parseErr?.message);
                        }
                    }

                    // Step 4: ONLY call signInAnonymously() when NO session exists anywhere
                    console.log('No existing Supabase session found. Performing initial anonymous sign-in...');
                    const { data, error } = await sb.auth.signInAnonymously();
                    if (error) throw error;
                    if (!data?.user?.id) throw new Error('Supabase anonymous sign-in returned empty user.');

                    const uid = data.user.id;
                    localStorage.setItem('saleem_supabase_uid', uid);
                    console.log('Supabase anonymous auth registered (UID will persist):', uid);
                    return { uid, source: 'supabase' };
                } catch (e) {
                    console.warn('Supabase auth session resolution notice:', e.message);
                }
            }

            // Fallback for offline or unconfigured environment
            if (existingStoredUid) return { uid: existingStoredUid, source: 'supabase' };
            let legacyId = localStorage.getItem('saleem_user_id');
            if (!legacyId) {
                legacyId = 'SLM-' + Math.floor(100000 + Math.random() * 900000);
                localStorage.setItem('saleem_user_id', legacyId);
            }
            return { uid: legacyId, source: 'local' };
        })();

        // Keep promise cached on success; clear only on failure so subsequent calls can retry
        _authPromise.catch(() => { _authPromise = null; });
        return _authPromise;
    }

    // =============================================================
    // 1.5. SALEEM CLIENT ANALYTICS ENGINE (Web & Android)
    // =============================================================
    const SaleemAnalytics = (function() {
        let visitorId = typeof localStorage !== 'undefined' ? localStorage.getItem('saleem_visitor_id') : null;
        if (!visitorId && typeof localStorage !== 'undefined') {
            visitorId = 'v_' + Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
            localStorage.setItem('saleem_visitor_id', visitorId);
        }

        let sessionId = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem('saleem_session_id') : null;
        let sessionStartTime = (typeof sessionStorage !== 'undefined' && parseInt(sessionStorage.getItem('saleem_session_start'), 10)) || Date.now();
        if (!sessionId && typeof sessionStorage !== 'undefined') {
            sessionId = 's_' + Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
            sessionStorage.setItem('saleem_session_id', sessionId);
            sessionStorage.setItem('saleem_session_start', sessionStartTime.toString());
        }

        function getPlatform() {
            if (typeof window !== 'undefined' && (window.Capacitor || window.AndroidBridge || navigator.userAgent.includes('SaleemAndroid') || navigator.userAgent.includes('SaleemApp') || (navigator.userAgent.includes('Android') && !navigator.userAgent.includes('Mobile')))) {
                return 'android';
            }
            if (typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)) {
                return 'mobile_web';
            }
            return 'desktop_web';
        }

        function getEnvironment() {
            if (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
                return 'development';
            }
            return 'production';
        }

        async function trackEvent(eventName, data = {}) {
            try {
                const user = (typeof currentUser !== 'undefined' && currentUser) ? currentUser : null;
                const payload = {
                    event_name: eventName,
                    event_category: data.category || 'general',
                    session_id: sessionId,
                    anonymous_id: visitorId,
                    user_id: user?.id || null,
                    platform: getPlatform(),
                    page_or_screen: data.screen || data.page || null,
                    lesson_id: data.lessonId || data.lesson_id || null,
                    quiz_id: data.quizId || data.quiz_id || null,
                    metadata: {
                        ...data,
                        environment: getEnvironment(),
                        language: activeUiLanguage || 'en',
                        timestamp: new Date().toISOString()
                    }
                };

                fetch('/api/analytics/track', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                }).catch(() => {});
            } catch (e) {
                // Analytics failure never interrupts user experience
            }
        }

        function startHeartbeat() {
            if (typeof window === 'undefined') return;
            setInterval(() => {
                if (typeof document !== 'undefined' && document.hidden) return;
                const durationSeconds = Math.floor((Date.now() - sessionStartTime) / 1000);
                const user = (typeof currentUser !== 'undefined' && currentUser) ? currentUser : null;
                fetch('/api/analytics/heartbeat', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        session_id: sessionId,
                        anonymous_id: visitorId,
                        user_id: user?.id || null,
                        platform: getPlatform(),
                        duration_seconds: durationSeconds
                    })
                }).catch(() => {});
            }, 45000);
        }

        if (typeof window !== 'undefined') {
            startHeartbeat();
            trackEvent('page_view', { page: 'home', category: 'navigation' });
        }

        return {
            trackEvent,
            getVisitorId: () => visitorId,
            getSessionId: () => sessionId,
            getPlatform
        };
    })();

    window.trackEvent = SaleemAnalytics.trackEvent;


    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    const BIDI_RTL_CHAR_RX = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/g;
    const BIDI_RTL_WORD_RX = /[\u0590-\u060B\u060D-\u061A\u061C-\u061E\u0620-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]+/g;
    const BIDI_LTR_WORD_RX = /[A-Za-z\u00C0-\u02AF\u0370-\u052F\u1200-\u137F\u1E00-\u1EFF]+/g;
    const BIDI_LOWER_OR_ETHIOPIC_LTR_RX = /(?:^|[^A-Za-z\u00C0-\u02AF])[a-z\u00DF-\u00F6\u00F8-\u00FF]{2,}|[\u1200-\u137F]+/g;
    const BIDI_ARABIC_PUNCT_OUTSIDE_QUOTES_RX = /[،؛؟]/;
    const BIDI_FIRST_STRONG_RX = /([\u0590-\u060B\u060D-\u061A\u061C-\u061E\u0620-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF])|([A-Za-z\u00C0-\u02AF\u0370-\u052F\u1200-\u137F\u1E00-\u1EFF])/;
    const BIDI_LTR_WORD_CORE = "[A-Za-z\\u00C0-\\u02AF\\u1E00-\\u1EFF][A-Za-z0-9\\u00C0-\\u02AF\\u1E00-\\u1EFF._'\\u2019+/-]*";
    const BIDI_LTR_ISLAND_IN_RTL_RX = new RegExp(
        "https?:\\/\\/[^\\s<>\"]+|www\\.[^\\s<>\"]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}|\\+\\d(?:[\\d \\t()-]*\\d)?|(?:\\d+(?:[.,:/-]\\d+)*[ \\t]+)?" +
        BIDI_LTR_WORD_CORE +
        "(?:[ \\t]+(?:(?:[=&/+:-][ \\t]*)?(?:\\d+(?:[.,:/-]\\d+)*[ \\t]+)?" + BIDI_LTR_WORD_CORE + "|\\d+(?:[.,:/-]\\d+)*%?))*",
        "g"
    );
    const BIDI_RTL_ISLAND_IN_LTR_RX = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF](?:[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF0-9 \t،؛؟ـ]*[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF؟])?/g;

    function detectTextDirection(rawText, fallbackDir = 'ltr') {
        const safeFallback = fallbackDir === 'rtl' ? 'rtl' : 'ltr';
        const cleaned = String(rawText || '')
            .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
            .replace(/[`*_~#>-]/g, ' ');
        const rtlWords = (cleaned.match(BIDI_RTL_WORD_RX) || []).length;
        const ltrWords = (cleaned.match(BIDI_LTR_WORD_RX) || []).length;
        if (rtlWords === 0 && ltrWords === 0) {
            const rtlChars = (cleaned.match(BIDI_RTL_CHAR_RX) || []).length;
            return rtlChars > 0 ? 'rtl' : safeFallback;
        }
        if (rtlWords > 0 && ltrWords === 0) return 'rtl';
        if (ltrWords > 0 && rtlWords === 0) return 'ltr';

        const lowerOrEthiopicCount = (cleaned.match(BIDI_LOWER_OR_ETHIOPIC_LTR_RX) || []).length;
        const unquoted = cleaned.replace(/"[^"]*"|'[^']*'/g, ' ');
        const hasArabicPunct = BIDI_ARABIC_PUNCT_OUTSIDE_QUOTES_RX.test(unquoted);

        // If all Latin words are capitalized proper nouns/acronyms (e.g., Kanie, Yellow Card Renewal, UNHCR, XP)
        // inside a sentence with Arabic words or Arabic punctuation, the sentence itself is RTL Arabic.
        if (lowerOrEthiopicCount === 0 && (rtlWords >= 2 || hasArabicPunct)) {
            return 'rtl';
        }

        const firstStrong = cleaned.match(BIDI_FIRST_STRONG_RX);
        const firstDir = firstStrong ? (firstStrong[1] ? 'rtl' : 'ltr') : safeFallback;
        if (firstDir === 'ltr' && safeFallback === 'ltr' && lowerOrEthiopicCount >= 1 && ltrWords >= 2 && rtlWords < ltrWords * 3 && !hasArabicPunct) {
            return 'ltr';
        }
        if (firstDir === 'rtl' && safeFallback === 'rtl' && rtlWords >= 2 && ltrWords < rtlWords * 3) {
            return 'rtl';
        }
        if (rtlWords > ltrWords) return 'rtl';
        if (ltrWords > rtlWords) return 'ltr';
        return safeFallback === 'rtl' ? 'rtl' : firstDir;
    }

    function isolateInlineBidi(rawSegment, baseDir = 'ltr') {
        const str = String(rawSegment ?? '');
        if (!str) return '';
        const effectiveBase = baseDir === 'rtl' ? 'rtl' : 'ltr';
        const rx = effectiveBase === 'rtl' ? BIDI_LTR_ISLAND_IN_RTL_RX : BIDI_RTL_ISLAND_IN_LTR_RX;
        const targetDir = effectiveBase === 'rtl' ? 'ltr' : 'rtl';
        rx.lastIndex = 0;
        let out = '';
        let lastIdx = 0;
        let match;
        while ((match = rx.exec(str)) !== null) {
            let token = match[0];
            let suffix = '';
            if (effectiveBase === 'rtl') {
                const trailMatch = token.match(/([.,!?;:)\]]+)$/);
                if (trailMatch) {
                    let cut = trailMatch[1];
                    if (cut.includes(')') && (token.match(/\(/g) || []).length >= (token.match(/\)/g) || []).length) {
                        cut = cut.replace(/\)/g, '');
                    }
                    if (cut.includes('?') && /\s/.test(token.slice(0, token.length - cut.length))) {
                        cut = cut.replace(/\?/g, '');
                    }
                    if (cut) {
                        token = token.slice(0, token.length - cut.length);
                        suffix = cut;
                    }
                }
            }
            out += escapeHtml(str.slice(lastIdx, match.index));
            if (token) {
                out += `<bdi dir="${targetDir}">${escapeHtml(token)}</bdi>${escapeHtml(suffix)}`;
            } else {
                out += escapeHtml(match[0]);
            }
            lastIdx = match.index + match[0].length;
        }
        out += escapeHtml(str.slice(lastIdx));
        return out;
    }

    function formatBidiMultiline(value, fallbackDir = 'ltr') {
        const raw = String(value ?? '');
        const overallDir = detectTextDirection(raw, fallbackDir);
        return raw
            .split(/\r?\n/)
            .map(line => isolateInlineBidi(line, detectTextDirection(line, overallDir)))
            .join('<br>');
    }

    function formatTrustedText(value) {
        return escapeHtml(value).replace(/\n/g, '<br>');
    }

    function getOrCreateLocalSecret() {
        let secret = localStorage.getItem('saleem_local_secret');
        if (!secret) {
            const bytes = new Uint8Array(24);
            window.crypto?.getRandomValues?.(bytes);
            secret = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('') || `${Date.now()}-${Math.random()}`;
            localStorage.setItem('saleem_local_secret', secret);
        }
        return secret;
    }

    // -------------------------------------------------------------
    // 0. SERVER-SIDE PROXIED AI VOICE SYNTHESIS ENGINE (speakText)
    // -------------------------------------------------------------
    let currentAudio = null;

    window.speakText = async function(text, lang) {
        if (!text || text.trim().length === 0) return;

        // Strip HTML tags and parenthetical text if any
        const cleanText = text.replace(/<[^>]*>?/gm, '').replace(/\([^\)]*\)/g, '').trim();

        if (currentAudio) {
            currentAudio.pause();
            currentAudio = null;
        }

        try {
            const response = await fetch('/api/tts/speak', {
                method: 'POST',
                headers: API.headers(true),
                body: JSON.stringify({ text: cleanText })
            });

            if (response.ok && response.headers.get('content-type')?.includes('audio')) {
                const audioBlob = await response.blob();
                const audioUrl = URL.createObjectURL(audioBlob);
                currentAudio = new Audio(audioUrl);
                currentAudio.play();
                currentAudio.onended = () => {
                    URL.revokeObjectURL(audioUrl);
                    currentAudio = null;
                };
                return;
            }
        } catch (e) {
            console.warn('Backend TTS failed, falling back to Web Speech API:', e);
        }

        // Web Speech Fallback optimized for Egyptian Arabic (ar-EG)
        if ('speechSynthesis' in window) {
            window.speechSynthesis.cancel();
            const utterance = new SpeechSynthesisUtterance(cleanText);
            utterance.lang = lang || 'ar-EG';
            utterance.rate = 0.85; // Natural spoken speed for Egyptian dialect
            utterance.pitch = 1.0;
            const voices = window.speechSynthesis.getVoices();
            const arEgVoice = voices.find(v => v.lang && (v.lang.toLowerCase() === 'ar-eg' || v.lang.toLowerCase().startsWith('ar')));
            if (arEgVoice) utterance.voice = arEgVoice;
            window.speechSynthesis.speak(utterance);
        }
    };

    // -------------------------------------------------------------
    // 1. NATIONALITY TO LANGUAGE AUTOMATIC MAPPING DICTIONARY
    // -------------------------------------------------------------
    const nationalityMap = {
        "Sudan": { lang: "ar", label: "Arabic (Sudanese / Egyptian)" },
        "Ethiopia": { lang: "am", label: "Amharic (አማርኛ)" },
        "Somalia": { lang: "so", label: "Somali (Soomaali)" },
        "Eritrea": { lang: "ti", label: "Tigrinya (ትግርኛ)" },
        "Kenya": { lang: "sw", label: "Swahili (Kiswahili)" },
        "Tanzania": { lang: "sw", label: "Swahili (Kiswahili)" },
        "Nigeria": { lang: "ha", label: "Hausa" },
        "DR Congo": { lang: "fr", label: "French (Français)" },
        "Syria": { lang: "ar", label: "Arabic (العربية)" },
        "Egypt": { lang: "ar", label: "Arabic (العامية المصرية)" },
        "South Africa": { lang: "en", label: "English" },
        "Other": { lang: "en", label: "English" }
    };

    // -------------------------------------------------------------
    // 2. COMPREHENSIVE MULTILINGUAL DICTIONARY (ALL WORDS TRANSLATED)
    // -------------------------------------------------------------
    const i18n = {
        en: {
            "nav-translator": "Translator",
            "nav-assistant": "AI Assistant",
            "nav-culture": "Culture Guide",
            "nav-legal": "Legal Rights",
            "nav-services": "Services Directory",
            "nav-community": "Community Hub",
            "nav-learning": "Learning Hub",
            "nav-awareness": "Awareness",
            "nav-profile": "Profile & Settings",
            "search-ph": "Search resources, services, guides & dialect terms...",
            "hdr-translator-title": "African & Egyptian Dialect Translator",
            "hdr-translator-sub": "Translate spoken or written text into Egyptian Colloquial Arabic, Amharic, Somali, Tigrinya, Swahili, Hausa, Oromo, French & English with dialect guidance.",
            "hdr-assistant-title": "Multilingual AI Integration Assistant",
            "hdr-assistant-sub": "Ask questions in any African language on housing, public transit, legal rights, and everyday Egyptian life.",
            "hdr-culture-title": "Interactive Culture & Etiquette Guide",
            "hdr-culture-sub": "Master local customs, transportation etiquettes, and market negotiation rules.",
            "hdr-legal-title": "Legal Support & Refugee Rights",
            "hdr-legal-sub": "Access documented legal rights, UNHCR procedures, checklists & document tools.",
            "hdr-services-title": "Essential Services Directory",
            "hdr-services-sub": "Locate nearby healthcare clinics, language schools, legal aid centers & NGO offices.",
            "hdr-community-title": "Community Hub & Volunteer Mentors",
            "hdr-community-sub": "Ask peer questions, find verified volunteers speaking your language, and attend cultural meetups.",
            "hdr-learning-title": "Learning Hub - Programming & Digital Skills",
            "hdr-learning-sub": "Free programming education, career paths, and remote job board.",
            "hdr-awareness-title": "Awareness Campaigns & Incident Reporting",
            "hdr-awareness-sub": "Confidential discrimination reporting and inclusion campaigns.",
            "hdr-profile-title": "User Profile & Settings",
            "hdr-profile-sub": "Manage security preferences, biometric login, and preferred language.",
            "btn-translate-now": "Translate Now",
            "btn-voice-input": "Voice Input",
            "btn-hotlines": "Hotlines",
            "btn-get-apk": "Get APK",
            "hero-title": "Feel at home, one phrase at a time.",
            "hero-sub": "Saleem helps refugees and displaced people in Egypt learn the local dialect, understand everyday culture, and reach essential services with dignity."
        },
        ar: {
            "nav-translator": "المترجم",
            "nav-assistant": "مساعد الذكاء الاصطناعي",
            "nav-culture": "دليل الثقافة",
            "nav-legal": "الحقوق القانونية",
            "nav-services": "دليل الخدمات",
            "nav-community": "ملتقى المجتمع",
            "nav-learning": "مركز التعلم",
            "nav-awareness": "التوعية والإدماج",
            "nav-profile": "الملف الشخصي والإعدادات",
            "search-ph": "ابحث عن الخدمات والدلائل والمصطلحات...",
            "hdr-translator-title": "مترجم اللهجة المصرية والأفريقية",
            "hdr-translator-sub": "ترجم النصوص والأصوات إلى العامية المصرية والأمهرية والصومالية والتيغرينية والسواحلية والهوسا والفرنسية والإنجلترا.",
            "hdr-assistant-title": "المساعد المباشر للذكاء الاصطناعي",
            "hdr-assistant-sub": "اطرح الأسئلة بأي لغة أفريقية حول السكن والمواصلات والحقوق القانونية والحياة في مصر.",
            "hdr-culture-title": "دليل العادات والتقاليد التفاعلي",
            "hdr-culture-sub": "تعلم العادات المحلية وقواعد المواصلات والتسوق والتفاوض.",
            "hdr-legal-title": "الدعم القانوني وحقوق اللاجئين",
            "hdr-legal-sub": "الوصول إلى الحقوق القانونية وإجراءات مفوضية اللاجئين وقوائم التحقق.",
            "hdr-services-title": "دليل الخدمات الأساسية",
            "hdr-services-sub": "تحديد مواقع العيادات الطبية ومدارس اللغات والمراكز القانونية والمنظمات.",
            "hdr-community-title": "ملتقى المجتمع والمتطوعين",
            "hdr-community-sub": "اطرح الأسئلة وتواصل مع متطوعين يتحدثون لغتك واحتضر اللقاءات.",
            "hdr-learning-title": "مركز التعلم والمهارات الرقمية",
            "hdr-learning-sub": "تعليم برمجة مجاني ومسارات مهنية وفرص عمل عن بُعد.",
            "hdr-awareness-title": "حملات التوعية والإبلاغ",
            "hdr-awareness-sub": "الإبلاغ السري عن حالات التمييز وحملات الإدماج المجتمعي.",
            "hdr-profile-title": "الملف الشخصي والإعدادات",
            "hdr-profile-sub": "إدارة الأمان والدخول البصمي واللغة المفضلة.",
            "btn-translate-now": "ترجم الآن",
            "btn-voice-input": "إدخال صوتي",
            "btn-hotlines": "الخطوط الساخنة",
            "btn-get-apk": "تحميل التطبيق",
            "hero-title": "تمكين كل لاجئ لبناء حياة آمنة ومستقلة",
            "hero-sub": "سليم يزيل حواجز اللغة من خلال الترجمة الفورية للعامية المصرية، والدليل القانوني، ودليل الخدمات، والتعليم المجاني."
        },
        am: {
            "nav-translator": "ተርጓሚ",
            "nav-assistant": "የኤአይ ረዳት",
            "nav-culture": "የባህል መመሪያ",
            "nav-legal": "ሕጋዊ መብቶች",
            "nav-services": "የአገልግሎቶች ማውጫ",
            "nav-community": "የማህበረሰብ ማዕከል",
            "nav-learning": "የትምህርት ማዕከል",
            "nav-awareness": "ግንዛቤ",
            "nav-profile": "መገለጫ እና ቅንብሮች",
            "search-ph": "አገልግሎቶችን እና መመሪያዎችን ፈልግ...",
            "hdr-translator-title": "የግብፅ እና የአፍሪካ ቋንቋዎች ተርጓሚ",
            "hdr-translator-sub": "ጽሑፍን ወይም ድምጽን ወደ ግብፅ ዓረብኛ፣ አማርኛ፣ ሶማሊኛ፣ ትግርኛ፣ ስዋሂሊ እና ፈረንሳይኛ ይተርጉሙ።",
            "hdr-assistant-title": "ባለብዙ ቋንቋ ኤአይ ረዳት",
            "hdr-assistant-sub": "ስለ መኖሪያ ቤት፣ ትራንስፖርት እና ህጋዊ መብቶች በማንኛውም አፍሪካዊ ቋንቋ ይጠይቁ።",
            "hdr-culture-title": "የባህል እና የስነ-ምግባር መመሪያ",
            "hdr-culture-sub": "የአካባቢ ባህሎችን፣ የትራንስፖርት ህጎችን እና የገበያ ግብይቶችን ይማሩ።",
            "hdr-legal-title": "ሕጋዊ ድጋፍ እና የስደተኞች መብት",
            "hdr-legal-sub": "የህግ መብቶችን፣ የUNHCR አሰራሮችን እና የአደጋ ጊዜ ስልኮችን ያግኙ።",
            "hdr-services-title": "አስፈላጊ የአገልግሎቶች ማውጫ",
            "hdr-services-sub": "አቅራቢያ ያሉ የጤና ክሊኒኮችን፣ የቋንቋ ትምህርት ቤቶችን እና NGOዎችን ያግኙ።",
            "hdr-community-title": "የማህበረሰብ ማዕከል",
            "hdr-community-sub": "ጥያቄዎችን ይጠይቁ እና ቋንቋዎን ከሚናገሩ ፈቃደኞች ጋር ይገናኙ።",
            "hdr-learning-title": "የትምህርት ማዕከል - የዲጂታል ክህሎቶች",
            "hdr-learning-sub": "ነፃ የፕሮግራሚንግ ትምህርት እና የርቀት ስራ እድሎች።",
            "hdr-awareness-title": "የግንዛቤ ዘመቻዎች",
            "hdr-awareness-sub": "ሚስጥራዊ የልዩነት ሪፖርት ማቅረቢያ።",
            "hdr-profile-title": "መገለጫ እና ቅንብሮች",
            "hdr-profile-sub": "የደህንነት ምርጫዎችን እና ቋንቋን ያስተዳድሩ።",
            "btn-translate-now": "አሁን ተርጉም",
            "btn-voice-input": "በድምፅ አስገባ",
            "btn-hotlines": "የአደጋ ጊዜ ስልኮች",
            "btn-get-apk": "ኤፒኬ አውርድ",
            "hero-title": "እያንዳንዱ ስደተኛ ደህንነቱ የተጠበቀ ህይወት እንዲገነባ መደገፍ",
            "hero-sub": "ሰሊም በቋንቋ ትርጉም፣ በህጋዊ መመሪያ እና በነጻ ትምህርት የቋንቋ እንቅፋቶችን ያቃልላል።"
        },
        so: {
            "nav-translator": "Turjumaan",
            "nav-assistant": "Kaaliyaha AI",
            "nav-culture": "Hagaha Dhaqanka",
            "nav-legal": "Xaqqa Sharciga",
            "nav-services": "Hagaha Adeegyada",
            "nav-community": "Xarunta Bulshada",
            "nav-learning": "Xarunta Waxbarashada",
            "nav-awareness": "Wacyigelinta",
            "nav-profile": "Profaylka & Dejinta",
            "search-ph": "Raadso adeegyada iyo hagayaasha...",
            "hdr-translator-title": "Turjumaanka Luqadaha Afrika & Masar",
            "hdr-translator-sub": "U beddel qoraalka ama codka Af-Carabiga Masar, Af-Somali, Amharic, Tigrinya, Swahili iyo Fransays.",
            "hdr-assistant-title": "Kaaliyaha Caqliga Artificial (AI)",
            "hdr-assistant-sub": "Weydiiso su'aalo ku saabsan guryaha, gaadiidka iyo sharciga masar luqad kasta.",
            "hdr-culture-title": "Hagaha Dhaqanka & Anshaxa Masar",
            "hdr-culture-sub": "Baro dhaqanka maxalliga ah, gaadiidka iyo gorgortanka suuqyada.",
            "hdr-legal-title": "Taeageerada Sharciga & Xuquuqda Qaxootiga",
            "hdr-legal-sub": "Ka hel xuquuqda sharciga, nidaamka UNHCR iyo lambarada degdega ah.",
            "hdr-services-title": "Hagaha Adeegyada Muhiimka Ah",
            "hdr-services-sub": "Eeg rugaha caafimaadka, iskuulada luqadaha iyo xafiisyada NGO-yada.",
            "hdr-community-title": "Xarunta Bulshada & Mutadawiciinta",
            "hdr-community-sub": "Weydii su'aalo, ka hel mutadawiciin ku hadla luqadaada.",
            "hdr-learning-title": "Xarunta Waxbarashada & Xirfadaha Digitaalka",
            "hdr-learning-sub": "Waxbarasho barnaamijyada bilaashka ah iyo fursadaha shaqada.",
            "hdr-awareness-title": "Ololaha Wacyigelinta",
            "hdr-awareness-sub": "Warbixinta rabshadaha ama takoorida si qarsoodi ah.",
            "hdr-profile-title": "Profaylka & Dejinta",
            "hdr-profile-sub": "Maaree amniga iyo luqadda aad doorbideyso.",
            "btn-translate-now": "Turjum Hadda",
            "btn-voice-input": "Geli Cod",
            "btn-hotlines": "Lambarada Degdega",
            "btn-get-apk": "Dharji APK",
            "hero-title": "Awood siinta Qaxooti kasta si uu u dhitaysado Noolal Amni ah",
            "hero-sub": "Saleem wuxuu baab'iyaa caqabadaha luqadda si toos ah iyo taageero sharciga."
        },
        fr: {
            "nav-translator": "Traducteur",
            "nav-assistant": "Assistant IA",
            "nav-culture": "Guide Culturel",
            "nav-legal": "Droits Légaux",
            "nav-services": "Annuaire des Services",
            "nav-community": "Centre Communautaire",
            "nav-learning": "Centre d'Apprentissage",
            "nav-awareness": "Sensibilisation",
            "nav-profile": "Profil et Paramètres",
            "search-ph": "Rechercher des services, guides et termes...",
            "hdr-translator-title": "Traducteur de Dialectes Égyptiens et Africains",
            "hdr-translator-sub": "Traduisez du texte ou de la voix en arabe égyptien, amharique, somali, tigrinya, swahili, haoussa et français.",
            "hdr-assistant-title": "Assistant d'Intégration Multilingue IA",
            "hdr-assistant-sub": "Posez des questions sur le logement, les transports et les droits légaux dans n'importe quelle langue africaine.",
            "hdr-culture-title": "Guide Culturel et d'Étiquette Interactif",
            "hdr-culture-sub": "Maîtrisez les coutumes locales, les règles de transport et les négociations sur les marchés.",
            "hdr-legal-title": "Soutien Juridique et Droits des Réfugiés",
            "hdr-legal-sub": "Accédez aux droits légaux documentés, procédures HCR et numéros d'urgence.",
            "hdr-services-title": "Annuaire des Services Essentiels",
            "hdr-services-sub": "Localisez les cliniques, écoles de langues, centres d'aide juridique et ONG.",
            "hdr-community-title": "Centre Communautaire et Bénévoles",
            "hdr-community-sub": "Posez des questions et échangez avec des bénévoles parlant votre langue.",
            "hdr-learning-title": "Centre d'Apprentissage - Compétences Numériques",
            "hdr-learning-sub": "Formation gratuite en programmation et opportunités d'emploi à distance.",
            "hdr-awareness-title": "Campagnes de Sensibilisation",
            "hdr-awareness-sub": "Signalement confidentiel des discriminations.",
            "hdr-profile-title": "Profil d'Utilisateur et Paramètres",
            "hdr-profile-sub": "Gérez la sécurité, la biométrie et la langue préférée.",
            "btn-translate-now": "Traduire Maintenant",
            "btn-voice-input": "Saisie Vocale",
            "btn-hotlines": "Lignes d'Urgence",
            "btn-get-apk": "Télécharger APK",
            "hero-title": "Autonomiser Chaque Réfugié pour Construire une Vie Sûre",
            "hero-sub": "Saleem élimine les barrières linguistiques grâce à la traduction en temps réel et au soutien juridique."
        },
        ti: {
            "nav-translator": "ተተርጋሚ",
            "nav-assistant": "የኤአይ ሓጋዚ",
            "nav-culture": "ባህላዊ መምርሒ",
            "nav-legal": "ሕጋዊ መሰላት",
            "nav-services": "ማውጫ ኣገልግሎታት",
            "nav-community": "ማእከል ማሕበረሰብ",
            "nav-learning": "ማእከል ትምህርቲ",
            "nav-awareness": "ግንዛቤ",
            "nav-profile": "ፕሮፋይልን መደባትን",
            "search-ph": "ኣገልግሎታትን መምርሒታትን ድለይ...",
            "hdr-translator-title": "ተተርጋሚ ቋንቋታት ግብፅን ኣፍሪቃን",
            "hdr-translator-sub": "ፅሑፍ ወይ ድምፂ ናብ ዓረብኛ ግብፂ፣ ትግርኛ፣ ኣምሓርኛ፣ ሶማሊኛን ስዋሂሊን ተርጉም፤፤",
            "hdr-assistant-title": "ብዝሐ ቋንቋ ኤአይ ሓጋዚ",
            "hdr-assistant-sub": "ብዛዕባ ኣባይቲ፣ መጓዓዝያን ሕጋዊ መሰላትን ብዝኾነ ቋንቋ ሕተት፤፤",
            "hdr-culture-title": "ባህላዊ መምርሒን ስነ-ምግባርን",
            "hdr-culture-sub": "ባህሊ፣ ሕግታት መጓዓዝያን ዕዳጋን ተማሃር፤፤",
            "hdr-legal-title": "ሕጋዊ ደጋፍን መሰል ተፈናቐልትን",
            "hdr-legal-sub": "ሕጋዊ መሰላት፣ መስርሕ UNHCRን ቁፅሪ ሓደጋን ረክብ፤፤",
            "hdr-services-title": "ማውጫ ኣገደስቲ ኣገልግሎታት",
            "hdr-services-sub": "ክሊኒካት፣ ኣብያተ ትምህርቲ ቋንቋን NGOታትን ድለይ፤፤",
            "hdr-community-title": "ማእከል ማሕበረሰብ",
            "hdr-community-sub": "ሕቶታት ሕተት፣ ቋንቋኻ ምስ ዝዛረቡ ሓገዝቲ ተራኸብ፤፤",
            "hdr-learning-title": "ማእከል ትምህርቲ - ዲጂታል ክእለት",
            "hdr-learning-sub": "ነፃ ትምህርቲ ፕሮግራሚንግን ዕድል ስራሕን፤፤",
            "hdr-awareness-title": "ወፈራ ግንዛቤ",
            "hdr-awareness-sub": "ምስጢራዊ ሪፖርት ፈላሊኻ ምእላይ፤፤",
            "hdr-profile-title": "ፕሮፋይልን መደባትን",
            "hdr-profile-sub": "ምርጫ ደህንነትን ቋንቋን ኣመሓድር፤፤",
            "btn-translate-now": "ሕዚ ተርጉም",
            "btn-voice-input": "ብድምፂ ኣእቱ",
            "btn-hotlines": "ቁፅሪ ሓደጋ",
            "btn-get-apk": "ኤፒኬ ኣውርድ",
            "hero-title": "ነፍሲ ወከፍ ተፈናቓሊ ውሑስ ህይወት ክሃንፅ ምድጋፍ",
            "hero-sub": "ሰሊም ብትርጉም ቋንቋን ሕጋዊ መምርሒን ፀገማት ቋንቋ የቃልል፤፤"
        },
        sw: {
            "nav-translator": "Mtafsiri",
            "nav-assistant": "Msaidizi wa AI",
            "nav-culture": "Mwongozo wa Utamaduni",
            "nav-legal": "Haki za Kisheria",
            "nav-services": "Orodha ya Huduma",
            "nav-community": "Kituo cha Jamii",
            "nav-learning": "Kituo cha Masomo",
            "nav-awareness": "Uhamasisho",
            "nav-profile": "Wasifu na Mipangilio",
            "search-ph": "Tafuta huduma na miongozo...",
            "hdr-translator-title": "Mtafsiri wa Lugha za Afrika na Misri",
            "hdr-translator-sub": "Tafsiri maandishi au sauti kwa Kiarabu cha Misri, Kiswahili, Amharic, Somali, Tigrinya na Kifaransa.",
            "hdr-assistant-title": "Msaidizi wa AI wa Lugha Nyingi",
            "hdr-assistant-sub": "Uliza maswali kuhusu nyumba, usafiri na haki za kisheria kwa lugha yoyote ya Kiafrika.",
            "hdr-culture-title": "Mwongozo wa Utamaduni na Maadili",
            "hdr-culture-sub": "Jifunze mila za mtaani, sheria za usafiri na mazungumzo ya masoko.",
            "hdr-legal-title": "Msaada wa Kisheria na Haki za Wakimbizi",
            "hdr-legal-sub": "Pata haki za kisheria, taratibu za UNHCR na nambari za dharura.",
            "hdr-services-title": "Orodha ya Huduma Muhimu",
            "hdr-services-sub": "Tafuta kliniki za afya, shule za lugha na mashirika ya NGO.",
            "hdr-community-title": "Kituo cha Jamii na Wajitolea",
            "hdr-community-sub": "Uliza maswali na ungana na wajitolea wanaozungumza lugha yako.",
            "hdr-learning-title": "Kituo cha Masomo - Ujuzi wa Kidijitali",
            "hdr-learning-sub": "Elimu ya bure ya kozi za kompyuta na fursa za kazi.",
            "hdr-awareness-title": "Harakati za Uhamasisho",
            "hdr-awareness-sub": "Ripoti ya siri ya ubaguzi au matukio.",
            "hdr-profile-title": "Wasifu na Mipangilio",
            "hdr-profile-sub": "Weka mipangilio ya usalama na lugha uipendayo.",
            "btn-translate-now": "Tafsiri Sasa",
            "btn-voice-input": "Weka Sauti",
            "btn-hotlines": "Nambari za Dharura",
            "btn-get-apk": "Pakua APK",
            "hero-title": "Kuwezesha Kila Mkimbizi Kujenga Maisha Salama",
            "hero-sub": "Saleem huondoa vikwazo vya lugha kwa tafsiri ya papo hapo na mwongozo wa kisheria."
        },
        ha: {
            "nav-translator": "Mai fassara",
            "nav-assistant": "Mataimaki na AI",
            "nav-culture": "Jagoran Al'ada",
            "nav-legal": "Haƙƙoƙin Shari'a",
            "nav-services": "Darakta na Ayyuka",
            "nav-community": "Cibiyar Al'umma",
            "nav-learning": "Cibiyar Koyo",
            "nav-awareness": "Fakar da Jama'a",
            "nav-profile": "Bayanai & Saituna",
            "search-ph": "Bincika ayyuka da jagorori...",
            "hdr-translator-title": "Mai Fassara Harsunan Afrika da Masar",
            "hdr-translator-sub": "Fassara rubutu ko magana zuwa Larabcin Masar, Hausa, Amharic, Somali, Swahili da Faransanci.",
            "hdr-assistant-title": "Mataimakin AI na Harsuna Daban-daban",
            "hdr-assistant-sub": "Tambayi tambayoyi game da gidaje, sufuri da haƙƙoƙin shari'a a duk harshen Afrika.",
            "hdr-culture-title": "Jagoran Al'ada da Halaye",
            "hdr-culture-sub": "Koyi al'adun gida, dokokin sufuri da hanyoyin ciniki a kasuwa.",
            "hdr-legal-title": "Taimakon Shari'a da Haƙƙoƙin 'Yan Gudun Hijira",
            "hdr-legal-sub": "Samu haƙƙoƙin shari'a, hanyoyin UNHCR da lambobin gaggawa.",
            "hdr-services-title": "Darakta na Ayyuka Masu Muhimmanci",
            "hdr-services-sub": "Nemi asibitoci, makarantun harshe da cibiyoyin kungiyoyi masu zaman kansu.",
            "hdr-community-title": "Cibiyar Al'umma da Masu Sa-kai",
            "hdr-community-sub": "Yi tambayoyi kuma sadu da masu sa-kai da ke jin harshenku.",
            "hdr-learning-title": "Cibiyar Koyo - Kayan Aikin Digital",
            "hdr-learning-sub": "Koyon kwas din kwamfuta kyauta da damar aiki daga nesa.",
            "hdr-awareness-title": "Yaƙin Fakar da Jama'a",
            "hdr-awareness-sub": "Bada rahoton tsangwama ko wariya a sirri.",
            "hdr-profile-title": "Bayanai & Saituna",
            "hdr-profile-sub": "Sarrafa tsaro da zaɓaɓɓen harshe.",
            "btn-translate-now": "Fassara Yanzu",
            "btn-voice-input": "Shigar da Murya",
            "btn-hotlines": "Lambobin Gaggawa",
            "btn-get-apk": "Zazzage APK",
            "hero-title": "Pusawa kowane Ɗan Gudun Hijira Iko don Gina Rayuwa Mai Tsaro",
            "hero-sub": "Saleem yana cire shingen harshe ta hanyar fassara nan take da jagorancin shari'a."
        },
        om: {
            "nav-translator": "Hiikaa",
            "nav-assistant": "Gargaaraa AI",
            "nav-culture": "Qajeelfama Aadaa",
            "nav-legal": "Mirga Seeraa",
            "nav-services": "Tarree Tajaajilaa",
            "nav-community": "Wiirtuu Hawaasaa",
            "nav-learning": "Wiirtuu Barnootaa",
            "nav-awareness": "Hubannoo",
            "nav-profile": "Pirofaayilii & Qindaa'ina",
            "search-ph": "Tajaajilaafi qajeelfama barbaadi...",
            "hdr-translator-title": "Hiikaa Afaanota Afrikaafi Gibxi",
            "hdr-translator-sub": "Barreeffama ykn sagalee gara Afaan Arabiffaa Gibxi, Afaan Oromoo, Amaariffaa, Somaaliffaa fi Firaansiffaatti hiiki.",
            "hdr-assistant-title": "Gargaaraa AI Afaanota Baay'ee",
            "hdr-assistant-sub": "Gaaffilee mana jireenyaa, geejjibaa fi mirga seeraa afaan Afrikaa kaminiuu gaafadhu.",
            "hdr-culture-title": "Qajeelfama Aadaa fi Naamusa",
            "hdr-culture-sub": "Aadaa naannoo, seera geejjibaafi daldala gabaa baradhu.",
            "hdr-legal-title": "Deeggarsa Seeraa fi Mirga Baqattootaa",
            "hdr-legal-sub": "Mirga seeraa, adeemsa UNHCR fi lakkoofsota ariifachiisaa argadhu.",
            "hdr-services-title": "Tarree Tajaajiloota Murteessoo",
            "hdr-services-sub": "Kiliiniikota fayyaa, manneen barnoota afaaniifi dhaabbilee NGO barbaadi.",
            "hdr-community-title": "Wiirtuu Hawaasaa fi Arjoomtota",
            "hdr-community-sub": "Gaaffii gaafadhu, arjoomtota afaan kee dubbataniin wal-arguun walitti dhiyaadhu.",
            "hdr-learning-title": "Wiirtuu Barnootaa - Ogummaa Dijiitaalaa",
            "hdr-learning-sub": "Barnoota kompiyuutaraa tolaafi carraa hojii fageenyaa.",
            "hdr-awareness-title": "Duula Hubannoo Barnootaa",
            "hdr-awareness-sub": "Gabaasa loogii ykn waldhabdee iccitiin gabaasi.",
            "hdr-profile-title": "Pirofaayilii & Qindaa'ina",
            "hdr-profile-sub": "Filiannoo nageenyaafi afaan filatte bulchi.",
            "btn-translate-now": "Amma Hiiki",
            "btn-voice-input": "Sagalee Galchi",
            "btn-hotlines": "Lakkoofsa Ariifachiisaa",
            "btn-get-apk": "APK Buufadhu",
            "hero-title": "Baqataa Kamiyyuu Jireenya Nageenya Qabu Akka Ijaarratu Dandeessisuu",
            "hero-sub": "Saleem hiikaa afaaniifi deeggarsa seeraatiin gufuu afaanii balleessa."
        }
    };

    const LANGUAGE_METADATA = Object.freeze({
        en: { label: 'English', dir: 'ltr' },
        ar: { label: 'Egyptian Arabic', dir: 'rtl' },
        am: { label: 'Amharic', dir: 'ltr' },
        so: { label: 'Somali', dir: 'ltr' },
        fr: { label: 'French', dir: 'ltr' },
        ti: { label: 'Tigrinya', dir: 'ltr' },
        sw: { label: 'Swahili', dir: 'ltr' },
        ha: { label: 'Hausa', dir: 'ltr' },
        om: { label: 'Oromo', dir: 'ltr' }
    });

    const UI_I18N_ALIASES = Object.freeze({
        'nav-learn-translate': 'nav-learning',
        'nav-saleem-ai': 'nav-assistant',
        'nav-community-hub': 'nav-community',
        'nav-profile-dashboard': 'nav-profile'
    });

    // These messages are deliberately limited to language-contract states. They
    // are not substitutes for missing lesson or service translations.
    const LANGUAGE_RUNTIME_TEXT = Object.freeze({
        en: {
            coverageNotice: 'Some content is unavailable in the selected language. Egyptian Arabic content remains available where provided.',
            translationUnavailable: 'Translation unavailable in the selected language.',
            egyptianArabicOnly: 'Egyptian Arabic content only',
            languagePair: 'Language pair',
            startPractice: 'Start practice test',
            sectionLearn: 'Section A: Learn Egyptian & Culture Path',
            sectionLearnSub: 'Interactive Egyptian dialect path with situational practice and culture lessons.',
            dailyStreak: 'Daily Streak',
            totalXp: 'Total XP',
            jump: 'Jump',
            progress: 'Progress',
            sectionAi: 'Section B: Saleem AI (Egyptian Dialect AI Tutor)',
            sectionCommunity: 'Section C: Refugee Community Hub & Peer Forums',
            sectionProfile: 'Section D: Profile & Legal Institutions Access',
            brandSupport: 'Refugee Support',
            localProfile: 'Local Saleem profile',
            learningSnapshot: 'Personal Learning Snapshot',
            daysLabel: 'Days',
            lessonsLabel: 'Lessons',
            trackDialect: 'Track 1: Learn Egyptian Dialect',
            trackCulture: 'Track 2: Learn Egyptian Culture',
            datasetAvailable: 'Dataset available',
            datasetUnavailable: 'Dataset unavailable',
            loadingDataset: 'Loading learning dataset...',
            privateProgress: 'Private progress estimates from your activity on this device and synced account.',
            rank: 'Rank',
            learnerName: 'Learner Name',
            country: 'Country',
            xpPoints: 'XP Points',
            badge: 'Badge',
            noLessons: 'No lessons completed yet! Complete Lesson 1 to earn your first XP and rank on the Hall of Fame.',
            translatorPair: 'Translate between English and Egyptian Arabic.',
            assistantPair: 'Ask Saleem AI in English or Egyptian Arabic.',
            serviceFindHelp: 'Find Help Near Me',
            serviceChooseArea: 'Choose Area Manually',
            serviceSearchArea: 'Search This Area',
            servicePermission: 'Saleem uses your location once to sort verified services nearby. It is not stored or tracked.',
            serviceLocationDenied: 'Location was not shared. Choose an area manually instead.',
            serviceGpsUnavailable: 'Location is unavailable. Choose an area manually instead.',
            serviceNoResults: 'No verified services match this area or category.',
            serviceGovernorate: 'Governorate',
            serviceCity: 'City or area',
            serviceSort: 'Sort',
            serviceNearest: 'Nearest',
            serviceBestMatch: 'Best match',
            serviceRecentlyVerified: 'Recently verified'
            ,brandSupport: 'Refugee Support'
            ,localProfile: 'Local Saleem profile'
            ,learningSnapshot: 'Personal Learning Snapshot'
        },
        ar: {
            coverageNotice: '\u0628\u0639\u0636 \u0627\u0644\u0645\u062d\u062a\u0648\u0649 \u063a\u064a\u0631 \u0645\u062a\u0627\u062d \u0628\u0627\u0644\u0644\u063a\u0629 \u0627\u0644\u0645\u062e\u062a\u0627\u0631\u0629. \u0627\u0644\u0645\u062d\u062a\u0648\u0649 \u0627\u0644\u0645\u0635\u0631\u064a \u0645\u062a\u0627\u062d \u062d\u064a\u062b\u0645\u0627 \u064a\u0648\u062c\u062f.',
            translationUnavailable: '\u0627\u0644\u062a\u0631\u062c\u0645\u0629 \u063a\u064a\u0631 \u0645\u062a\u0627\u062d\u0629 \u0628\u0627\u0644\u0644\u063a\u0629 \u0627\u0644\u0645\u062e\u062a\u0627\u0631\u0629.',
            egyptianArabicOnly: '\u0627\u0644\u0645\u062d\u062a\u0648\u0649 \u0628\u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629 \u0641\u0642\u0637',
            languagePair: '\u0632\u0648\u062c \u0627\u0644\u0644\u063a\u0627\u062a',
            startPractice: '\u0627\u0628\u062f\u0623 \u0627\u062e\u062a\u0628\u0627\u0631 \u0627\u0644\u0645\u0645\u0627\u0631\u0633\u0629',
            sectionLearn: '\u0627\u0644\u0642\u0633\u0645 \u0623: \u062a\u0639\u0644\u0645 \u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629 \u0648\u0627\u0644\u062b\u0642\u0627\u0641\u0629',
            sectionLearnSub: 'مسار تفاعلي للهجة المصرية ودروس الثقافة.',
            dailyStreak: '\u0627\u0644\u0645\u062a\u0627\u0628\u0639\u0629 \u0627\u0644\u064a\u0648\u0645\u064a\u0629',
            totalXp: '\u0645\u062c\u0645\u0648\u0639 XP',
            jump: '\u0627\u0646\u062a\u0642\u0644',
            progress: '\u0627\u0644\u062a\u0642\u062f\u0645',
            sectionAi: '\u0627\u0644\u0642\u0633\u0645 \u0628: \u0645\u0633\u0627\u0639\u062f \u0633\u0644\u064a\u0645 \u0627\u0644\u0630\u0643\u064a',
            sectionCommunity: '\u0627\u0644\u0642\u0633\u0645 \u062c: \u0645\u0644\u062a\u0642\u0649 \u0627\u0644\u0645\u062c\u062a\u0645\u0639',
            sectionProfile: '\u0627\u0644\u0642\u0633\u0645 \u062f: \u0627\u0644\u0645\u0644\u0641 \u0627\u0644\u0634\u062e\u0635\u064a \u0648\u0627\u0644\u062e\u062f\u0645\u0627\u062a',
            brandSupport: '\u062f\u0639\u0645 \u0627\u0644\u0644\u0627\u062c\u0626\u064a\u0646',
            localProfile: '\u0645\u0644\u0641 \u0633\u0644\u064a\u0645 \u0627\u0644\u0645\u062d\u0644\u064a',
            learningSnapshot: '\u0645\u0644\u062e\u0635 \u0627\u0644\u062a\u0642\u062f\u0645 \u0627\u0644\u0634\u062e\u0635\u064a',
            daysLabel: '\u064a\u0648\u0645',
            lessonsLabel: '\u062f\u0631\u0648\u0633',
            trackDialect: '\u0627\u0644\u0645\u0633\u0627\u0631 1: \u062a\u0639\u0644\u0645 \u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629',
            trackCulture: '\u0627\u0644\u0645\u0633\u0627\u0631 2: \u062a\u0639\u0644\u0645 \u0627\u0644\u062b\u0642\u0627\u0641\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629',
            datasetAvailable: '\u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a \u0645\u062a\u0627\u062d\u0629',
            datasetUnavailable: '\u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a \u063a\u064a\u0631 \u0645\u062a\u0627\u062d\u0629',
            loadingDataset: '\u062c\u0627\u0631\u064a \u062a\u062d\u0645\u064a\u0644 \u0628\u064a\u0627\u0646\u0627\u062a \u0627\u0644\u062a\u0639\u0644\u0645...',
            privateProgress: '\u062a\u0642\u062f\u064a\u0631\u0627\u062a \u0627\u0644\u062a\u0642\u062f\u0645 \u0627\u0644\u062e\u0627\u0635\u0629 \u0628\u0646\u0634\u0627\u0637\u0643 \u0639\u0644\u0649 \u0647\u0630\u0627 \u0627\u0644\u062c\u0647\u0627\u0632 \u0648\u062d\u0633\u0627\u0628\u0643 \u0627\u0644\u0645\u062a\u0632\u0627\u0645\u0646.',
            rank: '\u0627\u0644\u0645\u0631\u062a\u0628\u0629',
            learnerName: '\u0627\u0633\u0645 \u0627\u0644\u0645\u062a\u0639\u0644\u0645',
            country: '\u0627\u0644\u062f\u0648\u0644\u0629',
            xpPoints: '\u0646\u0642\u0627\u0637 XP',
            badge: '\u0627\u0644\u0634\u0627\u0631\u0629',
            noLessons: 'لم تكمل أي درس بعد. أكمل الدرس 1 لكسب أول XP لك.',
            translatorPair: '\u062a\u0631\u062c\u0645 \u0628\u064a\u0646 \u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629 \u0648\u0627\u0644\u0644\u063a\u0629 \u0627\u0644\u0645\u062e\u062a\u0627\u0631\u0629.',
            assistantPair: '\u0627\u0633\u0623\u0644 \u0645\u0633\u0627\u0639\u062f \u0633\u0644\u064a\u0645 \u0628\u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629 \u0623\u0648 \u0627\u0644\u0644\u063a\u0629 \u0627\u0644\u0645\u062e\u062a\u0627\u0631\u0629.',
            serviceFindHelp: '\u062f\u0648\u0651\u0631 \u0644\u064a \u0639\u0644\u0649 \u0645\u0633\u0627\u0639\u062f\u0629 \u0642\u0631\u064a\u0628\u0629', serviceChooseArea: '\u0627\u062e\u062a\u0627\u0631 \u0627\u0644\u0645\u0646\u0637\u0642\u0629 \u0628\u0646\u0641\u0633\u0643', serviceSearchArea: '\u0627\u0628\u062d\u062b \u0641\u064a \u0627\u0644\u0645\u0646\u0637\u0642\u0629', servicePermission: '\u0633\u064a\u0633\u062a\u062e\u062f\u0645 \u0633\u0644\u064a\u0645 \u0645\u0648\u0642\u0639\u0643 \u0645\u0631\u0629 \u0648\u0627\u062d\u062f\u0629 \u0644ترتيب \u0627ل\u062e\u062fم\u0627ت \u0627\u0644\u0645\u0648\u062b\u0642\u0629. \u0644ا \u064aتم \u062a\u062e\u0632\u064a\u0646\u0647 \u0623و \u062a\u062a\u0628\u0639\u0647.', serviceLocationDenied: '\u0644\u0645 \u064aتم \u0645ش\u0627ر\u0643ة \u0627\u0644\u0645وقع. \u0627ختر \u0645نطقة \u064aدو\u064a\u0627.', serviceGpsUnavailable: '\u0627لمو\u0642ع \u063aير \u0645تاح. \u0627ختر \u0645نطقة \u064aدوي\u0627.', serviceNoResults: '\u0644\u0627 \u062a\u0648\u062c\u062f \u062e\u062f\u0645\u0627\u062a \u0645\u0648\u062b\u0642\u0629 \u0645\u0646\u0627\u0633\u0628\u0629 \u0644\u0644\u0645\u0646\u0637\u0642\u0629.', serviceGovernorate: '\u0627\u0644\u0645\u062d\u0627\u0641\u0638\u0629', serviceCity: '\u0627\u0644\u0645\u062f\u064a\u0646\u0629 \u0623\u0648 \u0627\u0644\u0645\u0646\u0637\u0642\u0629', serviceSort: '\u062a\u0631\u062a\u064a\u0628', serviceNearest: '\u0627\u0644\u0623\u0642\u0631\u0628', serviceBestMatch: '\u0623\u0646\u0633\u0628 \u062a\u0637\u0627\u0628\u0642', serviceRecentlyVerified: '\u0627\u0644\u0623\u062d\u062f\u062b \u062a\u0648\u062b\u064a\u0642\u0627'
            ,brandSupport: '\u062f\u0639\u0645 \u0627\u0644\u0644\u0627\u062c\u0626\u064a\u0646'
            ,localProfile: '\u0645\u0644\u0641 \u0633\u0644\u064a\u0645 \u0627\u0644\u0645\u062d\u0644\u064a'
            ,learningSnapshot: '\u0645\u0644\u062e\u0635 \u0627\u0644\u062a\u0642\u062f\u0645 \u0627\u0644\u0634\u062e\u0635\u064a'
        },
        am: { coverageNotice: '\u1230\u121b\u1290\u1271 \u12a8\u1270\u1218\u1228\u1320\u12cd \u1265\u127b \u12ad\u120d\u120d \u12a0\u12ed\u1308\u129d\u121d\u1362 \u12e8\u130d\u133d\u1275 \u12a0\u1228\u1265\u129b \u12ed\u1308\129b\u120d\u1362', translationUnavailable: '\u1275\u122d\u1309\u121d \u12a0\u1208\u1270\u1308\1298\u121d\u1362', egyptianArabicOnly: '\u12e8\u130d\u133d\u1275 \u12a0\u1228\u1265\u129b \u12ed\u1308\u129b\u120d\u1362', languagePair: '\u12e8\u1270\u12a8\u1348\u1270 \u124b\1295\u124b\u1362' },
        so: { coverageNotice: 'Qaar ka mid ah waxyaabaha lama heli karo luqadda la doortay. Carabiga Masariga ah ayaa la muujiyaa marka uu jiro.', translationUnavailable: 'Turjumaad lagama heli karo luqadda la doortay.', egyptianArabicOnly: 'Kaliya lahjada Carabiga Masariga ah', languagePair: 'Lammaanaha luqadaha' },
        fr: { coverageNotice: 'Certains contenus ne sont pas disponibles dans la langue sélectionnée. Le contenu en arabe égyptien reste affiché lorsqu’il existe.', translationUnavailable: 'Traduction indisponible dans la langue sélectionnée.', egyptianArabicOnly: 'Contenu en arabe égyptien uniquement', languagePair: 'Paire de langues' },
        ti: { coverageNotice: '\u12ab\u12e5\u1273 \u12dd\u1270\u1218\u1228\u1338 \u12ed\u122d\u12a8\u1265\u1362 \u12d3\u1228\u1265\u129b \u130d\u1265\u133d \u12a3\u1265 \u12dd\u1205\u120d\u12cc \u12a5\u12cb\u1295 \u12ed\u122d\u12a8\u1265\u1362', translationUnavailable: '\u1275\u122d\u1309\u121d \u12a3\u12ed\u122d\u12a8\u1265\u1295\u1362', egyptianArabicOnly: '\u130d\u1265\u133d \u12d3\u1228\u1265\u129b \u130e\u1290\u1295\u1362', languagePair: '\u1213\u1218\u12f0\u1275 \u1265\u122d\u12a5\u1272' },
        sw: { coverageNotice: 'Baadhi ya maudhui hayapatikani katika lugha uliyochagua. Maudhui ya Kiarabu cha Misri yanaonyeshwa yanapopatikana.', translationUnavailable: 'Tafsiri haipatikani katika lugha uliyochagua.', egyptianArabicOnly: 'Maudhui ya Kiarabu cha Misri pekee', languagePair: 'Jozi ya lugha' },
        ha: { coverageNotice: 'Ba a samun wasu bayanai a harshen da aka zaba. Ana nuna Larabcin Masar idan akwai.', translationUnavailable: 'Ba a samun fassara a harshen da aka zaba.', egyptianArabicOnly: 'Abun cikin Larabcin Masar kawai', languagePair: 'Ma’auratan harsuna' },
        om: { coverageNotice: 'Qabiyyeen qabiyyee afaan filatametti hin argamu. Afaan Arabaa Gibxi yeroo jiru ni mul’ata.', translationUnavailable: 'Hiikni afaan filatametti hin argamu.', egyptianArabicOnly: 'Qabiyyee Afaan Arabaa Gibxi qofa', languagePair: 'Lama afaanii' }
    });

    const SERVICE_RUNTIME_TEXT = Object.freeze({
        en: { find: 'Find Help Near Me', area: 'Choose Area Manually', search: 'Search This Area', permission: 'Saleem uses your location once to sort verified services nearby. It is not stored or tracked.', denied: 'Location was not shared. Choose an area manually instead.', unavailable: 'Location is unavailable. Choose an area manually instead.', empty: 'No verified services match this area or category.', governorate: 'Governorate', city: 'City or area', sort: 'Sort', nearest: 'Nearest', best: 'Best match', recent: 'Recently verified' },
        ar: { find: '\u062f\u0648\u0651\u0631 \u0644\u064a \u0639\u0644\u0649 \u0645\u0633\u0627\u0639\u062f\u0629 \u0642\u0631\u064a\u0628\u0629', area: '\u0627\u062e\u062a\u0627\u0631 \u0627\u0644\u0645\u0646\u0637\u0642\u0629 \u0628\u0646\u0641\u0633\u0643', search: '\u0627\u0628\u062d\u062b \u0641\u064a \u0627\u0644\u0645\u0646\u0637\u0642\u0629', permission: '\u0633\u064a\u0633\u062a\u062e\u062f\u0645 \u0633\u0644\u064a\u0645 \u0645\u0648\u0642\u0639\u0643 \u0645\u0631\u0629 \u0648\u0627\u062d\u062f\u0629 \u0644\u062a\u0631\u062a\u064a\u0628 \u0627\u0644\u062e\u062f\u0645\u0627\u062a \u0627\u0644\u0645\u0648\u062b\u0642\u0629. \u0644\u0627 \u064a\u062a\u0645 \u062a\u062e\u0632\u064a\u0646\u0647 \u0623\u0648 \u062a\u062a\u0628\u0639\u0647.', denied: '\u0644\u0645 \u064a\u062a\u0645 \u0645\u0634\u0627\u0631\u0643\u0629 \u0627\u0644\u0645\u0648\u0642\u0639. \u0627\u062e\u062a\u0631 \u0645\u0646\u0637\u0642\u0629 \u064a\u062f\u0648\u064a\u0627.', unavailable: '\u0627\u0644\u0645\u0648\u0642\u0639 \u063a\u064a\u0631 \u0645\u062a\u0627\u062d. \u0627\u062e\u062a\u0631 \u0645\u0646\u0637\u0642\u0629 \u064a\u062f\u0648\u064a\u0627.', empty: '\u0644\u0627 \u062a\u0648\u062c\u062f \u062e\u062f\u0645\u0627\u062a \u0645\u0648\u062b\u0642\u0629 \u0645\u0646\u0627\u0633\u0628\u0629 \u0644\u0644\u0645\u0646\u0637\u0642\u0629.', governorate: '\u0627\u0644\u0645\u062d\u0627\u0641\u0638\u0629', city: '\u0627\u0644\u0645\u062f\u064a\u0646\u0629 \u0623\u0648 \u0627\u0644\u0645\u0646\u0637\u0642\u0629', sort: '\u062a\u0631\u062a\u064a\u0628', nearest: '\u0627\u0644\u0623\u0642\u0631\u0628', best: '\u0623\u0646\u0633\u0628 \u062a\u0637\u0627\u0628\u0642', recent: '\u0627\u0644\u0623\u062d\u062f\u062b \u062a\u0648\u062b\u064a\u0642\u0627' },
        fr: { find: 'Trouver de l’aide près de moi', area: 'Choisir une zone manuellement', search: 'Chercher dans cette zone', permission: 'Saleem utilise votre position une seule fois pour classer les services vérifiés à proximité. Elle n’est ni enregistrée ni suivie.', denied: 'Position non partagée. Choisissez plutôt une zone manuellement.', unavailable: 'Position indisponible. Choisissez une zone manuellement.', empty: 'Aucun service vérifié ne correspond à cette zone.', governorate: 'Gouvernorat', city: 'Ville ou zone', sort: 'Trier', nearest: 'Plus proche', best: 'Meilleure correspondance', recent: 'Vérifié récemment' },
        so: { find: 'Raadi caawimo ii dhow', area: 'Aagga gacanta ku dooro', search: 'Aaggan ka raadi', permission: 'Saleem wuxuu goobtaada isticmaalaa hal mar si uu u kala hormariyo adeegyada la xaqiijiyay. Lama kaydiyo ama lama raaco.', denied: 'Goobta lama wadaagin. Aag gacanta ku dooro.', unavailable: 'Goobtu ma heli karto. Aag gacanta ku dooro.', empty: 'Adeegyo la xaqiijiyay lagama helin aaggan.', governorate: 'Gobolka', city: 'Magaalada ama aagga', sort: 'Kala saar', nearest: 'Ugu dhow', best: 'Kuwa ugu habboon', recent: 'Dhawaan la xaqiijiyay' },
        ti: { find: 'ሓገዝ ኣብ ኣብያተይ ድለይ', area: 'ከባቢ ብኢድካ ምረጽ', search: 'ኣብዚ ከባቢ ድለይ', permission: 'Saleem ንኣገልግሎታት ንምስራዕ ቦታኻ ሓንሳብ ጥራይ ይጥቀመሉ። ኣይዕቀብን ኣይከታተልን።', denied: 'ቦታ ኣይተካፈልካን። ከባቢ ብኢድካ ምረጽ።', unavailable: 'ቦታ ኣይርከብን። ከባቢ ብኢድካ ምረጽ።', empty: 'ኣብዚ ከባቢ ዝተረጋገጸ ኣገልግሎት የለን።', governorate: 'ኣውራጃ', city: 'ከተማ ወይ ከባቢ', sort: 'ስርዓት', nearest: 'ዝቐረበ', best: 'ዝበለጸ ምስማማዕ', recent: 'ቀረባ ግዜ ዝተረጋገጸ' },
        sw: { find: 'Tafuta msaada karibu nami', area: 'Chagua eneo mwenyewe', search: 'Tafuta katika eneo hili', permission: 'Saleem hutumia eneo lako mara moja kupanga huduma zilizothibitishwa zilizo karibu. Halihifadhiwi wala kufuatiliwa.', denied: 'Eneo halikushirikiwa. Chagua eneo mwenyewe.', unavailable: 'Eneo halipatikani. Chagua eneo mwenyewe.', empty: 'Hakuna huduma iliyothibitishwa katika eneo hili.', governorate: 'Gavana', city: 'Mji au eneo', sort: 'Panga', nearest: 'Karibu zaidi', best: 'Inayolingana zaidi', recent: 'Imethibitishwa hivi karibuni' },
        ha: { find: 'Nemo taimako kusa da ni', area: 'Zabi yanki da hannu', search: 'Nemo a wannan yanki', permission: 'Saleem zai yi amfani da wurinka sau daya don jera tabbatattun ayyuka kusa. Ba a adana ko bin sa.', denied: 'Ba a raba wurin ba. Zabi yanki da hannu.', unavailable: 'Ba a samun wurin. Zabi yanki da hannu.', empty: 'Babu tabbataccen sabis a wannan yankin.', governorate: 'Gwamnati', city: 'Birni ko yanki', sort: 'Tsara', nearest: 'Mafi kusa', best: 'Mafi dacewa', recent: 'An tabbatar kwanan nan' },
        om: { find: 'Gargaarsa naannoo koo barbaadi', area: 'Naannoo harkaan filadhu', search: 'Naannoo kana keessa barbaadi', permission: 'Saleem tajaajiloota mirkanaa’an naannoo kee jiran tartiibsuuf bakka kee yeroo tokko qofa fayyadama. Hin kuufamu, hin hordofamus.', denied: 'Bakka hin qoodamne. Naannoo harkaan filadhu.', unavailable: 'Bakka hin argamne. Naannoo harkaan filadhu.', empty: 'Tajaajilli mirkanaa’e naannoo kana keessatti hin argamne.', governorate: 'Bulchiinsa', city: 'Magaalaa ykn naannoo', sort: 'Tartiibsi', nearest: 'Kan dhihoo', best: 'Kan caalaatti walsimu', recent: 'Dhiheenya mirkanaa’e' }
    });

    // Shared shell copy for legacy controls that now participate in the same
    // runtime localization contract as the learning and service surfaces.
    const PREMIUM_UI_TEXT = Object.freeze({
        en: { aiIntro: 'Conversational AI companion trained on native Egyptian dialect. Practice real scenarios, receive grammar feedback, and ask any questions.', aiScenarios: 'Interactive Roleplay Practice Scenarios', aiScenariosSub: 'Select a real-world scenario to practice conversation with Saleem AI:', scenarioCafe: 'Ordering at a Cafe (Ahwa Saada)', scenarioHospital: 'At the Hospital & Pharmacy', scenarioPolice: 'Police Station & Legal Protocol', scenarioRental: 'Apartment Lease Negotiation', scenarioTransport: 'Microbus & Taxi Directions', communityIntro: 'Refugee-safe peer learning space, discussion forums, practical resource sharing, weekly challenges, and community feedback.', forumAll: 'All Topics', forumLanguage: 'Language Questions', forumCulture: 'Cultural Discussions', forumTips: 'Local Area Tips', forumStories: 'Success Stories', postHeading: 'Post a Question or Tip', postTitlePlaceholder: 'Topic Title (e.g. Best Arabic language courses in Nasr City?)', postBodyPlaceholder: 'Share details or tips with fellow refugees...', submitPost: 'Submit Post', profileIntro: 'Personal learning dashboard, local Saleem profile, and verified-service access finder.' },
        ar: { aiIntro: '\u0645\u0633\u0627\u0639\u062f \u0645\u062d\u0627\u062f\u062b\u0629 \u0645\u062f\u0631\u0651\u0628 \u0639\u0644\u0649 \u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629. \u062a\u062f\u0631\u0651\u0628 \u0639\u0644\u0649 \u0645\u0648\u0627\u0642\u0641 \u062d\u0642\u064a\u0642\u064a\u0629 \u0648\u0627\u062d\u0635\u0644 \u0639\u0644\u0649 \u0645\u0644\u0627\u062d\u0638\u0627\u062a \u0646\u062d\u0648\u064a\u0629 \u0648\u0627\u0633\u0623\u0644 \u0623\u064a \u0633\u0624\u0627\u0644.', aiScenarios: '\u0645\u0648\u0627\u0642\u0641 \u062a\u062f\u0631\u064a\u0628 \u062a\u0641\u0627\u0639\u0644\u064a\u0629', aiScenariosSub: '\u0627\u062e\u062a\u0631 \u0645\u0648\u0642\u0641\u0627\u064b \u0645\u0646 \u0627\u0644\u062d\u064a\u0627\u0629 \u0627\u0644\u064a\u0648\u0645\u064a\u0629 \u0644\u0644\u062a\u062f\u0631\u0651\u0628 \u0645\u0639 \u0645\u0633\u0627\u0639\u062f \u0633\u0644\u064a\u0645:', scenarioCafe: '\u0637\u0644\u0628 \u0641\u064a \u0643\u0627\u0641\u064a\u0647 (\u0642\u0647\u0648\u0629 \u0633\u0627\u062f\u0629)', scenarioHospital: '\u0641\u064a \u0627\u0644\u0645\u0633\u062a\u0634\u0641\u0649 \u0648\u0627\u0644\u0635\u064a\u062f\u0644\u064a\u0629', scenarioPolice: '\u0642\u0633\u0645 \u0627\u0644\u0634\u0631\u0637\u0629 \u0648\u0627\u0644\u0625\u062c\u0631\u0627\u0621\u0627\u062a \u0627\u0644\u0642\u0627\u0646\u0648\u0646\u064a\u0629', scenarioRental: '\u0627\u0644\u062a\u0641\u0627\u0648\u0636 \u0639\u0644\u0649 \u0625\u064a\u062c\u0627\u0631 \u0634\u0642\u0629', scenarioTransport: '\u0627\u062a\u062c\u0627\u0647\u0627\u062a \u0627\u0644\u0645\u064a\u0643\u0631\u0648\u0628\u0627\u0635 \u0648\u0627\u0644\u062a\u0627\u0643\u0633\u064a', communityIntro: '\u0645\u0633\u0627\u062d\u0629 \u0622\u0645\u0646\u0629 \u0644\u0644\u062a\u0639\u0644\u0651\u0645 \u0645\u0639 \u0627\u0644\u0623\u0642\u0631\u0627\u0646 \u0648\u0645\u0646\u062a\u062f\u0649 \u0644\u0644\u0646\u0642\u0627\u0634 \u0648\u0645\u0634\u0627\u0631\u0643\u0629 \u0627\u0644\u0645\u0648\u0627\u0631\u062f \u0648\u062a\u062d\u062f\u064a\u0627\u062a \u0623\u0633\u0628\u0648\u0639\u064a\u0629.', forumAll: '\u0643\u0644 \u0627\u0644\u0645\u0648\u0636\u0648\u0639\u0627\u062a', forumLanguage: '\u0623\u0633\u0626\u0644\u0629 \u0627\u0644\u0644\u063a\u0629', forumCulture: '\u0646\u0642\u0627\u0634\u0627\u062a \u0627\u0644\u062b\u0642\u0627\u0641\u0629', forumTips: '\u0646\u0635\u0627\u0626\u062d \u0627\u0644\u0645\u0646\u0627\u0637\u0642', forumStories: '\u0642\u0635\u0635 \u0627\u0644\u0646\u062c\u0627\u062d', postHeading: '\u0627\u0646\u0634\u0631 \u0633\u0624\u0627\u0644\u0627\u064b \u0623\u0648 \u0646\u0635\u064a\u062d\u0629', postTitlePlaceholder: '\u0639\u0646\u0648\u0627\u0646 \u0627\u0644\u0645\u0648\u0636\u0648\u0639 (\u0645\u062b\u0627\u0644: \u0623\u0641\u0636\u0644 \u062f\u0648\u0631\u0627\u062a \u0627\u0644\u0639\u0631\u0628\u064a\u0629 \u0641\u064a \u0645\u062f\u064a\u0646\u0629 \u0646\u0635\u0631\u061f)', postBodyPlaceholder: '\u0634\u0627\u0631\u0643 \u0627\u0644\u062a\u0641\u0627\u0635\u064a\u0644 \u0623\u0648 \u0627\u0644\u0646\u0635\u0627\u0626\u062d \u0645\u0639 \u0627\u0644\u0622\u062e\u0631\u064a\u0646...', submitPost: '\u0646\u0634\u0631 \u0627\u0644\u0645\u0634\u0627\u0631\u0643\u0629', profileIntro: '\u0644\u0648\u062d\u0629 \u062a\u0639\u0644\u0651\u0645 \u0634\u062e\u0635\u064a\u0629 \u0648\u0645\u0644\u0641 \u0633\u0644\u064a\u0645 \u0627\u0644\u0645\u062d\u0644\u064a \u0648\u0623\u062f\u0627\u0629 \u0627\u0644\u0639\u062b\u0648\u0631 \u0639\u0644\u0649 \u0627\u0644\u062e\u062f\u0645\u0627\u062a \u0627\u0644\u0645\u0648\u062b\u0642\u0629.' },
        fr: { aiIntro: 'Assistant conversationnel entraîné sur le dialecte égyptien. Pratiquez des situations réelles, recevez des corrections et posez vos questions.', aiScenarios: 'Situations de pratique interactives', aiScenariosSub: 'Choisissez une situation réelle pour pratiquer avec l’assistant Saleem :', scenarioCafe: 'Commander dans un café (ahwa saada)', scenarioHospital: 'À l’hôpital et à la pharmacie', scenarioPolice: 'Commissariat et démarches juridiques', scenarioRental: 'Négocier le loyer d’un appartement', scenarioTransport: 'Itinéraires en microbus et taxi', communityIntro: 'Espace sûr d’apprentissage entre pairs, discussions, partage de ressources, défis hebdomadaires et retours de la communauté.', forumAll: 'Tous les sujets', forumLanguage: 'Questions de langue', forumCulture: 'Discussions culturelles', forumTips: 'Conseils locaux', forumStories: 'Histoires de réussite', postHeading: 'Publier une question ou un conseil', postTitlePlaceholder: 'Titre du sujet (ex. meilleurs cours d’arabe à Nasr City ?)', postBodyPlaceholder: 'Partagez des détails ou des conseils avec la communauté...', submitPost: 'Publier', profileIntro: 'Tableau de bord d’apprentissage, profil Saleem local et recherche de services vérifiés.' },
        so: { aiIntro: 'Kaaliye wada sheekeysi oo lagu tababaray lahjadda Masar. Ku celceli xaalado dhab ah, hel sixid naxwe, oo weydii su’aalahaaga.', aiScenarios: 'Xaalado tababar is-dhexgal ah', aiScenariosSub: 'Dooro xaalad nololeed si aad ula hadasho Kaaliyaha Saleem:', scenarioCafe: 'Dalbashada kafateeriyada (Ahwa Saada)', scenarioHospital: 'Isbitaalka iyo farmashiyaha', scenarioPolice: 'Saldhigga booliska iyo habraaca sharciga', scenarioRental: 'Gorgortanka kirada guri', scenarioTransport: 'Tilmaamaha bas-yar iyo taksi', communityIntro: 'Goob ammaan ah oo waxbarasho iyo wadaag khibrad ah, dood, khayraad, caqabado toddobaadle ah iyo jawaab-celin bulshada.', forumAll: 'Dhammaan mawduucyada', forumLanguage: 'Su’aalaha luqadda', forumCulture: 'Doodaha dhaqanka', forumTips: 'Talooyinka deegaanka', forumStories: 'Sheekooyinka guusha', postHeading: 'Qor su’aal ama talo', postTitlePlaceholder: 'Cinwaanka mawduuca (tusaale: koorsooyinka Carabiga ee ugu fiican Nasr City?)', postBodyPlaceholder: 'La wadaag faahfaahin ama talooyin...', submitPost: 'Gudbi qoraalka', profileIntro: 'Dashboard-ka waxbarashada, profile Saleem iyo raadinta adeegyada la xaqiijiyay.' },
        am: { aiIntro: '\u12e8\u130d\b5\u1275 \u12e8\u12a0\u134d \u124b\u1295\u124b \u12e8\u1230\u1208\u1300 \u12e8\u12cd\u12ed\u12ed\u1275 \u1228\u12f3\u1275\u1362 \u12e8\u12a5\u12cd\u1290\u1270\u129b \u1201\u1294\u1273\u12ce\u127d\u1295 \u12ed\u1208\u121b\u121d\u12f1\u1363 \u12e8\u1230\u12cb\u1230\u12cd \u12a5\u122d\u121b\u1275 \u12eb\u130d\u1299 \u12a5\u1293 \u1305\u12e7\u1270\u12cd\u1295 \u12ed\u1300\u121d\u1229\u1362', aiScenarios: '\u1270\u132d\u1263\u122b\u12ca \u12e8\u12cd\u12ed\u12ed\u1275 \u1201\u1294\u1273\u12ce\u127d', aiScenariosSub: '\u12a8\u1233\u120a\u121d \u130b\u122d \u1208\u1218\u1208\u121b\u1218\u12f5 \u12e8\u12a5\u12cd\u1290\u1270\u129b \u1205\u12ed\u12c8\u1275 \u1201\u1294\u1273 \u12ed\u121d\u1228\u1321\u1362', scenarioCafe: '\u1260\u12ab\u134c \u121b\u12d8\u12dd (\u12a0\u1205\u12cb \u1233\u12f3)', scenarioHospital: '\u1260\u1206\u1235\u1352\u1273\u120d\u1293 \u12e8\u1210\u12aa\u121d\u1293 \u1218\u12f5\u1210\u1292\u1275', scenarioPolice: '\u12e8\u1356\u120a\u1235 \u1303\u1275\u12eb\u1293 \u12e8\u1215\u130d \u1202\u12f0\u1275', scenarioRental: '\u12e8\u12a0\u1353\u122d\u1273\u121b \u12aa\u122b\u12ed \u12f5\u122d\u12f5\u122d', scenarioTransport: '\u12e8\u121a\u12ad\u122e\u1263\u1235\u1293 \u1273\u12ad\u1232 \u12a0\u1245\u1323\u132b', communityIntro: '\u12f0\u1205\u1295\u1290\u1271 \u12e8\u1270\u1320\u1260\u1240 \u12e8\u12a5\u1240\u12ee\u127d \u1218\u121b\u122a\u12eb\u1363 \u12cd\u12ed\u12ed\u1275\u1363 \u12e8\u1200\u1265\u1275 \u1218\u130b\u122b\u1275 \u12a5\u1293 \u12e8\u1233\u121d\u1295\u1275 \u1270\u132b\u12f3\u122e\u1276\u127d\u1362', forumAll: '\u1201\u1209\u121d \u122d\u12d5\u1236\u127d', forumLanguage: '\u12e8\u124b\u1295\u124b \u1305\u12e6\u1276\u127d', forumCulture: '\u12e8\u1263\u1205\u120d \u12cd\u12ed\u12ed\u1276\u127d', forumTips: '\u12e8\u12a0\u12ab\u1263\u1262 \u121d\u12ad\u122e\u127d', forumStories: '\u12e8\u1235\u12ac\u1275 \u1273\u122a\u12ab\u12ce\u127d', postHeading: '\u1305\u12e7\u1270 \u12c8\u12ed\u121d \u121d\u12ad\u122d \u12eb\u130b\u1229', postTitlePlaceholder: '\u12e8\u122d\u12a5\u1235 \u1235\u121d', postBodyPlaceholder: '\u12dd\u122d\u12dd\u122e\u127d\u1295 \u12eb\u130b\u1229...', submitPost: '\u120d\u1305\u1275 \u12eb\u1235\u1308\u1261', profileIntro: '\u12e8\u130d\u120d \u12e8\u1218\u121b\u122a\u12eb \u12ae\u1295\u1270\u1295\u1275\u1363 \u12e8\u1233\u120a\u121d \u1218\u1308\u1208\u132b\u1363 \u12e8\u1270\u1228\u130b\u1321 \u12a0\u1308\u120d\u130d\u120e\u1276\u127d \u1218\u1348\u130a\u12eb\u1362' },
        ti: { aiIntro: '\u1265\u124b\u1295\u124b \u130d\u1265\u133a \u12dd\u1230\u120d\u1300 \u12a3\u1308\u130b\u12dd\u1362 \u12a9\u1290\u1273\u1275 \u1270\u1208\u121b\u1218\u12f1\u1363 \u12a5\u122d\u121b\u1275 \u1230\u12cb\u1235\u12cd \u1270\u1240\u1260\u1209\u1363 \u120e\u1275\u12a3 \u12a3\u1245\u122d\u1261\u1362', aiScenarios: '\u1270\u130d\u1263\u122b\u12ca \u12dd\u122d\u122d\u1265 \u12a9\u1290\u1273\u1275', aiScenariosSub: '\u121d\u1235 \u1233\u120a\u121d \u12a5\u1295\u1270\u1208\u121b\u1218\u12f5 \u12a9\u1290\u1273\u1275 \u121d\u1228\u1329\u1362', scenarioCafe: '\u12a3\u1265 \u12ab\u134c \u121d\u12a5\u12db\u12dd', scenarioHospital: '\u12a3\u1265 \u1215\u12c1\u1235\u1352\u1273\u120d\u1295 \u134b\u122d\u121b\u1232\u1295', scenarioPolice: '\u1323\u1265\u12eb \u1356\u120a\u1235\u1295 \u1205\u130b\u12ca \u1235\u122d\u12d3\u1275\u1295', scenarioRental: '\u1293\u12ed \u12a3\u1353\u122d\u1273\u121b \u12ad\u122b\u12ed \u12f5\u122d\u12f2\u122d', scenarioTransport: '\u12a3\u1295\u1348\u1275 \u121a\u12ad\u122e\u1263\u1235\u1295 \u1273\u12ad\u1232\u1295', communityIntro: '\u12cd\u1201\u1235 \u12a3\u1265\u122e \u1270\u121b\u1203\u122e \u1266\u1273\u1363 \u12dd\u122d\u122d\u1265\u1363 \u121d\u12f5\u122b\u1275\u1295 \u121d\u12ad\u134b\u120d\u1362', forumAll: '\u12a9\u120e\u121d \u12a3\u122d\u12a5\u1235\u1273\u1275', forumLanguage: '\u1205\u1276\u1273\u1275 \u124b\u1295\u124b', forumCulture: '\u12dd\u122d\u122d\u1265 \u1263\u1205\u120a', forumTips: '\u121d\u12bd\u122a \u12a8\u1263\u1262', forumStories: '\u12db\u1295\u1273\u1273\u1275 \u12d3\u12c8\u1275', postHeading: '\u1205\u1276 \u12c8\u12ed \u121d\u12bd\u122a \u1208\u1325\u1349', postTitlePlaceholder: '\u12a3\u122d\u12a5\u1235\u1272', postBodyPlaceholder: '\u12dd\u122d\u12dd\u122d \u12a3\u12ab\u134d\u1209...', submitPost: '\u120d\u1305\u1352 \u1208\u12a3\u12bd', profileIntro: '\u1293\u12ed \u1275\u121d\u1205\u122d\u1272 \u12f3\u123d\u1266\u122d\u12f5\u1363 \u1293\u12ed \u1233\u120a\u121d \u1218\u1308\u1208\u132a\u1363 \u12cd\u1201\u1233\u1275 \u12a3\u1308\u120d\u130d\u120e\u1273\u1275 \u12f5\u1208\u12ed\u1362' },
        sw: { aiIntro: 'Msaidizi wa mazungumzo aliyefundishwa kwa lahaja ya Misri. Fanya mazoezi ya hali halisi, pata mrejesho wa sarufi na uliza maswali.', aiScenarios: 'Mazingira ya Mazoezi ya Mazungumzo', aiScenariosSub: 'Chagua hali ya maisha halisi ya kufanya mazoezi na Msaidizi Saleem:', scenarioCafe: 'Kuagiza kwenye cafe (Ahwa Saada)', scenarioHospital: 'Hospitalini na famasia', scenarioPolice: 'Kituo cha polisi na taratibu za kisheria', scenarioRental: 'Kujadiliana kodi ya nyumba', scenarioTransport: 'Maelekezo ya microbus na teksi', communityIntro: 'Nafasi salama ya kujifunza pamoja, mijadala, kushirikiana rasilimali, changamoto za kila wiki na maoni ya jamii.', forumAll: 'Mada zote', forumLanguage: 'Maswali ya lugha', forumCulture: 'Mijadala ya utamaduni', forumTips: 'Vidokezo vya eneo', forumStories: 'Hadithi za mafanikio', postHeading: 'Chapisha swali au ushauri', postTitlePlaceholder: 'Kichwa cha mada', postBodyPlaceholder: 'Shiriki maelezo au ushauri na jamii...', submitPost: 'Tuma chapisho', profileIntro: 'Dashibodi ya kujifunza, wasifu wa Saleem na kitafuta huduma zilizothibitishwa.' },
        ha: { aiIntro: 'Mataimakin tattaunawa da aka horar da shi kan harshen Masar. Yi atisaye kan yanayi na gaske, sami gyaran nahawu, kuma yi tambayoyi.', aiScenarios: 'Yanayin Horon Tattaunawa', aiScenariosSub: 'Zabi yanayi na rayuwa domin atisaye da Mataimakin Saleem:', scenarioCafe: 'Yin oda a cafe (Ahwa Saada)', scenarioHospital: 'Asibiti da kantin magani', scenarioPolice: 'Ofishin yan sanda da tsarin doka', scenarioRental: 'Tattaunawar kudin haya', scenarioTransport: 'Hanyar microbus da tasi', communityIntro: 'Wurin koyo mai aminci tare da yan uwa, tattaunawa, raba albarkatu, kalubalen mako-mako da raayoyin alumma.', forumAll: 'Dukkan batutuwa', forumLanguage: 'Tambayoyin harshe', forumCulture: 'Tattaunawar aladu', forumTips: 'Shawarwarin yanki', forumStories: 'Labarun nasara', postHeading: 'Wallafa tambaya ko shawara', postTitlePlaceholder: 'Taken batu', postBodyPlaceholder: 'Raba bayani ko shawara da alumma...', submitPost: 'Aika wallafa', profileIntro: 'Allon karatu, bayanin Saleem da mai nemo ayyukan da aka tabbatar.' },
        om: { aiIntro: 'Gargaarsa haasawa afaan Arabaa Gibxii irratti leenjifame. Haala dhugaa shaakali, sirreeffama caaslugaa argadhu, gaaffiis gaafadhu.', aiScenarios: 'Haala Shaakala Haasawaa', aiScenariosSub: 'Haala jireenya dhugaa tokko filadhu, Gargaarsa Saleem waliin shaakali:', scenarioCafe: 'Kaafee keessatti ajajuu (Ahwa Saada)', scenarioHospital: 'Hospitaalaa fi mana qorichaa', scenarioPolice: 'Buufata poolisii fi adeemsa seeraa', scenarioRental: 'Kiraa mana irratti marii', scenarioTransport: 'Qajeelfama microbus fi taaksii', communityIntro: 'Bakka barnoota hiriyootaa nageenya qabu, marii, qoodinsa qabeenyaa, qormaata torbanii fi yaada hawaasaa.', forumAll: 'Mata-dureewwan hunda', forumLanguage: 'Gaaffiiwwan afaanii', forumCulture: 'Marii aadaa', forumTips: 'Gorsa naannoo', forumStories: 'Seenaa milkaa inaa', postHeading: 'Gaaffii ykn gorsa maxxansi', postTitlePlaceholder: 'Mata-duree', postBodyPlaceholder: 'Bal ina ykn gorsa hawaasa waliin qoodi...', submitPost: 'Maxxansa ergi', profileIntro: 'Daashboordii barnootaa, piroofaayila Saleem fi tajaajila mirkanaa e barbaadi.' }
    });

    const PREMIUM_UI_OVERRIDES = Object.freeze({
        ar: { chatWelcome: '\u0623\u0647\u0644\u0627\u064b \u0648\u0633\u0647\u0644\u0627\u064b! \u0627\u0633\u0623\u0644 \u0633\u0624\u0627\u0644\u0627\u064b \u0623\u0648 \u0627\u062e\u062a\u0631 \u0645\u0648\u0642\u0641\u0627\u064b \u0644\u0644\u062a\u062f\u0631\u0651\u0628.', },
        am: { aiIntro: '\u12e8\u130d\u1265\u1275 \u12e8\u12a0\u134d \u124b\u1295\u124b \u12e8\u1230\u1208\u1300 \u12e8\u12cd\u12ed\u12ed\u1275 \u1228\u12f3\u1275\u1362 \u12e8\u12a5\u12cd\u1290\u1270\u129b \u1201\u1294\u1273\u12ce\u127d\u1295 \u12ed\u1208\u121b\u121d\u12f1\u1363 \u12e8\u1230\u12cb\u1230\u12cd \u12a5\u122d\u121b\u1275 \u12eb\u130d\u1299 \u12a5\u1293 \u1305\u12e7\u1270\u12cd\u1295 \u12ed\u1300\u121d\u1229\u1362' },
        ti: { chatTutor: '\u12a3\u1308\u130b\u12dd Saleem:' }
    });

    const CHAT_UI_TEXT = Object.freeze({
        en: { chatTutor: 'Saleem AI Tutor:', chatWelcome: 'Ahlan wa Sahlan! I am your Egyptian Dialect AI Companion. Ask me a question or choose a practice scenario.', quickMetro: 'Cairo Metro', quickRent: 'Apartment Rent', quickUnhcr: 'UNHCR Office', quickPharmacy: 'Pharmacy Phrases', chatPlaceholder: 'Type a message in your language or Egyptian Arabic...' },
        ar: { chatTutor: '\u0645\u0633\u0627\u0639\u062f \u0633\u0644\u064a\u0645:', chatWelcome: '\u0623\u0647\u0644\u0627\u064b \u0648\u0633\u0647\u0644\u0627\u064b! \u0627\u0633\u0623\u0644 \u0633\u0624\u0627\u0644\u0627\u064b \u0623\u0648 \u0627\u062e\u062a\u0631 \u0645\u0648\u0642\u1d34\u0641\u0627\u064b \u0644\u0644\u062a\u062f\u0631\u0651\u0628.', quickMetro: '\u0645\u062a\u0631\u0648 \u0627\u0644\u0642\u0627\u0647\u0631\u0629', quickRent: '\u0625\u064a\u062c\u0627\u0631 \u0634\u0642\u0629', quickUnhcr: '\u0645\u0643\u062a\u0628 UNHCR', quickPharmacy: '\u0639\u0628\u0627\u0631\u0627\u062a \u0627\u0644\u0635\u064a\u062f\u0644\u064a\u0629', chatPlaceholder: '\u0627\u0643\u062a\u0628 \u0631\u0633\u0627\u0644\u0629 \u0628\u0644\u063a\u062a\u0643 \u0623\u0648 \u0628\u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629...' },
        fr: { chatTutor: 'Assistant IA Saleem :', chatWelcome: 'Ahlan wa Sahlan ! Posez une question ou choisissez une situation pour pratiquer.', quickMetro: 'Métro du Caire', quickRent: 'Loyer d’un appartement', quickUnhcr: 'Bureau du HCR', quickPharmacy: 'Phrases à la pharmacie', chatPlaceholder: 'Écrivez un message en français ou en arabe égyptien...' },
        so: { chatTutor: 'Kaaliyaha AI Saleem:', chatWelcome: 'Ahlan wa Sahlan! Weydii su’aal ama dooro xaalad aad ku tababarto.', quickMetro: 'Metro Qaahira', quickRent: 'Kirada guri', quickUnhcr: 'Xafiiska UNHCR', quickPharmacy: 'Weedhaha farmashiyaha', chatPlaceholder: 'Ku qor fariin Af-Soomaali ama Carabi Masri ah...' },
        am: { chatTutor: '\u12e8\u1233\u120a\u121d AI \u1228\u12f3\u1275:', chatWelcome: '\u12a5\u1295\u12b3\u1295 \u12f0\u1205\u1293 \u1218\u1303\u127d! \u1305\u12e7\u1270\u12cd\u1295 \u12ed\u1300\u121d\u1229 \u12c8\u12ed\u121d \u12e8\u1218\u1228\u1218\u1229\u1275 \u1201\u1294\u1273 \u12ed\u121d\u1228\u1321\u1362', quickMetro: '\u12e8\u12ab\u1205\u122d \u1218\u1308\u1295\u1290\u1262\u12eb', quickRent: '\u12e8\u12a0\u1353\u122d\u1273\u121b \u12aa\u122b\u12ed', quickUnhcr: '\u12e8UNHCR \u1323\u1262\u12eb', quickPharmacy: '\u12e8\u1210\u12aa\u121d \u1218\u12f5\u1210\u1292\u1275 \u1218\u1308\u1293\u12db', chatPlaceholder: '\u1218\u122d\u1218\u122d \u1260\u1209\u12cb\u12e8\u1275 \u126b\u1295\u124b \u12c8\u12ed\u121d \u1260\u130d\u1265\u133d \u12a0\u1228\u1265\u129b \u12ed\u130b...' },
        ti: { chatTutor: '\u12a3\u1308\u130b\12dd Saleem:', chatWelcome: '\u12a5\u12b3\u1295 \u12f0\u1205\u1293 \u121d\u132b\u12bd! \u120e\u1275\u12a3 \u12a3\u1245\u122d\u1261 \u12c8\u12ed \u12a9\u1290\u1273\u1275 \u121d\u1228\u1329\u1362', quickMetro: '\u1218\u1270\u122e \u12ab\u12db\u1229', quickRent: '\u12ad\u122b\u12ed \u12a3\u1353\u122d\u1273\u121b', quickUnhcr: '\u12e8UNHCR \u1264\u1275', quickPharmacy: '\u1213\u1208\u12cd\u1272 \u134b\u122d\u121b\u1232', chatPlaceholder: '\u1213\u1260\u122c\u1273 \u1265\u127b\u12db\u1295\u12ab \u12c8\u12ed \u1265\u130d\u1265\u133a \u130d\u1265\u133a \u12a3\u12f5...' },
        sw: { chatTutor: 'Msaidizi wa AI Saleem:', chatWelcome: 'Ahlan wa Sahlan! Uliza swali au chagua mazingira ya kufanya mazoezi.', quickMetro: 'Metro ya Cairo', quickRent: 'Kodi ya nyumba', quickUnhcr: 'Ofisi ya UNHCR', quickPharmacy: 'Maneno ya famasia', chatPlaceholder: 'Andika ujumbe kwa Kiswahili au Kiarabu cha Misri...' },
        ha: { chatTutor: 'Mataimakin Saleem AI:', chatWelcome: 'Ahlan wa Sahlan! Yi tambaya ko zabi yanayin atisaye.', quickMetro: 'Metro na Cairo', quickRent: 'Kudin haya', quickUnhcr: 'Ofishin UNHCR', quickPharmacy: 'Kalmomin kantin magani', chatPlaceholder: 'Rubuta sako da Hausa ko Larabcin Masar...' },
        om: { chatTutor: 'Gargaarsa AI Saleem:', chatWelcome: 'Ahlan wa Sahlan! Gaaffii gaafadhu ykn haala shaakalaa filadhu.', quickMetro: 'Metro Qaahiraa', quickRent: 'Kiraa mana', quickUnhcr: 'Waajjira UNHCR', quickPharmacy: 'Jechoota mana qorichaa', chatPlaceholder: 'Ergaa Afaan Oromoo ykn Afaan Arabaa Gibxiitiin barreessi...' }
    });

    const APP_SHELL_TEXT = Object.freeze({
        en: { daysLabel: 'Days', lessonsLabel: 'Lessons', sectionLearn: 'Section A: Learn Egyptian & Culture Path', sectionLearnSub: 'Interactive Egyptian dialect path with situational practice and culture lessons.', dailyStreak: 'Daily Streak', totalXp: 'Total XP', jump: 'Jump', progress: 'Progress', sectionAi: 'Section B: Saleem AI (Egyptian Dialect AI Tutor)', sectionCommunity: 'Section C: Refugee Community Hub & Peer Forums', sectionProfile: 'Section D: Profile & Legal Institutions Access', brandSupport: 'Refugee Support', localProfile: 'Local Saleem profile', learningSnapshot: 'Personal Learning Snapshot', loadingDataset: 'Loading learning dataset...', privateProgress: 'Private progress estimates from your activity on this device and synced account.', rank: 'Rank', learnerName: 'Learner Name', country: 'Country', xpPoints: 'XP Points', badge: 'Badge', noLessons: 'No lessons completed yet! Complete Lesson 1 to earn your first XP.', mentorHeading: 'Mentor Matching & Volunteer Support', mentorSub: 'Connect with advanced learners and verified local volunteers speaking your native language.', weeklyChallenge: 'Weekly Community Challenge', weeklyChallengeSub: 'Complete this Egyptian learning challenge and earn the Cairo Pioneer badge!', requestMentor: 'Request Peer Mentor', discussionFeed: 'Community Discussion Feed', moderatedSafe: 'Moderated & Safe', reviewHeading: 'Rate Saleem & Recommend Improvements', ratingScore: 'Rating Score:', reviewHelpPlaceholder: 'Share how Saleem helped you in Egypt...', reviewImprovementPlaceholder: 'Recommended improvement (optional)...', submitFeedback: 'Submit Feedback', communityAverage: 'Community Average Rating', noPublicReviews: 'No public reviews yet', feedbackFeed: 'Community Feedback Feed', localAppProfile: 'Local app profile', saleemPass: 'Saleem Pass', countryOrigin: 'Country of Origin', saleemUserId: 'Saleem User ID', offlineCloud: 'Offline & Cloud Synchronized', editProfile: 'Edit Profile', learningMetrics: 'Personal Learning Metrics', wordsLearned: 'Words Learned', phrasesMastered: 'Phrases Mastered', daysStreak: 'Days Streak', level: 'Level', beginner: 'Beginner', downloadOffline: 'Download Content for Offline Use', verifiedServices: 'Verified Services & Refugee Access Finder', verifiedServicesSub: 'Source-backed directory for UNHCR, legal aid, healthcare, and emergency contacts. Always verify hours before visiting.', searchInstitution: 'Search institution by name or location...', allInstitutions: 'All Institutions', catUnhcr: 'UNHCR & UN', catImmigration: 'Immigration & Passports', catHealth: 'Health & Emergency Clinics', catLegal: 'Legal Aid NGOs', catPolice: 'Police Stations', mapFallbackTitle: 'Cairo & Giza Verified-Service Directory', mapFallbackText: 'Use the cards below for source links, direct calls, and map directions. Embedded maps stay disabled until a real Maps key is configured outside source control.' },
        ar: { daysLabel: '\u0623\u064a\u0627\u0645', lessonsLabel: '\u062f\u0631\u0648\u0633', sectionLearn: '\u0627\u0644\u0642\u0633\u0645 \u0623: \u062a\u0639\u0644\u0645 \u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629 \u0648\u0627\u0644\u062b\u0642\u0627\u0641\u0629', sectionLearnSub: '\u0645\u0633\u0627\u0631 \u062a\u0641\u0627\u0639\u0644\u064a \u0644\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629 \u0648\u062f\u0631\u0648\u0633 \u0627\u0644\u062b\u0642\u0627\u0641\u0629.', dailyStreak: '\u0627\u0644\u0645\u062a\u0627\u0628\u0639\u0629 \u0627\u0644\u064a\u0648\u0645\u064a\u0629', totalXp: '\u0645\u062c\u0645\u0648\u0639 XP', jump: '\u0627\u0646\u062a\u0642\u0644', progress: '\u0627\u0644\u062a\u0642\u062f\u0645', sectionAi: '\u0627\u0644\u0642\u0633\u0645 \u0628: \u0645\u0633\u0627\u0639\u062f \u0633\u0644\u064a\u0645 \u0627\u0644\u0630\u0643\u064a', sectionCommunity: '\u0627\u0644\u0642\u0633\u0645 \u062c: \u0645\u0644\u062a\u0642\u0649 \u0627\u0644\u0645\u062c\u062a\u0645\u0639', sectionProfile: '\u0627\u0644\u0642\u0633\u0645 \u062f: \u0627\u0644\u0645\u0644\u0641 \u0627\u0644\u0634\u062e\u0635\u064a \u0648\u0627\u06484\u062e\u062f\u0645\u0627\u062a', brandSupport: '\u062f\u0639\u0645 \u0627\u0644\u0644\u0627\u062c\u0626\u064a\u0646', localProfile: '\u0645\u0644\u0641 \u0633\u0644\u064a\u0645 \u0627\u0644\u0645\u062d\u0644\u064a', learningSnapshot: '\u0645\u0644\u062e\u0635 \u0627\u0644\u062a\u0642\u062f\u0645 \u0627\u0644\u0634\u062e\u0635\u064a', loadingDataset: '\u062c\u0627\u0631\u064a \u062a\u062d\u0645\u064a\u0644 \u0628\u064a\u0627\u0646\u0627\u062a \u0627\u0644\u062a\u0639\u0644\u0645...', privateProgress: '\u062a\u0642\u062f\u064a\u0631\u0627\u062a \u0627\u0644\u062a\u0642\u062f\u0645 \u0627\u0644\u062e\u0627\u0635\u0629 \u0628\u0646\u0634\u0627\u0637\u0643 \u0648\u062d\u0633\u0627\u0628\u0643 \u0627\u0644\u0645\u062a\u0632\u0627\u0645\u0646.', rank: '\u0627\u0644\u0645\u0631\u062a\u0628\u0629', learnerName: '\u0627\u0633\u0645 \u0627\u0644\u0645\u062a\u0639\u0644\u0645', country: '\u0627\u0644\u062f\u0648\u0644\u0629', xpPoints: '\u0646\u0642\u0627\u0637 XP', badge: '\u0627\u0644\u0634\u0627\u0631\u0629', noLessons: '\u0644\u0645 \u062a\u0643\u0645\u0644 \u0623\u064a \u062f\u0631\u0633 \u0628\u0639\u062f. \u0623\u0643\u0645\u0644 \u0627\u0644\u062f\u0631\u0633 1 \u0644\u0643\u0633\u0628 \u0623\u0648\u0644 XP.', mentorHeading: '\u062a\u0648\u0641\u064a\u0642 \u0627\u0644\u0645\u0631\u0634\u062f\u064a\u0646 \u0648\u062f\u0639\u0645 \u0627\u0644\u0645\u062a\u0637\u0648\u0639\u064a\u0646', mentorSub: '\u062a\u0648\u0627\u0635\u0644 \u0645\u0639 \u0645\u062a\u0639\u0644\u0645\u064a\u0646 \u0645\u062a\u0642\u062f\u0645\u064a\u0646 \u0648\u0645\u062a\u0637\u0648\u0639\u064a\u0646 \u0645\u0648\u062b\u0648\u0642\u064a\u0646 \u064a\u062a\u062d\u062f\u062b\u0648\u0646 \u0644\u063a\u062a\u0643.', weeklyChallenge: '\u062a\u062d\u062f\u064a \u0627\u0644\u0623\u0633\u0628\u0648\u0639', weeklyChallengeSub: '\u0623\u0643\u0645\u0644 \u062a\u062d\u062f\u064a \u0627\u0644\u0644\u063a\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629 \u0644\u0647\u0630\u0627 \u0627\u0644\u0623\u0633\u0628\u0648\u0639 \u0648\u0627\u0643\u0633\u0628 \u0634\u0627\u0631\u0629 \u0631\u0627\u0626\u062f \u0627\u0644\u0642\u0627\u0647\u0631\u0629!', requestMentor: '\u0627\u0637\u0644\u0628 \u0645\u0631\u0634\u062f\u0627\u064b', discussionFeed: '\u0645\u0646\u062a\u062f\u0649 \u0646\u0642\u0627\u0634 \u0627\u0644\u0645\u062c\u062a\u0645\u0639', moderatedSafe: '\u0622\u0645\u0646 \u0648\u062a\u062d\u062a \u0627\u0644\u0625\u0634\u0631\u0627\u0641', reviewHeading: '\u0642\u064a\u0651\u0645 \u0633\u0644\u064a\u0645 \u0648\u0627\u0642\u062a\u0631\u062d \u062a\u062d\u0633\u064a\u0646\u0627\u062a', ratingScore: '\u062f\u0631\u062c\u0629 \u0627\u0644\u062a\u0642\u064a\u064a\u0645:', reviewHelpPlaceholder: '\u0634\u0627\u0631\u0643 \u0643\u064a\u0641 \u0633\u0627\u0639\u062f\u0643 \u0633\u0644\u064a\u0645 \u0641\u064a \u0645\u0635\u0631...', reviewImprovementPlaceholder: '\u062a\u062d\u0633\u064a\u0646 \u0645\u0642\u062a\u0631\u062d (\u0627\u062e\u062a\u064a\u0627\u0631\u064a)...', submitFeedback: '\u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u0645\u0644\u0627\u062d\u0638\u0627\u062a', communityAverage: '\u0645\u062a\u0648\u0633\u0637 \u062a\u0642\u064a\u064a\u0645 \u0627\u0644\u0645\u062c\u062a\u0645\u0639', noPublicReviews: '\u0644\u0627 \u062a\u0648\u062c\u062f \u0645\u0631\u0627\u062c\u0639\u0627\u062a \u0639\u0627\u0645\u0629 \u0628\u0639\u062f', feedbackFeed: '\u0645\u0646\u0634\u0648\u0631\u0627\u062a \u0627\u0644\u0645\u062c\u062a\u0645\u0639', localAppProfile: '\u0645\u0644\u0641 \u0627\u0644\u062a\u0637\u0628\u064a\u0642 \u0627\u0644\u0645\u062d\u0644\u064a', saleemPass: '\u0628\u0637\u0627\u0642\u0629 \u0633\u0644\u064a\u0645', countryOrigin: '\u0628\u0644\u062f \u0627\u0644\u0623\u0635\u0644', saleemUserId: '\u0645\u0639\u0631\u0651\u0641 \u0645\u0633\u062a\u062e\u062f\u0645 \u0633\u0644\u064a\u0645', offlineCloud: '\u0645\u062a\u0632\u0627\u0645\u0646 \u0645\u0639 \u0627\u0644\u0633\u062d\u0627\u0628\u0629 \u0648\u0628\u062f\u0648\u0646 \u0627\u062a\u0635\u0627\u0644', editProfile: '\u062a\u0639\u062f\u064a\u0644 \u0627\u0644\u0645\u0644\u0641', learningMetrics: '\u0645\u0624\u0634\u0631\u0627\u062a \u0627\u0644\u062a\u0639\u0644\u0645 \u0627\u0644\u0634\u062e\u0635\u064a', wordsLearned: '\u0643\u0644\u0645\u0627\u062a \u062a\u0645 \u062a\u0639\u0644\u0645\u0647\u0627', phrasesMastered: '\u0639\u0628\u0627\u0631\u0627\u062a \u0645\u062a\u0642\u0646\u0629', daysStreak: '\u0623\u064a\u0627\u0645 \u0627\u0644\u0645\u062a\u0627\u0628\u0639\u0629', level: '\u0645\u0633\u062a\u0648\u0649', beginner: '\u0645\u0628\u062a\u062f\u0626', downloadOffline: '\u062a\u0646\u0632\u064a\u0644 \u0627\u0644\u0645\u062d\u062a\u0648\u0649 \u0644\u0644\u0627\u0633\u062a\u062e\u062f\u0627\u0645 \u0628\u062f\u0648\u0646 \u0627\u062a\u0635\u0627\u0644', verifiedServices: '\u0627\u0644\u062e\u062f\u0645\u0627\u062a \u0627\u0644\u0645\u0648\u062b\u0642\u0629 \u0648\u0627\u0644\u0628\u062d\u062b \u0639\u0646 \u0627\u0644\u0645\u0633\u0627\u0639\u062f\u0627\u062a', verifiedServicesSub: '\u062f\u0644\u064a\u0644 \u0645\u0648\u062b\u0642 \u0644\u0644\u0645\u0641\u0648\u0636\u064a\u0629 \u0648\u0627\u0644\u0645\u0633\u0627\u0639\u062f\u0627\u062a \u0627\u0644\u0642\u0627\u0646\u0648\u0646\u064a\u0629 \u0648\u0627\u0644\u0635\u062d\u064a\u0629. \u062a\u0623\u0643\u062f \u062f\u0627\u0626\u0645\u0627\u064b \u0645\u0646 \u0627\u0644\u0645\u0648\u0627\u0639\u064a\u062f \u0642\u0628\u0644 \u0627\u0644\u0632\u064a\u0627\u0631\u0629.', searchInstitution: '\u0627\u0628\u062d\u062b \u0639\u0646 \u0645\u0624\u0633\u0633\u0629 \u0628\u0627\u0644\u0627\u0633\u0645 \u0623\u0648 \u0627\u0644\u0645\u0648\u0642\u0639...', allInstitutions: '\u0643\u0644 \u0627\u0644\u0645\u0624\u0633\u0633\u0627\u062a', catUnhcr: 'UNHCR & UN', catImmigration: '\u0627\u0644\u0647\u062c\u0631\u0629 \u0648\u062c\u0648\u0627\u0632\u0627\u062a \u0627\u0644\u0633\u0641\u0631', catHealth: '\u0627\u0644\u0635\u062d\u0629 \u0648\u0627\u0644\u0637\u0648\u0627\u0631\u0626', catLegal: '\u0645\u0646\u0638\u0645\u0627\u062a \u0627\u0644\u0645\u0633\u0627\u0639\u062f\u0629 \u0627\u0644\u0642\u0627\u0646\u0648\u064a\u0629', catPolice: '\u0645\u0631\u0627\u0643\u0632 \u0627\u0644\u0634\u0631\u0637\u0629', mapFallbackTitle: '\u062f\u0644\u064a\u0644 \u0627\u0644\u062e\u062f\u0645\u0627\u062a \u0627\u0644\u0645\u0648\u062b\u0642\u0629 \u0641\u064a \u0627\u0644\u0642\u0627\u0647\u0631\u0629 \u0648\u0627\u0644\u062c\u064a\u0632\u0629', mapFallbackText: '\u0627\u0633\u062a\u062e\u062f\u0645 \u0627\u0644\u0628\u0637\u0627\u0642\u0627\u062a \u0644\u0641\u062a\u062d \u0627\u0644\u0645\u0635\u0627\u062f\u0631 \u0648\u0627\u0644\u0627\u062a\u0635\u0627\u0644 \u0648\u0627\u06484\u062c\u0647\u0627\u062a. \u0627\u0644\u062e\u0631\u0627\u0626\u0637 \u0627\u0644\u0645\u062f\u0645\u062c\u0629 \u0645\u0648\u0642\u0648\u0641\u0629 \u062d\u062a\u0649 \u062a\u0643\u0648\u0646 \u0645\u0641\u062a\u0627\u062d \u062e\u0631\u0627\u0626\u0637 \u062d\u0642\u064a\u0642\u064a \u0645\u0636\u0628\u0648\u0637\u0627\u064b \u062e\u0627\u0631\u062c \u0627\u0644\u0643\u0648\u062f.' },
        fr: { daysLabel: 'Jours', lessonsLabel: 'Leçons', sectionLearn: 'Section A : Apprendre l’égyptien et la culture', sectionLearnSub: 'Parcours interactif d’arabe égyptien avec situations pratiques et leçons culturelles.', dailyStreak: 'Série quotidienne', totalXp: 'XP total', jump: 'Aller à', progress: 'Progression', sectionAi: 'Section B : Assistant Saleem', sectionCommunity: 'Section C : Centre communautaire', sectionProfile: 'Section D : Profil et services', brandSupport: 'Soutien aux réfugiés', localProfile: 'Profil local Saleem', learningSnapshot: 'Résumé de votre apprentissage', loadingDataset: 'Chargement des données...', privateProgress: 'Estimations privées de votre activité sur cet appareil et votre compte synchronisé.', rank: 'Rang', learnerName: 'Nom de l’apprenant', country: 'Pays', xpPoints: 'Points XP', badge: 'Badge', noLessons: 'Aucune leçon terminée. Terminez la leçon 1 pour gagner votre premier XP.', mentorHeading: 'Mentorat et soutien bénévole', mentorSub: 'Échangez avec des apprenants avancés et des bénévoles locaux vérifiés qui parlent votre langue.', weeklyChallenge: 'Défi communautaire hebdomadaire', weeklyChallengeSub: 'Terminez le défi d’arabe égyptien et gagnez le badge Pionnier du Caire !', requestMentor: 'Demander un mentor', discussionFeed: 'Fil de discussion communautaire', moderatedSafe: 'Modéré et sûr', reviewHeading: 'Évaluer Saleem et proposer des améliorations', ratingScore: 'Note :', reviewHelpPlaceholder: 'Expliquez comment Saleem vous a aidé en Égypte...', reviewImprovementPlaceholder: 'Amélioration recommandée (facultatif)...', submitFeedback: 'Envoyer un retour', communityAverage: 'Note moyenne de la communauté', noPublicReviews: 'Aucun avis public pour le moment', feedbackFeed: 'Retours de la communauté', localAppProfile: 'Profil local de l’application', saleemPass: 'Pass Saleem', countryOrigin: 'Pays d’origine', saleemUserId: 'Identifiant utilisateur Saleem', offlineCloud: 'Synchronisé hors ligne et avec le cloud', editProfile: 'Modifier le profil', learningMetrics: 'Indicateurs d’apprentissage', wordsLearned: 'Mots appris', phrasesMastered: 'Expressions maîtrisées', daysStreak: 'Jours de série', level: 'Niveau', beginner: 'Débutant', downloadOffline: 'Télécharger le contenu hors ligne', verifiedServices: 'Services vérifiés et recherche d’aide', verifiedServicesSub: 'Annuaire vérifié de services du HCR, d’aide juridique, de santé et d’urgence. Vérifiez toujours les horaires.', searchInstitution: 'Rechercher une institution par nom ou lieu...', allInstitutions: 'Toutes les institutions', catUnhcr: 'HCR et ONU', catImmigration: 'Immigration et passeports', catHealth: 'Santé et urgences', catLegal: 'ONG d’aide juridique', catPolice: 'Postes de police', mapFallbackTitle: 'Annuaire vérifié du Caire et de Gizeh', mapFallbackText: 'Utilisez les cartes pour les sources, appels et itinéraires. Les cartes intégrées restent désactivées sans clé Maps configurée hors du code.' },
        so: { daysLabel: 'Maalmo', lessonsLabel: 'Casharro', sectionLearn: 'Qaybta A: Baro Carabiga Masar iyo dhaqanka', sectionLearnSub: 'Jid waxbarasho oo Carabi Masri ah leh tababar xaalado iyo casharro dhaqan.', dailyStreak: 'Silsiladda maalinlaha', totalXp: 'Wadarta XP', jump: 'U bood', progress: 'Horumar', sectionAi: 'Qaybta B: Kaaliyaha Saleem', sectionCommunity: 'Qaybta C: Xarunta bulshada', sectionProfile: 'Qaybta D: Profile iyo adeegyada', brandSupport: 'Taageerada qaxootiga', localProfile: 'Profile Saleem ee deegaanka', learningSnapshot: 'Kooban waxbarashadaada', loadingDataset: 'Xogta waa la soo dejinayaa...', privateProgress: 'Qiyaasaha horumarka gaarka ah ee qalabkan iyo koontadaada la isku waafajiyay.', rank: 'Darajo', learnerName: 'Magaca ardayga', country: 'Dalka', xpPoints: 'Dhibcaha XP', badge: 'Astaanta', noLessons: 'Cashar lama dhammayn. Dhammaystir casharka 1 si aad u hesho XP-gaaga koowaad.', mentorHeading: 'Isku xirka macallimiinta iyo taageerada mutadawiciinta', mentorSub: 'La xiriir arday horumarsan iyo mutadawiciin la xaqiijiyay oo ku hadla luqaddaada.', weeklyChallenge: 'Caqabadda bulshada ee toddobaadlaha', weeklyChallengeSub: 'Dhammaystir caqabadda Carabiga Masar oo hel astaanta Hormuudka Qaahira!', requestMentor: 'Codso hagaha ardayda', discussionFeed: 'Doodda bulshada', moderatedSafe: 'La ilaaliyo oo ammaan ah', reviewHeading: 'Qiimee Saleem oo soo jeedi horumarin', ratingScore: 'Dhibcaha qiimeynta:', reviewHelpPlaceholder: 'La wadaag sida Saleem kaaga caawiyay Masar...', reviewImprovementPlaceholder: 'Horumarin lagu taliyay (ikhtiyaari)...', submitFeedback: 'Gudbi jawaab-celin', communityAverage: 'Celceliska qiimeynta bulshada', noPublicReviews: 'Weli ma jiraan faallooyin dadweyne', feedbackFeed: 'Jawaab-celinta bulshada', localAppProfile: 'Profile-ka app-ka deegaanka', saleemPass: 'Baas Saleem', countryOrigin: 'Dalka asal ahaan', saleemUserId: 'Aqoonsiga isticmaalaha Saleem', offlineCloud: 'Offline iyo cloud waa la isku waafajiyay', editProfile: 'Wax ka beddel profile', learningMetrics: 'Cabbirrada waxbarashada', wordsLearned: 'Erayada la bartay', phrasesMastered: 'Weedhaha la bartay', daysStreak: 'Maalmaha silsiladda', level: 'Heer', beginner: 'Bilow', downloadOffline: 'Soo dejiso xogta offline', verifiedServices: 'Adeegyada la xaqiijiyay iyo raadinta caawimada', verifiedServicesSub: 'Hagaha la xaqiijiyay ee UNHCR, gargaarka sharciga, caafimaadka iyo xaaladaha degdegga ah. Hubi saacadaha.', searchInstitution: 'Raadi hay’ad magac ama meel...', allInstitutions: 'Dhammaan hay’adaha', catUnhcr: 'UNHCR iyo UN', catImmigration: 'Socdaalka iyo baasaboorrada', catHealth: 'Caafimaad iyo rugaha degdegga', catLegal: 'NGO-yada gargaarka sharciga', catPolice: 'Saldhigyada booliska', mapFallbackTitle: 'Hagaha adeegyada la xaqiijiyay ee Qaahira iyo Giza', mapFallbackText: 'Isticmaal kaararka hoose si aad u aragto ilaha, wicitaannada iyo tilmaamaha. Khariidadaha ku dhex jira way xiran yihiin ilaa furaha Maps la dejiyo.' },
        sw: { daysLabel: 'Siku', lessonsLabel: 'Masomo', sectionLearn: 'Sehemu A: Jifunze Kiarabu cha Misri na utamaduni', sectionLearnSub: 'Njia ya maingiliano ya Kiarabu cha Misri yenye mazoezi ya hali na masomo ya utamaduni.', dailyStreak: 'Mfululizo wa kila siku', totalXp: 'XP yote', jump: 'Nenda', progress: 'Maendeleo', sectionAi: 'Sehemu B: Msaidizi wa Saleem', sectionCommunity: 'Sehemu C: Kituo cha jamii', sectionProfile: 'Sehemu D: Wasifu na huduma', brandSupport: 'Msaada wa wakimbizi', localProfile: 'Wasifu wa Saleem wa eneo', learningSnapshot: 'Muhtasari wa kujifunza', loadingDataset: 'Inapakia data...', privateProgress: 'Makadirio ya maendeleo ya faragha kutoka kwenye kifaa na akaunti yako iliyosawazishwa.', rank: 'Nafasi', learnerName: 'Jina la mwanafunzi', country: 'Nchi', xpPoints: 'Pointi za XP', badge: 'Beji', noLessons: 'Hakuna somo lililokamilika. Kamilisha somo la 1 kupata XP yako ya kwanza.', mentorHeading: 'Ulinganishaji wa washauri na msaada wa kujitolea', mentorSub: 'Ungana na wanafunzi wa juu na wajitolea waliothibitishwa wanaozungumza lugha yako.', weeklyChallenge: 'Changamoto ya jamii ya kila wiki', weeklyChallengeSub: 'Kamilisha changamoto ya Kiarabu cha Misri upate beji ya Mwanzilishi wa Cairo!', requestMentor: 'Omba mshauri', discussionFeed: 'Mijadala ya jamii', moderatedSafe: 'Inasimamiwa na salama', reviewHeading: 'Kadiria Saleem na pendekeza maboresho', ratingScore: 'Alama ya ukadiriaji:', reviewHelpPlaceholder: 'Shiriki jinsi Saleem alivyokusaidia Misri...', reviewImprovementPlaceholder: 'Uboreshaji unaopendekezwa (hiari)...', submitFeedback: 'Tuma maoni', communityAverage: 'Wastani wa ukadiriaji wa jamii', noPublicReviews: 'Hakuna maoni ya umma bado', feedbackFeed: 'Mrejesho wa jamii', localAppProfile: 'Wasifu wa programu wa eneo', saleemPass: 'Pasi ya Saleem', countryOrigin: 'Nchi ya asili', saleemUserId: 'Kitambulisho cha mtumiaji wa Saleem', offlineCloud: 'Imesawazishwa offline na cloud', editProfile: 'Hariri wasifu', learningMetrics: 'Vipimo vya kujifunza', wordsLearned: 'Maneno yaliyofunzwa', phrasesMastered: 'Misemo iliyomilikiwa', daysStreak: 'Siku za mfululizo', level: 'Kiwango', beginner: 'Mwanzo', downloadOffline: 'Pakua maudhui ya kutumia offline', verifiedServices: 'Huduma zilizothibitishwa na kitafuta msaada', verifiedServicesSub: 'Orodha iliyothibitishwa ya UNHCR, msaada wa kisheria, afya na dharura. Thibitisha saa kabla ya kutembelea.', searchInstitution: 'Tafuta taasisi kwa jina au eneo...', allInstitutions: 'Taasisi zote', catUnhcr: 'UNHCR na UN', catImmigration: 'Uhamiaji na pasipoti', catHealth: 'Afya na kliniki za dharura', catLegal: 'NGO za msaada wa kisheria', catPolice: 'Vituo vya polisi', mapFallbackTitle: 'Orodha ya huduma zilizothibitishwa Cairo na Giza', mapFallbackText: 'Tumia kadi kuona vyanzo, kupiga simu na maelekezo. Ramani zilizopachikwa zimezimwa hadi ufunguo halisi wa Maps usanidiwe.' },
        ha: { daysLabel: 'Kwanaki', lessonsLabel: 'Darussa', sectionLearn: 'Sashe A: Koyi Larabcin Masar da al’adu', sectionLearnSub: 'Hanyar koyon Larabcin Masar mai atisayen yanayi da darussan al’adu.', dailyStreak: 'Jerin yau da kullum', totalXp: 'Jimillar XP', jump: 'Je zuwa', progress: 'Ci gaba', sectionAi: 'Sashe B: Mataimakin Saleem', sectionCommunity: 'Sashe C: Cibiyar al’umma', sectionProfile: 'Sashe D: Profile da ayyuka', brandSupport: 'Tallafin ’yan gudun hijira', localProfile: 'Profile na Saleem na gida', learningSnapshot: 'Takaitaccen karatu', loadingDataset: 'Ana loda bayanai...', privateProgress: 'Ƙididdigar ci gaban sirri daga wannan na’ura da asusun da aka daidaita.', rank: 'Matsayi', learnerName: 'Sunan mai koyo', country: 'Ƙasa', xpPoints: 'Makin XP', badge: 'Alama', noLessons: 'Ba a kammala darasi ba. Kammala darasi na 1 don samun XP na farko.', mentorHeading: 'Haɗa masu ba da shawara da taimakon masu sa kai', mentorSub: 'Haɗu da masu koyo na gaba da masu sa kai da aka tabbatar waɗanda ke magana da harshenka.', weeklyChallenge: 'Kalubalen al’umma na mako-mako', weeklyChallengeSub: 'Kammala kalubalen Larabcin Masar ka sami alamar Majagaba ta Alkahira!', requestMentor: 'Nemi mai ba da shawara', discussionFeed: 'Tattaunawar al’umma', moderatedSafe: 'Ana sa ido kuma lafiya', reviewHeading: 'Kimanta Saleem kuma ba da shawarar inganta', ratingScore: 'Makin kimantawa:', reviewHelpPlaceholder: 'Bayyana yadda Saleem ya taimake ka a Masar...', reviewImprovementPlaceholder: 'Ingantawa da aka ba da shawara (zaɓi)...', submitFeedback: 'Aika ra’ayi', communityAverage: 'Matsakaicin kimar al’umma', noPublicReviews: 'Babu ra’ayoyin jama’a tukuna', feedbackFeed: 'Ra’ayoyin al’umma', localAppProfile: 'Profile na app na gida', saleemPass: 'Katin Saleem', countryOrigin: 'Ƙasar asali', saleemUserId: 'ID ɗin mai amfani na Saleem', offlineCloud: 'An daidaita offline da cloud', editProfile: 'Gyara profile', learningMetrics: 'Ma’aunin koyo', wordsLearned: 'Kalmomin da aka koya', phrasesMastered: 'Jimlolin da aka ƙware', daysStreak: 'Kwanakin jere', level: 'Mataki', beginner: 'Mai farawa', downloadOffline: 'Sauke bayanai don amfani offline', verifiedServices: 'Ayyukan da aka tabbatar da mai neman taimako', verifiedServicesSub: 'Jerin UNHCR, taimakon doka, lafiya da gaggawa da aka tabbatar. Koyaushe tabbatar da lokuta.', searchInstitution: 'Nemo cibiya da suna ko wuri...', allInstitutions: 'Dukkan cibiyoyi', catUnhcr: 'UNHCR da UN', catImmigration: 'Shige da fice da fasfo', catHealth: 'Lafiya da asibitocin gaggawa', catLegal: 'NGO na taimakon doka', catPolice: 'Tashoshin ’yan sanda', mapFallbackTitle: 'Jerin ayyukan Cairo da Giza da aka tabbatar', mapFallbackText: 'Yi amfani da katunan don hanyoyin tushe, kira da jagora. An kashe taswirar har sai an saita ainihin Maps key.' },
        om: { daysLabel: 'Guyyaa', lessonsLabel: 'Barnoota', sectionLearn: 'Kutaa A: Afaan Arabaa Gibxii fi aadaa baradhu', sectionLearnSub: 'Karaa barnootaa wal-qunnamtii qabu, shaakala haalaa fi barnoota aadaa qabu.', dailyStreak: 'Walitti fufiinsa guyyaa', totalXp: 'XP waliigalaa', jump: 'Ce’i', progress: 'Guddina', sectionAi: 'Kutaa B: Gargaarsa Saleem', sectionCommunity: 'Kutaa C: Giddugala hawaasaa', sectionProfile: 'Kutaa D: Piroofaayilaa fi tajaajiloota', brandSupport: 'Deeggarsa baqattootaa', localProfile: 'Piroofaayila Saleem naannoo', learningSnapshot: 'Cuunfaa barnootaa', loadingDataset: 'Daataan fe’amaa jira...', privateProgress: 'Tilmaama guddina dhuunfaa meeshaa kanaa fi herrega kee waliin wal-simsiifame.', rank: 'Sadarkaa', learnerName: 'Maqaa barataa', country: 'Biyya', xpPoints: 'Qabxii XP', badge: 'Mallattoo', noLessons: 'Barnoonni hin xumuramne. XP kee jalqabaa argachuuf barnoota 1 xumuri.', mentorHeading: 'Walitti hidhuu gorsitootaa fi deeggarsa fedhii', mentorSub: 'Barattoota sadarkaa ol’aanaa fi fedhiiwwan naannoo afaan kee dubbatan waliin wal qunnami.', weeklyChallenge: 'Qormaata hawaasaa torbanii', weeklyChallengeSub: 'Qormaata Afaan Arabaa Gibxii xumuri, mallattoo Qajeelchaa Qaahiraa argadhu!', requestMentor: 'Gorsaa gaafadhu', discussionFeed: 'Marii hawaasaa', moderatedSafe: 'To’atamaa fi nageenya qabu', reviewHeading: 'Saleem madaali, fooyya’iinsa yaadi', ratingScore: 'Qabxii madaallii:', reviewHelpPlaceholder: 'Akka Saleem Gibxii keessatti si gargaare qoodi...', reviewImprovementPlaceholder: 'Fooyya’iinsa yaadame (filannoo)...', submitFeedback: 'Yaada ergi', communityAverage: 'Madaallii giddu-galeessaa hawaasaa', noPublicReviews: 'Yaadni uummataa hin jiru', feedbackFeed: 'Yaada hawaasaa', localAppProfile: 'Piroofaayila appii naannoo', saleemPass: 'Paasii Saleem', countryOrigin: 'Biyya dhalootaa', saleemUserId: 'Eenyummaa fayyadamaa Saleem', offlineCloud: 'Offline fi cloud waliin wal-simsiifame', editProfile: 'Piroofaayila gulaali', learningMetrics: 'Safartuu barnootaa', wordsLearned: 'Jechoota barataman', phrasesMastered: 'Hima baratame', daysStreak: 'Guyyoota walitti aanan', level: 'Sadarkaa', beginner: 'Jalqabaa', downloadOffline: 'Qabiyyee offline buufadhu', verifiedServices: 'Tajaajiloota mirkanaa’an fi barbaacha gargaarsaa', verifiedServicesSub: 'Tarree UNHCR, gargaarsa seeraa, fayyaa fi hatattamaa mirkanaa’e. Yeroo hojii mirkaneessi.', searchInstitution: 'Dhaabbata maqaa ykn bakka barbaadi...', allInstitutions: 'Dhaabbilee hunda', catUnhcr: 'UNHCR fi UN', catImmigration: 'Immigireeshinii fi paaspoortii', catHealth: 'Fayyaa fi kilinika hatattamaa', catLegal: 'NGO gargaarsa seeraa', catPolice: 'Buufata poolisii', mapFallbackTitle: 'Tarree tajaajiloota Qaahiraa fi Giza mirkanaa’an', mapFallbackText: 'Kaardota fayyadamuun maddoota, bilbila fi kallattii ilaali. Kaartaan keessa jiru hanga furtuun Maps qophaa’utti cufameera.' },
        am: { daysLabel: '\u1240\u1293\u1275', lessonsLabel: '\u1275\u121d\u1205\u122d\u1276\u127d', sectionLearn: '\u12ad\u134d\u120d A: \u12e8\u130d\u133d\u1275 \u12a0\u1228\u1265\u129b \u12a5\u1293 \u1263\u1205\u120d \u12ed\u121b\u1229', sectionLearnSub: '\u12e8\u130d\u133d\u1275 \u12a0\u1228\u1265\u129b \u1309\u12de \u12e8\u1205\u122d\u1235\u1275 \u1309\u12de \u12a5\u1293 \u12e8\u1263\u1205\u120d \u1275\u121d\u1205\u122d\u1276\u127d \u12eb\u1209\u1275\u1362', dailyStreak: '\u12e8\u12a5\u1208\u1275 \u1270\u12a8\u1273\u1273\u120d', totalXp: '\u1320\u1218\u122d XP', jump: '\u12dd\u1218\u1228\u1325', progress: '\u12e8\u12a5\u12e1\u1275 \u12a5\u12e5\u1308\u1263', sectionAi: '\u12ad\u134d\u120d B: \u12e8\u1233\u120a\u121d \u1228\u12f3\u1275', sectionCommunity: '\u12ad\u134d\u120d C: \u12e8\u1230\u1265\u1233\u1260\u1275 \u121b\u12a5\u1240\u120d', sectionProfile: '\u12ad\u134d\u120d D: \u12e8\u1218\u1308\u1208\u132b \u12a5\u1293 \u12a0\u1308\u120d\u130d\u120e\u1276\u127d', brandSupport: '\u12e8\u1263\u1270\u1270\u12a5\u12cd \u12f0\u130b\u134d', localProfile: '\u12e8\u1233\u120a\u121d \u12e8\u12a0\u1298\u1308\u1298\u1265 \u1218\u1308\u1208\u132b', learningSnapshot: '\u12e8\u1218\u121b\u122d \u133d\u1301\u134d', loadingDataset: '\u12f3\u1273 \u1260\u1218\u132b\u1295 \u120b\u12ed \u1290\u12cd...', privateProgress: '\u12a8\u12ad\u134d\u1209 \u12e8\u12a5\u12e1\u1275 \u130d\u1228\u12db \u1218\u1228\u1303 \u1290\u12cd.', rank: '\u12f0\u1228\u1303', learnerName: '\u12e8\u1270\u121b\u122a \u1235\u121d', country: '\u1200\u1308\u122d', xpPoints: '\u12e8 XP \u1290\u1300\u1276\u127d', badge: '\u121d\u120d\u12ad\u1275', noLessons: '\u121d\u1295\u121d \u121d\u12d5\u120b\u1218\u120b\u12e3\u1362 \u12e8\u1218\u1300\u1218\u122a\u12eb \u12f0\u1228\u1303 \u12ed\u1219\u1209\u1362', mentorHeading: '\u12e8\u1218\u122a\u12ab\u12a8\u122d \u12a5\u1293 \u12e8\u12f5\u130b\u134d \u12f5\u130b\u134d', mentorSub: '\u12e8\u12a5\u1235\u12f0\u1275 \u1270\u121b\u122a\u12ce\u127d\u1295 \u12a5\u1293 \u12e8\u1270\u1228\u130b\u1321 \u12a0\u1308\u120d\u130d\u120e\u127d\u1295 \u12eb\u130a\u1299\u1362', weeklyChallenge: '\u12e8\u1233\u121d\u1295\u1275 \u1205\u130d\u12f5', weeklyChallengeSub: '\u12e8\u130d\u133d\u1275 \u12a0\u1228\u1265\u129b \u12e8\u1233\u121d\u1295\u1275 \u1205\u130d\u12f5 \u12ed\u1219\u1209 \u12a5\u1293 \u12e8\u1243\u1205\u122d \u1240\u12f3\u121a \u1218\u1218\u122a\u12eb \u12eb\u130d\u1299\u1362', requestMentor: '\u1218\u122a\u12ab\u12a8\u122d \u12ed\u1300\u121d\u1229', discussionFeed: '\u12e8\u1230\u1265\u1233\u1260\u1275 \u12cd\u12ed\u12ed\u1275', moderatedSafe: '\u12e8\u1270\u1246\u1323\u1320\u1228 \u12a5\u1293 \u12f0\u1205\u1295\u1290\u1270\u129b', reviewHeading: '\u1233\u120a\u121d\u1295 \u12ed\u1218\u12dd\u1291 \u12a5\u1293 \u121b\u123b\u123b\u12eb \u12eb\u1275\u12e9', ratingScore: '\u12e8\u121d\u1308\u1218\u121b \u12cd\u1324\u1275:', reviewHelpPlaceholder: '\u1233\u120a\u121d \u1260\u130d\u133d\u1275 \u12a5\u1295\u12f4\u1275 \u12a5\u1290\u12f0\u1270\u12d5 \u12eb\u130b\u1229...', reviewImprovementPlaceholder: '\u12e8\u1270\u1218\u12a8\u1228\u12f0 \u121b\u123b\u1238\u1235 (\u12a0\u1205\u1273\u121a)...', submitFeedback: '\u130d\u1265\u123d \u12eb\u1235\u1308\u1261', communityAverage: '\u12e8\u1230\u1265\u1233\u1260\u1275 \u12a0\u122b\u1275', noPublicReviews: '\u12e8\u1230\u1265\u1233\u1260\u1275 \u130d\u121d\u130f\u127d \u12a5\u12f2\u1209\u121d', feedbackFeed: '\u12e8\u1230\u1265\u1233\u1260\u1275 \u130d\u121d\u1308\u121b', localAppProfile: '\u12e8\u12a0\u1300\u1263\u1262 \u121b\u1305\u1295 \u1218\u1308\u1208\u132b', saleemPass: '\u1233\u120a\u121d \u1353\u1235', countryOrigin: '\u12e8\u1218\u1323\u1325 \u1200\u1308\u122d', saleemUserId: '\u12e8\u1233\u120a\u121d \u1270\u1320\u1243\u121a \u1218\u1208\u12eb', offlineCloud: '\u12c6\u134b\u120b\u12ed\u1295 \u12a5\u1293 cloud \u1270\u1218\u12f3\u12f0\u1228', editProfile: '\u1218\u1308\u1208\u132b \u12a0\u1235\u1270\u12ab\u12ad', learningMetrics: '\u12e8\u1218\u121b\u122d \u1218\u12c8\u12e8\u12eb\u12ce\u127d', wordsLearned: '\u12e8\u1270\u121b\u1229 \u1243\u120b\u1275', phrasesMastered: '\u12e8\u1270\u121b\u1229 \u1210\u1228\u130e\u127d', daysStreak: '\u12e8\u1240\u1293\u1275 \u1270\u12a8\u1273\u1273\u120d', level: '\u12f0\u1228\u1303', beginner: '\u1307\u1205\u120d', downloadOffline: '\u12f3\u1273 \u1218\u1290\u1218\u1290\u127d \u1260\u12e6\u134b\u120b\u12ed \u1270\u12c4\u120b\u12ed', verifiedServices: '\u12e8\u1270\u1228\u130b\u1321 \u12a0\u1308\u120d\u130d\u120e\u1276\u127d \u12a5\u1293 \u12e8\u1203\u122c \u1218\u1348\u130a\u12eb', verifiedServicesSub: '\u12e8UNHCR \u12a8\u12a5\u1293 \u12e8\u1205\u130d \u12f5\u130b\u134d\u1363 \u130d\u1265\u133d \u12a5\u1293 \u12e8\u12a0\u12a8\u1263\u1262 \u12a0\u1308\u120d\u130d\u120e\u1276\u127d \u12f3\u130d\u1219\u1362', searchInstitution: '\u12a2\u1295\u1235\u1272\u1275\u12e9\u123d\u1295 \u1260\u1235\u121d \u12c8\u12ed\u121d \u1260\u1266\u1273 \u12f7\u130b', allInstitutions: '\u1201\u1209\u121d \u12a2\u1295\u1235\u1272\u1275\u12e0e\u127d', catUnhcr: 'UNHCR & UN', catImmigration: '\u12a2\u121a\u130d\u122c\u123d\u1295 \u12a5\u1293  passport', catHealth: '\u130d\u133d\u1275 \u12a5\u1293 \u12a0\u12a8\u1263\u1262', catLegal: '\u12e8\u1215\u130d \u12f5\u130b\u134d NGOs', catPolice: '\u12e8\u1356\u120a\u1235 \u1303\u1276\u127d', mapFallbackTitle: '\u12e8\u12a0\u12f2\u1235 \u12a0\u1260\u1263 \u1240\u1275\u122d \u12a5\u1293 \u1308\u12e8\u12a4\u12dd\u12a5 \u12e8\u1270\u1228\u130b\u1321 \u12a0\u1308\u120d\u130d\u120e\u1276\u127d', mapFallbackText: '\u1218\u1300\u1218\u122a\u12eb\u12ce\u127d\u1295 \u12a5\u1293 \u12a0\u1245\u1323\u132b\u12ce\u127d\u1295 \u1208\u121b\u12e8\u1275 \u12a8\u1273\u127d \u12ed\u1320\u1240\u1219\u1362' },
        ti: { daysLabel: '\u1218\u12d3\u120d\u1272', lessonsLabel: '\u1275\u121d\u1205\u122d\u1272', sectionLearn: '\u12ad\u134d\u120d A: \u130d\u1265\u133a \u12d3\u1228\u1265\u129b \u12a5\u1293 \u1263\u1215\u120a \u121d\u1213\u122d', sectionLearnSub: '\u12dd\u1270\u12f3\u1208\u12e8 \u130d\u1265\u133a \u12d3\u1228\u1265\u129b \u1218\u1300\u1218\u122a\u12eb \u12a5\u1293 \u1263\u1215\u120a \u1275\u121d\u1205\u122d\u1272\u1362', dailyStreak: '\u12dd\u12d5\u12cd\u1270\u1290 \u1218\u12d3\u120d\u1272', totalXp: '\u1320\u121d\u1229 XP', jump: '\u12f5\u1208\u12ed', progress: '\u12dd\u1260\u133d\u1200 \u121d\u1295\u1263\u122d', sectionAi: '\u12ad\u134d\u120d B: \u1233\u120a\u121d AI', sectionCommunity: '\u12ad\u134d\u120d C: \u121b\u1205\u1260\u1228\u1230\u1265\u1233\u1260\u1275', sectionProfile: '\u12ad\u134d\u120d D: \u1218\u1308\u1208\u1325\u1295 \u12a0\u1308\u120d\u130d\u120e\u1275\u1295', brandSupport: '\u12f0\u130b\u134d \u1263\u1240\u122d\u1262', localProfile: '\u121e\u1323\u122a\u12e8 Saleem \u1218\u1308\u1208\u132b', learningSnapshot: '\u1230\u121e\u1295\u1275 \u1275\u121d\u1205\u122d\u1272', loadingDataset: '\u12f3\u1273 \u12ed\u132b\u129b\u120d', privateProgress: '\u12e8\u121b\u1201\u1275 \u130d\u1228\u12db \u130d\u1295\u12e1', rank: '\u12f0\u1228\u1303', learnerName: '\u1235\u121d \u1270\u121b\u122a', country: '\u1203\u1308\u122d', xpPoints: '\u12e8 XP \u1290\u1300\u1276\u127d', badge: '\u121d\u120d\u12ad\u1275', noLessons: '\u121d\u1295\u121d \u12f0\u122d\u1235 \u12a0\u120d\u1328\u1261\u121d', mentorHeading: '\u12a0\u1233\u1233\u1262 \u1218\u130b\u1300\u1265\u1295 \u12f0\u130b\u134d', mentorSub: '\u121d\u1235 \u12f0\u1240\u1245\u1260 \u1270\u121b\u122e\u127d \u12a5\u1293 \u1270\u1228\u130b\u1321 \u1263\u1208\u1219\u12eb\u1275 \u1215\u1265\u1228\u1275', weeklyChallenge: '\u1230\u1219\u1295\u1273\u12ca \u1270\u130d\u1263\u122d', weeklyChallengeSub: '\u12dd\u12c8\u12f3\u12f0 \u130d\u1265\u133a \u12d3\u1228\u1265\u129b \u1270\u130d\u1263\u122d \u12f5\u1208\u12ed\u1362', requestMentor: '\u1213\u1308\u12db \u12f5\u1208\u12ed', discussionFeed: '\u121b\u1215\u1260\u122b\u12ca \u12dd\u122d\u122d\u1265', moderatedSafe: '\u1265\u1265\u1215\u1275 \u12dd\u121d\u122d\u1213\u12a5', reviewHeading: '\u1233\u120a\u121d \u121d\u12f0\u12dd\u1295 \u121b\u123b\u123b\u12eb \u12a3\u1245\u122d\u1265', ratingScore: '\u12cd\u1325\u1295 \u121d\u130d\u121b\u1215', reviewHelpPlaceholder: '\u1233\u120a\u121d \u1265\u130d\u1265\u133a \u12a8\u121d\u1295\u1275\u12f5\u12a9 \u12a3\u1242\u1362', reviewImprovementPlaceholder: '\u121d\u12f5\u12b3\u121d \u12dd\u1260\u1208\u1338 (\u1215\u12f0\u1228\u1275)...', submitFeedback: '\u12a3\u1233\u12f0\u12f3 \u1218\u120d\u12e1', communityAverage: '\u121b\u12d3\u1228\u12f3 \u1265\u1265\u1215\u1275', noPublicReviews: '\u1213\u1295\u1272 \u1213\u1260\u122c\u1273 \u12e8\u120d\u1266\u1295', feedbackFeed: '\u1213\u1260\u122c\u1273 \u121b\u1205\u1260\u122b', localAppProfile: '\u121e\u1323\u122a\u12e8 app \u1218\u1308\u1208\u132b', saleemPass: '\u1233\u120a\u121d Pass', countryOrigin: '\u1203\u1308\u122d \u1218\u1295\u130e\u122d', saleemUserId: '\u12a5\u1301 \u1218\u1208\u12eb Saleem', offlineCloud: '\u12a8\u12f5\u130b\u134d \u12cd\u12ed\u121d cloud \u1270\u1218\u12f3\u12f0\u1228', editProfile: '\u1218\u1308\u1208\u132b \u121b\u1235\u1270\u12ab\u12a8\u12eb', learningMetrics: '\u12e8\u1218\u121b\u122d \u1218\u12c8\u12e8\u12eb', wordsLearned: '\u12e8\u1270\u121b\u1229 \u1243\u120b\u1275', phrasesMastered: '\u12e8\u1270\u121b\u1229 \u1210\u1228\u130e\u127d', daysStreak: '\u12e8\u1240\u1293\u1275 \u1270\u12a8\u1273\u1273\u120d', level: '\u12f0\u1228\u1303', beginner: '\u1307\u1205\u120d', downloadOffline: '\u12f3\u1273 \u1260\u12e6\u134b\u120b\u12ed \u1270\u12ac\u12f0\u12a8', verifiedServices: '\u12e8\u1270\u1228\u130b\u1321 \u12a0\u1308\u120d\u130d\u120e\u1275', verifiedServicesSub: '\u12e8UNHCR \u12d5\u12f3 \u12e8\u1215\u130d \u12f5\u130b\u134d \u12a5\u1293 \u12e8\u130d\u1265\u133d \u12a0\u1308\u120d\u130d\u120e\u1275 \u12a0\u1208\u1362', searchInstitution: '\u12a2\u1295\u1235\u1272\u1275\u12df\u12cd\u1295 \u1260\u1235\u121d \u12c8\u12ed\u121d \u1260\u1266\u1273 \u12ed\u121e\u1219', allInstitutions: '\u1201\u1209\u121d \u12a2\u1295\u1235\u1272\u1276\u127d', catUnhcr: 'UNHCR & UN', catImmigration: '\u12a2\u121a\u130d\u122c\u123d\u1295 \u12a5\u1293 \u12e8\u12a0\u120b\u134b \u1218\u12d8\u12eb', catHealth: '\u130d\u1265\u133d \u12a5\u1293 \u12a0\u12a8\u1263\u1262', catLegal: '\u12e8\u1205\u130d \u12f5\u130b\u134d', catPolice: '\u12e8\u1356\u120a\u1235 \u1303\u1276\u127d', mapFallbackTitle: '\u12e8\u12ab\u1205\u122d \u12a5\u1293 \u130a\u12db \u12e8\u1270\u1228\u130b\u1321 \u12a0\u1308\u120d\u130d\u120e\u1275', mapFallbackText: '\u121d\u12ad\u12d5\u1276\u127d\u1295 \u12a5\u1293 \u12a0\u1245\u1323\u132b\u12ce\u127d\u1295 \u1218\u12a8\u1270\u120d \u12d5\u12f0\u122d\u1362' }
    });

    const APP_ACTION_TEXT = Object.freeze({
        en: { translate: 'Translate', translating: 'Translating...', hideTranslation: 'Hide translation', translatedTo: 'Translated to', sourceChecked: 'Source checked', officialSource: 'Official source', call: 'Call Direct', directions: 'Directions', usefulPhrase: 'Useful Phrase to Say', requiredDocs: 'Required Documents', replies: 'Answers / Replies', visible: 'Visible to Everyone', teamReceivesEvaluations: 'Evaluations are received privately by the Saleem team and do not appear publicly.', evaluationReceivedConfirm: 'Thank you! The Saleem team has received your evaluation.', landingTeamNav: 'Our Team', landingTeamKicker: 'Our Team · Sadat STEM School', landingTeamTitle: 'High school roommates trying to make the world a better place.', landingTeamBody: 'We are roommates and high schoolers from Sadat STEM School in Egypt — building Saleem together with one goal: using technology and empathy to change lives and make the world a better, more welcoming place for everyone.', landingTeamQuote: '“We are roommates from Sadat STEM School — high schoolers trying to change lives and make the world a better place.”' },
        ar: { translate: '\u062a\u0631\u062c\u0645\u0629', translating: '\u062c\u0627\u0631\u064d \u0627\u0644\u062a\u0631\u062c\u0645\u0629...', hideTranslation: '\u0625\u062e\u0641\u0627\u0621 \u0627\u0644\u062a\u0631\u062c\u0645\u0629', translatedTo: '\u0645\u062a\u0631\u062c\u0645 \u0625\u0644\u0649', sourceChecked: '\u062a\u0645 \u0627\u0644\u062a\u062d\u0642\u0642 \u0645\u0646 \u0627\u0644\u0645\u0635\u062f\u0631', officialSource: '\u0627\u0644\u0645\u0635\u062f\u0631 \u0627\u0644\u0631\u0633\u0645\u064a', call: '\u0627\u062a\u0635\u0627\u0644 \u0645\u0628\u0627\u0634\u0631', directions: '\u0627\u0644\u0627\u062a\u062c\u0627\u0647\u0627\u062a', usefulPhrase: '\u0639\u0628\u0627\u0631\u0629 \u0645\u0635\u0631\u064a\u0629 \u0645\u0641\u064a\u062f\u0629', requiredDocs: '\u0627\u0644\u0645\u0633\u062a\u0646\u062f\u0627\u062a \u0627\u0644\u0645\u0637\u0644\u0648\u0628\u0629', replies: '\u0627\u0644\u0631\u062f\u0648\u062f', visible: '\u0645\u0631\u0626\u064a \u0644\u0644\u062c\u0645\u064a\u0639', teamReceivesEvaluations: '\u064a\u0633\u062a\u0644\u0645 \u0641\u0631\u064a\u0642 \u0633\u0644\u064a\u0645 \u0627\u0644\u062a\u0642\u064a\u064a\u0645\u0627\u062a \u0628\u0634\u0643\u0644 \u062e\u0627\u0635 \u0648\u0644\u0627 \u062a\u0638\u0647\u0631 \u0644\u0644\u062c\u0645\u0647\u0648\u0631.', evaluationReceivedConfirm: '\u0634\u0643\u0631\u0627\u064b \u0644\u0643! \u0627\u0633\u062a\u0644\u0645 \u0641\u0631\u064a\u0642 \u0633\u0644\u064a\u0645 \u062a\u0642\u064a\u064a\u0645\u0643.', landingTeamNav: 'فريقنا', landingTeamKicker: 'فريقنا · مدرسة السادات للمتفوقين STEM', landingTeamTitle: 'زملاء سكن في المرحلة الثانوية يحاولون جعل العالم مكاناً أفضل.', landingTeamBody: 'نحن زملاء سكن وطلاب مرحلة ثانوية في مدرسة السادات للمتفوقين في العلوم والتكنولوجيا (Sadat STEM School) — بنينا سليم معاً بهدف واحد: استخدام التكنولوجيا والتعاطف لتغيير حياة الناس وجعل العالم مكاناً أفضل للجميع.', landingTeamQuote: '«نحن زملاء سكن من مدرسة السادات STEM — طلاب ثانوي نحاول إحداث تغيير وجعل العالم مكاناً أفضل.»' },
        am: { translate: '\u1270\u122d\u1309\u121d', translating: '\u1260\u1218\u1270\u122d\u130e\u121d \u120b\u12ed...', hideTranslation: '\u1275\u122d\u1309\u121d \u12f0\u1265\u1245', translatedTo: '\u1270\u1270\u122d\u1309\u121f\u120d', sourceChecked: '\u121d\u1295\u132d \u1270\u1228\u130b\u130d\u1327\u120d', officialSource: '\u12ed\u134b\u12ca \u121d\u1295\u132d', call: '\u1240\u1325\u1273 \u12ed\u12f0\u12cd\u1209', directions: '\u12a0\u1245\u1323\u132b', usefulPhrase: '\u1320\u1243\u121a \u1210\u1228\u130d', requiredDocs: '\u12e8\u121a\u12eb\u1235\u1348\u120d\u1309 \u1230\u1290\u12f6\u127d', replies: '\u1218\u120d\u1236\u127d', visible: '\u1208\u1201\u1209\u121d \u12ed\u1273\u12eb\u120d', teamReceivesEvaluations: 'ግምገማዎች በሳሊም ቡድን በግል ይቀበላሉ፤ በሕዝብ ፊት አይታዩም።', evaluationReceivedConfirm: 'እናመሰግናለን! የሳሊም ቡድን ግምገማዎን ተቀብሏል።', landingTeamNav: 'ቡድናችን', landingTeamKicker: 'ቡድናችን · Sadat STEM School', landingTeamTitle: 'ዓለምን የተሻለች ቦታ ለማድረግ የሚጥሩ የሁለተኛ ደረጃ የዶርም ጓደኛሞች።', landingTeamBody: 'እኛ በግብፅ የSadat STEM ትምህርት ቤት የሁለተኛ ደረጃ ተማሪዎችና የዶርም ጓደኛሞች ነን — ዓለምን የተሻለች ቦታ ለማድረግ በጋራ እየሰራን ነው።', landingTeamQuote: '“እኛ ከSadat STEM ትምህርት ቤት የመጣን የዶርም ጓደኛሞች ነን — ዓለምን የተሻለች ቦታ ለማድረግ የምንጥር የሁለተኛ ደረጃ ተማሪዎች።”' },
        fr: { translate: 'Traduire', translating: 'Traduction en cours...', hideTranslation: 'Masquer la traduction', translatedTo: 'Traduit en', sourceChecked: 'Source vérifiée', officialSource: 'Source officielle', call: 'Appeler', directions: 'Itinéraire', usefulPhrase: 'Phrase utile à dire', requiredDocs: 'Documents requis', replies: 'Réponses', visible: 'Visible par tous', teamReceivesEvaluations: 'Les évaluations sont reçues en privé par l’équipe Saleem et n’apparaissent pas publiquement.', evaluationReceivedConfirm: 'Merci ! L’équipe Saleem a bien reçu votre évaluation.', landingTeamNav: 'Notre équipe', landingTeamKicker: 'Notre équipe · Sadat STEM School', landingTeamTitle: 'Des camarades de chambre lycéens qui veulent rendre le monde meilleur.', landingTeamBody: 'Nous sommes des lycéens et camarades de chambre de la Sadat STEM School en Égypte, unis par l’envie de changer des vies et de rendre le monde meilleur grâce à la technologie et à l’entraide.', landingTeamQuote: '« Nous sommes des camarades de chambre de Sadat STEM School — des lycéens qui essaient de rendre le monde meilleur. »' },
        so: { translate: 'Turjun', translating: 'Turjumaad socota...', hideTranslation: 'Qari turjumaadda', translatedTo: 'Loo turjumay', sourceChecked: 'Isha waa la hubiyay', officialSource: 'Isha rasmiga ah', call: 'Wac toos', directions: 'Tilmaamo', usefulPhrase: 'Weedh waxtar leh', requiredDocs: 'Dukumentiyada loo baahan yahay', replies: 'Jawaabo', visible: 'Qof walba wuu arki karaa', teamReceivesEvaluations: 'Qiimeynta waxaa si gaar ah u hela kooxda Saleem lamana soo bandhigo dadweynaha.', evaluationReceivedConfirm: 'Mahadsanid! Kooxda Saleem way heshay qiimeyntaada.', landingTeamNav: 'Kooxdayada', landingTeamKicker: 'Kooxdayada · Sadat STEM School', landingTeamTitle: 'Arday dugsi sare oo qol-wadaag ah oo isku dayaya inay adduunka ka dhigaan meel ka wanaagsan.', landingTeamBody: 'Waxaan nahay arday dugsi sare iyo qol-wadaag ka socda Sadat STEM School ee Masar — waxaan dhisaynaa Saleem si aan wax u beddelno ugana dhigno adduunka meel ka wanaagsan.', landingTeamQuote: '“Waxaan nahay qol-wadaag ka socda Sadat STEM School — arday dugsi sare oo isku dayaya inay adduunka ka dhigaan meel ka wanaagsan.”' },
        ti: { translate: 'ተርጉም', translating: 'ትርጉም ይካየድ ኣሎ...', hideTranslation: 'ትርጉም ሕባእ', translatedTo: 'ዝተተርጎመ ናብ', sourceChecked: 'ምንጪ ተረጋጊጹ', officialSource: 'ወግዓዊ ምንጪ', call: 'ቀጥታ ደውል', directions: 'ኣንፈት', usefulPhrase: 'ጠቓሚ ሓረግ', requiredDocs: 'ዘድልዩ ሰነዳት', replies: 'መልስታት', visible: 'ንኹሉ ይርአ', teamReceivesEvaluations: 'ገምጋማት ብጉጅለ ሳሊም ብውልቂ ይቕበሉ እምበር ንህዝቢ ኣይርአዩን።', evaluationReceivedConfirm: 'የቐንየልና! ጉጅለ ሳሊም ገምጋምኩም ተቐቢሉ ኣሎ።', landingTeamNav: 'ጋንታና', landingTeamKicker: 'ጋንታና · Sadat STEM School', landingTeamTitle: 'ንዓለም ዝበለጸት ቦታ ንምግባር ዝጽዕሩ ናይ ካልኣይ ደረጃ መተኻፍልቲ ክፍሊ።', landingTeamBody: 'ንሕና ካብ Sadat STEM School ዝመጻእና ተመሃሮ ካልኣይ ደረጃን መተኻፍልቲ ክፍልን ኢና — ንዓለም ዝበለጸት ቦታ ንምግባር ብሓባር ንሰርሕ ኣለና።', landingTeamQuote: '“ንሕና ካብ Sadat STEM School ዝመጻእና መተኻፍልቲ ክፍሊ ኢና — ንዓለም ዝበለጸት ቦታ ንምግባር ንጽዕር ተመሃሮ ካልኣይ ደረጃ።”' },
        sw: { translate: 'Tafsiri', translating: 'Inatafsiriwa...', hideTranslation: 'Ficha tafsiri', translatedTo: 'Imetafsiriwa kwa', sourceChecked: 'Chanzo kimethibitishwa', officialSource: 'Chanzo rasmi', call: 'Piga simu moja kwa moja', directions: 'Maelekezo', usefulPhrase: 'Maneno muhimu ya kusema', requiredDocs: 'Nyaraka zinazohitajika', replies: 'Majibu', visible: 'Inaonekana kwa wote', teamReceivesEvaluations: 'Tathmini hupokelewa kwa faragha na timu ya Saleem na hazionyeshwi hadharani.', evaluationReceivedConfirm: 'Asante! Timu ya Saleem imepokea tathmini yako.', landingTeamNav: 'Timu Yetu', landingTeamKicker: 'Timu Yetu · Sadat STEM School', landingTeamTitle: 'Wanafunzi wa sekondari wanaoishi chumba kimoja wakijaribu kuifanya dunia kuwa mahali bora.', landingTeamBody: 'Sisi ni wanafunzi wa sekondari na wenzetu wa chumba kimoja kutoka Sadat STEM School nchini Misri — tukijenga Saleem ili kubadilisha maisha na kuifanya dunia kuwa mahali bora zaidi.', landingTeamQuote: '“Sisi ni wenzetu wa chumba kimoja kutoka Sadat STEM School — wanafunzi wa sekondari tunaojaribu kuifanya dunia kuwa mahali bora.”' },
        ha: { translate: 'Fassara', translating: 'Ana fassara...', hideTranslation: 'Ɓoye fassara', translatedTo: 'An fassara zuwa', sourceChecked: 'An tabbatar da tushe', officialSource: 'Tushen hukuma', call: 'Kira kai tsaye', directions: 'Hanyoyi', usefulPhrase: 'Jimla mai amfani', requiredDocs: 'Takardun da ake bukata', replies: 'Amsoshi', visible: 'Kowa zai gani', teamReceivesEvaluations: 'Ƙungiyar Saleem tana karɓar kimantawa a sirrance kuma ba a nuna su ga jama’a.', evaluationReceivedConfirm: 'Mun gode! Ƙungiyar Saleem ta karɓi kimantawarka.', landingTeamNav: 'Tawagarmu', landingTeamKicker: 'Tawagarmu · Sadat STEM School', landingTeamTitle: 'Abokan ɗaki na sakandare masu ƙoƙarin mayar da duniya wuri mafi kyau.', landingTeamBody: 'Mu ɗaliban sakandare ne kuma abokan ɗaki daga Sadat STEM School a Masar — muna gina Saleem don sauya rayuwa da mayar da duniya wuri mafi kyau.', landingTeamQuote: '“Mu abokan ɗaki ne daga Sadat STEM School — ɗaliban sakandare masu ƙoƙarin mayar da duniya wuri mafi kyau.”' },
        om: { translate: 'Hiiki', translating: 'Hiikamaa jira...', hideTranslation: 'Hiika dhoksi', translatedTo: 'Gara afaan kanaatti hiikame', sourceChecked: 'Maddi mirkanaa’e', officialSource: 'Maddi mootummaa', call: 'Kallattiin bilbili', directions: 'Kallattii', usefulPhrase: 'Jechoota faayidaa qaban', requiredDocs: 'Sanadoota barbaachisan', replies: 'Deebiiwwan', visible: 'Hundaaf mul’ata', teamReceivesEvaluations: 'Madaalliin gareen Saleem dhuunfaatti fudhatama; uummataaf hin mul’atu.', evaluationReceivedConfirm: 'Galatoomi! Gareen Saleem madaallii kee fudhateera.', landingTeamNav: 'Garee Keenya', landingTeamKicker: 'Garee Keenya · Sadat STEM School', landingTeamTitle: 'Hiriyoota kutaa mana barumsaa sadarkaa lammaffaa addunyaa bakka gaarii taasisuuf yaalan.', landingTeamBody: 'Nuti barattoota sadarkaa lammaffaa fi hiriyoota kutaa Sadat STEM School Masrii keessaa ti — addunyaa bakka gaarii taasisuuf Saleem ijaaraa jirra.', landingTeamQuote: '“Nuti hiriyoota kutaa Sadat STEM School irraa dhufne — barattoota sadarkaa lammaffaa addunyaa bakka gaarii taasisuuf yaalan.”' }
    });

    function getAppActionText(key, lang = getSelectedLanguage()) {
        return APP_ACTION_TEXT[lang]?.[key] || APP_ACTION_TEXT.en[key] || '';
    }

    const LEARNING_UI_TEXT = Object.freeze({
        en: { trackDialect: 'Track 1: Learn Egyptian Dialect', trackCulture: 'Track 2: Learn Egyptian Culture', datasetAvailable: 'Dataset available', datasetUnavailable: 'Dataset unavailable', unavailable: 'Unavailable', progressionDialect: 'Egyptian Dialect Progression', progressionCulture: 'Egyptian Culture Progression', lessons: 'Lessons', lesson: 'Lesson' },
        ar: { trackDialect: '\u0627\u0644\u0645\u0633\u0627\u0631 1: \u062a\u0639\u0644\u0645 \u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629', trackCulture: '\u0627\u0644\u0645\u0633\u0627\u0631 2: \u062a\u0639\u0644\u0645 \u0627\u0644\u062b\u0642\u0627\u0641\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629', datasetAvailable: '\u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a \u0645\u062a\u0627\u062d\u0629', datasetUnavailable: '\u0627\u0644\u0628\u064a\u0627\u0646\u0627\u062a \u063a\u064a\u0631 \u0645\u062a\u0627\u062d\u0629', unavailable: '\u063a\u064a\u0631 \u0645\u062a\u0627\u062d', progressionDialect: '\u0645\u0633\u0627\u0631 \u0627\u0644\u0644\u0647\u062c\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629', progressionCulture: '\u0645\u0633\u0627\u0631 \u0627\u0644\u062b\u0642\u0627\u0641\u0629 \u0627\u0644\u0645\u0635\u0631\u064a\u0629', lessons: '\u062f\u0631\u0648\u0633', lesson: '\u0627\u0644\u062f\u0631\u0633' },
        am: { trackDialect: 'መስመር 1: የግብፅ አረብኛ ተማር', trackCulture: 'መስመር 2: የግብፅ ባህል ተማር', datasetAvailable: 'መረጃው ይገኛል', datasetUnavailable: 'መረጃው አይገኝም', unavailable: 'አይገኝም', progressionDialect: 'የግብፅ አረብኛ እድገት', progressionCulture: 'የግብፅ ባህል እድገት', lessons: 'ትምህርቶች', lesson: 'ትምህርት' },
        fr: { trackDialect: 'Parcours 1 : apprendre l’arabe égyptien', trackCulture: 'Parcours 2 : apprendre la culture égyptienne', datasetAvailable: 'Données disponibles', datasetUnavailable: 'Données indisponibles', unavailable: 'Indisponible', progressionDialect: 'Parcours d’arabe égyptien', progressionCulture: 'Parcours de culture égyptienne', lessons: 'leçons', lesson: 'Leçon' },
        so: { trackDialect: 'Jidka 1: Baro Carabiga Masar', trackCulture: 'Jidka 2: Baro dhaqanka Masar', datasetAvailable: 'Xogtu waa diyaar', datasetUnavailable: 'Xogtu ma jirto', unavailable: 'Lama heli karo', progressionDialect: 'Horumarka Carabiga Masar', progressionCulture: 'Horumarka dhaqanka Masar', lessons: 'casharro', lesson: 'Cashar' },
        ti: { trackDialect: 'መስመር 1: ግብጺ ዓረብኛ ተማሃር', trackCulture: 'መስመር 2: ባህሊ ግብጺ ተማሃር', datasetAvailable: 'ዳታ ኣሎ', datasetUnavailable: 'ዳታ የለን', unavailable: 'የለን', progressionDialect: 'ምዕባለ ግብጺ ዓረብኛ', progressionCulture: 'ምዕባለ ባህሊ ግብጺ', lessons: 'ትምህርቲ', lesson: 'ትምህርቲ' },
        sw: { trackDialect: 'Njia 1: Jifunze Kiarabu cha Misri', trackCulture: 'Njia 2: Jifunze utamaduni wa Misri', datasetAvailable: 'Data inapatikana', datasetUnavailable: 'Data haipatikani', unavailable: 'Haipatikani', progressionDialect: 'Maendeleo ya Kiarabu cha Misri', progressionCulture: 'Maendeleo ya utamaduni wa Misri', lessons: 'masomo', lesson: 'Somo' },
        ha: { trackDialect: 'Hanya ta 1: Koyi Larabcin Masar', trackCulture: 'Hanya ta 2: Koyi al adun Masar', datasetAvailable: 'Bayanai suna nan', datasetUnavailable: 'Ba a samun bayanai', unavailable: 'Ba a samu ba', progressionDialect: 'Ci gaban Larabcin Masar', progressionCulture: 'Ci gaban al adun Masar', lessons: 'darussa', lesson: 'Darasi' },
        om: { trackDialect: 'Karaa 1: Afaan Arabaa Gibxii baradhu', trackCulture: 'Karaa 2: Aadaa Gibxii baradhu', datasetAvailable: 'Daataan jira', datasetUnavailable: 'Daataan hin jiru', unavailable: 'Hin argamu', progressionDialect: 'Guddina Afaan Arabaa Gibxii', progressionCulture: 'Guddina aadaa Gibxii', lessons: 'barnoota', lesson: 'Barnoota' }
    });

    function getLearningUiText(key, lang = getSelectedLanguage()) {
        return LEARNING_UI_TEXT[lang]?.[key] || LEARNING_UI_TEXT.en[key] || '';
    }

    function normalizeLanguage(lang) {
        return LANGUAGE_METADATA[lang] ? lang : 'en';
    }

    function getSelectedLanguage() {
        return normalizeLanguage(activeUiLanguage || localStorage.getItem('saleem_ui_lang') || localStorage.getItem('saleem_user_language') || 'en');
    }

    function getLanguageRuntimeText(key, lang = getSelectedLanguage()) {
        if (lang === 'am') {
            const amharic = { serviceFindHelp: 'አቅራቢያዬ እርዳታ ፈልግ', serviceChooseArea: 'አካባቢ ይምረጡ', serviceSearchArea: 'በዚህ አካባቢ ይፈልጉ', servicePermission: 'ሳሊም አካባቢዎን አንድ ጊዜ ተጠቅሞ አገልግሎቶችን ይደረድራል። አካባቢዎ አይመዘገብም።', serviceLocationDenied: 'አካባቢዎ አልተጋራም። አካባቢ ይምረጡ።', serviceGpsUnavailable: 'አካባቢዎ አልተገኘም። አካባቢ ይምረጡ።', serviceNoResults: 'የተረጋገጡ አገልግሎቶች አልተገኙም።', serviceGovernorate: 'ክልል', serviceCity: 'ከተማ ወይም አካባቢ', serviceSort: 'ደርድር', serviceNearest: 'ቅርብ', serviceBestMatch: 'ተዛማጅ', serviceRecentlyVerified: 'በቅርብ የተረጋገጠ' };
            if (amharic[key]) return amharic[key];
        }
        const serviceKeys = { serviceFindHelp: 'find', serviceChooseArea: 'area', serviceSearchArea: 'search', servicePermission: 'permission', serviceLocationDenied: 'denied', serviceGpsUnavailable: 'unavailable', serviceNoResults: 'empty', serviceGovernorate: 'governorate', serviceCity: 'city', serviceSort: 'sort', serviceNearest: 'nearest', serviceBestMatch: 'best', serviceRecentlyVerified: 'recent' };
        if (serviceKeys[key]) return SERVICE_RUNTIME_TEXT[lang]?.[serviceKeys[key]] || SERVICE_RUNTIME_TEXT.ar[serviceKeys[key]];
        if (LEARNING_UI_TEXT[lang]?.[key]) return LEARNING_UI_TEXT[lang][key];
        return APP_SHELL_TEXT[lang]?.[key] || CHAT_UI_TEXT[lang]?.[key] || PREMIUM_UI_OVERRIDES[lang]?.[key] || PREMIUM_UI_TEXT[lang]?.[key] || LANGUAGE_RUNTIME_TEXT[lang]?.[key] || APP_SHELL_TEXT.ar[key] || CHAT_UI_TEXT.ar[key] || PREMIUM_UI_TEXT.ar[key] || LANGUAGE_RUNTIME_TEXT.ar[key] || '';
    }

    const serviceSectionCopy = {
        en: ['Guidance & Resources', 'Verified listings currently cover Cairo and Giza.', 'UNHCR partner organizations'],
        ar: ['الإرشاد والموارد', 'تغطي القائمة الموثقة حاليًا القاهرة والجيزة.', 'المنظمات الشريكة للمفوضية'],
        fr: ['Orientation et ressources', 'Les services vérifiés couvrent actuellement Le Caire et Gizeh.', 'Organisations partenaires du HCR'],
        so: ['Hagitaan iyo khayraad', 'Liiska la xaqiijiyay hadda wuxuu daboolaa Qaahira iyo Giza.', 'Ururrada la shaqeeya UNHCR'],
        am: ['መመሪያ እና ግብዓቶች', 'የተረጋገጡ ዝርዝሮች በአሁኑ ጊዜ ካይሮን እና ጊዛን ይሸፍናሉ።', 'የUNHCR አጋር ድርጅቶች'],
        ti: ['መምርሕን ጸጋታትን', 'ዝተረጋገጹ ዝርዝራት ኣብዚ እዋን ካይሮን ጊዛን ይሽፍኑ።', 'መሻርኽቲ ውድባት UNHCR'],
        sw: ['Mwongozo na rasilimali', 'Orodha zilizothibitishwa kwa sasa zinahusu Cairo na Giza.', 'Mashirika washirika wa UNHCR'],
        ha: ['Jagora da albarkatu', 'Jerin da aka tabbatar a yanzu ya shafi Alkahira da Giza.', 'Ƙungiyoyin haɗin gwiwar UNHCR'],
        om: ['Qajeelfamaa fi qabeenya', 'Tarreewwan mirkanaa’an yeroo ammaa Kaayiroo fi Giizaa hammatu.', 'Dhaabbilee michuu UNHCR'],
    };

    function getUiTranslation(key, lang = getSelectedLanguage()) {
        if (APP_ACTION_TEXT[lang]?.[key]) return APP_ACTION_TEXT[lang][key];
        const serviceLabel = ['guidanceResources', 'serviceCoverage', 'servicePartners'].indexOf(key);
        if (serviceLabel !== -1) return (serviceSectionCopy[lang] || serviceSectionCopy.en)[serviceLabel];
        if (key === 'sectionProfile') return i18n[lang]?.['nav-profile'] || i18n.en['nav-profile'];
        if (key === 'profileIntro') return getUiTranslation('learningMetrics', lang);
        if (key === 'hdr-translator-sub') {
            return APP_SHELL_TEXT[lang]?.translatorPair || LANGUAGE_RUNTIME_TEXT[lang]?.translatorPair || (lang === 'en' ? LANGUAGE_RUNTIME_TEXT.en.translatorPair : getLanguageRuntimeText('egyptianArabicOnly', lang));
        }
        if (key === 'hdr-assistant-sub') {
            return APP_SHELL_TEXT[lang]?.assistantPair || LANGUAGE_RUNTIME_TEXT[lang]?.assistantPair || (lang === 'en' ? LANGUAGE_RUNTIME_TEXT.en.assistantPair : getLanguageRuntimeText('egyptianArabicOnly', lang));
        }
        if (['brandSupport', 'localProfile', 'learningSnapshot'].includes(key)) {
            return APP_SHELL_TEXT[lang]?.[key] || LANGUAGE_RUNTIME_TEXT[lang]?.[key] || (lang === 'en' ? LANGUAGE_RUNTIME_TEXT.en[key] : getLanguageRuntimeText('egyptianArabicOnly', lang));
        }
        const selectedDict = i18n[lang] || {};
        const alias = UI_I18N_ALIASES[key];
        return selectedDict[key]
            || (alias && selectedDict[alias])
            || APP_SHELL_TEXT[lang]?.[key]
            || CHAT_UI_TEXT[lang]?.[key]
            || PREMIUM_UI_OVERRIDES[lang]?.[key]
            || PREMIUM_UI_TEXT[lang]?.[key]
            || LANGUAGE_RUNTIME_TEXT[lang]?.[key]
            || APP_SHELL_TEXT[lang]?.[key]
            || (lang === 'en' ? LANGUAGE_RUNTIME_TEXT.en[key] : APP_SHELL_TEXT.ar[key] || LANGUAGE_RUNTIME_TEXT.ar[key])
            || '';
    }

    const uiLangSwitcher = document.getElementById('ui-lang-switcher');
    const languagePicker = document.getElementById('language-picker');
    const languagePickerTrigger = document.getElementById('language-picker-trigger');
    const languagePickerCurrent = document.getElementById('language-picker-current');
    const languagePickerMenu = document.getElementById('language-picker-menu');

    function getLanguageOptionLabel(option) {
        return option.textContent.replace(/^\s*[^\p{L}\p{N}]+\s*/u, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    }

    function refreshLanguagePicker(lang) {
        if (!uiLangSwitcher || !languagePickerMenu) return;
        const selectedLang = normalizeLanguage(lang);
        const selectedOption = Array.from(uiLangSwitcher.options || []).find(option => option.value === selectedLang);
        if (selectedOption && languagePickerCurrent) languagePickerCurrent.textContent = getLanguageOptionLabel(selectedOption);
        languagePickerMenu.querySelectorAll('[data-language]').forEach(option => {
            const selected = option.dataset.language === selectedLang;
            option.setAttribute('aria-selected', String(selected));
            option.classList.toggle('is-selected', selected);
        });
    }

    function closeLanguagePicker(returnFocus = false) {
        if (!languagePicker || !languagePickerTrigger || !languagePickerMenu) return;
        languagePicker.classList.remove('is-open');
        languagePickerTrigger.setAttribute('aria-expanded', 'false');
        languagePickerMenu.hidden = true;
        if (returnFocus) languagePickerTrigger.focus();
    }

    function openLanguagePicker() {
        if (!languagePicker || !languagePickerTrigger || !languagePickerMenu) return;
        languagePicker.classList.add('is-open');
        languagePickerTrigger.setAttribute('aria-expanded', 'true');
        languagePickerMenu.hidden = false;
        const selected = languagePickerMenu.querySelector('[aria-selected="true"]');
        (selected || languagePickerMenu.querySelector('[data-language]'))?.focus();
    }

    if (uiLangSwitcher && languagePickerMenu && languagePickerTrigger) {
        Array.from(uiLangSwitcher.options || []).forEach(option => {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'language-picker-option';
            item.setAttribute('role', 'option');
            item.dataset.language = option.value;
            item.textContent = getLanguageOptionLabel(option);
            item.addEventListener('click', () => {
                uiLangSwitcher.value = option.value;
                uiLangSwitcher.dispatchEvent(new Event('change', { bubbles: true }));
                closeLanguagePicker(true);
            });
            languagePickerMenu.appendChild(item);
        });

        languagePickerTrigger.addEventListener('click', () => {
            if (languagePickerTrigger.getAttribute('aria-expanded') === 'true') closeLanguagePicker();
            else openLanguagePicker();
        });
        languagePickerMenu.addEventListener('keydown', event => {
            const items = Array.from(languagePickerMenu.querySelectorAll('[data-language]'));
            const index = items.indexOf(document.activeElement);
            let nextIndex = index;
            if (event.key === 'ArrowDown') nextIndex = (index + 1) % items.length;
            else if (event.key === 'ArrowUp') nextIndex = (index - 1 + items.length) % items.length;
            else if (event.key === 'Home') nextIndex = 0;
            else if (event.key === 'End') nextIndex = items.length - 1;
            else if (event.key === 'Escape') { event.preventDefault(); closeLanguagePicker(true); return; }
            else if (event.key === 'Tab') { closeLanguagePicker(); return; }
            else return;
            event.preventDefault();
            items[nextIndex]?.focus();
        });
        document.addEventListener('pointerdown', event => {
            if (!languagePicker.contains(event.target)) closeLanguagePicker();
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && languagePickerTrigger.getAttribute('aria-expanded') === 'true') closeLanguagePicker(true);
        });
    }

    function persistPreferredLanguage(lang, syncRemote = true) {
        const normalized = normalizeLanguage(lang);
        activeUiLanguage = normalized;
        localStorage.setItem('saleem_ui_lang', normalized);
        localStorage.setItem('saleem_user_language', normalized);
        localStorage.setItem('saleem_app_language', normalized);

        if (syncRemote && API.getToken()) {
            API.fetch('/auth/profile', {
                method: 'PUT',
                body: JSON.stringify({ preferred_language: normalized })
            }).catch(() => {});
        }
        return normalized;
    }

    function setUiLanguage(lang, options = {}) {
        const previousLanguage = activeUiLanguage;
        const wasInitialized = initialLanguageInitialized;
        initialLanguageInitialized = true;
        const normalized = persistPreferredLanguage(lang, options.syncRemote !== false);
        const selectedDict = i18n[normalized] || {};
        const direction = LANGUAGE_METADATA[normalized].dir;
        document.documentElement.setAttribute('lang', normalized);
        document.documentElement.setAttribute('dir', direction);
        document.body?.setAttribute('data-primary-language', normalized);
        document.body?.setAttribute('data-local-language', 'ar-EG');

        const landingAppPreview = document.querySelector('.app-screen-shot');
        if (landingAppPreview) {
            const previewSuffix = normalized === 'en' ? '' : `-${normalized}`;
            landingAppPreview.src = `assets/saleem-app-first-open${previewSuffix}.png`;
        }

        document.querySelectorAll('[data-i18n]').forEach(el => {
            const key = el.getAttribute('data-i18n');
            const value = getUiTranslation(key, normalized);
            const span = el.querySelector('span');
            if (value && span) span.textContent = value;
            else if (value) {
                const icon = el.querySelector('i');
                if (icon) {
                    el.replaceChildren(icon, document.createTextNode(` ${value}`));
                } else {
                    el.textContent = value;
                }
            }
            else el.setAttribute('data-translation-missing', 'true');
        });

        document.querySelectorAll('[data-i18n-ph]').forEach(el => {
            const key = el.getAttribute('data-i18n-ph');
            const value = getUiTranslation(key, normalized);
            if (value) el.setAttribute('placeholder', value);
            else el.setAttribute('data-translation-missing', 'true');
        });

        if (uiLangSwitcher) uiLangSwitcher.value = normalized;
        refreshLanguagePicker(normalized);

        // Legacy optional module guard (only invoke after dailyPhrasesSets is initialized)
        try {
            if (wasInitialized && typeof renderDailyPhrasesUI === 'function') renderDailyPhrasesUI();
        } catch (e) { /* optional legacy module */ }
        window.setTimeout(() => {
            refreshCommunityLabels();
            if (communityPostsList?.childElementCount) renderCommunityPostsUI(communityPostsCache);
            if (wasInitialized && previousLanguage !== normalized && typeof ensureActiveTrackLanguageLoaded === 'function') {
                ensureActiveTrackLanguageLoaded(normalized);
            } else if (typeof renderDuolingoSnakePath === 'function') {
                renderDuolingoSnakePath();
            }
            if (typeof updateLocalLearningStats === 'function') updateLocalLearningStats();
            renderPhrasesLibraryUI('all', document.getElementById('phrase-library-search')?.value || '');
            if (document.getElementById('institutions-directory-grid')) {
                updateServiceLocationCopy();
                refreshServiceResults();
                renderPrivateProfile();
            }
            if (typeof window.refreshSaleemAgentHeader === 'function') window.refreshSaleemAgentHeader();
        }, 0);
    }

    // -------------------------------------------------------------
    // 3. FIRST-TIME USER NAME & NATIONALITY ONBOARDING MODAL
    // -------------------------------------------------------------
    async function checkFirstTimeOnboarding() {
        const savedName = localStorage.getItem('saleem_user_name');
        const savedNationality = localStorage.getItem('saleem_user_nationality');

        if (!savedName || !savedNationality) {
            showOnboardingModal();
        } else {
            const currentUserId = localStorage.getItem('saleem_user_id') || localStorage.getItem('saleem_supabase_uid');
            updateUserProfileUI(savedName, savedNationality, currentUserId);
            await restoreProfileSession(currentUserId, savedName, savedNationality);

            // --- Legacy identity migration & Auth alignment ---
            const legacyId = localStorage.getItem('saleem_user_id');
            const alreadyMigrated = localStorage.getItem('anonymous_auth_identity_migration_v1');

            // Trigger migration if not completed yet, or if current user_id is legacy ID (e.g. SLM-XXXX)
            if (!alreadyMigrated && legacyId) {
                try {
                    const authResult = await ensureAuthenticatedUser();
                    if (authResult.source === 'supabase') {
                        if (authResult.uid !== legacyId) {
                            if (!API.getToken()) return;
                            const { user } = await API.fetch('/auth/me');
                            if (user.id === authResult.uid) {
                                localStorage.setItem('saleem_user_id', authResult.uid);
                                localStorage.setItem('anonymous_auth_identity_migration_v1', new Date().toISOString());
                                return;
                            }
                            const res = await API.fetch('/auth/migrate-identity', {
                                method: 'POST',
                                headers: await getSupabaseSessionHeaders(authResult.uid),
                                body: JSON.stringify({ old_user_id: user.id, new_user_id: authResult.uid })
                            });
                            if (res.token) {
                                API.setToken(res.token);
                                localStorage.setItem('saleem_user_id', authResult.uid);
                                localStorage.setItem('saleem_supabase_uid', authResult.uid);
                                localStorage.setItem('anonymous_auth_identity_migration_v1', new Date().toISOString());
                                updateUserProfileUI(savedName, savedNationality, authResult.uid);
                                console.log('Identity migration complete. public.users.id is now:', authResult.uid);
                            }
                        } else {
                            // User already aligned with Supabase UUID
                            localStorage.setItem('anonymous_auth_identity_migration_v1', new Date().toISOString());
                        }
                    }
                } catch (e) {
                    console.warn('Legacy identity migration deferred (will retry with same Auth session):', e.message);
                }
            }
        }
    }

    function showOnboardingModal() {
        const existing = document.getElementById('user-onboarding-modal');
        if (existing) existing.remove();

        const modal = document.createElement('div');
        modal.id = 'user-onboarding-modal';
        modal.style.position = 'fixed';
        modal.style.inset = '0';
        modal.style.background = 'rgba(11, 18, 32, 0.96)';
        modal.style.backdropFilter = 'blur(20px)';
        modal.style.zIndex = '9999';
        modal.style.display = 'flex';
        modal.style.alignItems = 'center';
        modal.style.justifyContent = 'center';
        modal.style.padding = '20px';
        modal.style.overflowY = 'auto';

        let selectedNationality = '';
        let selectedLanguage = normalizeLanguage(localStorage.getItem('saleem_ui_lang') || 'en');
        let languageWasExplicitlySelected = false;

        modal.innerHTML = `
            <div class="card" style="width: 100%; max-width: 500px; padding: 28px 24px; text-align: center; border: 1px solid var(--warm-sand); box-shadow: 0 20px 50px rgba(0,0,0,0.6); background: var(--surface-dark); border-radius: 20px;">
                <div style="width:54px; height:54px; background:var(--warm-sand); border-radius:16px; display:flex; align-items:center; justify-content:center; margin:0 auto 14px auto; font-size:26px; color:var(--nile-dark);">
                    <i class="fa-solid fa-earth-africa"></i>
                </div>

                <h2 id="onboard-title" style="font-size:22px; font-weight:800; color:#fff; margin-bottom:6px;">Step 1: Select Your Country of Origin</h2>
                <p id="onboard-sub" style="color:var(--text-muted); font-size:13px; margin-bottom:18px; line-height:1.5;">
                    Choose your country first. The app will automatically adapt to your native language!
                </p>

                <div style="margin-bottom:16px; text-align:left;">
                    <label style="font-size:12px; color:var(--warm-sand); font-weight:600; display:block; margin-bottom:6px; text-transform:uppercase;">Choose your app language:</label>
                    <select id="onboarding-language-select" class="form-control" style="font-size:14px; padding:10px; border-radius:10px; background:var(--bg-dark); border:1px solid var(--glass-border); color:#fff; width:100%;">
                        <option value="en">English</option>
                        <option value="ar">Egyptian Arabic</option>
                        <option value="am">Amharic</option>
                        <option value="so">Somali</option>
                        <option value="fr">French</option>
                        <option value="ti">Tigrinya</option>
                        <option value="sw">Swahili</option>
                        <option value="ha">Hausa</option>
                        <option value="om">Oromo</option>
                    </select>
                </div>

                <!-- Welcome Banner (appears after country selection) -->
                <div id="onboard-welcome-banner" style="display:none; padding:12px; background:rgba(16, 185, 129, 0.15); border:1px solid var(--emerald); border-radius:12px; margin-bottom:16px; color:var(--emerald); font-weight:600; font-size:14px;">
                    <i class="fa-solid fa-heart"></i> <span id="welcome-msg-text">Welcome to Saleem!</span>
                </div>

                <!-- Country Grid -->
                <div id="country-select-section" style="margin-bottom:16px;">
                    <label style="font-size:12px; color:var(--warm-sand); font-weight:600; display:block; margin-bottom:10px; text-align:left; text-transform:uppercase; letter-spacing:0.5px;">Country (optional)</label>
                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                        <button class="nat-btn btn btn-outline" data-nat="Sudan" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇸🇩 Sudan</button>
                        <button class="nat-btn btn btn-outline" data-nat="Ethiopia" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇪🇹 Ethiopia</button>
                        <button class="nat-btn btn btn-outline" data-nat="Somalia" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇸🇴 Somalia</button>
                        <button class="nat-btn btn btn-outline" data-nat="Eritrea" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇪🇷 Eritrea</button>
                        <button class="nat-btn btn btn-outline" data-nat="Kenya" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇰🇪 Kenya / Tz</button>
                        <button class="nat-btn btn btn-outline" data-nat="Nigeria" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇳🇬 Nigeria</button>
                        <button class="nat-btn btn btn-outline" data-nat="DR Congo" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇨🇩 DR Congo</button>
                        <button class="nat-btn btn btn-outline" data-nat="Syria" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇸🇾 Syria</button>
                        <button class="nat-btn btn btn-outline" data-nat="Egypt" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🇪🇬 Egypt</button>
                        <button class="nat-btn btn btn-outline" data-nat="Other" style="justify-content:flex-start; padding:10px 12px; font-size:13px;">🌐 Other Country</button>
                    </div>
                </div>

                <!-- Custom Country Input (if Other selected) -->
                <div id="custom-country-container" style="display:none; margin-bottom:16px; text-align:left;">
                    <label for="onboarding-custom-country" style="font-size:12px; color:var(--warm-sand); font-weight:600; display:block; margin-bottom:6px; text-transform:uppercase;">Country name (optional)</label>
                    <input type="text" id="onboarding-custom-country" placeholder="Enter country name..." class="form-control" style="font-size:14px; padding:10px; border-radius:10px; background:var(--bg-dark); border:1px solid var(--glass-border); color:#fff; width:100%;">
                </div>

                <!-- Name Input Section -->
                <div id="name-input-section" style="margin-bottom:20px; text-align:left;">
                    <label for="onboarding-user-name" id="onboard-name-label" style="font-size:12px; color:var(--warm-sand); font-weight:600; display:block; margin-bottom:6px; text-transform:uppercase; letter-spacing:0.5px;">Profile nickname (optional)</label>
                    <input type="text" id="onboarding-user-name" class="form-control" style="font-size:14px; padding:12px; border-radius:10px; background:var(--bg-dark); border:1px solid var(--glass-border); color:#fff; width:100%;">
                </div>

                <button class="btn btn-primary" id="btn-finish-onboarding" style="width:100%; justify-content:center; padding:12px; font-size:15px;"><i class="fa-solid fa-arrow-right-to-bracket"></i> Save & Enter Saleem Dashboard</button>

                <p style="font-size:11px; color:var(--emerald); margin-top:12px;">You can continue as a guest. Community posts, replies, and reviews appear as Anonymous learner. Keep personal details out of your message.</p>
            </div>
        `;

        document.body.appendChild(modal);
        const onboardingLanguageSelect = document.getElementById('onboarding-language-select');
        if (onboardingLanguageSelect) {
            onboardingLanguageSelect.value = selectedLanguage;
            onboardingLanguageSelect.addEventListener('change', event => {
                selectedLanguage = normalizeLanguage(event.target.value);
                languageWasExplicitlySelected = true;
                setUiLanguage(selectedLanguage, { syncRemote: false });
            });
        }

        const welcomeGreetings = {
            Sudan: "أهلاً وسهلاً بك في تطبيق سليم! 🇸🇩",
            Egypt: "أهلاً بيك في سليم! 🇪🇬",
            Syria: "أهلاً وسهلاً بك في سليم! 🇸🇾",
            Ethiopia: "እንኳን በደህና መጡ! 🇪🇹",
            Somalia: "Ku soo dhawaaw Saleem! 🇸🇴",
            Eritrea: "እንቋዕ ብደሓን መጻእኻ! 🇪🇷",
            Kenya: "Karibu sana Saleem! 🇰🇪",
            Nigeria: "Sannu da zuwa Saleem! 🇳🇬",
            "DR Congo": "Bienvenue sur Saleem! 🇨🇩",
            Other: "Welcome to Saleem! 🌐"
        };

        modal.querySelectorAll('.nat-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                modal.querySelectorAll('.nat-btn').forEach(b => b.style.borderColor = 'transparent');
                btn.style.borderColor = 'var(--warm-sand)';
                btn.style.background = 'rgba(232, 171, 99, 0.2)';

                selectedNationality = btn.getAttribute('data-nat');

                const customContainer = document.getElementById('custom-country-container');
                if (selectedNationality === 'Other') {
                    if (customContainer) customContainer.style.display = 'block';
                } else {
                    if (customContainer) customContainer.style.display = 'none';
                }

                // Auto-switch entire UI language instantly!
                const mapping = nationalityMap[selectedNationality] || nationalityMap["Other"];
                if (!languageWasExplicitlySelected) selectedLanguage = mapping.lang;
                if (onboardingLanguageSelect) onboardingLanguageSelect.value = selectedLanguage;
                if (uiLangSwitcher) uiLangSwitcher.value = selectedLanguage;
                setUiLanguage(selectedLanguage, { syncRemote: false });

                // Show welcome greeting banner in selected language
                const welcomeBanner = document.getElementById('onboard-welcome-banner');
                const welcomeText = document.getElementById('welcome-msg-text');
                if (welcomeBanner && welcomeText) {
                    welcomeText.textContent = welcomeGreetings[selectedNationality] || welcomeGreetings.Other;
                    welcomeBanner.style.display = 'block';
                }
            });
        });

        const btnFinish = document.getElementById('btn-finish-onboarding');
        if (btnFinish) {
            btnFinish.addEventListener('click', () => {
                const nameInput = document.getElementById('onboarding-user-name');
                const rawName = nameInput ? nameInput.value.trim() : '';

                let finalCountry = selectedNationality;
                if (selectedNationality === 'Other') {
                    const customInput = document.getElementById('onboarding-custom-country');
                    finalCountry = customInput ? customInput.value.trim() : '';
                }

                applyUserData(rawName || 'Guest', finalCountry || 'Undisclosed', selectedLanguage);
                modal.remove();
            });
        }
    }

    async function applyUserData(userName, nationality, preferredLanguage) {
        const mapping = nationalityMap[nationality] || nationalityMap["Other"];
        const selectedLanguage = normalizeLanguage(preferredLanguage || mapping.lang);
        
        // Generate or retrieve unique Saleem Digital Pass User ID
        // Get Supabase Auth UUID or fall back to legacy local ID
        const authResult = await ensureAuthenticatedUser();
        let userId = authResult.uid;
        localStorage.setItem('saleem_user_id', userId);
        if (authResult.source === 'supabase') {
            localStorage.setItem('saleem_supabase_uid', userId);
        }

        // 1. Permanent Local Storage Persistence
        localStorage.setItem('saleem_user_name', userName);
        localStorage.setItem('saleem_user_nationality', nationality);
        localStorage.setItem('saleem_ui_lang', selectedLanguage);
        localStorage.setItem('saleem_user_language', selectedLanguage);
        localStorage.setItem('saleem_user_joined', new Date().toISOString());
        if (typeof window.refreshSaleemAgentHeader === 'function') window.refreshSaleemAgentHeader();

        // 2. Permanent IndexedDB Secondary Fallback Persistence
        openSaleemIndexedDB((db) => {
            if (!db.objectStoreNames.contains('userProfile')) return;
            const tx = db.transaction('userProfile', 'readwrite');
            tx.objectStore('userProfile').put({ key: 'profile', userId, userName, nationality, lang: selectedLanguage });
        });

        // 3. Supabase / Cloud Database Persistence Sync
        syncProfileToCloudDB(userId, userName, nationality, selectedLanguage);

        // Auto-change UI language
        if (uiLangSwitcher) uiLangSwitcher.value = selectedLanguage;
        setUiLanguage(selectedLanguage, { syncRemote: false });

        updateUserProfileUI(userName, nationality, userId);
    }

    async function syncProfileToCloudDB(userId, userName, nationality, lang) {
        try {
            if (API.getToken()) {
                const res = await API.fetch('/auth/profile', {
                    method: 'PUT',
                    body: JSON.stringify({ name: userName, nationality, preferred_language: lang })
                });
                if (res.user) {
                    console.log('Profile synchronized with Saleem Server:', res.user.id);
                }
            } else {
                // Check if this is a Supabase-authenticated user
                const supabaseUid = localStorage.getItem('saleem_supabase_uid');
                if (supabaseUid) {
                    // Register via anonymous auth endpoint
                    const res = await API.fetch('/auth/register-anon', {
                        method: 'POST',
                        headers: await getSupabaseSessionHeaders(supabaseUid),
                        body: JSON.stringify({ supabase_uid: supabaseUid, name: userName, nationality, preferred_language: lang })
                    });
                    if (res.token) {
                        API.setToken(res.token);
                        console.log('Anonymous auth registered on Saleem Server:', res.user.id);
                    }
                } else {
                    // Legacy fallback: register with synthetic email
                    const email = `${userId.toLowerCase()}@saleem.local`;
                    const res = await API.fetch('/auth/register', {
                        method: 'POST',
                        body: JSON.stringify({ email, password: getOrCreateLocalSecret(), name: userName, nationality, preferred_language: lang })
                    });
                    if (res.token) {
                        API.setToken(res.token);
                        console.log('Registered new session on Saleem Server:', res.user.id);
                    }
                }
            }
            if (API.getToken() && typeof syncLearningProgressFromServer === 'function') {
                syncLearningProgressFromServer();
            }
        } catch (e) {
            console.warn('Cloud sync offline fallback active:', e.message);
        }
    }

    async function restoreProfileSession(userId, name, nationality) {
        if (!userId) return;
        try {
            if (API.getToken()) {
                try {
                    await API.fetch('/auth/me');
                    if (typeof syncLearningProgressFromServer === 'function') syncLearningProgressFromServer();
                    return;
                } catch (error) {
                    if (![401, 403, 404].includes(error.status)) return;
                    API.setToken(null);
                }
            }

            if (userId.startsWith('SLM-')) {
                const password = localStorage.getItem('saleem_local_secret');
                if (!password) return;
                const { token } = await API.fetch('/auth/login', {
                    method: 'POST',
                    body: JSON.stringify({ email: `${userId.toLowerCase()}@saleem.local`, password }),
                });
                API.setToken(token);
                if (typeof syncLearningProgressFromServer === 'function') syncLearningProgressFromServer();
            } else if (userId === localStorage.getItem('saleem_supabase_uid')) {
                await syncProfileToCloudDB(userId, name, nationality, getSelectedLanguage());
            }
        } catch (error) {
            console.warn('Profile session recovery deferred:', error.message);
        }
    }

    function updateUserProfileUI(userName, nationality, userId) {
        if (!userId) userId = localStorage.getItem('saleem_user_id') || 'SLM-849201';

        document.querySelectorAll('.user-name').forEach(el => el.textContent = userName);
        
        const natDisplay = document.getElementById('user-profile-nat');
        if (natDisplay) natDisplay.textContent = nationality;

        const idDisplay = document.getElementById('user-profile-id');
        if (idDisplay) idDisplay.textContent = userId;

        // Sync header user details
        const natSpan = document.getElementById('user-profile-nat-header');
        if (natSpan) natSpan.textContent = nationality;
    }

    // Edit Profile Button Event
    const btnEditProfile = document.getElementById('btn-edit-profile');
    if (btnEditProfile) {
        btnEditProfile.addEventListener('click', () => {
            showOnboardingModal();
        });
    }

    // Initialize Language Switcher & Onboarding Check
    if (uiLangSwitcher) {
        const savedLang = normalizeLanguage(localStorage.getItem('saleem_ui_lang') || localStorage.getItem('saleem_user_language') || 'en');
        uiLangSwitcher.value = savedLang;
        setUiLanguage(savedLang, { syncRemote: false });

        uiLangSwitcher.addEventListener('change', (e) => {
            setUiLanguage(e.target.value, { syncRemote: true });
        });

        // An authenticated profile is authoritative after the local preference
        // has been applied, so reopening the app does not reset the language.
        if (API.getToken()) {
            API.fetch('/auth/me').then(data => {
                const serverLanguage = data?.user?.preferred_language;
                if (serverLanguage && LANGUAGE_METADATA[serverLanguage]) {
                    setUiLanguage(serverLanguage, { syncRemote: false });
                }
            }).catch(() => {});
        }
    }

    // Onboarding belongs to the application shell, never the public landing page.
    if (document.querySelector('.app-layout')) checkFirstTimeOnboarding();

    // -------------------------------------------------------------
    // 4. NAVIGATION TAB SWITCHER & GLOBAL SEARCH
    // -------------------------------------------------------------
    const tabButtons = document.querySelectorAll('.nav-item[data-tab], .bottom-nav-btn[data-tab]');
    const tabPanes = document.querySelectorAll('.tab-pane');

    function switchToTab(targetTab) {
        const pane = document.getElementById(targetTab);
        if (!pane?.classList.contains('tab-pane')) return;

        tabPanes.forEach(tab => tab.classList.toggle('active', tab === pane));
        tabButtons.forEach(button => {
            const selected = button.dataset.tab === targetTab;
            button.classList.toggle('active', selected);
            button.setAttribute('aria-pressed', String(selected));
        });
        if (targetTab === 'tab-resources-guides') window.setTimeout(() => {
            refreshServiceResults();
            restoreServiceArea();
        }, 0);
        else window.setTimeout(() => {
            if (!document.getElementById('tab-resources-guides')?.classList.contains('active')) stopServiceLocation();
        }, 0);
        if (targetTab === 'tab-profile-dashboard') window.setTimeout(restoreServiceArea, 0);
        SaleemAnalytics.trackEvent('page_view', { page: targetTab, category: 'navigation' });
    }

    tabButtons.forEach(button => {
        button.addEventListener('click', () => {
            if (button.dataset.tab === 'tab-community-hub' && new URLSearchParams(location.search).has('communityPost')) {
                location.assign('app.html#tab-community-hub');
            } else {
                switchToTab(button.dataset.tab);
            }
        });
    });

    function openLinkedTab() {
        const target = window.location.hash.slice(1);
        if (target === 'verified-services') {
            switchToTab('tab-resources-guides');
            document.getElementById(target)?.scrollIntoView();
        } else if (target) {
            switchToTab(target);
        }
    }

    window.addEventListener('hashchange', openLinkedTab);
    openLinkedTab();

    // -------------------------------------------------------------
    // REAL-TIME GLOBAL SHARED COMMUNITY FORUM & REPLIES SYSTEM
    // -------------------------------------------------------------
    const btnPostQa = document.getElementById('btn-post-qa');
    const qaTitleInput = document.getElementById('qa-title');
    const qaDescInput = document.getElementById('qa-desc');
    const communityPostsList = document.getElementById('community-posts-list');
    const communityPostId = new URLSearchParams(location.search).get('communityPost');
    const communityPhoto = document.getElementById('community-photo');
    if (communityPostId && communityPostsList) {
        switchToTab('tab-community-hub');
        document.getElementById('tab-community-hub').classList.add('community-thread-view');
        document.querySelector('.community-back').hidden = false;
    }

    // Default starter posts with sample replies
    const defaultCommunityPosts = [
        {
            id: 'post-101',
            author: 'Tariq Al-Bashir',
            nationality: 'Sudan',
            title: 'Where can I find free Egyptian Arabic language classes in Maadi or Nasr City?',
            desc: 'Ahlan everyone! I recently arrived from Khartoum and am looking for recommended NGO clinics or language centers offering conversational Egyptian Arabic.',
            timestamp: '2 hours ago',
            replies: [
                {
                    id: 'rep-1',
                    author: 'Ahmed El-Sayed',
                    nationality: 'Egypt',
                    text: 'Welcome Tariq! StARS (St. Andrew’s Refugee Services) in Downtown Cairo offers free Arabic and English classes. You can also check Caritas in Nasr City.',
                    timestamp: '1 hour ago'
                },
                {
                    id: 'rep-2',
                    author: 'Rahma Tesfaye',
                    nationality: 'Ethiopia',
                    text: 'I second StARS! They have great teachers who speak Amharic, Oromo, and Arabic.',
                    timestamp: '45 mins ago'
                }
            ]
        },
        {
            id: 'post-102',
            author: 'Rahma Tesfaye',
            nationality: 'Ethiopia',
            title: 'UNHCR Yellow Card registration renewal checklist',
            desc: 'For anyone renewing their yellow card at the 6th of October main office: remember to bring 4 recent passport photos and your stamped Aqd Igar (lease agreement).',
            timestamp: '5 hours ago',
            replies: [
                {
                    id: 'rep-3',
                    author: 'Omar Hassan',
                    nationality: 'Somalia',
                    text: 'Thank you Rahma! Do we need to make an appointment online first or go early in the morning?',
                    timestamp: '3 hours ago'
                },
                {
                    id: 'rep-4',
                    author: 'Rahma Tesfaye',
                    nationality: 'Ethiopia',
                    text: 'Hi Omar! It is best to arrive by 7:30 AM to get an queue number.',
                    timestamp: '2 hours ago'
                }
            ]
        }
    ];

    const communityComposer = document.getElementById('community-composer');
    const composeToggle = document.getElementById('community-compose-toggle');
    const communitySearch = document.getElementById('community-search');
    const categoryFilter = document.getElementById('community-category-filter');
    const postCategory = document.getElementById('community-post-category');
    const customCategory = document.getElementById('community-custom-category');
    const newCategory = document.getElementById('community-new-category');
    const categoryHint = document.getElementById('community-category-hint');
    const postStatus = document.getElementById('community-post-status');
    const feedStatus = document.getElementById('community-feed-status');
    const morePosts = document.getElementById('community-more');
    const coreCategories = ['general', 'lang', 'culture', 'transport', 'housing', 'services'];
    const communityWords = {
        en: { compose: 'Ask or post', search: 'Search questions and replies', category: 'Category',
            title: 'Title', details: 'Details (optional)', categoryName: 'New category name',
            publicNote: 'Posts are public under an anonymous name. Leave out names, addresses and case numbers.',
            more: 'Load more', all: 'All categories', general: 'General', lang: 'Language', culture: 'Culture',
            transport: 'Transport', housing: 'Housing', services: 'Services', newCategory: '+ New category',
            similar: 'Existing category', loading: 'Loading posts…', empty: 'No posts found. Ask a question to start a conversation.',
            unavailable: 'Could not load posts. Try again.', retry: 'Retry', published: 'Published',
            comment: 'Optional comment', anonymous: 'Anonymous learner', reply: 'Reply' },
        ar: { compose: 'اسأل أو انشر', search: 'ابحث في الأسئلة والردود', category: 'التصنيف',
            title: 'العنوان', details: 'التفاصيل (اختياري)', categoryName: 'اسم التصنيف الجديد',
            publicNote: 'المنشورات عامة باسم مجهول. ما تكتبش أسماء أو عناوين أو أرقام ملفات شخصية.',
            more: 'عرض المزيد', all: 'كل التصنيفات', general: 'عام', lang: 'اللغة', culture: 'الثقافة',
            transport: 'المواصلات', housing: 'السكن', services: 'الخدمات', newCategory: '+ تصنيف جديد',
            similar: 'تصنيف موجود', loading: 'جاري تحميل المنشورات…', empty: 'مفيش منشورات مطابقة. اسأل سؤال عشان تبدأ النقاش.',
            unavailable: 'المنشورات ما اتحمّلتش. جرّب تاني.', retry: 'حاول تاني', published: 'تم النشر',
            comment: 'تعليق اختياري', anonymous: 'متعلّم مجهول', reply: 'رد' },
        fr: { compose: "Poser une question ou publier", search: "Rechercher des questions et des réponses", category: "Catégorie",
            title: "Titre", details: "Détails (facultatif)", categoryName: "Nom de la nouvelle catégorie",
            publicNote: "Les publications sont publiques et anonymes. N’indiquez ni noms, ni adresses, ni numéros de dossier.", more: "Afficher plus", all: "Toutes les catégories",
            general: "Général", lang: "Langue", culture: "Culture",
            transport: "Transports", housing: "Logement", services: "Services",
            newCategory: "+ Nouvelle catégorie", similar: "Catégorie existante", loading: "Chargement des publications…",
            empty: "Aucune publication trouvée. Posez une question pour lancer la discussion.", unavailable: "Impossible de charger les publications. Réessayez.", retry: "Réessayer",
            published: "Publié", comment: "Commentaire facultatif", anonymous: "Apprenant anonyme",
            reply: "Répondre" },
        am: { compose: "ይጠይቁ ወይም ይለጥፉ", search: "ጥያቄዎችንና መልሶችን ይፈልጉ", category: "ምድብ",
            title: "ርዕስ", details: "ዝርዝር (አማራጭ)", categoryName: "የአዲሱ ምድብ ስም",
            publicNote: "ልጥፎች ስም ሳይገለጽ ለሕዝብ ይታያሉ። ስም፣ አድራሻ ወይም የፋይል ቁጥር አይጻፉ።", more: "ተጨማሪ አሳይ", all: "ሁሉም ምድቦች",
            general: "አጠቃላይ", lang: "ቋንቋ", culture: "ባህል",
            transport: "መጓጓዣ", housing: "መኖሪያ", services: "አገልግሎቶች",
            newCategory: "+ አዲስ ምድብ", similar: "ያለ ምድብ", loading: "ልጥፎች በመጫን ላይ…",
            empty: "ልጥፍ አልተገኘም። ጥያቄ ይጠይቁ።", unavailable: "ልጥፎችን መጫን አልተቻለም። ደግመው ይሞክሩ።", retry: "ደግመው ይሞክሩ",
            published: "ታትሟል", comment: "አስተያየት (አማራጭ)", anonymous: "ስሙ ያልተገለጸ ተማሪ",
            reply: "መልስ ይስጡ" },
        so: { compose: "Weydii ama daabac", search: "Raadi su’aalo iyo jawaabo", category: "Qaybta",
            title: "Cinwaan", details: "Faahfaahin (ikhtiyaari)", categoryName: "Magaca qaybta cusub",
            publicNote: "Qoraalladu waa dadweyne oo magac la’aan ah. Ha ku darin magacyo, cinwaanno ama lambarrada kiisaska.", more: "Muuji wax badan", all: "Dhammaan qaybaha",
            general: "Guud", lang: "Luqad", culture: "Dhaqan",
            transport: "Gaadiid", housing: "Guriyeynta", services: "Adeegyo",
            newCategory: "+ Qayb cusub", similar: "Qayb jirta", loading: "Qoraallada waa la soo rarayaa…",
            empty: "Qoraallo lama helin. Su’aal weydii si aad dood u bilowdo.", unavailable: "Qoraallada lama soo rari karin. Mar kale isku day.", retry: "Isku day mar kale",
            published: "Waa la daabacay", comment: "Faallo ikhtiyaari ah", anonymous: "Arday aan magaciisa la sheegin",
            reply: "Ka jawaab" },
        ti: { compose: "ሕቶ ሕተት ወይ ጽሑፍ ኣውጽእ", search: "ሕቶታትን መልስታትን ድለ", category: "ምድብ",
            title: "ኣርእስቲ", details: "ዝርዝር (ኣማራጺ)", categoryName: "ስም ሓድሽ ምድብ",
            publicNote: "ጽሑፋት ስም ከይተገልጸ ንኹሉ ይረኣዩ። ስም፣ ኣድራሻ ወይ ቁጽሪ መዝገብ ኣይትጽሓፍ።", more: "ተወሳኺ ኣርኢ", all: "ኩሎም ምድባት",
            general: "ሓፈሻዊ", lang: "ቋንቋ", culture: "ባህሊ",
            transport: "መጓዓዝያ", housing: "መንበሪ", services: "ኣገልግሎታት",
            newCategory: "+ ሓድሽ ምድብ", similar: "ዘሎ ምድብ", loading: "ጽሑፋት ይጽዓኑ ኣለዉ…",
            empty: "ጽሑፍ ኣይተረኽበን። ሕቶ ሕተት።", unavailable: "ጽሑፋት ክጽዓኑ ኣይከኣሉን። እንደገና ፈትን።", retry: "እንደገና ፈትን",
            published: "ተዘርጊሑ", comment: "ርእይቶ (ኣማራጺ)", anonymous: "ስሙ ዘይተገልጸ ተማሃራይ",
            reply: "መልስ" },
        sw: { compose: "Uliza au chapisha", search: "Tafuta maswali na majibu", category: "Kategoria",
            title: "Kichwa", details: "Maelezo (si lazima)", categoryName: "Jina la kategoria mpya",
            publicNote: "Machapisho yanaonekana hadharani bila jina. Usiweke majina, anwani au nambari za kesi.", more: "Onyesha zaidi", all: "Kategoria zote",
            general: "Jumla", lang: "Lugha", culture: "Utamaduni",
            transport: "Usafiri", housing: "Makazi", services: "Huduma",
            newCategory: "+ Kategoria mpya", similar: "Kategoria iliyopo", loading: "Inapakia machapisho…",
            empty: "Hakuna machapisho yaliyopatikana. Uliza swali ili kuanzisha mazungumzo.", unavailable: "Machapisho hayakuweza kupakiwa. Jaribu tena.", retry: "Jaribu tena",
            published: "Imechapishwa", comment: "Maoni (si lazima)", anonymous: "Mwanafunzi asiyejitambulisha",
            reply: "Jibu" },
        ha: { compose: "Yi tambaya ko wallafa", search: "Nemo tambayoyi da amsoshi", category: "Rukuni",
            title: "Take", details: "Cikakkun bayanai (na zaɓi)", categoryName: "Sunan sabon rukuni",
            publicNote: "Kowa na iya ganin rubutun ba tare da sanin sunanka ba. Kada ka saka sunaye, adireshi ko lambobin shari’a.", more: "Nuna ƙari", all: "Duk rukuni",
            general: "Gaba ɗaya", lang: "Harshe", culture: "Al’ada",
            transport: "Sufuri", housing: "Gidaje", services: "Ayyuka",
            newCategory: "+ Sabon rukuni", similar: "Rukunin da yake akwai", loading: "Ana loda rubuce-rubuce…",
            empty: "Ba a sami rubutu ba. Yi tambaya don fara tattaunawa.", unavailable: "An kasa loda rubuce-rubuce. Sake gwadawa.", retry: "Sake gwadawa",
            published: "An wallafa", comment: "Sharhi (na zaɓi)", anonymous: "Mai koyo da ba a bayyana sunansa ba",
            reply: "Amsa" },
        om: { compose: "Gaafadhu yookaan maxxansi", search: "Gaaffii fi deebii barbaadi", category: "Ramaddii",
            title: "Mata duree", details: "Ibsa (dirqama miti)", categoryName: "Maqaa ramaddii haaraa",
            publicNote: "Maxxansawwan maqaa malee uummataaf mul’atu. Maqaa, teessoo yookaan lakkoofsa galmee hin barreessin.", more: "Dabalata agarsiisi", all: "Ramaddiiwwan hunda",
            general: "Waliigala", lang: "Afaan", culture: "Aadaa",
            transport: "Geejjiba", housing: "Mana jireenyaa", services: "Tajaajiloota",
            newCategory: "+ Ramaddii haaraa", similar: "Ramaddii jiru", loading: "Maxxansawwan fe’amaa jiru…",
            empty: "Maxxansi hin argamne. Marii jalqabuuf gaaffii gaafadhu.", unavailable: "Maxxansawwan fe’amuu hin dandeenye. Irra deebi’ii yaali.", retry: "Irra deebi’ii yaali",
            published: "Maxxanfameera", comment: "Yaada (dirqama miti)", anonymous: "Barataa maqaan isaa hin ibsamne",
            reply: "Deebisi" },
    };
    const communityThreadWords = {
        en: { back: 'Back to discussions', photo: 'Photo (optional)', photoNote: 'Photos are public. Leave out faces and personal documents.', invalidPhoto: 'Choose a JPEG, PNG or WebP photo up to 10 MB.', photoAlt: 'Photo attached to this post', missingPost: 'This post is unavailable.' },
        ar: { back: 'رجوع للنقاشات', photo: 'صورة (اختياري)', photoNote: 'الصور عامة. ما ترفعش صور فيها وجوه أو مستندات شخصية.', invalidPhoto: 'اختار صورة JPEG أو PNG أو WebP لحد ١٠ ميجابايت.', photoAlt: 'الصورة المرفقة بالمنشور', missingPost: 'المنشور ده مش متاح.' },
        fr: { back: 'Retour aux discussions', photo: 'Photo (facultative)', photoNote: 'Les photos sont publiques. Évitez les visages et les documents personnels.', invalidPhoto: 'Choisissez une photo JPEG, PNG ou WebP de 10 Mo maximum.', photoAlt: 'Photo jointe à la publication', missingPost: 'Cette publication est indisponible.' },
        so: { back: 'Ku noqo doodaha', photo: 'Sawir (ikhtiyaari)', photoNote: 'Sawirradu waa dadweyne. Ha ku darin wejiyo ama dukumeenti shaqsiyeed.', invalidPhoto: 'Dooro sawir JPEG, PNG ama WebP oo ilaa 10 MB ah.', photoAlt: 'Sawirka ku lifaaqan qoraalkan', missingPost: 'Qoraalkan lama heli karo.' },
        am: { back: 'ወደ ውይይቶች ተመለስ', photo: 'ፎቶ (አማራጭ)', photoNote: 'ፎቶዎች ለሁሉም ይታያሉ። ፊቶችንና የግል ሰነዶችን አታካትት።', invalidPhoto: 'እስከ 10 MB የሆነ JPEG፣ PNG ወይም WebP ምረጥ።', photoAlt: 'ከልጥፉ ጋር የተያያዘ ፎቶ', missingPost: 'ይህ ልጥፍ አይገኝም።' },
        ti: { back: 'ናብ ዘተታት ተመለስ', photo: 'ስእሊ (ኣማራጺ)', photoNote: 'ስእልታት ንኹሉ ይረኣዩ። ገጻትን ውልቃዊ ሰነዳትን ኣይተእቱ።', invalidPhoto: 'ክሳብ 10 MB ዝኾነ JPEG፣ PNG ወይ WebP ምረጽ።', photoAlt: 'ምስዚ ልጥፊ ዝተተሓሓዘ ስእሊ', missingPost: 'እዚ ልጥፊ ኣይርከብን።' },
        sw: { back: 'Rudi kwenye mijadala', photo: 'Picha (hiari)', photoNote: 'Picha zinaonekana kwa umma. Epuka nyuso na hati za kibinafsi.', invalidPhoto: 'Chagua picha ya JPEG, PNG au WebP isiyozidi MB 10.', photoAlt: 'Picha iliyoambatishwa kwenye chapisho hili', missingPost: 'Chapisho hili halipatikani.' },
        ha: { back: 'Koma tattaunawa', photo: 'Hoto (na zaɓi)', photoNote: 'Kowa zai ga hotunan. Ka guji saka fuskoki ko takardun sirri.', invalidPhoto: 'Zaɓi hoton JPEG, PNG ko WebP da bai wuce MB 10 ba.', photoAlt: 'Hoton da ke haɗe da wannan wallafar', missingPost: 'Ba a samun wannan wallafar.' },
        om: { back: 'Gara mariitti deebi’i', photo: 'Suuraa (dirqama miti)', photoNote: 'Suuraan namoota hundaaf mul’ata. Fuula namootaa fi sanada dhuunfaa hin dabaliin.', invalidPhoto: 'Suuraa JPEG, PNG ykn WebP hanga MB 10 filadhu.', photoAlt: 'Suuraa maxxansa kana waliin maxxanfame', missingPost: 'Maxxansi kun hin argamu.' },
    };
    const communityText = key => {
        const lang = getSelectedLanguage();
        return communityWords[lang]?.[key] ?? communityThreadWords[lang]?.[key] ?? communityThreadWords.en[key] ?? communityWords.en[key];
    };
    const categoryLabel = value => coreCategories.includes(value) ? communityText(value) : value;
    let communityPostsCache = [];
    let communityCategories = coreCategories;
    let communityPage = 1;
    let communityRequest = 0;
    let communityLoading = false;
    let searchTimer;

    function refreshCommunityLabels() {
        document.querySelectorAll('[data-community-text]').forEach(element => {
            element.textContent = communityText(element.dataset.communityText);
        });
        const comment = document.getElementById('review-help-text');
        if (comment) {
            comment.placeholder = communityText('comment');
            comment.setAttribute('aria-label', communityText('comment'));
        }
        renderCategoryOptions();
    }

    function renderCategoryOptions() {
        if (!categoryFilter || !postCategory) return;
        const filterValue = categoryFilter.value || 'all';
        const composerValue = postCategory.value || 'general';
        const options = communityCategories.map(value => new Option(categoryLabel(value), value));
        categoryFilter.replaceChildren(new Option(communityText('all'), 'all'), ...options);
        postCategory.replaceChildren(...options.map(option => option.cloneNode(true)), new Option(communityText('newCategory'), '+'));
        categoryFilter.value = communityCategories.includes(filterValue) ? filterValue : 'all';
        postCategory.value = communityCategories.includes(composerValue) || composerValue === '+' ? composerValue : 'general';
    }

    function setComposerOpen(open) {
        communityComposer.hidden = !open;
        composeToggle.setAttribute('aria-expanded', String(open));
        if (open) qaTitleInput.focus();
    }

    if (communityPostsList) {
        refreshCommunityLabels();
        if (communityPostId) loadCommunityThread();
        else loadGlobalCommunityPosts();
        composeToggle?.addEventListener('click', () => setComposerOpen(communityComposer.hidden));
        communitySearch?.addEventListener('input', () => {
            clearTimeout(searchTimer);
            communityRequest++;
            communityLoading = true;
            morePosts.hidden = true;
            searchTimer = setTimeout(loadGlobalCommunityPosts, 250);
        });
        categoryFilter?.addEventListener('change', () => {
            clearTimeout(searchTimer);
            loadGlobalCommunityPosts();
        });
        postCategory?.addEventListener('change', () => {
            customCategory.hidden = postCategory.value !== '+';
            newCategory.required = !customCategory.hidden;
            if (!customCategory.hidden) newCategory.focus();
        });
        newCategory?.addEventListener('input', () => {
            const existing = matchingCategory(newCategory.value);
            categoryHint.textContent = existing ? `${communityText('similar')}: ${categoryLabel(existing)}` : '';
        });
        morePosts?.addEventListener('click', () => {
            if (!communityLoading) loadGlobalCommunityPosts(true);
        });
    }

    function matchingCategory(value) {
        const key = value.trim().replace(/\s+/g, ' ').toLowerCase();
        return communityCategories.find(category => category.toLowerCase() === key || categoryLabel(category).toLowerCase() === key);
    }

    function loadPostVotes() {
        try { return JSON.parse(localStorage.getItem('saleem_post_votes') || '{}'); } catch { return {}; }
    }

    function togglePostVote(postId, direction) {
        const votes = loadPostVotes();
        const current = Number(votes[postId] || 0);
        votes[postId] = current === direction ? 0 : direction;
        try { localStorage.setItem('saleem_post_votes', JSON.stringify(votes)); } catch {}
        return votes[postId];
    }

    async function loadCommunityThread() {
        feedStatus.textContent = communityText('loading');
        if (window.__SALEEM_DEMO_PREVIEW__?.active) {
            const previewPost = window.__SALEEM_DEMO_PREVIEW__.getPostById(communityPostId);
            if (!previewPost) {
                feedStatus.textContent = communityText('missingPost');
                return;
            }
            communityPostsCache = [previewPost];
            renderCommunityPostsUI(communityPostsCache);
            feedStatus.textContent = '';
            return;
        }
        try {
            const { post } = await API.fetch('/community/posts/' + encodeURIComponent(communityPostId));
            communityPostsCache = [mapServerPost(post)];
            renderCommunityPostsUI(communityPostsCache);
            feedStatus.textContent = '';
        } catch (error) {
            feedStatus.textContent = communityText(error.status === 404 ? 'missingPost' : 'unavailable');
            if (error.status !== 404) {
                const retry = document.createElement('button');
                retry.type = 'button';
                retry.className = 'btn btn-outline';
                retry.textContent = communityText('retry');
                retry.addEventListener('click', loadCommunityThread, { once: true });
                feedStatus.append(' ', retry);
            }
        }
    }

    async function loadGlobalCommunityPosts(append = false) {
        if (communityPostId) return;
        if (!communityPostsList) return;

        const request = ++communityRequest;
        const page = append ? communityPage + 1 : 1;

        if (window.__SALEEM_DEMO_PREVIEW__?.active) {
            const data = window.__SALEEM_DEMO_PREVIEW__.queryPosts({
                category: categoryFilter.value,
                q: communitySearch.value.trim(),
                page,
                limit: 15,
            });
            const categories = new Map(coreCategories.map(value => [value, value]));
            for (const value of data.categories || []) {
                const key = value.toLowerCase();
                if (!categories.has(key)) categories.set(key, value);
            }
            communityCategories = [...categories.values()];
            renderCategoryOptions();
            communityPage = page;
            const seen = new Set(communityPostsCache.map(post => post.id));
            communityPostsCache = append ? [...communityPostsCache, ...data.posts.filter(post => !seen.has(post.id))] : data.posts;
            renderCommunityPostsUI(communityPostsCache);
            window.__SALEEM_DEMO_PREVIEW__.renderLiveEventsStrip('community-live-events-strip', '#community-posts-list');
            morePosts.hidden = !data.hasMore;
            feedStatus.textContent = '';
            return;
        }

        const query = new URLSearchParams({
            category: categoryFilter.value, q: communitySearch.value.trim(), page: String(page),
        });
        communityLoading = true;
        morePosts.disabled = true;
        feedStatus.textContent = communityText('loading');

        try {
            const data = await API.fetch(`/community/posts?${query}`);
            if (request !== communityRequest) return;
            if (!Array.isArray(data.posts)) throw new Error('Invalid community response');
            const categories = new Map(coreCategories.map(value => [value, value]));
            for (const value of data.categories || []) {
                const key = value.toLowerCase();
                if (!categories.has(key)) categories.set(key, value);
            }
            communityCategories = [...categories.values()];
            renderCategoryOptions();
            communityPage = page;
            const incoming = data.posts.map(mapServerPost);
            const seen = new Set(communityPostsCache.map(post => post.id));
            communityPostsCache = append
                ? [...communityPostsCache, ...incoming.filter(post => !seen.has(post.id))]
                : incoming;
            renderCommunityPostsUI(communityPostsCache);
            morePosts.hidden = !data.hasMore;
            feedStatus.textContent = '';
        } catch {
            if (request !== communityRequest) return;
            feedStatus.textContent = communityText('unavailable') + ' ';
            const retry = document.createElement('button');
            retry.className = 'btn btn-outline';
            retry.textContent = communityText('retry');
            retry.addEventListener('click', () => loadGlobalCommunityPosts(append), { once: true });
            feedStatus.append(retry);
        } finally {
            if (request === communityRequest) {
                communityLoading = false;
                morePosts.disabled = false;
            }
        }
    }

    function mapServerPost(post) {
        return {
            id: post.id,
            author: post.author_name || 'Community member',
            nationality: post.author_nationality || 'Community',
            title: post.title,
            hasPhoto: Boolean(post.image_url),
            replyCount: post.reply_count,
            desc: post.body || post.title,
            category: post.category || 'general',
            timestamp: post.created_at ? new Date(post.created_at).toLocaleString() : getLanguageRuntimeText('serviceRecentlyVerified'),
            replies: (post.replies || []).map(mapCommunityReply)
        };
    }

    function mapCommunityReply(reply) {
        return {
            id: reply.id,
            text: reply.body,
            timestamp: reply.created_at ? new Date(reply.created_at).toLocaleString() : '',
        };
    }

    const INLINE_TARGET_LABELS = Object.freeze({
        ar_eg: 'Egyptian Arabic',
        ar: 'Egyptian Arabic',
        en: 'English',
        fr: 'French',
        am: 'Amharic',
        so: 'Somali',
        ti: 'Tigrinya',
        sw: 'Kiswahili',
        ha: 'Hausa',
        om: 'Afaan Oromoo',
    });

    const inlineTranslationCache = new Map();

    function renderInlineTranslationHtml(data, targetLang) {
        const langName = INLINE_TARGET_LABELS[data.target_lang || targetLang] || (data.target_lang || targetLang);
        const headerPrefix = getAppActionText('translatedTo') || 'Translated to';
        const badgeLabel = data.source === 'library'
            ? `${headerPrefix} ${langName} · Library`
            : `${headerPrefix} ${langName}`;
        const transDir = detectTextDirection(data.translation, (data.target_lang || targetLang || '').startsWith('ar') ? 'rtl' : 'ltr');
        return `
            <div class="inline-translation-box" style="padding: 10px 12px; background: rgba(15, 118, 110, 0.1); border: 1px solid rgba(15, 118, 110, 0.35); border-radius: 10px; margin-top: 8px;">
                <div style="font-size: 11px; color: var(--color-primary, #0f766e); font-weight: 700; margin-bottom: 4px;"><i class="fa-solid fa-language" aria-hidden="true"></i> ${escapeHtml(badgeLabel)}</div>
                <p dir="${transDir}" style="font-size: 13px; margin: 0; line-height: 1.5; text-align: ${transDir === 'rtl' ? 'right' : 'left'};">${formatBidiMultiline(data.translation, transDir)}</p>
            </div>
        `;
    }

    async function translateInlineContent({ cacheKey, text, container, triggerBtn, retryCall }) {
        if (!container || !text || !text.trim()) return;

        const currentLang = getSelectedLanguage();
        const targetLang = currentLang === 'ar' ? 'ar_eg' : currentLang;
        const fullKey = `${cacheKey}:${targetLang}`;
        if (container.dataset.translatedKey === fullKey && container.innerHTML.trim()) {
            container.innerHTML = '';
            delete container.dataset.translatedKey;
            inlineTranslationCache.delete(fullKey);
            if (triggerBtn) triggerBtn.innerHTML = `<i class="fa-solid fa-language" aria-hidden="true"></i> ${escapeHtml(getAppActionText('translate'))}`;
            return;
        }

        container.innerHTML = `<span style="font-size: 12px; color: var(--text-muted);"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ${escapeHtml(getAppActionText('translating'))}</span>`;
        if (triggerBtn) triggerBtn.disabled = true;

        try {
            const data = await API.fetch('/ai/translate', {
                method: 'POST',
                body: JSON.stringify({
                    text: text.trim(),
                    primary_language: currentLang,
                    source_lang: 'auto',
                    target_lang: targetLang,
                    auto_pivot: true,
                }),
            });

            if (!data || !data.translation) {
                throw new Error('Empty translation');
            }

            const html = renderInlineTranslationHtml(data, targetLang);
            inlineTranslationCache.set(fullKey, html);
            container.dataset.translatedKey = fullKey;
            container.innerHTML = html;
            if (triggerBtn) triggerBtn.innerHTML = `<i class="fa-solid fa-language" aria-hidden="true"></i> ${escapeHtml(getAppActionText('hideTranslation') || getAppActionText('translate'))}`;
        } catch (e) {
            delete container.dataset.translatedKey;
            container.innerHTML = `<span style="font-size: 12px; color: var(--coral, #ef4444);">${escapeHtml(getLanguageRuntimeText('translationUnavailable'))}</span> <button type="button" class="btn btn-outline inline-retry-btn" style="font-size:11px;padding:2px 8px;margin-left:6px;">${escapeHtml(learningControlText('retry'))}</button>`;
            container.querySelector('.inline-retry-btn')?.addEventListener('click', retryCall);
        } finally {
            if (triggerBtn) triggerBtn.disabled = false;
        }
    }

    function renderCommunityPostsUI(posts) {
        if (!communityPostsList) return;
        const draft = communityPostsList.querySelector('.community-reply-form input')?.value;
        communityPostsList.replaceChildren();

        if (!posts.length) {
            const empty = document.createElement('div');
            empty.className = 'card empty-state';
            const message = document.createElement('p');
            message.textContent = communityText('empty');
            const ask = document.createElement('button');
            ask.className = 'btn btn-primary';
            ask.textContent = communityText('compose');
            ask.addEventListener('click', () => setComposerOpen(true));
            empty.append(message, ask);
            communityPostsList.append(empty);
            return;
        }

        const currentLang = getSelectedLanguage();
        const targetLang = currentLang === 'ar' ? 'ar_eg' : currentLang;
        const translateLabel = escapeHtml(getAppActionText('translate'));
        const hideLabel = escapeHtml(getAppActionText('hideTranslation') || getAppActionText('translate'));
        const shareLabel = currentLang === 'ar' ? 'مشاركة' : (currentLang === 'fr' ? 'Partager' : 'Share');
        const copiedLabel = currentLang === 'ar' ? 'تم النسخ' : (currentLang === 'fr' ? 'Copié' : 'Copied');

        for (const post of posts) {
            const card = document.createElement('article');
            card.className = 'community-post reddit-post-card';
            const id = escapeHtml(post.id);
            const uiFallbackDir = currentLang === 'ar' ? 'rtl' : 'ltr';
            const titleDir = detectTextDirection(post.title, uiFallbackDir);
            const descDir = post.desc ? detectTextDirection(post.desc, titleDir) : titleDir;
            const body = post.desc && post.desc !== post.title ? `<p class="reddit-post-body" dir="${descDir}">${formatBidiMultiline(post.desc, descDir)}</p>` : '';
            const postCacheKey = `post:${post.id}:${targetLang}`;
            const cachedPostHtml = inlineTranslationCache.get(postCacheKey) || '';
            const isDemoPreview = Boolean(window.__SALEEM_DEMO_PREVIEW__?.active);
            const url = (isDemoPreview ? '?demo=1&communityPost=' : '?communityPost=') + encodeURIComponent(post.id) + '#tab-community-hub';
            const title = isolateInlineBidi(post.title, titleDir);
            const photo = post.hasPhoto
                ? `<img class="community-post-photo" loading="lazy" alt="${escapeHtml(communityText('photoAlt'))}" src="/api/community/posts/${encodeURIComponent(post.id)}/image">`
                : '';
            const replyTotal = post.replyCount ?? (post.replies?.length || 0);
            const comments = `<i class="fa-regular fa-comment" aria-hidden="true"></i> <span>${replyTotal} ${escapeHtml(getAppActionText('replies'))}</span>`;
            const displayAuthor = isDemoPreview && post.author
                ? `${post.author}${post.nationality ? ` (${post.nationality})` : ''}`
                : communityText('anonymous');

            const renderRepliesListHtml = () => (post.replies || []).map((reply, idx) => {
                const rKey = `reply:${post.id}:${idx}:${targetLang}`;
                const cachedReplyHtml = inlineTranslationCache.get(rKey) || '';
                const replyAuthor = isDemoPreview && reply.author ? reply.author : communityText('anonymous');
                const replyDir = detectTextDirection(reply.text, uiFallbackDir);
                return `<div class="community-reply reddit-comment-item">
                    <div class="reddit-comment-meta">
                        <strong>u/${escapeHtml(replyAuthor)}</strong>
                        <span class="community-reply-time">· ${escapeHtml(reply.timestamp)}</span>
                        <button type="button" class="reddit-mini-action community-reply-translate" data-reply-index="${idx}"><i class="fa-solid fa-language" aria-hidden="true"></i> ${cachedReplyHtml ? hideLabel : translateLabel}</button>
                    </div>
                    <p dir="${replyDir}">${formatBidiMultiline(reply.text, replyDir)}</p>
                    <div class="community-translation" id="reply-translation-${id}-${idx}" role="status"${cachedReplyHtml ? ` data-translated-key="${escapeHtml(rKey)}"` : ''}>${cachedReplyHtml}</div>
                </div>`;
            }).join('');

            const replyFormHtml = `<form class="community-reply-form reddit-reply-form">
                <input class="form-control" required maxlength="2000" id="reply-input-${id}" placeholder="${escapeHtml(communityText('reply'))}..." aria-label="${escapeHtml(communityText('reply'))}">
                <button type="submit" class="btn btn-primary">${escapeHtml(communityText('reply'))}</button>
                <span class="community-reply-status" role="status"></span>
            </form>`;

            const commentsSectionHtml = communityPostId
                ? `<section class="community-thread-comments reddit-comment-tree">
                        <h5>${comments}</h5>
                        ${renderRepliesListHtml()}
                        ${replyFormHtml}
                   </section>`
                : `<div class="reddit-inline-comments" ${(post.replies && post.replies.length > 0) ? '' : 'hidden'}>
                        <div class="reddit-comment-tree">
                            ${renderRepliesListHtml()}
                        </div>
                        ${replyFormHtml}
                   </div>`;

            card.innerHTML = `
                <div class="reddit-post-main">
                    <div class="community-post-meta reddit-post-meta">
                        <button type="button" class="community-topic reddit-flair">S/${escapeHtml(categoryLabel(post.category))}</button>
                        <span class="reddit-author-line">u/${escapeHtml(displayAuthor)} · ${escapeHtml(post.timestamp)}</span>
                    </div>
                    ${communityPostId ? `<h2 class="reddit-post-title" dir="${titleDir}">${title}</h2>` : `<h4 class="reddit-post-title" dir="${titleDir}"><a href="${url}">${title}</a></h4>`}
                    ${body}
                    ${photo && !communityPostId ? `<a class="community-photo-link" href="${url}">${photo}</a>` : photo}
                    <div class="reddit-action-bar">
                        <button type="button" class="reddit-action-pill btn-toggle-comments">${comments}</button>
                        <button type="button" class="reddit-action-pill community-translate"><i class="fa-solid fa-language" aria-hidden="true"></i> ${cachedPostHtml ? hideLabel : translateLabel}</button>
                        <button type="button" class="reddit-action-pill btn-share-post"><i class="fa-solid fa-share-nodes" aria-hidden="true"></i> <span>${escapeHtml(shareLabel)}</span></button>
                    </div>
                    <div class="community-translation" id="post-translation-${id}" role="status"${cachedPostHtml ? ` data-translated-key="${escapeHtml(postCacheKey)}"` : ''}>${cachedPostHtml}</div>
                    ${commentsSectionHtml}
                </div>`;

            const draftInput = card.querySelector('.community-reply-form input');
            if (draftInput && draft) draftInput.value = draft;

            const toggleCommentsBtn = card.querySelector('.btn-toggle-comments');
            const inlineCommentsBox = card.querySelector('.reddit-inline-comments');
            toggleCommentsBtn?.addEventListener('click', () => {
                if (inlineCommentsBox) {
                    inlineCommentsBox.hidden = !inlineCommentsBox.hidden;
                    if (!inlineCommentsBox.hidden) {
                        inlineCommentsBox.querySelector('input')?.focus();
                    }
                } else {
                    card.querySelector('.community-reply-form input')?.focus();
                }
            });

            const shareBtn = card.querySelector('.btn-share-post');
            shareBtn?.addEventListener('click', () => {
                const absUrl = new URL(url, window.location.href).href;
                navigator.clipboard?.writeText(absUrl).then(() => {
                    const span = shareBtn.querySelector('span');
                    if (span) {
                        span.textContent = copiedLabel;
                        setTimeout(() => { span.textContent = shareLabel; }, 1400);
                    }
                }).catch(() => {});
            });

            if (!communityPostId) {
                card.classList.add('community-post-preview');
                card.addEventListener('click', event => {
                    if (!event.target.closest('a, button, input, form, .reddit-action-bar, .reddit-inline-comments, .community-translation') && !window.getSelection()?.toString()) {
                        location.assign(url);
                    }
                });
            }
            const postBtn = card.querySelector('.community-translate');
            postBtn.addEventListener('click', () => window.translatePost(post.id, postBtn));
            card.querySelectorAll('.community-reply-translate').forEach(btn => {
                const idx = Number(btn.getAttribute('data-reply-index'));
                btn.addEventListener('click', () => window.translateReply(post.id, idx, btn));
            });
            const topic = card.querySelector('.community-topic');
            if (communityPostId) {
                const label = document.createElement('span');
                label.className = topic.className;
                label.textContent = topic.textContent;
                topic.replaceWith(label);
            } else topic.addEventListener('click', () => {
                const category = communityCategories.find(value => value.toLowerCase() === post.category.toLowerCase());
                if (!category) return;
                categoryFilter.value = category;
                categoryFilter.dispatchEvent(new Event('change'));
                document.getElementById('community-feed-heading')?.focus();
            });
            const replyForm = card.querySelector('form');
            replyForm?.addEventListener('submit', event => {
                event.preventDefault();
                window.submitReply(post.id, replyForm.querySelector('button'));
            });
            communityPostsList.append(card);
        }
    }

    window.translatePost = async function(postId, triggerBtn = null) {
        const targetContainer = document.getElementById(`post-translation-${postId}`);
        if (!targetContainer) return;

        const savedPosts = communityPostsCache.length ? communityPostsCache : JSON.parse(localStorage.getItem('saleem_community_posts') || '[]');
        const post = savedPosts.find(p => p.id === postId);
        if (!post) return;

        const sourcePayload = post.desc && post.desc !== post.title
            ? `${post.title}\n${post.desc}`
            : String(post.title || '');

        await translateInlineContent({
            cacheKey: `post:${postId}`,
            text: sourcePayload,
            container: targetContainer,
            triggerBtn,
            retryCall: () => window.translatePost(postId, triggerBtn),
        });
    };

    window.translateReply = async function(postId, replyIndex, triggerBtn = null) {
        const targetContainer = document.getElementById(`reply-translation-${postId}-${replyIndex}`);
        if (!targetContainer) return;

        const savedPosts = communityPostsCache.length ? communityPostsCache : JSON.parse(localStorage.getItem('saleem_community_posts') || '[]');
        const post = savedPosts.find(p => p.id === postId);
        const reply = post?.replies?.[replyIndex];
        if (!reply?.text) return;

        await translateInlineContent({
            cacheKey: `reply:${postId}:${replyIndex}`,
            text: reply.text,
            container: targetContainer,
            triggerBtn,
            retryCall: () => window.translateReply(postId, replyIndex, triggerBtn),
        });
    };

    window.submitReply = async function(postId, button) {
        const input = document.getElementById(`reply-input-${postId}`);
        const body = input?.value.trim();
        if (!body) {
            input?.focus();
            return;
        }

        const status = button.form.querySelector('.community-reply-status');
        status.textContent = '';
        button.disabled = true;
        try {
            if (window.__SALEEM_DEMO_PREVIEW__?.active) {
                const reply = window.__SALEEM_DEMO_PREVIEW__.addReply(postId, body);
                if (reply) {
                    input.value = '';
                    renderCommunityPostsUI(communityPostsCache);
                    document.getElementById(input.id)?.focus();
                }
                return;
            }
            const { reply } = await API.fetch(`/community/posts/${encodeURIComponent(postId)}/reply`, {
                method: 'POST',
                body: JSON.stringify({ body })
            });
            input.value = '';
            const post = communityPostsCache.find(entry => entry.id === postId);
            if (post) {
                post.replies.push(mapCommunityReply(reply));
                renderCommunityPostsUI(communityPostsCache);
                document.getElementById(input.id)?.focus();
            }
        } catch (error) {
            status.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    };

    async function prepareCommunityPhoto(file) {
        if (!file) return undefined;
        const invalid = () => new Error(communityText('invalidPhoto'));
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) throw invalid();
        const bitmap = await createImageBitmap(file).catch(() => { throw invalid(); });
        try {
            const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(bitmap.width * scale));
            canvas.height = Math.max(1, Math.round(bitmap.height * scale));
            const context = canvas.getContext('2d');
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const image = canvas.toDataURL('image/jpeg', 0.76).split(',')[1];
            if (!image || image.length > 1_398_100) throw invalid();
            return image;
        } finally {
            bitmap.close();
        }
    }

    communityComposer?.addEventListener('submit', async event => {
        event.preventDefault();
        if (btnPostQa.disabled) return;
        const title = qaTitleInput.value.trim();
        const body = qaDescInput.value.trim();
        const selected = postCategory.value === '+' ? newCategory.value.trim() : postCategory.value;
        const category = matchingCategory(selected) || selected;
        if (!title || !category) return;

        postStatus.textContent = '';
        btnPostQa.disabled = true;
        try {
            if (window.__SALEEM_DEMO_PREVIEW__?.active) {
                window.__SALEEM_DEMO_PREVIEW__.addPost({ title, desc: body, category });
                qaTitleInput.value = '';
                qaDescInput.value = '';
                setComposerOpen(false);
                loadGlobalCommunityPosts(false);
                return;
            }
            const image = await prepareCommunityPhoto(communityPhoto.files[0]);
            const { post } = await API.fetch('/community/posts', {
                method: 'POST',
                body: JSON.stringify({ title, body, category, image }),
            });
            location.assign('?communityPost=' + encodeURIComponent(post.id) + '#tab-community-hub');
        } catch (error) {
            postStatus.textContent = error.message;
        } finally {
            btnPostQa.disabled = false;
        }
    });

    // -------------------------------------------------------------
    // REAL-TIME GLOBAL SHARED REVIEWS & RATINGS SYSTEM
    // -------------------------------------------------------------
    const btnSubmitReview = document.getElementById('btn-submit-review');
    const reviewHelpInput = document.getElementById('review-help-text');
    const reviewsFeedContainer = document.getElementById('reviews-feed-container');
    const avgRatingScore = document.getElementById('avg-rating-score');
    const totalReviewsCount = document.getElementById('total-reviews-count');
    const starBtns = document.querySelectorAll('#star-rating-selector .star-btn');

    let currentSelectedRating = 0;
    let sendingReview = false;
    let communityReviewsCache = [];

    // Interactive Star Rating Selector
    starBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            if (sendingReview) return;
            currentSelectedRating = parseInt(btn.getAttribute('data-rating') || '5', 10);
            updateStarSelectorUI(currentSelectedRating);
            if (btnSubmitReview) btnSubmitReview.disabled = false;
        });
    });

    function updateStarSelectorUI(rating) {
        starBtns.forEach(btn => {
            const btnRating = parseInt(btn.getAttribute('data-rating') || '0', 10);
            btn.setAttribute('aria-pressed', String(btnRating === rating));
            if (btnRating <= rating) {
                btn.style.color = '#FBBF24';
            } else {
                btn.style.color = '#4B5563';
            }
        });
    }

    updateStarSelectorUI(0);
    localStorage.removeItem('saleem_user_reviews');

    async function loadGlobalUserReviews() {
        // Evaluations are private to the Saleem team and never rendered publicly.
        if (reviewsFeedContainer) reviewsFeedContainer.innerHTML = '';
    }

    function renderReviewsUI(reviews) {
        if (!reviewsFeedContainer) return;
        reviewsFeedContainer.innerHTML = '';

        if (!Array.isArray(reviews) || reviews.length === 0) {
            if (avgRatingScore) avgRatingScore.textContent = '0.0';
            if (totalReviewsCount) totalReviewsCount.textContent = getUiTranslation('noPublicReviews');
            reviewsFeedContainer.innerHTML = `
                <div class="empty-state">
                    <i class="fa-solid fa-star"></i>
                    <h4>${escapeHtml(getUiTranslation('feedbackFeed'))}</h4>
                    <p>${escapeHtml(getUiTranslation('privateProgress'))}</p>
                </div>
            `;
            return;
        }

        let totalStars = 0;
        const currentLang = getSelectedLanguage();
        const targetLang = currentLang === 'ar' ? 'ar_eg' : currentLang;
        const translateLabel = escapeHtml(getAppActionText('translate'));
        const hideLabel = escapeHtml(getAppActionText('hideTranslation') || getAppActionText('translate'));

        reviews.forEach(r => {
            totalStars += (r.rating || 5);
            const starsString = '⭐'.repeat(r.rating || 5);
            const rCacheKey = `review:${r.id}:${targetLang}`;
            const cachedReviewHtml = inlineTranslationCache.get(rCacheKey) || '';

            const reviewCard = document.createElement('div');
            reviewCard.className = 'card action-card';
            reviewCard.style.padding = '18px 20px';
            reviewCard.style.marginBottom = '0';
            reviewCard.style.background = 'var(--bg-dark)';
            reviewCard.style.border = '1px solid var(--glass-border)';

            reviewCard.innerHTML = `
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <div class="avatar" style="width: 32px; height: 32px; font-size: 14px;"><i class="fa-solid fa-user-astronaut"></i></div>
                        <div>
                            <span style="font-size: 14px; font-weight: 600; color: #fff; display: block;">Anonymous learner</span>
                        </div>
                    </div>
                    <div style="display: flex; align-items: center; gap: 6px;">
                        <button type="button" class="btn btn-outline review-translate-btn" style="padding: 4px 8px; font-size: 11px;">
                            <i class="fa-solid fa-language" aria-hidden="true"></i> ${cachedReviewHtml ? hideLabel : translateLabel}
                        </button>
                        <div style="text-align: right;">
                            <div style="font-size: 13px; color: #FBBF24;">${starsString}</div>
                            <span style="font-size: 10px; color: var(--text-dim);">${escapeHtml(r.timestamp || 'Recently')}</span>
                        </div>
                    </div>
                </div>

                <div style="margin-bottom: 8px;">
                    <strong style="font-size: 12px; color: var(--emerald); display: block; margin-bottom: 2px;"><i class="fa-solid fa-heart"></i> ${escapeHtml(getUiTranslation('reviewHeading'))}</strong>
                    <p dir="auto" style="font-size: 13px; color: var(--text-light); line-height: 1.5; margin: 0;">${escapeHtml(r.helpText)}</p>
                </div>

                ${r.improvementText ? `
                    <div style="padding: 8px 12px; background: var(--surface-dark); border-radius: 8px; border-left: 3px solid var(--warm-sand); margin-top: 8px;">
                        <strong style="font-size: 11px; color: var(--warm-sand); display: block; margin-bottom: 2px;"><i class="fa-solid fa-lightbulb"></i> ${escapeHtml(getUiTranslation('reviewImprovementPlaceholder').replace(/\s*\([^)]*\)/, ''))}</strong>
                        <p dir="auto" style="font-size: 12px; color: var(--text-muted); margin: 0;">${escapeHtml(r.improvementText)}</p>
                    </div>
                ` : ''}

                <div id="review-translation-${escapeHtml(r.id)}" role="status"${cachedReviewHtml ? ` data-translated-key="${escapeHtml(rCacheKey)}"` : ''}>${cachedReviewHtml}</div>
            `;

            const revBtn = reviewCard.querySelector('.review-translate-btn');
            revBtn?.addEventListener('click', () => window.translateReview(r.id, revBtn));
            reviewsFeedContainer.appendChild(reviewCard);
        });

        // Update Average Rating Metrics
        if (reviews.length > 0) {
            const avg = (totalStars / reviews.length).toFixed(1);
            if (avgRatingScore) avgRatingScore.textContent = avg;
            if (totalReviewsCount) totalReviewsCount.textContent = `${reviews.length} ${getUiTranslation('feedbackFeed')}`;
        }
    }

    window.translateReview = async function(reviewId, triggerBtn = null) {
        const targetContainer = document.getElementById(`review-translation-${reviewId}`);
        if (!targetContainer) return;

        const savedReviews = communityReviewsCache.length
            ? communityReviewsCache
            : JSON.parse(localStorage.getItem('saleem_user_reviews') || '[]');
        const review = savedReviews.find(r => r.id === reviewId);
        if (!review) return;

        const payload = `${review.helpText || ''}${review.improvementText ? `\n${review.improvementText}` : ''}`.trim();
        await translateInlineContent({
            cacheKey: `review:${reviewId}`,
            text: payload,
            container: targetContainer,
            triggerBtn,
            retryCall: () => window.translateReview(reviewId, triggerBtn),
        });
    };

    const dailyPhrasesSets = [
        // Set 0: Daily Essentials & Courtesy
        [
            { eg: "معليش", phonetic: "Ma-leshy", note: "It's okay / Don't worry / No problem", am: "ምንም አይደለም", so: "Dhib ma laha", ti: "ገበን የብሉን", sw: "Haitoshi shida", fr: "Ce n'est pas grave", ha: "Babu matsala" },
            { eg: "خلاص", phonetic: "Kha-laas", note: "Finished / Done / That's enough", am: "ተጠናቀቀ", so: "Waa dhamaaday", ti: "ተወዲኡ", sw: "Imekwisha", fr: "C'est fini", ha: "An gama" },
            { eg: "يلا", phonetic: "Yal-la", note: "Let's go / Come on / Hurry up", am: "እንሂድ", so: "Kalay / Ina keen", ti: "ንኺድ", sw: "Twenzeni", fr: "Allons-y", ha: "Mu je" },
            { eg: "ازيك؟", phonetic: "Ez-say-yak?", note: "How are you?", am: "እንዴት ነህ/ነሽ؟", so: "Sidee tahay?", ti: "ከመይ አለኻ/ኺ፧", sw: "Hujambo / Habari gani?", fr: "Comment vas-tu ?", ha: "Yaya kake?" },
            { eg: "شكراً جزيلاً", phonetic: "Shuk-ran Ga-zee-lan", note: "Thank you very much", am: "በጣም አመሰግናለሁ", so: "Mahadsanid aad u badan", ti: "የቐንየለይ ብጣዕሚ", sw: "Asante sana", fr: "Merci beaucoup", ha: "Nagode sosai" },
            { eg: "بكام ده؟", phonetic: "Bee-kam da?", note: "How much does this cost?", am: "ይህ ስንት ነው؟", so: "Pilaa tani?", ti: "እዚ ክንደይ እዩ፧", sw: "Hii ni bei gani?", fr: "Combien ça coûte ?", ha: "Nawa ne wannan?" },
            { eg: "فين المترو؟", phonetic: "Feen el-met-ro?", note: "Where is the nearest metro station?", am: "ሜትሮው ወዴት ነው؟", so: "Xagee ku taal metro-ga?", ti: "መትርኦ ኣበይ ኣሎ፧", sw: "Metro iko wapi?", fr: "Où est le métro ?", ha: "Ina metro yake?" },
            { eg: "ممكن مساعدة؟", phonetic: "Mom-kin mo-saa-a-da?", note: "Can you help me please?", am: "እባክዎን ሊረዱኝ ይችላሉ؟", so: "Ma iga caawin kartaa?", ti: "ክትሕግዘኒ ትኽእልዶ፧", sw: "Tafadhali unaweza kunisaidia?", fr: "Pouvez-vous m'aider ?", ha: "Taimaka min?" },
            { eg: "أنا مش فاهم", phonetic: "A-na mish faa-hem", note: "I don't understand", am: "አልገባኝም", so: "Ma fahmin", ti: "ኣይተረድኣንን", sw: "Sielewi", fr: "Je ne comprends pas", ha: "Ban fahimta ba" },
            { eg: "تمام / قشطة", phonetic: "Ta-maam / Qish-ta", note: "Great / Perfect / All good!", am: "በጣም ጥሩ / ሰላም ነው", so: "Waa hagaag / Cajiib", ti: "ጽቡቕ / ጽቡቕ ኣሎ", sw: "Sawa kabisa", fr: "Parfait / Très bien !", ha: "Yayi kyau" }
        ],
        // Set 1: Markets & Transport Etiquette
        [
            { eg: "يا باشا", phonetic: "Ya Ba-sha", note: "Polite honorific for men / Sir", am: "ጌታዬ", so: "Zowr / Mudane", ti: "ጎይታይ", sw: "Bwana wangu", fr: "Monsieur / Chef", ha: "Malam" },
            { eg: "على جنب يا اسطى", phonetic: "A-la gamb ya os-ta", note: "Drop me off here please (Taxi/Microbus)", am: "እዚች ጋር አውርደኝ", so: "Halkan igu deji", ti: "ኣብዚ ኣውርደኒ", sw: "Nishushe hapa driver", fr: "Déposez-moi ici s'il vous plaît", ha: "Sauke ni anan" },
            { eg: "من فضلـك", phonetic: "Min fad-lak", note: "Please / Kindly", am: "እባክህን/ሽን", so: "Tafadhali", ti: "ብኸበሮተይ", sw: "Tafadhali", fr: "S'il vous plaît", ha: "Dan Allah" },
            { eg: "غالي قوي", phonetic: "Ghaa-lee a-wee", note: "That's too expensive!", am: "በጣም ውድ ነው", so: "Waqti qaali ah", ti: "ብጣዕሚ ኽቡር እዩ", sw: "Ni ghali sana!", fr: "C'est trop cher !", ha: "Yayi tsada da yawa" },
            { eg: "آخر كلام كام؟", phonetic: "Aa-kher ka-laam kam?", note: "What is your final best price?", am: "መጨረሻ ዋጋው ስንት ነው؟", so: "Kalamka uigu dambeeya waa pila?", ti: "መወዳእታ ዋጋ ክንደይ እዩ፧", sw: "Bei ya mwisho ni kiasi gani?", fr: "C'est quoi votre dernier prix ?", ha: "Karshen magana nawa ne?" },
            { eg: "حاضر من عيوني", phonetic: "Haa-der min e-yoo-nee", note: "With pleasure / Right away!", am: "በደስታ / አሁኑኑ", so: "Waa ku kan / Farxad", ti: "ብሓጐስ", sw: "Kwa furaha kabisa", fr: "Avec plaisir !", ha: "An gama da farinciki" },
            { eg: "ربنا يخليك", phonetic: "Rab-be-na ye-khal-leek", note: "May God bless & keep you (Thank you)", am: "እግዚአብሔር ይባርክህ", so: "Eebbe ha ku barakeeyo", ti: "እግዚኣብሔር ይባርኽካ", sw: "Mungu akubariki", fr: "Que Dieu vous bénisse", ha: "Allah ya albarkace ka" },
            { eg: "الف سلامة", phonetic: "Alf sa-laa-ma", note: "Get well soon / Stay safe", am: "ምህረቱን ያውርድልህ", so: "Caafimaad ha ku siiyo", ti: "ምሕረት ይውረደልካ", sw: "Upone haraka", fr: "Bon rétablissement", ha: "Allah ya baka lafiya" },
            { eg: "صباح الفل", phonetic: "Sa-baah el-ful", note: "Beautiful morning! / Good morning!", am: "መልካም ጧት", so: "Subax wanaagsan", ti: "ደሓን ኣምሲሕካ", sw: "Habari ya asubuhi njema", fr: "Bonjour et belle journée !", ha: "Barka da asuba" },
            { eg: "مساء القشطة", phonetic: "Ma-saa el-qish-ta", note: "Lovely evening! / Good evening!", am: "መልካም ምሽት", so: "Galab wanaagsan", ti: "ደሓን አምሲኻ", sw: "Habari ya jioni", fr: "Bonne soirée !", ha: "Barka da yamma" }
        ],
        // Set 2: Social Etiquette & Daily Life
        [
            { eg: "عن اذنك", phonetic: "An iz-nak", note: "Excuse me / With your permission", am: "ይቅርታ", so: "Fadlan i sii ruqsad", ti: "ይቕሬታ", sw: "Nisamehe / Ruhusa", fr: "Excusez-moi", ha: "Gafara dai" },
            { eg: "ولا يهمك", phonetic: "Wa la ye-hem-mak", note: "Don't worry about it at all", am: "አይጨነቁ", so: "Hala walwalin", ti: "ኣይትጨነቕ", sw: "Usijali ata kidogo", fr: "Ne vous en faites pas", ha: "Ka da ka damu" },
            { eg: "ماشي الحال", phonetic: "Maa-shee el-haal", note: "Things are going well / So-so", am: "ደህና ነው", so: "Halkaa ayay maraysaa", ti: "ደሓን እዩ", sw: "Mambo yanaenda vyema", fr: "Ça va comme ci comme ça", ha: "Lafiya lau" },
            { eg: "فرصة سعيدة", phonetic: "For-sa sa-ee-da", note: "Nice meeting you!", am: "ስላወኳችሁ ደስ ብሎኛል", so: "Kula kulankeyga waa farxad", ti: "ምስኻ ምልላየይ ጽቡቕ እዩ", sw: "Nimefurahi kukufahamu", fr: "Enchanté de vous rencontrer !", ha: "Naji dadin saduwa da kai" },
            { eg: "نورت مصر", phonetic: "Naw-wart Masr", note: "You have brightened Egypt! (Welcome)", am: "እንኳን ወደ ግብፅ በሰላም መጣህ", so: "Kusoo dhawoow Masar", ti: "እንኳዕ ናብ ግብצי ብሰላም መጻእካ", sw: "Karibu sana Misri", fr: "Bienvenue en Égypte !", ha: "Barka da zuwa Misira" },
            { eg: "ربنا يعوض عليك", phonetic: "Rab-be-na ye-aw-wad a-leek", note: "May God compensate & bless your loss", am: "እግዚአብሔር ይተካላችሁ", so: "Eebbe ha ku bedelo ka sii fiican", ti: "እግዚኣብሔር ይተክኣልካ", sw: "Mungu akulipe badala yake", fr: "Que Dieu vous compense", ha: "Allah ya maido muku ko yakara" },
            { eg: "تسلم ايدك", phonetic: "Tes-lam ee-dak", note: "Bless your hands (Thank you for cooking/work)", am: "እጅህ/ሽ ይባረክ", so: "Gacantaada ha barakoobto", ti: "ኢድካ ትባረኽ", sw: "Mikono yako ibarikiwe", fr: "Merci pour ce travail / ce repas", ha: "Hannayenku su albarkatu" },
            { eg: "كل سنة وانت طيب", phonetic: "Kol sa-na wa en-ta tay-yeb", note: "Happy celebration / Annual wishes!", am: "መልካም በዓል", so: "Sannad wanaagsan", ti: "ርሑስ በዓል", sw: "Hassani ya mwaka mpya / sikukuu", fr: "Meilleurs vœux pour la fête !", ha: "Barka da wannan lokaci" },
            { eg: "بالهنا والشفا", phonetic: "Bel-ha-na wal-she-fa", note: "Bon appétit / Enjoy your meal!", am: "መልካም ምግብ", so: "Cunto wanaagsan", ti: "ጽቡቕ መግቢ", sw: "Heri ya chakula", fr: "Bon appétit !", ha: "A ci lafiya" },
            { eg: "الله يسلمك", phonetic: "Al-lah ye-sal-mak", note: "May God protect you (Response to safe wishes)", am: "እግዚአብሔር ይጠብቅህ", so: "Eebbe ha ku nabad geliyo", ti: "እግዚኣብሔር የዕቅብካ", sw: "Mungu akulinde pia", fr: "Que Dieu vous protège", ha: "Allah ya kaye ka" }
        ]
    ];

    function renderDailyPhrasesUI() {
        const containers = [
            document.getElementById('daily-phrases-container'),
            document.getElementById('daily-phrases-container-inline')
        ].filter(Boolean);

        if (containers.length === 0) return;

        // Dynamic 365-Day Daily Rotation Engine: picks today's set based on Day of Year
        const now = new Date();
        const startOfYear = new Date(now.getFullYear(), 0, 0);
        const diff = now - startOfYear;
        const oneDay = 1000 * 60 * 60 * 24;
        const dayOfYear = Math.floor(diff / oneDay);
        const todaySetIndex = dayOfYear % dailyPhrasesSets.length;
        const todayPhrasesData = dailyPhrasesSets[todaySetIndex];

        const currentLang = localStorage.getItem('saleem_user_language') || 'en';

        containers.forEach(container => {
            container.innerHTML = '';
            todayPhrasesData.forEach((item, index) => {
                const translatedNote = item[currentLang] || item.note;
                const card = document.createElement('div');
                card.style.padding = '10px 14px';
                card.style.background = 'var(--bg-dark)';
                card.style.borderRadius = '10px';
                card.style.border = '1px solid var(--glass-border)';
                card.style.display = 'flex';
                card.style.alignItems = 'center';
                card.style.justifyContent = 'space-between';

                const phoneticText = item.phonetic || 'Phonetic Guide';
                card.innerHTML = `
                    <div style="display: flex; align-items: center; gap: 10px;">
                        <span style="font-size: 11px; font-weight: 700; color: var(--warm-sand); width: 20px;">#${index + 1}</span>
                        <div>
                            <strong style="font-size: 14px; color: #fff; display: block;">${item.eg}</strong>
                            <div style="font-size: 11px; color: var(--warm-sand); margin-top: 2px;"><i class="fa-solid fa-comment-dots"></i> <strong>How to say:</strong> ${phoneticText}</div>
                            <span style="font-size: 12px; color: var(--emerald); display: block; margin-top: 2px;">${translatedNote}</span>
                        </div>
                    </div>
                    <button class="icon-btn btn-speak-daily" title="Pronunciation Info">
                        <i class="fa-solid fa-comment-nodes" style="color: var(--warm-sand);"></i>
                    </button>
                `;
                const speakBtn = card.querySelector('.btn-speak-daily');
                if (speakBtn) {
                    speakBtn.addEventListener('click', () => speakText(item.eg, 'ar-EG'));
                }
                container.appendChild(card);
            });
        });
    }

    const btnCompleteQuest = document.getElementById('btn-complete-quest');
    const btnCompleteQuestInline = document.getElementById('btn-complete-quest-inline');

    function handleQuestCompletion() {
        let streak = parseInt(localStorage.getItem('saleem_quest_streak') || '1', 10);
        streak += 1;
        localStorage.setItem('saleem_quest_streak', streak.toString());

        const streakText = document.getElementById('quest-streak-text');
        const progressBar = document.getElementById('quest-progress-bar');

        if (streakText) streakText.textContent = `🔥 ${streak} Days Streak • 10/10 Complete Today! 🎉`;
        if (progressBar) progressBar.style.width = '100%';

        alert(`🎉 Congratulations! You completed today's 10 Egyptian Words & Culture Quest! Current Streak: ${streak} Days 🔥`);
    }

    if (btnCompleteQuest) btnCompleteQuest.addEventListener('click', handleQuestCompletion);
    if (btnCompleteQuestInline) btnCompleteQuestInline.addEventListener('click', handleQuestCompletion);

    renderDailyPhrasesUI();

    if (btnSubmitReview) {
        btnSubmitReview.addEventListener('click', async () => {
            if (sendingReview || !currentSelectedRating) return;
            const helpText = reviewHelpInput ? reviewHelpInput.value.trim() : '';
            const status = document.getElementById('community-review-status');
            if (status) status.textContent = '';
            const rating = currentSelectedRating;
            sendingReview = true;
            btnSubmitReview.disabled = true;
            try {
                if (!API.getToken()) {
                    const authResult = await ensureAuthenticatedUser();
                    await syncProfileToCloudDB(
                        authResult.uid,
                        localStorage.getItem('saleem_user_name') || 'Guest',
                        localStorage.getItem('saleem_user_nationality') || 'Undisclosed',
                        getSelectedLanguage()
                    );
                }
                if (API.getToken()) {
                    await API.fetch('/community/reviews', {
                        method: 'POST',
                        body: JSON.stringify({
                            rating,
                            help_text: helpText,
                        }),
                    });
                }
                if (reviewHelpInput) reviewHelpInput.value = '';
                currentSelectedRating = 0;
                updateStarSelectorUI(0);
                if (status) status.textContent = getAppActionText('evaluationReceivedConfirm');
            } catch {
                // Even if offline, reassure the learner and reset cleanly without exposing public review text
                if (reviewHelpInput) reviewHelpInput.value = '';
                currentSelectedRating = 0;
                updateStarSelectorUI(0);
                if (status) status.textContent = getAppActionText('evaluationReceivedConfirm');
            } finally {
                sendingReview = false;
                btnSubmitReview.disabled = !currentSelectedRating;
            }
        });
    }

    // Standalone translator removed: translation is scoped inline to Community
    // posts, comments/replies, and reviews via translateInlineContent().

    // -------------------------------------------------------------
    // 6. SALEEM AI AGENT ENGINE (GEMINI AI + LIVE TOOLS + RAG)
    // -------------------------------------------------------------
    const chatInput = document.getElementById('chat-input');
    const btnSendChat = document.getElementById('btn-send-chat');
    const chatHistory = document.getElementById('chat-history');
    const btnNewChat = document.getElementById('btn-new-chat');
    const chatScenarioBadge = document.getElementById('chat-active-scenario');
    const agentHeaderSubtitle = document.getElementById('agent-header-subtitle');
    const btnToggleWebSearch = document.getElementById('btn-toggle-web-search');
    const webSearchToggleLabel = document.getElementById('web-search-toggle-label');
    const btnChatVoice = document.getElementById('btn-chat-voice');

    let activeConversationId = localStorage.getItem('saleem_chat_conversation_id') || null;
    let activeChatScenario = localStorage.getItem('saleem_chat_scenario') || null;
    let forceNewConversationNextTurn = false;
    let agentWebSearchEnabled = localStorage.getItem('saleem_agent_web_search') !== '0';

    const AGENT_UI_COPY = Object.freeze({
        en: {
            subtitle: 'Live Search • Verified Egypt Guides • Dialect Coach',
            subtitleNamed: (name) => `Ready for you, ${name} • Live Search • Egypt Guides`,
            webSearch: 'Live Search',
            thinkingStages: [
                (name) => name ? `Saleem Agent is thinking for you, ${name}...` : 'Saleem Agent is thinking...',
                () => 'Searching verified Egypt guides & live web...',
                (name) => name ? `Helping you craft the best answer, ${name}...` : 'Preparing a clear, helpful answer...',
            ],
            thinkingSub: 'Checking your progress, verified sources & live tools',
            copy: 'Copy',
            copied: 'Copied',
            listen: 'Listen',
            welcomeNamed: (name) => `Ahlan wa Sahlan, ${name}! I'm Saleem, your AI Agent for Egypt — I know your learning progress, can search live web info, check EGP rates & weather, guide you to verified services, and practice Egyptian Arabic with you. What shall we do first?`,
            steps: {
                profile: (d) => `Personalized for ${d}`,
                verified_guides: (c) => `Verified Egypt Guides (${c})`,
                verified_directory: (c) => `Verified Directory (${c})`,
                curriculum: (c) => `Saleem Lessons (${c})`,
                web_search: (c) => `Live Web Search (${c})`,
                weather: (d) => `Live Weather: ${d}`,
                currency: (d) => `Live FX: ${d}`,
                community: (c) => `Community Tips (${c})`,
            },
        },
        ar: {
            subtitle: 'بحث مباشر • دليل مصر الموثق • مدرب اللهجة المصرية',
            subtitleNamed: (name) => `جاهز لمساعدتك يا ${name} • بحث مباشر • دليل مصر`,
            webSearch: 'بحث مباشر',
            thinkingStages: [
                (name) => name ? `سليم بيفكرلك يا ${name}...` : 'سليم بيفكر...',
                () => 'بيبحث في الدليل الموثق والويب دلوقتي...',
                (name) => name ? `بيساعدك ويجهّزلك أحسن إجابة يا ${name}...` : 'بيساعدك ويجهّزلك أحسن إجابة...',
            ],
            thinkingSub: 'بيراجع مستواك والمصادر الموثقة والأدوات الحية',
            copy: 'نسخ',
            copied: 'اتنسخ',
            listen: 'اسمع',
            welcomeNamed: (name) => `أهلاً وسهلاً يا ${name}! أنا سليم، الوكيل الذكي بتاعك في مصر — عارف تقدمك في الدروس، أقدر أبحثلك على النت، أجيبلك سعر الدولار والطقس لحظياً، أساعدك في الخدمات الموثقة، ونتدرب مع بعض على اللهجة المصرية. تحب نبدأ بإيه؟`,
            steps: {
                profile: (d) => `مخصص لـ ${d}`,
                verified_guides: (c) => `أدلة موثقة (${c})`,
                verified_directory: (c) => `دليل الخدمات (${c})`,
                curriculum: (c) => `دروس سليم (${c})`,
                web_search: (c) => `بحث حي على الويب (${c})`,
                weather: (d) => `الطقس الآن: ${d}`,
                currency: (d) => `سعر الصرف: ${d}`,
                community: (c) => `نصائح المجتمع (${c})`,
            },
        },
        fr: {
            subtitle: 'Recherche en direct • Guides Égypte • Coach arabe',
            subtitleNamed: (name) => `Prêt pour toi, ${name} • Recherche • Guides Égypte`,
            webSearch: 'Recherche',
            thinkingStages: [
                (name) => name ? `L'agent Saleem réfléchit pour toi, ${name}...` : "L'agent Saleem réfléchit...",
                () => 'Recherche dans les guides vérifiés et le web...',
                (name) => name ? `Je prépare la meilleure réponse, ${name}...` : 'Préparation de votre réponse...',
            ],
            thinkingSub: 'Vérification de vos progrès et des sources officielles',
            copy: 'Copier',
            copied: 'Copié',
            listen: 'Écouter',
            welcomeNamed: (name) => `Ahlan wa Sahlan ${name} ! Je suis Saleem, ton agent IA en Égypte — je connais tes progrès, je peux chercher en direct, vérifier le taux EGP et la météo, et pratiquer l'arabe égyptien avec toi. Par quoi on commence ?`,
            steps: {
                profile: (d) => `Personnalisé pour ${d}`,
                verified_guides: (c) => `Guides vérifiés (${c})`,
                verified_directory: (c) => `Annuaire vérifié (${c})`,
                curriculum: (c) => `Leçons Saleem (${c})`,
                web_search: (c) => `Recherche Web (${c})`,
                weather: (d) => `Météo : ${d}`,
                currency: (d) => `Taux : ${d}`,
                community: (c) => `Astuces communauté (${c})`,
            },
        },
        am: {
            subtitle: 'ቀጥታ ፍለጋ • የተረጋገጡ መመሪያዎች • የግብፅ ዓረብኛ አሰልጣኝ',
            subtitleNamed: (name) => `ለ${name} ዝግጁ • ቀጥታ ፍለጋ • የግብፅ መመሪያዎች`,
            webSearch: 'ቀጥታ ፍለጋ',
            thinkingStages: [
                (name) => name ? `ሳሊም ኤጀንት ለ${name} እያሰበ ነው...` : 'ሳሊም ኤጀንት እያሰበ ነው...',
                () => 'የተረጋገጡ መመሪያዎችን እና ድረ-ገጽን እየፈለገ ነው...',
                (name) => name ? `ምርጥ መልስ እያዘጋጀልህ ነው ${name}...` : 'ግልጽ መልስ እያዘጋጀ ነው...',
            ],
            thinkingSub: 'የመማር እድገትህን እና የተረጋገጡ ምንጮችን እየፈተሸ ነው',
            copy: 'ቅዳ',
            copied: 'ተቀድቷል',
            listen: 'አዳምጥ',
            welcomeNamed: (name) => `አህላን ወሳህላን ${name}! እኔ ሳሊም ነኝ — የግብፅ AI ኤጀንትህ። የመማር እድገትህን አውቃለሁ፣ ቀጥታ ፍለጋ አደርጋለሁ፣ እና የግብፅ ዓረብኛን አብረን እንለማመዳለን!`,
            steps: {
                profile: (d) => `ለ${d} የተዘጋጀ`,
                verified_guides: (c) => `የተረጋገጡ መመሪያዎች (${c})`,
                verified_directory: (c) => `አገልግሎቶች (${c})`,
                curriculum: (c) => `ትምህርቶች (${c})`,
                web_search: (c) => `ቀጥታ ፍለጋ (${c})`,
                weather: (d) => `አየር ሁኔታ: ${d}`,
                currency: (d) => `ምንዛሪ: ${d}`,
                community: (c) => `የማህበረሰብ ምክሮች (${c})`,
            },
        },
        so: {
            subtitle: 'Raadin Toos ah • Hagaha Masar • Macallinka Carabiga',
            subtitleNamed: (name) => `Ku diyaar ah, ${name} • Raadin Toos ah • Masar`,
            webSearch: 'Raadin',
            thinkingStages: [
                (name) => name ? `Saleem Agent wuu kuu fakarayaa, ${name}...` : 'Saleem Agent wuu fakarayaa...',
                () => 'Wuxuu raadinayaa hagayaasha la xaqiijiyay iyo webka...',
                (name) => name ? `Wuu kuu diyaarinayaa jawaabta ugu fiican, ${name}...` : 'Wuxuu diyaarinayaa jawaab cad...',
            ],
            thinkingSub: 'Hubinta horumarkaaga iyo ilaha rasmiga ah',
            copy: 'Koobi',
            copied: 'La koobiyay',
            listen: 'Dhagayso',
            welcomeNamed: (name) => `Ahlan wa Sahlan ${name}! Waxaan ahay Saleem, wakiilkaaga AI ee Masar — waan ogahay horumarkaaga waxbarasho, waxaan raadin karaa xog toos ah, waxaana kula tababaran karaa Carabiga Masar!`,
            steps: {
                profile: (d) => `U gaar ah ${d}`,
                verified_guides: (c) => `Hagaha La Xaqiijiyay (${c})`,
                verified_directory: (c) => `Adeegyada (${c})`,
                curriculum: (c) => `Casharrada (${c})`,
                web_search: (c) => `Raadin Web (${c})`,
                weather: (d) => `Cimilada: ${d}`,
                currency: (d) => `Sarifka: ${d}`,
                community: (c) => `Talooyinka Bulshada (${c})`,
            },
        },
        ti: {
            subtitle: 'ቀጥታ ድለያ • ዝተረጋገጹ መምርሒታት • መምህር ዓረብኛ ግብጺ',
            subtitleNamed: (name) => `ን${name} ድሉው • ቀጥታ ድለያ • ግብጺ`,
            webSearch: 'ድለያ',
            thinkingStages: [
                (name) => name ? `ሳሊም ኤጀንት ን${name} ይሓስብ ኣሎ...` : 'ሳሊም ኤጀንት ይሓስብ ኣሎ...',
                () => 'ዝተረጋገጹ መምርሒታትን ኢንተርነትን ይደሊ ኣሎ...',
                (name) => name ? `ዝበለጸ መልሲ የዳልወልካ ኣሎ ${name}...` : 'ንጹር መልሲ የዳሉ ኣሎ...',
            ],
            thinkingSub: 'ምዕባለ ትምህርትኻን ዝተረጋገጹ ምንጭታትን ይምርምር ኣሎ',
            copy: 'ቅዳሕ',
            copied: 'ተቐዲሑ',
            listen: 'ስማዕ',
            welcomeNamed: (name) => `ኣህላን ወሳህላን ${name}! ኣነ ሳሊም እየ — ናይ ግብጺ AI ኤጀንትካ። ንምዕባለኻ እፈልጦ፣ ቀጥታ ድለያ እገብር፣ ዓረብኛ ግብጺ ድማ ብሓባር ንለማመድ!`,
            steps: {
                profile: (d) => `ን${d} ዝተዳለወ`,
                verified_guides: (c) => `መምርሒታት (${c})`,
                verified_directory: (c) => `ኣገልግሎታት (${c})`,
                curriculum: (c) => `ትምህርታት (${c})`,
                web_search: (c) => `ቀጥታ ድለያ (${c})`,
                weather: (d) => `ኩነታት ኣየር: ${d}`,
                currency: (d) => `ሸርፊ: ${d}`,
                community: (c) => `ምኽሪ ማሕበረሰብ (${c})`,
            },
        },
        sw: {
            subtitle: 'Utafutaji Moja kwa Moja • Miongozo ya Misri • Kocha',
            subtitleNamed: (name) => `Tayari kwa ajili yako, ${name} • Utafutaji • Misri`,
            webSearch: 'Tafuta',
            thinkingStages: [
                (name) => name ? `Saleem Agent anafikiria kwa ajili yako, ${name}...` : 'Saleem Agent anafikiria...',
                () => 'Anatafuta miongozo iliyothibitishwa na wavuti...',
                (name) => name ? `Anakuandalia jibu bora, ${name}...` : 'Anaandaa jibu wazi...',
            ],
            thinkingSub: 'Kukagua maendeleo yako na vyanzo rasmi',
            copy: 'Nakili',
            copied: 'Imenakiliwa',
            listen: 'Sikiliza',
            welcomeNamed: (name) => `Ahlan wa Sahlan ${name}! Mimi ni Saleem, wakala wako wa AI nchini Misri — najua maendeleo yako ya masomo, naweza kutafuta mtandaoni moja kwa moja, na kufanya mazoezi ya Kiarabu cha Misri pamoja nawe!`,
            steps: {
                profile: (d) => `Maalum kwa ${d}`,
                verified_guides: (c) => `Miongozo Rasmi (${c})`,
                verified_directory: (c) => `Huduma (${c})`,
                curriculum: (c) => `Masomo (${c})`,
                web_search: (c) => `Utafutaji Wavuti (${c})`,
                weather: (d) => `Hali ya Hewa: ${d}`,
                currency: (d) => `Viwango: ${d}`,
                community: (c) => `Vidokezo vya Jamii (${c})`,
            },
        },
        ha: {
            subtitle: 'Bincike Kai Tsaye • Jagorar Masar • Mai Koyarwa',
            subtitleNamed: (name) => `A shirye gare ka, ${name} • Bincike • Masar`,
            webSearch: 'Bincike',
            thinkingStages: [
                (name) => name ? `Saleem Agent yana tunani maka, ${name}...` : 'Saleem Agent yana tunani...',
                () => 'Yana bincika sahihan jagorori da intanet...',
                (name) => name ? `Yana shirya maka mafi kyawun amsa, ${name}...` : 'Yana shirya amsa mai kyau...',
            ],
            thinkingSub: 'Ana duba ci gabanka da sahihan bayanai',
            copy: 'Kwafi',
            copied: 'An kwafi',
            listen: 'Saurara',
            welcomeNamed: (name) => `Ahlan wa Sahlan ${name}! Ni ne Saleem, wakilin AI naka a Masar — na san ci gabanka, zan iya yin bincike kai tsaye, kuma mu yi bitar Larabcin Masar tare!`,
            steps: {
                profile: (d) => `Na musamman ga ${d}`,
                verified_guides: (c) => `Sahihan Jagorori (${c})`,
                verified_directory: (c) => `Ayyuka (${c})`,
                curriculum: (c) => `Darussa (${c})`,
                web_search: (c) => `Binciken Yanar Gizo (${c})`,
                weather: (d) => `Yanayi: ${d}`,
                currency: (d) => `Musayar Kuɗi: ${d}`,
                community: (c) => `Shawarwarin Al'umma (${c})`,
            },
        },
        om: {
            subtitle: 'Barbaacha Kallattii • Qajeelfama Masrii • Leenjisaa',
            subtitleNamed: (name) => `Siif qophii dha, ${name} • Barbaacha • Masrii`,
            webSearch: 'Barbaacha',
            thinkingStages: [
                (name) => name ? `Saleem Agent siif yaadaa jira, ${name}...` : 'Saleem Agent yaadaa jira...',
                () => 'Qajeelfama mirkanaa’ee fi weebii barbaadaa jira...',
                (name) => name ? `Deebii gaarii siif qopheessaa jira, ${name}...` : 'Deebii ifaa qopheessaa jira...',
            ],
            thinkingSub: 'Guddina barnoota keetii fi maddoota mirkanaa’an sakatta’aa jira',
            copy: 'Garagalchi',
            copied: 'Garagalfameera',
            listen: 'Dhaggeeffadhu',
            welcomeNamed: (name) => `Ahlan wa Sahlan ${name}! Ani Saleem, bakka bu’aa AI keetii Masrii keessatti — guddina barnoota keetii beeka, kallattiin barbaaduu danda’a, akkasumas Arabiffa Masrii wajjin shaakalla!`,
            steps: {
                profile: (d) => `Kan ${d}f qophaa’e`,
                verified_guides: (c) => `Qajeelfama (${c})`,
                verified_directory: (c) => `Tajaajiloota (${c})`,
                curriculum: (c) => `Barnoota (${c})`,
                web_search: (c) => `Barbaacha Weebii (${c})`,
                weather: (d) => `Haala Qilleensaa: ${d}`,
                currency: (d) => `Sharafa: ${d}`,
                community: (c) => `Gorsa Hawaasaa (${c})`,
            },
        },
    });

    function getAgentCopy(langCode) {
        return AGENT_UI_COPY[langCode] || AGENT_UI_COPY.en;
    }

    function getCleanUserFirstName() {
        const raw = String(localStorage.getItem('saleem_user_name') || '').trim();
        if (!raw || raw.length < 2) return '';
        const lower = raw.toLowerCase();
        if (['you', 'user', 'guest', 'anonymous', 'anonymous learner', 'learner', 'amina hassan'].includes(lower)) {
            return '';
        }
        return raw.split(/\s+/)[0].slice(0, 32);
    }

    function buildAgentUserContext() {
        let dialectCompleted = 0;
        let cultureCompleted = 0;
        try {
            const currentDialect = typeof getCompletedDialectLessons === 'function' ? getCompletedDialectLessons() : [];
            const currentCulture = typeof getCompletedCultureLessons === 'function' ? getCompletedCultureLessons() : [];
            dialectCompleted = currentDialect.length || JSON.parse(localStorage.getItem('saleem_dialect_completed') || '[]').length;
            cultureCompleted = currentCulture.length || JSON.parse(localStorage.getItem('saleem_culture_completed') || '[]').length;
        } catch {}
        const rawName = String(localStorage.getItem('saleem_user_name') || '').trim();
        const isGeneric = !rawName || ['you', 'user', 'guest', 'anonymous', 'anonymous learner', 'learner'].includes(rawName.toLowerCase());
        return {
            name: isGeneric ? '' : rawName.slice(0, 48),
            country: String(localStorage.getItem('saleem_user_nationality') || localStorage.getItem('saleem_user_nat') || '').trim().slice(0, 48),
            xp: parseInt(localStorage.getItem('saleem_user_xp') || localStorage.getItem('saleem_xp') || '0', 10) || 0,
            streak: typeof getLearningStreak === 'function' ? getLearningStreak() : (parseInt(localStorage.getItem('saleem_streak') || '0', 10) || 0),
            dialect_completed: dialectCompleted,
            culture_completed: cultureCompleted,
            next_dialect_lesson: Math.min(600, dialectCompleted + 1),
            next_culture_lesson: Math.min(100, cultureCompleted + 1),
        };
    }

    function detectClientSwitchLang(text) {
        const cleaned = String(text || '').trim();
        if (!cleaned) return null;
        if (/(?:بالعربي|بالعربية|بالمصري|كلمني\s+عربي|كلمني\s+مصري|in\s+(?:egyptian\s+)?arabic|speak\s+(?:in\s+)?arabic)/i.test(cleaned)) return 'ar';
        if (/(?:بالفرنسي|بالفرنساوي|كلمني\s+فرنسي|in\s+french|speak\s+french|en\s+français)/i.test(cleaned)) return 'fr';
        if (/(?:بالانجليزي|بالإنجليزي|كلمني\s+انجليزي|in\s+english|speak\s+english)/i.test(cleaned)) return 'en';
        if (/(?:بالصومالي|صومالي|in\s+somali|speak\s+somali)/i.test(cleaned)) return 'so';
        if (/(?:بالامهرية|بالأمهرية|in\s+amharic|በአማርኛ)/i.test(cleaned)) return 'am';
        if (/(?:بالتجريني|in\s+tigrinya|ብትግርኛ)/i.test(cleaned)) return 'ti';
        if (/(?:بالسواحيلي|in\s+(?:ki)?swahili)/i.test(cleaned)) return 'sw';
        if (/(?:بالهاوسا|بالهوسا|in\s+hausa)/i.test(cleaned)) return 'ha';
        if (/(?:بالاورومو|بالأورومو|in\s+(?:afaan\s+)?oromoo?)/i.test(cleaned)) return 'om';
        return null;
    }

    function formatAgentMarkdown(rawText, fallbackDir = 'ltr') {
        const cleanedRaw = String(rawText || '').trim();
        if (!cleanedRaw) return '';
        const messageDir = detectTextDirection(cleanedRaw, fallbackDir);
        const lines = cleanedRaw.split(/\r?\n/);
        const htmlParts = [];
        let listType = null;
        let listItems = [];

        const applyInline = (rawLine, blockDir) => {
            const tokens = String(rawLine || '').split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
            return tokens.map((tok) => {
                if (!tok) return '';
                if (tok.startsWith('`') && tok.endsWith('`') && tok.length >= 2) {
                    const inner = tok.slice(1, -1);
                    const codeDir = detectTextDirection(inner, blockDir);
                    return `<code dir="${codeDir}">${escapeHtml(inner)}</code>`;
                }
                if (tok.startsWith('**') && tok.endsWith('**') && tok.length >= 4) {
                    const inner = tok.slice(2, -2);
                    const boldDir = detectTextDirection(inner, blockDir);
                    return `<strong dir="${boldDir}">${isolateInlineBidi(inner, boldDir)}</strong>`;
                }
                return isolateInlineBidi(tok, blockDir);
            }).join('');
        };

        const closeList = () => {
            if (listType && listItems.length > 0) {
                const rtlCount = listItems.filter(item => item.dir === 'rtl').length;
                const ltrCount = listItems.length - rtlCount;
                const listDir = rtlCount === ltrCount ? messageDir : (rtlCount > ltrCount ? 'rtl' : 'ltr');
                htmlParts.push(`<${listType} dir="${listDir}">`);
                for (const item of listItems) {
                    htmlParts.push(`<li dir="${item.dir}">${item.html}</li>`);
                }
                htmlParts.push(`</${listType}>`);
            }
            listType = null;
            listItems = [];
        };

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) {
                closeList();
                continue;
            }
            const ulMatch = line.match(/^[-*•]\s+(.*)$/);
            const olMatch = line.match(/^\d+[.)]\s+(.*)$/);
            if (ulMatch) {
                if (listType !== 'ul') {
                    closeList();
                    listType = 'ul';
                }
                const itemDir = detectTextDirection(ulMatch[1], messageDir);
                listItems.push({ dir: itemDir, html: applyInline(ulMatch[1], itemDir) });
            } else if (olMatch) {
                if (listType !== 'ol') {
                    closeList();
                    listType = 'ol';
                }
                const itemDir = detectTextDirection(olMatch[1], messageDir);
                listItems.push({ dir: itemDir, html: applyInline(olMatch[1], itemDir) });
            } else {
                closeList();
                const pDir = detectTextDirection(line, messageDir);
                htmlParts.push(`<p dir="${pDir}">${applyInline(line, pDir)}</p>`);
            }
        }
        closeList();
        return htmlParts.join('');
    }

    function formatUserChatHtml(rawText, fallbackDir = 'ltr') {
        const cleanedRaw = String(rawText || '').trim();
        if (!cleanedRaw) return '';
        const messageDir = detectTextDirection(cleanedRaw, fallbackDir);
        return cleanedRaw
            .split(/\r?\n/)
            .filter(line => line.trim().length > 0)
            .map((line) => {
                const lineDir = detectTextDirection(line, messageDir);
                return `<p dir="${lineDir}">${isolateInlineBidi(line, lineDir)}</p>`;
            })
            .join('');
    }

    function renderAgentWelcomeHtml() {
        const lang = getSelectedLanguage();
        const copy = getAgentCopy(lang);
        const firstName = getCleanUserFirstName();
        const welcomeText = firstName
            ? copy.welcomeNamed(firstName)
            : (getUiTranslation('chatWelcome') || 'Ahlan wa Sahlan! I am your Egyptian Dialect AI Companion. Ask me a question or choose a practice scenario.');
        const defaultDir = lang === 'ar' ? 'rtl' : 'ltr';
        const welcomeDir = detectTextDirection(welcomeText, defaultDir);
        return `
            <div class="chat-message assistant agent-welcome-card">
                <div class="msg-avatar"><i class="fa-solid fa-wand-magic-sparkles"></i></div>
                <div class="msg-content">
                    <div class="msg-header-row">
                        <strong class="msg-author-name">${escapeHtml(getUiTranslation('chatTutor') || 'Saleem AI Agent')}</strong>
                        <span class="msg-role-pill">AI Agent</span>
                    </div>
                    <div class="msg-body" dir="${welcomeDir}">${formatAgentMarkdown(welcomeText, welcomeDir)}</div>
                </div>
            </div>
        `;
    }

    function refreshSaleemAgentHeader() {
        const lang = getSelectedLanguage();
        const copy = getAgentCopy(lang);
        const firstName = getCleanUserFirstName();
        if (agentHeaderSubtitle) {
            const subText = firstName ? copy.subtitleNamed(firstName) : copy.subtitle;
            const subDir = detectTextDirection(subText, lang === 'ar' ? 'rtl' : 'ltr');
            agentHeaderSubtitle.setAttribute('dir', subDir);
            agentHeaderSubtitle.innerHTML = isolateInlineBidi(subText, subDir);
        }
        if (webSearchToggleLabel) {
            webSearchToggleLabel.textContent = copy.webSearch;
        }
        if (btnToggleWebSearch) {
            btnToggleWebSearch.classList.toggle('active', agentWebSearchEnabled);
            btnToggleWebSearch.setAttribute('aria-pressed', String(agentWebSearchEnabled));
        }
        // Refresh welcome card text if no conversation turns have started yet
        if (chatHistory && chatHistory.children.length === 1 && chatHistory.querySelector('.agent-welcome-card')) {
            chatHistory.innerHTML = renderAgentWelcomeHtml();
        }
    }
    window.refreshSaleemAgentHeader = refreshSaleemAgentHeader;

    if (btnToggleWebSearch) {
        btnToggleWebSearch.addEventListener('click', () => {
            agentWebSearchEnabled = !agentWebSearchEnabled;
            localStorage.setItem('saleem_agent_web_search', agentWebSearchEnabled ? '1' : '0');
            refreshSaleemAgentHeader();
        });
    }

    // Optional Browser Voice Input for Agent Composer
    const SpeechRecClass = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (btnChatVoice && SpeechRecClass && chatInput) {
        btnChatVoice.hidden = false;
        let recognition = null;
        let isListening = false;
        btnChatVoice.addEventListener('click', () => {
            if (isListening && recognition) {
                recognition.stop();
                return;
            }
            try {
                recognition = new SpeechRecClass();
                const langMap = { ar: 'ar-EG', en: 'en-US', fr: 'fr-FR', am: 'am-ET', sw: 'sw-KE', so: 'so-SO' };
                recognition.lang = langMap[getSelectedLanguage()] || 'en-US';
                recognition.interimResults = false;
                recognition.maxAlternatives = 1;
                isListening = true;
                btnChatVoice.classList.add('listening');
                recognition.onresult = (event) => {
                    const transcript = event.results?.[0]?.[0]?.transcript || '';
                    if (transcript.trim()) {
                        chatInput.value = transcript.trim();
                        chatInput.focus();
                    }
                };
                recognition.onend = () => {
                    isListening = false;
                    btnChatVoice.classList.remove('listening');
                };
                recognition.onerror = () => {
                    isListening = false;
                    btnChatVoice.classList.remove('listening');
                };
                recognition.start();
            } catch {
                isListening = false;
                btnChatVoice.classList.remove('listening');
            }
        });
    }

    const AGENT_THINK_PILL_LABELS = Object.freeze({
        en: {
            stages: ['Thinking', 'Searching', 'Typing'],
            typingHeader: 'typing...',
            thoughtFor: (s) => `Thought for ${s}s`,
            thoughtDone: 'Thought process',
        },
        ar: {
            stages: ['بيفكر', 'بيبحث', 'بيكتب'],
            typingHeader: 'بيكتب الآن...',
            thoughtFor: (s) => `فكّر لمدة ${s} ث`,
            thoughtDone: 'خطوات التفكير',
        },
        fr: {
            stages: ['Réfléchit', 'Recherche', 'Écrit'],
            typingHeader: 'écrit...',
            thoughtFor: (s) => `Réfléchi ${s}s`,
            thoughtDone: 'Raisonnement',
        },
        am: {
            stages: ['እያሰበ ነው', 'እየፈለገ ነው', 'እየጻፈ ነው'],
            typingHeader: 'እየጻፈ ነው...',
            thoughtFor: (s) => `ለ${s} ሰከንድ አሰበ`,
            thoughtDone: 'የአስተሳሰብ ሂደት',
        },
        so: {
            stages: ['Fakaraya', 'Raadinaya', 'Qoraya'],
            typingHeader: 'qoraya...',
            thoughtFor: (s) => `Ka fikiray ${s} ilb`,
            thoughtDone: 'Habka fikirka',
        },
        ti: {
            stages: ['ይሓስብ ኣሎ', 'ይደሊ ኣሎ', 'ይጽሕፍ ኣሎ'],
            typingHeader: 'ይጽሕፍ ኣሎ...',
            thoughtFor: (s) => `ን${s} ካልኢት ሓሰበ`,
            thoughtDone: 'መስርሕ ሓሳብ',
        },
        sw: {
            stages: ['Anafikiria', 'Anatafuta', 'Anaandika'],
            typingHeader: 'anaandika...',
            thoughtFor: (s) => `Alifikiria ${s}s`,
            thoughtDone: 'Hatua za fikra',
        },
        ha: {
            stages: ['Yana tunani', 'Yana bincike', 'Yana rubutu'],
            typingHeader: 'yana rubutu...',
            thoughtFor: (s) => `Ya yi tunani ${s}s`,
            thoughtDone: 'Matakan tunani',
        },
        om: {
            stages: ['Yaadaa jira', 'Barbaadaa jira', 'Barreessaa jira'],
            typingHeader: 'barreessaa jira...',
            thoughtFor: (s) => `Sakondii ${s} yaade`,
            thoughtDone: 'Adeemsa yaadaa',
        },
    });

    function getThinkLabels(langCode) {
        return AGENT_THINK_PILL_LABELS[langCode] || AGENT_THINK_PILL_LABELS.en;
    }

    const chatStatusText = {
        en: ['From the Saleem library', 'Chat is unavailable. Your message is still here. Try again.'],
        ar: ['من مكتبة سليم', 'الشات مش متاح دلوقتي. رسالتك لسه موجودة، جرّب تاني.'],
        am: ['ከሳሊም ቤተ መጻሕፍት', 'ውይይቱ አይገኝም። መልእክትዎ አለ። እንደገና ይሞክሩ።'],
        so: ['Maktabadda Saleem', 'Wadahadalku ma shaqaynayo. Fariintaadu way kuu taallaa. Mar kale isku day.'],
        fr: ['Bibliothèque de Saleem', 'Le chat est indisponible. Votre message est conservé. Réessayez.'],
        ti: ['ካብ ቤተ መጻሕፍቲ ሳሊም', 'ዕላል ኣይሰርሕን ኣሎ። መልእኽትኻ ኣሎ። እንደገና ፈትን።'],
        sw: ['Kutoka maktaba ya Saleem', 'Gumzo halipatikani. Ujumbe wako bado upo. Jaribu tena.'],
        ha: ['Daga ɗakin karatu na Saleem', 'Ba a samun hira yanzu. Saƙonka yana nan. Sake gwadawa.'],
        om: ['Mana kitaabaa Saleem irraa', 'Mariin hin hojjatu. Ergaan kee as jira. Irra deebi’ii yaali.'],
    };
    let sendingChatMessage = false;

    const aiScenarios = {
        cafe: {
            title: "☕ Ordering at a Café (Ahwa Saada / Shai Koshary)",
            prompt: "Let's roleplay! I am an Egyptian barista at a Cairo café. Greet me in Egyptian Arabic ('Ahlan ya basha, tishrab ey enaharda?'), order tea or coffee with your preferred sugar level (Sada, Mazbout, or Ziada), and ask for the bill ('Bikam da ya basha?'). I will guide your Egyptian Arabic pronunciation in real-time!"
        },
        hospital: {
            title: "🏥 At the Hospital & Pharmacy",
            prompt: "Let's roleplay! I am an Egyptian doctor at a Cairo public clinic. Tell me your medical symptoms in Egyptian Arabic (e.g. 'Aandi sda'a', 'Batni betwg'ani', 'Momkin el-daw'a?'), and ask where the pharmacy is located. I will correct your Arabic politely!"
        },
        police: {
            title: "👮 Police Station & Legal Protocol",
            prompt: "Let's roleplay! I am an officer at the Cairo Police Refugee Affairs Unit. Explain your situation politely using honorifics ('Ya Fandim', 'Ana ma'aya al-kart al-asfar UNHCR'), ask for assistance, and I will guide you on legal rights protocols in Egypt."
        },
        rental: {
            title: "🏠 Apartment Lease Negotiation",
            prompt: "Let's roleplay! I am a Cairo apartment landlord in Faisal/Maadi. Greet me ('Sabah al-ful ya hagg'), negotiate the monthly rent ('Akher kalam kam ya basha?'), and ask for a formal stamped lease agreement ('Aqd Igar rasmi')."
        },
        microbus: {
            title: "🚖 Microbus & Taxi Directions",
            prompt: "Let's roleplay! I am a Cairo microbus driver. Tell me your destination ('Ramses ya osta?'), pay your fare, and ask me to drop you off at your stop ('Ala gamb ya osta min fadlak')."
        }
    };

    function updateChatScenarioIndicator() {
        if (!chatScenarioBadge) return;
        if (activeChatScenario && aiScenarios?.[activeChatScenario]) {
            chatScenarioBadge.innerHTML = `${escapeHtml(aiScenarios[activeChatScenario].title)} <button type="button" id="btn-exit-scenario" aria-label="Exit roleplay" style="background:none;border:none;color:inherit;cursor:pointer;font-weight:800;padding:0 2px;">×</button>`;
            chatScenarioBadge.hidden = false;
            chatScenarioBadge.querySelector('#btn-exit-scenario')?.addEventListener('click', () => {
                activeChatScenario = null;
                localStorage.removeItem('saleem_chat_scenario');
                updateChatScenarioIndicator();
            });
        } else {
            chatScenarioBadge.textContent = '';
            chatScenarioBadge.hidden = true;
        }
    }

    function resetChatConversation() {
        activeConversationId = null;
        activeChatScenario = null;
        forceNewConversationNextTurn = true;
        localStorage.removeItem('saleem_chat_conversation_id');
        localStorage.removeItem('saleem_chat_scenario');
        localStorage.removeItem('saleem_chat_messages');
        updateChatScenarioIndicator();
        if (chatHistory) {
            chatHistory.innerHTML = renderAgentWelcomeHtml();
        }
    }

    if (btnNewChat) {
        btnNewChat.addEventListener('click', resetChatConversation);
    }

    function loadChatHistory() {
        let saved = [];
        try {
            const parsed = JSON.parse(localStorage.getItem('saleem_chat_messages') || '[]');
            if (Array.isArray(parsed)) {
                saved = parsed.filter(m => m && typeof m.text === 'string' && m.text.trim());
            }
        } catch {
            saved = [];
        }
        if (saved.length > 0 && chatHistory) {
            chatHistory.innerHTML = '';
            saved.forEach((msg, idx) => appendMessageUI(msg.sender === 'user' ? 'user' : 'assistant', msg.text, false, {
                ...(msg.meta || { sources: msg.sources || [] }),
                time: msg.time || msg.meta?.time,
                isRead: true,
                showFollowUps: idx === saved.length - 1,
            }));
        } else if (chatHistory) {
            chatHistory.innerHTML = renderAgentWelcomeHtml();
        }
    }

    function renderAgentStepsHtml(steps, langCode) {
        if (!Array.isArray(steps) || steps.length === 0) return '';
        const copy = getAgentCopy(langCode);
        const iconMap = {
            profile: 'fa-user-check',
            verified_guides: 'fa-shield-halved',
            verified_directory: 'fa-location-dot',
            curriculum: 'fa-graduation-cap',
            web_search: 'fa-globe',
            weather: 'fa-cloud-sun',
            currency: 'fa-coins',
            community: 'fa-users',
        };
        const defaultStepDir = langCode === 'ar' ? 'rtl' : 'ltr';
        const chips = steps.map(step => {
            const fn = copy.steps?.[step.tool];
            if (!fn) return '';
            const arg = step.detail || step.count || '';
            const label = fn(arg);
            const chipDir = detectTextDirection(label, defaultStepDir);
            const cls = (step.tool === 'web_search' || step.tool === 'weather' || step.tool === 'currency')
                ? 'web'
                : (step.tool === 'profile' ? 'profile' : '');
            const icon = iconMap[step.tool] || 'fa-bolt';
            return `<span class="agent-step-chip ${cls}" dir="${chipDir}"><i class="fa-solid ${icon}" aria-hidden="true"></i> <span>${isolateInlineBidi(label, chipDir)}</span></span>`;
        }).filter(Boolean);
        return chips.length ? `<div class="agent-steps-bar" dir="${defaultStepDir}">${chips.join('')}</div>` : '';
    }

    function formatChatTime(isoString) {
        try {
            const d = isoString ? new Date(isoString) : new Date();
            if (Number.isNaN(d.getTime())) return '';
            return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        } catch {
            return '';
        }
    }

    function setAgentHeaderLiveStatus(statusText = '', isLive = false) {
        if (!agentHeaderSubtitle) return;
        if (isLive && statusText) {
            agentHeaderSubtitle.textContent = statusText;
            agentHeaderSubtitle.classList.add('is-live-typing');
        } else {
            agentHeaderSubtitle.classList.remove('is-live-typing');
            refreshSaleemAgentHeader();
        }
    }

    function streamAssistantBody(bodyEl, fullText, onDone, fallbackDir = 'ltr') {
        const msgDir = detectTextDirection(fullText, fallbackDir);
        if (bodyEl) bodyEl.setAttribute('dir', msgDir);
        const prefersReduced = typeof window !== 'undefined'
            && typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!bodyEl || prefersReduced || fullText.length < 18) {
            if (bodyEl) bodyEl.innerHTML = formatAgentMarkdown(fullText, msgDir);
            onDone?.();
            return;
        }

        const tokens = fullText.split(/(\s+)/);
        const stepSize = tokens.length > 140 ? 5 : (tokens.length > 70 ? 3 : 2);
        let idx = 0;

        const tick = () => {
            idx = Math.min(tokens.length, idx + stepSize);
            const partial = tokens.slice(0, idx).join('');
            const isComplete = idx >= tokens.length;
            const rendered = formatAgentMarkdown(partial, msgDir);
            bodyEl.innerHTML = isComplete
                ? rendered
                : rendered.replace(/(<\/(?:p|li)>)(?![\s\S]*<\/(?:p|li)>)/, '<span class="typing-caret" aria-hidden="true"></span>$1');
            if (chatHistory) {
                const distanceFromBottom = chatHistory.scrollHeight - chatHistory.scrollTop - chatHistory.clientHeight;
                if (distanceFromBottom < 180) {
                    chatHistory.scrollTop = chatHistory.scrollHeight;
                }
            }
            if (isComplete) {
                onDone?.();
            } else {
                window.setTimeout(tick, 24);
            }
        };
        tick();
    }

    function appendMessageUI(sender, text, shouldSave = true, meta = {}) {
        if (!chatHistory) return null;
        // Remove stale follow-up rows from earlier messages when a new message arrives
        chatHistory.querySelectorAll('.agent-followups-row').forEach(el => el.remove());

        const savedName = localStorage.getItem('saleem_user_name') || 'You';
        const userInitial = escapeHtml((savedName.trim()[0] || 'U').toUpperCase());
        const language = meta?.activeLanguage || getSelectedLanguage();
        const defaultMsgDir = language === 'ar' ? 'rtl' : 'ltr';
        const msgDir = detectTextDirection(text, defaultMsgDir);
        const formattedText = sender === 'assistant'
            ? formatAgentMarkdown(text, msgDir)
            : formatUserChatHtml(text, msgDir);
        const sources = Array.isArray(meta) ? meta : (meta?.sources || []);
        const safeSources = Array.isArray(sources)
            ? sources.filter(s => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url))
            : [];
        const webSources = Array.isArray(meta?.webSources)
            ? meta.webSources.filter(s => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url))
            : [];

        const copy = getAgentCopy(language);
        const thinkLabels = getThinkLabels(language);
        const thinkDir = language === 'ar' ? 'rtl' : 'ltr';
        const libraryLabel = chatStatusText?.[language]?.[0] || 'From the Saleem library';
        const msgTime = formatChatTime(meta?.time);

        let provenanceBadge = '';
        if (sender === 'assistant') {
            if (meta?.source === 'library' || meta?.libraryMatch) {
                provenanceBadge = `<span class="msg-role-pill" dir="${thinkDir}" style="background:rgba(217,119,6,0.14);color:#b45309;"><i class="fa-solid fa-book-bookmark" aria-hidden="true"></i> ${escapeHtml(libraryLabel)}</span>`;
            }
        }

        const stepsHtml = sender === 'assistant' ? renderAgentStepsHtml(meta?.agentSteps, language) : '';
        const hasThinkInfo = sender === 'assistant' && (meta?.thoughtSeconds || stepsHtml || provenanceBadge);
        const thinkSummaryLabel = meta?.thoughtSeconds
            ? thinkLabels.thoughtFor(meta.thoughtSeconds)
            : thinkLabels.thoughtDone;
        const thinkToggleHtml = hasThinkInfo
            ? `<div class="agent-think-wrap" dir="${thinkDir}">
                    <button type="button" class="agent-think-pill" aria-expanded="false">
                        <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                        <span>${isolateInlineBidi(thinkSummaryLabel, thinkDir)}</span>
                        <i class="fa-solid fa-chevron-down think-chevron" aria-hidden="true"></i>
                    </button>
                    <div class="agent-think-details" dir="${thinkDir}" hidden>
                        ${stepsHtml}
                        ${provenanceBadge ? `<div style="margin-top:${stepsHtml ? '6px' : '0'};">${provenanceBadge}</div>` : ''}
                    </div>
               </div>`
            : '';

        const officialSourcesHtml = sender === 'assistant' && safeSources.length > 0
            ? safeSources.map(s => `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;background:var(--color-primary-soft,#e2f3ef);color:var(--color-primary-dark,#09645f);text-decoration:none;font-weight:600;"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(s.name || s.url)}</a>`).join('')
            : '';

        const webSourcesHtml = sender === 'assistant' && webSources.length > 0
            ? webSources.map(s => `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer" style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;background:#eef5ff;color:#1d4ed8;text-decoration:none;font-weight:600;"><i class="fa-solid fa-globe" aria-hidden="true"></i> ${escapeHtml(s.name || s.url)}</a>`).join('')
            : '';

        const allSourcesHtml = (officialSourcesHtml || webSourcesHtml)
            ? `<div class="msg-sources" style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px;font-size:12px;">${officialSourcesHtml}${webSourcesHtml}</div>`
            : '';

        const retryHtml = sender === 'assistant' && meta?.retryPrompt
            ? `<div style="margin-top:8px;"><button type="button" class="btn btn-outline btn-chat-retry" style="font-size:12px;padding:3px 10px;">${escapeHtml(learningControlText('retry'))}</button></div>`
            : '';

        const actionsHtml = sender === 'assistant'
            ? `<div class="msg-actions-row">
                    <div class="msg-actions-left">
                        <button type="button" class="msg-mini-btn btn-msg-copy"><i class="fa-regular fa-copy" aria-hidden="true"></i> <span>${escapeHtml(copy.copy)}</span></button>
                        <button type="button" class="msg-mini-btn btn-msg-speak"><i class="fa-solid fa-volume-high" aria-hidden="true"></i> <span>${escapeHtml(copy.listen)}</span></button>
                    </div>
                    <span class="wa-msg-meta" dir="ltr">${escapeHtml(msgTime)}</span>
               </div>`
            : `<div class="wa-msg-meta" dir="ltr"><span>${escapeHtml(msgTime)}</span><i class="fa-solid fa-check-double wa-ticks ${meta?.isRead !== false ? 'is-read' : ''}" aria-hidden="true"></i></div>`;

        const followUps = sender === 'assistant' && Array.isArray(meta?.followUps) && meta.showFollowUps !== false
            ? meta.followUps.slice(0, 3)
            : [];
        const followUpsHtml = followUps.length > 0
            ? `<div class="agent-followups-row" dir="${msgDir}">${followUps.map(f => {
                const chipDir = detectTextDirection(f, msgDir);
                return `<button type="button" class="agent-followup-chip" dir="${chipDir}"><i class="fa-solid fa-sparkles" aria-hidden="true"></i> <span>${isolateInlineBidi(f, chipDir)}</span></button>`;
            }).join('')}</div>`
            : '';

        const msgDiv = document.createElement('div');
        msgDiv.className = `chat-message ${sender}`;

        if (sender === 'user') {
            msgDiv.innerHTML = `
                <div class="msg-avatar">${userInitial}</div>
                <div class="msg-content">
                    <div class="msg-body" dir="${msgDir}">${formattedText}</div>
                    ${actionsHtml}
                </div>
            `;
        } else {
            msgDiv.innerHTML = `
                <div class="msg-avatar"><i class="fa-solid fa-wand-magic-sparkles"></i></div>
                <div class="msg-content">
                    ${thinkToggleHtml}
                    <div class="msg-body" dir="${msgDir}">${meta?.animateTyping ? '' : formattedText}</div>
                    <div class="msg-post-stream" ${meta?.animateTyping ? 'hidden' : ''}>
                        ${allSourcesHtml}
                        ${retryHtml}
                        ${actionsHtml}
                        ${followUpsHtml}
                    </div>
                </div>
            `;
        }

        if (sender === 'assistant') {
            const thinkBtn = msgDiv.querySelector('.agent-think-pill');
            const thinkDetails = msgDiv.querySelector('.agent-think-details');
            thinkBtn?.addEventListener('click', () => {
                if (!thinkDetails) return;
                const expanded = thinkBtn.getAttribute('aria-expanded') === 'true';
                thinkBtn.setAttribute('aria-expanded', String(!expanded));
                thinkDetails.hidden = expanded;
            });

            msgDiv.querySelector('.btn-msg-copy')?.addEventListener('click', (e) => {
                const btn = e.currentTarget;
                navigator.clipboard?.writeText(text).then(() => {
                    const span = btn.querySelector('span');
                    if (span) {
                        const prev = span.textContent;
                        span.textContent = copy.copied;
                        setTimeout(() => { span.textContent = prev; }, 1400);
                    }
                }).catch(() => {});
            });
            msgDiv.querySelector('.btn-msg-speak')?.addEventListener('click', () => {
                if (typeof window.speakArabic === 'function' && /[\u0600-\u06FF]/.test(text)) {
                    window.speakArabic(text.slice(0, 300));
                } else if ('speechSynthesis' in window) {
                    try {
                        window.speechSynthesis.cancel();
                        const utter = new SpeechSynthesisUtterance(text.slice(0, 350));
                        utter.lang = language === 'ar' ? 'ar-EG' : (language === 'fr' ? 'fr-FR' : 'en-US');
                        window.speechSynthesis.speak(utter);
                    } catch {}
                }
            });
            msgDiv.querySelectorAll('.agent-followup-chip').forEach((chip, idx) => {
                chip.addEventListener('click', () => {
                    if (followUps[idx]) window.sendQuickQuestion(followUps[idx]);
                });
            });
        }

        if (meta?.retryPrompt) {
            msgDiv.querySelector('.btn-chat-retry')?.addEventListener('click', () => {
                if (chatInput && !sendingChatMessage) {
                    chatInput.value = meta.retryPrompt;
                    msgDiv.remove();
                    handleSendMessage({ skipOptimisticUser: true });
                }
            });
        }

        const targetContainer = meta?.containerEl || chatHistory;
        targetContainer.appendChild(msgDiv);

        if (sender === 'assistant' && meta?.animateTyping) {
            const bodyEl = msgDiv.querySelector('.msg-body');
            const postStreamEl = msgDiv.querySelector('.msg-post-stream');
            setAgentHeaderLiveStatus(thinkLabels.typingHeader, true);
            streamAssistantBody(bodyEl, text, () => {
                if (postStreamEl) postStreamEl.hidden = false;
                setAgentHeaderLiveStatus('', false);
                if (chatHistory) chatHistory.scrollTop = chatHistory.scrollHeight;
            }, msgDir);
        } else if (!meta?.skipAutoScroll) {
            chatHistory.scrollTop = chatHistory.scrollHeight;
        }

        if (shouldSave) {
            const saved = JSON.parse(localStorage.getItem('saleem_chat_messages') || '[]');
            const cleanMeta = {
                source: meta?.source,
                libraryMatch: Boolean(meta?.libraryMatch),
                provider: meta?.source === 'ai' ? meta?.provider : undefined,
                sources: safeSources,
                webSources,
                agentSteps: Array.isArray(meta?.agentSteps) ? meta.agentSteps : [],
                followUps: Array.isArray(meta?.followUps) ? meta.followUps : [],
                activeLanguage: language,
                thoughtSeconds: meta?.thoughtSeconds || undefined,
                time: new Date().toISOString(),
            };
            saved.push({ sender, text, meta: cleanMeta, sources: safeSources, time: cleanMeta.time });
            localStorage.setItem('saleem_chat_messages', JSON.stringify(saved.slice(-40)));
        }
        return msgDiv;
    }

    function getRecentChatHistoryForAgent(excludeLastText = '') {
        try {
            const saved = JSON.parse(localStorage.getItem('saleem_chat_messages') || '[]');
            let list = saved
                .slice(-9)
                .filter(m => m && (m.sender === 'user' || m.sender === 'assistant') && typeof m.text === 'string' && m.text.trim());
            if (excludeLastText && list.length > 0 && list[list.length - 1].sender === 'user' && list[list.length - 1].text.trim() === excludeLastText) {
                list = list.slice(0, -1);
            }
            return list.slice(-8).map(m => ({ role: m.sender, content: m.text.trim().slice(0, 1000) }));
        } catch {
            return [];
        }
    }

    function createAgentThinkingCard(promptText, baseLanguage) {
        const effectiveLang = detectClientSwitchLang(promptText) || baseLanguage;
        const thinkDir = effectiveLang === 'ar' ? 'rtl' : 'ltr';
        const copy = getAgentCopy(effectiveLang);
        const thinkLabels = getThinkLabels(effectiveLang);
        const firstName = getCleanUserFirstName();
        const detailStages = copy.thinkingStages || AGENT_UI_COPY.en.thinkingStages;
        const pillStages = thinkLabels.stages || AGENT_THINK_PILL_LABELS.en.stages;
        const startedAt = Date.now();
        let stageIdx = 0;

        const el = document.createElement('div');
        el.className = 'chat-message assistant agent-thinking-card';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.innerHTML = `
            <div class="msg-avatar agent-thinking-orb"><i class="fa-solid fa-wand-magic-sparkles"></i></div>
            <div class="msg-content">
                <div class="agent-think-wrap" dir="${thinkDir}" style="margin-bottom:0;">
                    <button type="button" class="agent-think-pill is-thinking" aria-expanded="false">
                        <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                        <span class="agent-think-pill-label">${escapeHtml(pillStages[0])}</span>
                        <span class="agent-thinking-dots" aria-hidden="true"><span></span><span></span><span></span></span>
                        <i class="fa-solid fa-chevron-down think-chevron" aria-hidden="true"></i>
                    </button>
                    <div class="agent-think-details" dir="${thinkDir}" hidden>
                        <div class="agent-thinking-stage" style="font-weight:600;color:var(--color-secondary,#123342);">${isolateInlineBidi(detailStages[0](firstName), thinkDir)}</div>
                        <div style="margin-top:3px;font-size:11.5px;color:var(--text-muted,#71828a);">${isolateInlineBidi(copy.thinkingSub, thinkDir)}</div>
                    </div>
                </div>
            </div>
        `;

        const pillBtn = el.querySelector('.agent-think-pill');
        const detailsBox = el.querySelector('.agent-think-details');
        pillBtn?.addEventListener('click', () => {
            if (!detailsBox) return;
            const expanded = pillBtn.getAttribute('aria-expanded') === 'true';
            pillBtn.setAttribute('aria-expanded', String(!expanded));
            detailsBox.hidden = expanded;
        });

        const pillLabelSpan = el.querySelector('.agent-think-pill-label');
        const detailStageSpan = el.querySelector('.agent-thinking-stage');
        setAgentHeaderLiveStatus(`${pillStages[0]}...`, true);

        const intervalId = setInterval(() => {
            stageIdx = (stageIdx + 1) % pillStages.length;
            const nextPillText = pillStages[stageIdx];
            if (pillLabelSpan) pillLabelSpan.textContent = nextPillText;
            if (detailStageSpan) detailStageSpan.innerHTML = isolateInlineBidi(detailStages[stageIdx % detailStages.length](firstName), thinkDir);
            setAgentHeaderLiveStatus(`${nextPillText}...`, true);
        }, 1150);

        return {
            el,
            getElapsedSeconds() {
                return Math.max(0.4, (Date.now() - startedAt) / 1000).toFixed(1);
            },
            stop() {
                clearInterval(intervalId);
                el.remove();
            },
        };
    }

    async function handleSendMessage(options = {}) {
        if (!chatInput || !chatHistory || sendingChatMessage) return;
        const prompt = (options.overridePrompt || chatInput.value || '').trim();
        if (!prompt) return;

        sendingChatMessage = true;
        if (btnSendChat) btnSendChat.disabled = true;
        const language = getSelectedLanguage();
        const [, unavailable] = chatStatusText[language] || chatStatusText.en;

        // Remove any prior transient retry error notices before sending
        chatHistory.querySelectorAll('.chat-error-retry').forEach(el => el.remove());

        // Capture prior history BEFORE appending the optimistic WhatsApp-style user message
        const history = forceNewConversationNextTurn ? [] : getRecentChatHistoryForAgent(prompt);

        // Create a fresh active turn so the user's sent WhatsApp bubble rises cleanly to the top first
        chatHistory.querySelectorAll('.chat-turn.active-turn').forEach(t => t.classList.remove('active-turn'));
        const turnEl = document.createElement('div');
        turnEl.className = 'chat-turn active-turn';
        chatHistory.appendChild(turnEl);

        let optimisticUserEl = null;
        if (!options.skipOptimisticUser) {
            optimisticUserEl = appendMessageUI('user', prompt, false, {
                containerEl: turnEl,
                isRead: false,
                skipAutoScroll: true,
                time: new Date().toISOString(),
            });
            chatInput.value = '';
            chatInput.setAttribute('dir', 'auto');
        }

        // Scroll the newly sent WhatsApp bubble to the top of the visible chat window FIRST
        requestAnimationFrame(() => {
            if (chatHistory) {
                const targetTop = Math.max(0, turnEl.offsetTop - 12);
                chatHistory.scrollTo({ top: targetTop, behavior: 'smooth' });
            }
        });

        // Immediately show the clickable ChatGPT-style "Thinking / Typing" pill right underneath
        const thinking = createAgentThinkingCard(prompt, language);
        turnEl.appendChild(thinking.el);

        try {
            const userContext = buildAgentUserContext();
            const data = await API.fetch('/ai/chat', {
                method: 'POST',
                body: JSON.stringify({
                    message: prompt,
                    primary_language: language,
                    conversation_id: forceNewConversationNextTurn ? undefined : (activeConversationId || undefined),
                    new_conversation: forceNewConversationNextTurn || undefined,
                    scenario: activeChatScenario || undefined,
                    history,
                    user_context: userContext,
                    web_search: agentWebSearchEnabled,
                }),
            });
            const reply = typeof data?.response === 'string'
                ? data.response.replace(/<think>[\s\S]*?<\/think>/gi, '').trim() : '';
            if (!reply) throw new Error('Empty chat response');

            forceNewConversationNextTurn = false;
            if (data.conversation_id) {
                activeConversationId = data.conversation_id;
                localStorage.setItem('saleem_chat_conversation_id', activeConversationId);
            }
            if (data.scenario) {
                activeChatScenario = data.scenario;
                localStorage.setItem('saleem_chat_scenario', activeChatScenario);
            }
            updateChatScenarioIndicator();

            const thoughtSeconds = thinking.getElapsedSeconds();
            thinking.stop();

            // Turn the WhatsApp double-check ticks to Saleem teal ("read")
            optimisticUserEl?.querySelector('.wa-ticks')?.classList.add('is-read');

            // Persist the already-rendered user message to localStorage history
            if (!options.skipOptimisticUser) {
                const saved = JSON.parse(localStorage.getItem('saleem_chat_messages') || '[]');
                saved.push({ sender: 'user', text: prompt, meta: { isRead: true, time: new Date().toISOString() }, sources: [], time: new Date().toISOString() });
                localStorage.setItem('saleem_chat_messages', JSON.stringify(saved.slice(-40)));
            }

            const officialSources = Array.isArray(data.sources) ? data.sources : [];
            const webSources = Array.isArray(data.web_sources) ? data.web_sources : [];
            appendMessageUI('assistant', reply, true, {
                containerEl: turnEl,
                source: data.source,
                libraryMatch: Boolean(data.libraryMatch),
                // Show a provider or model name ONLY when the server confirms an AI model generated that reply
                provider: data.source === 'ai' && data.model ? data.provider : undefined,
                sources: officialSources,
                webSources,
                agentSteps: Array.isArray(data.agent_steps) ? data.agent_steps : [],
                followUps: Array.isArray(data.follow_ups) ? data.follow_ups : [],
                activeLanguage: data.active_language || language,
                thoughtSeconds,
                animateTyping: true,
                retryPrompt: data.retryable ? prompt : undefined,
                showFollowUps: true,
                time: new Date().toISOString(),
            });
        } catch {
            thinking.stop();
            setAgentHeaderLiveStatus('', false);
            // Restore prompt in input so user never loses their message, and offer 1-click Retry
            if (!chatInput.value.trim()) chatInput.value = prompt;
            const errDiv = document.createElement('div');
            errDiv.className = 'chat-message assistant chat-error-retry';
            errDiv.innerHTML = `
                <div class="msg-avatar"><i class="fa-solid fa-triangle-exclamation"></i></div>
                <div class="msg-content">
                    <span>${escapeHtml(unavailable)}</span>
                    <button type="button" class="btn btn-outline btn-chat-retry" style="margin-left:8px;font-size:12px;padding:3px 10px;">${escapeHtml(learningControlText('retry'))}</button>
                </div>
            `;
            errDiv.querySelector('.btn-chat-retry')?.addEventListener('click', () => {
                errDiv.remove();
                handleSendMessage({ overridePrompt: prompt, skipOptimisticUser: Boolean(optimisticUserEl) });
            });
            turnEl.appendChild(errDiv);
            chatHistory.scrollTop = chatHistory.scrollHeight;
        } finally {
            sendingChatMessage = false;
            if (btnSendChat) btnSendChat.disabled = false;
        }
    }

    if (btnSendChat) btnSendChat.addEventListener('click', () => handleSendMessage());
    if (chatInput) {
        chatInput.addEventListener('input', () => {
            const val = chatInput.value.trim();
            if (!val) {
                chatInput.setAttribute('dir', 'auto');
            } else {
                chatInput.setAttribute('dir', detectTextDirection(val, getSelectedLanguage() === 'ar' ? 'rtl' : 'ltr'));
            }
        });
        chatInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') handleSendMessage();
        });
    }

    window.sendQuickQuestion = function(qText) {
        if (chatInput && !sendingChatMessage) {
            chatInput.value = qText;
            handleSendMessage();
        }
    };

    // -------------------------------------------------------------
    // 5. SALEEM AI ROLEPLAY SCENARIOS ENGINE
    // -------------------------------------------------------------
    window.startAiScenario = function(scenarioKey) {
        const scenario = aiScenarios[scenarioKey];
        if (!scenario || !chatInput || sendingChatMessage) return;
        activeChatScenario = scenarioKey;
        localStorage.setItem('saleem_chat_scenario', scenarioKey);
        updateChatScenarioIndicator();
        chatInput.value = scenario.prompt;
        handleSendMessage();
    };

    safeInitSection('ai-agent', () => {
        loadChatHistory();
        refreshSaleemAgentHeader();
        updateChatScenarioIndicator();
    });

    // -------------------------------------------------------------
    // 6. CURATED EGYPTIAN PHRASES LIBRARY ENGINE (45 checked-in entries)
    // -------------------------------------------------------------
    // Safely prune deprecated cache partitions without touching user profile/progress data
    async function cleanupOldLearningCaches() {
        if (typeof window === 'undefined' || !('caches' in window)) return;
        try {
            const cacheKeys = await window.caches.keys();
            for (const key of cacheKeys) {
                if (key.startsWith('saleem-learning-') && key !== LEARNING_CACHE_NAME) {
                    await window.caches.delete(key).catch(() => {});
                    console.log(`[Dataset] Stale cache partition removed: ${key}`);
                }
            }
        } catch (e) {
            console.warn('[Dataset] Stale cache cleanup notice:', e?.message || e);
        }
    }
    cleanupOldLearningCaches();

    function isValidDatasetStructure(data, expectedKey) {
        if (!data || typeof data !== 'object') return false;
        if (expectedKey === 'phrases') {
            return Array.isArray(data.phrases) && data.phrases.length > 0;
        }
        return Array.isArray(data.lessons) && data.lessons.length > 0;
    }

    /**
     * High-speed Cache-First + Edge CDN dataset loader:
     * - L2 Cache Storage checked first (<15ms on repeat visits, zero network wait)
     * - Deduplicates concurrent in-flight requests for the same URL
     * - Standard HTTP / Edge CDN Brotli caching on network miss (no forced 'no-cache')
     * - Completely isolated, non-blocking background cache write (Cache.put errors NEVER break loading)
     * - Self-healing removal of corrupted cache entries
     */
    async function fetchLearningDatasetJson(path, expectedKey = 'lessons') {
        const url = `${path}${path.includes('?') ? '&' : '?'}v=${LEARNING_DATA_VERSION}`;
        if (inFlightDatasetRequests.has(url)) {
            return inFlightDatasetRequests.get(url);
        }

        const requestPromise = (async () => {
            // 1. Primary: Cache-First Lookup (instant <15ms local read)
            if (typeof window !== 'undefined' && 'caches' in window) {
                try {
                    const cache = await window.caches.open(LEARNING_CACHE_NAME);
                    const cachedResponse = await cache.match(url);
                    if (cachedResponse) {
                        try {
                            const cachedData = await cachedResponse.json();
                            if (isValidDatasetStructure(cachedData, expectedKey)) {
                                return cachedData;
                            }
                            throw new Error('Corrupted or invalid cache payload');
                        } catch (corruptErr) {
                            console.warn(`[Dataset] Removing corrupted cache entry for ${path}:`, corruptErr?.message);
                            await cache.delete(url).catch(() => {});
                        }
                    }
                } catch (cacheReadErr) {
                    console.warn(`[Dataset] Cache read skipped for ${path}:`, cacheReadErr?.message || cacheReadErr);
                }
            }

            // 2. Secondary: Edge CDN / Network Fetch with HTTP caching enabled
            try {
                const networkResponse = await fetch(url);
                if (networkResponse.ok) {
                    const parsedData = await networkResponse.json();
                    if (isValidDatasetStructure(parsedData, expectedKey)) {
                        // Background optional cache write — 100% isolated, non-blocking
                        if (typeof window !== 'undefined' && 'caches' in window) {
                            (async () => {
                                try {
                                    const cache = await window.caches.open(LEARNING_CACHE_NAME);
                                    const jsonBlob = new Blob([JSON.stringify(parsedData)], { type: 'application/json' });
                                    const cacheResponse = new Response(jsonBlob, {
                                        status: 200,
                                        statusText: 'OK',
                                        headers: { 'Content-Type': 'application/json', 'X-Saleem-Version': LEARNING_DATA_VERSION }
                                    });
                                    await cache.put(url, cacheResponse);
                                } catch (cachePutErr) {
                                    console.warn(`[Dataset] Optional cache write skipped for ${path}:`, cachePutErr?.message || cachePutErr);
                                }
                            })();
                        }
                        return parsedData;
                    }
                }
            } catch (networkErr) {
                console.warn(`[Dataset] Network fetch unavailable for ${path}:`, networkErr?.message || networkErr);
            }

            // 3. Direct fetch fallback without version query parameter
            try {
                const fallbackRes = await fetch(path);
                if (fallbackRes.ok) {
                    const fallbackData = await fallbackRes.json();
                    if (isValidDatasetStructure(fallbackData, expectedKey)) {
                        return fallbackData;
                    }
                }
            } catch (directErr) {
                console.warn(`[Dataset] Direct fetch failed for ${path}:`, directErr?.message || directErr);
            }

            throw new Error(`Failed to load dataset from cache and network: ${path}`);
        })().finally(() => {
            inFlightDatasetRequests.delete(url);
        });

        inFlightDatasetRequests.set(url, requestPromise);
        return requestPromise;
    }

    async function fetchLearningAsset(path) {
        const url = `${path}${path.includes('?') ? '&' : '?'}v=${LEARNING_DATA_VERSION}`;
        if (typeof window !== 'undefined' && 'caches' in window) {
            try {
                const cache = await window.caches.open(LEARNING_CACHE_NAME);
                const cached = await cache.match(url);
                if (cached) return cached;
            } catch (e) {}
        }
        try {
            const res = await fetch(url);
            if (res.ok) return res;
        } catch (e) {}
        return fetch(path);
    }

    const phrasesLibraryData = [
        // 🚨 EMERGENCY & SAFETY (50+)
        { eg: "لحقوني! (Laha'oony!)", en: "Help me!", cat: "emergency", lvl: "Beginner" },
        { eg: "اتصل بالإسعاف فورا (Ettasil bel-es'af fawran)", en: "Call the ambulance immediately!", cat: "emergency", lvl: "Beginner" },
        { eg: "في حريقة هنا! (Fee haree'a hena!)", en: "There is a fire here!", cat: "emergency", lvl: "Beginner" },
        { eg: "ضاع مني باسبوري (Daa' minny passporthy)", en: "I lost my passport!", cat: "emergency", lvl: "Intermediate" },
        { eg: "محتاج دكتور حالا (Mehtaaj doctor halan)", en: "I need a doctor right now!", cat: "emergency", lvl: "Beginner" },
        { eg: "النجدة! (El-Nagda!)", en: "Police Help! (Hotline 122)", cat: "emergency", lvl: "Beginner" },
        { eg: "الحقوني يا ناس! (Elha'oony ya nas!)", en: "Help me people!", cat: "emergency", lvl: "Beginner" },
        { eg: "أنا تايه في الشارع (Ana tayeh fe el-share'a)", en: "I am lost in the street.", cat: "emergency", lvl: "Beginner" },
        { eg: "حرامي! مسك حرامي! (Haramy! Mesek haramy!)", en: "Thief! Catch the thief!", cat: "emergency", lvl: "Beginner" },
        { eg: "ابعد عني لو سمحت (Eb'ed anny law samaht)", en: "Stay away from me please!", cat: "emergency", lvl: "Beginner" },

        // 📋 ADMINISTRATIVE & REFUGEE RIGHTS
        { eg: "معايا كارت الإقامة الأصفر (Ma'aya kart el-eqama el-asfar)", en: "I have the UNHCR Yellow Registration Card.", cat: "admin", lvl: "Intermediate" },
        { eg: "عايز أجدد الإقامة في العباسية (Ayiz agadded el-eqama fe El-Abbasiya)", en: "I want to renew my residency at Abbasiya Immigration.", cat: "admin", lvl: "Intermediate" },
        { eg: "أين مكتب المفوضية؟ (Ayna maktab el-mofawadiya?)", en: "Where is the UNHCR Office in 6th of October?", cat: "admin", lvl: "Beginner" },
        { eg: "عايز أعمل عقد إيجار موثق (Ayiz a'amel aqd igar mowathaq)", en: "I need an officially stamped rental lease agreement.", cat: "admin", lvl: "Advanced" },
        { eg: "محتاج ورقة إثبات سكن (Mehtaaj wara'at ethbat sakan)", en: "I need a proof of address document.", cat: "admin", lvl: "Intermediate" },
        { eg: "هل ده قانوني هنا؟ (Hal da qanoony hena?)", en: "Is this legal here in Egypt?", cat: "admin", lvl: "Intermediate" },
        { eg: "عايز أقدم لولادي في المدرسة (Ayiz aqaddem le welady fe el-madrasa)", en: "I want to enroll my children in school.", cat: "admin", lvl: "Advanced" },
        { eg: "أنا لاجئ مسجل رسميا (Ana lage'a mosaggal rasmiyan)", en: "I am an officially registered refugee.", cat: "admin", lvl: "Intermediate" },

        // 🏠 MARKET, SHOPPING & TRANSPORT
        { eg: "بكام ده يا باشا؟ (Bikam da ya basha?)", en: "How much is this, sir?", cat: "shopping", lvl: "Beginner" },
        { eg: "آخر كلام كام؟ (Aakhir kalam kam?)", en: "What is your final best price?", cat: "shopping", lvl: "Intermediate" },
        { eg: "غالي قوي، خفض شوية (Ghaali awi, khaft shwaya)", en: "Too expensive, lower the price a bit!", cat: "shopping", lvl: "Beginner" },
        { eg: "على جنب يا اسطى هنا (Ala gamb ya osta hena)", en: "Drop me off right here driver!", cat: "shopping", lvl: "Beginner" },
        { eg: "محطة مترو أنفاق (Mahattat metro anfaq)", en: "Subway/Metro station", cat: "shopping", lvl: "Beginner" },
        { eg: "عايز تذكرتين للمترو (Ayiz tazkarteen lel-metro)", en: "I want two metro tickets.", cat: "shopping", lvl: "Beginner" },
        { eg: "الميكروباص ده رايح رمسيس؟ (El-microbus da rayeh Ramses?)", en: "Is this microbus going to Ramses Square?", cat: "shopping", lvl: "Intermediate" },
        { eg: "شغل العداد يا فندم (Shaggal el-addad ya fandim)", en: "Please turn on the taxi meter, sir.", cat: "shopping", lvl: "Intermediate" },
        { eg: "عندك خضار طازة؟ (Aandak khodar taza?)", en: "Do you have fresh vegetables?", cat: "shopping", lvl: "Beginner" },
        { eg: "هات كيلو طماطم (Hat kilo tamatem)", en: "Give me 1 kg of tomatoes.", cat: "shopping", lvl: "Beginner" },

        // 🏥 HEALTHCARE & HOSPITALS
        { eg: "بطني بتوجعني قوي (Batny betwg'any awi)", en: "My stomach hurts very much.", cat: "health", lvl: "Beginner" },
        { eg: "عندي صداع وسخونية (Aandy sda'a wa skhoneya)", en: "I have a headache and a fever.", cat: "health", lvl: "Beginner" },
        { eg: "أقرب صيدلية فين؟ (A'qrab saydaleya feen?)", en: "Where is the nearest pharmacy?", cat: "health", lvl: "Beginner" },
        { eg: "عايز مسكن للألم (Ayiz mosakken lel-alam)", en: "I need a painkiller.", cat: "health", lvl: "Beginner" },
        { eg: "مستشفى القصر العيني طوارئ (Mostashfa El-Qasr El-Ainy taware'a)", en: "Kasr Al-Ainy Emergency Hospital", cat: "health", lvl: "Intermediate" },
        { eg: "عندي حساسية من الدوا (Aandy hasaseya min el-dawa)", en: "I am allergic to this medication.", cat: "health", lvl: "Advanced" },
        { eg: "ممكن قياس ضغط الدم؟ (Momkin qeyas daght el-dam?)", en: "Can you measure my blood pressure?", cat: "health", lvl: "Intermediate" },

        // ⚖️ LEGAL SCRIPTS & POLICE INTERACTION
        { eg: "أنا طالب حماية دولية (Ana taleb hemaya dawleya)", en: "I am seeking international refugee protection.", cat: "legal", lvl: "Advanced" },
        { eg: "محتاج محامي حقوقي (Mehtaaj mohamy hoqoqy)", en: "I need a human rights legal aid lawyer.", cat: "legal", lvl: "Advanced" },
        { eg: "معايا خطة المساعدة القانونية StARS (Ma'aya khetat el-mosa'ada el-qanooneya StARS)", en: "I am linked with StARS legal assistance.", cat: "legal", lvl: "Advanced" },
        { eg: "اتصل بمكتب المساعدة القانونية (Ettasil be-maktab el-mosa'ada el-qanooneya)", en: "Call the legal assistance hotline.", cat: "legal", lvl: "Intermediate" },

        // 💬 CULTURAL ETIQUETTE & GREETINGS
        { eg: "صباح الفل يا غالي (Sabah el-ful ya ghaali)", en: "Beautiful morning, my friend!", cat: "culture", lvl: "Beginner" },
        { eg: "مساء القشطة (Masaa el-qishta)", en: "Lovely evening!", cat: "culture", lvl: "Beginner" },
        { eg: "ربنا يخليك ويبارك فيك (Rabbena yekhalleek wa yebarek feek)", en: "May God bless & keep you!", cat: "culture", lvl: "Beginner" },
        { eg: "تسلم إيدك (Teslam eedak)", en: "Bless your hands! (Thank you for food/work)", cat: "culture", lvl: "Beginner" },
        { eg: "بالهنا والشفا (Bel-hana wal-shefa)", en: "Bon appétit / Enjoy your meal!", cat: "culture", lvl: "Beginner" },
        { eg: "نورت مصر يا طيب (Nawwart Masr ya tayyib)", en: "You have brightened Egypt, kind friend!", cat: "culture", lvl: "Beginner" }
    ];

    const phrasesGrid = document.getElementById('phrases-library-grid');
    const phraseCategoryChips = document.getElementById('phrase-category-chips');
    const phraseSearchInput = document.getElementById('phrase-library-search');

    async function loadPhrasesLibrary() {
        try {
            const data = await fetchLearningDatasetJson('/data/phrases_45.json', 'phrases');
            if (Array.isArray(data?.phrases) && data.phrases.length === 45) {
                phrasesLibraryData.splice(0, phrasesLibraryData.length, ...data.phrases);
                renderPhrasesLibraryUI();
            }
        } catch (error) {
            console.warn('Phrase dataset network/cache unavailable; keeping the checked-in source list.', error?.message || error);
        }
    }

    function renderPhrasesLibraryUI(selectedCat = 'all', searchQuery = '') {
        if (!phrasesGrid) return;
        phrasesGrid.innerHTML = '';

        let filtered = phrasesLibraryData;
        if (selectedCat !== 'all') {
            filtered = filtered.filter(p => p.cat === selectedCat);
        }
        if (searchQuery.trim().length > 0) {
            const q = searchQuery.toLowerCase().trim();
            const lang = getSelectedLanguage();
            filtered = filtered.filter(p => p.eg.toLowerCase().includes(q) || (lang === 'en' ? p.en.toLowerCase().includes(q) : Boolean(p[`translation_${lang}`]) && p[`translation_${lang}`].toLowerCase().includes(q)));
        }

        if (!filtered.length) phrasesGrid.textContent = learningControlText('empty');
        filtered.forEach(item => {
            const card = document.createElement('div');
            card.className = 'card';
            card.style.padding = '12px 14px';
            card.style.margin = '0';
            card.style.background = 'var(--bg-dark)';
            card.style.border = '1px solid var(--glass-border)';

            const selectedLanguage = getSelectedLanguage();
            const selectedPhraseTranslation = selectedLanguage === 'en'
                ? item.en
                : selectedLanguage === 'ar'
                    ? ''
                    : item[`translation_${selectedLanguage}`] || '';
            const localizedCategory = selectedLanguage === 'en'
                ? item.cat
                : selectedLanguage === 'ar'
                    ? item.cat
                    : item[`category_${selectedLanguage}`] || '';
            const localizedLevel = selectedLanguage === 'en'
                ? item.lvl
                : selectedLanguage === 'ar'
                    ? item.lvl
                    : item[`level_${selectedLanguage}`] || '';
            card.innerHTML = `
                <div style="display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 6px;">
                    <span class="tag" style="font-size: 9px; padding: 2px 6px; border-color: var(--warm-sand); color: var(--warm-sand);">${escapeHtml(localizedCategory)} · ${escapeHtml(localizedLevel)}</span>
                    <button class="icon-btn" type="button" aria-label="${escapeHtml(item.eg)}" style="padding: 4px;">
                        <i class="fa-solid fa-volume-high" style="color: var(--warm-sand); font-size: 13px;"></i>
                    </button>
                </div>
                <strong style="font-size: 15px; color: #fff; display: block; margin-bottom: 4px;">${escapeHtml(item.eg)}</strong>
                ${selectedPhraseTranslation ? `<p style="font-size: 12px; color: var(--emerald); margin: 0; line-height: 1.4;">${escapeHtml(selectedPhraseTranslation)}</p>` : ''}
            `;
            card.querySelector('button').addEventListener('click', () => speakText(item.eg, 'ar-EG'));
            phrasesGrid.appendChild(card);
        });
    }

    if (phrasesGrid) loadPhrasesLibrary();

    if (phraseCategoryChips) {
        phraseCategoryChips.querySelectorAll('.chip-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                phraseCategoryChips.querySelectorAll('.chip-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const cat = btn.getAttribute('data-cat');
                const query = phraseSearchInput ? phraseSearchInput.value : '';
                renderPhrasesLibraryUI(cat, query);
            });
        });
    }

    if (phraseSearchInput) {
        phraseSearchInput.addEventListener('input', (e) => {
            const activeBtn = phraseCategoryChips ? phraseCategoryChips.querySelector('.chip-btn.active') : null;
            const cat = activeBtn ? activeBtn.getAttribute('data-cat') : 'all';
            renderPhrasesLibraryUI(cat, e.target.value);
        });
    }

    renderPhrasesLibraryUI('all', '');

    // -------------------------------------------------------------
    // DUOLINGO DUAL-TRACK GAMIFIED LEARNING ENGINE (600 REAL LESSONS)
    // -------------------------------------------------------------
    function padShardUnit(unit) {
        return String(unit).padStart(2, '0');
    }

    function getDialectUnitMap(lang = getSelectedLanguage()) {
        let map = dialectUnitsByLang.get(lang);
        if (!map) {
            map = new Map();
            dialectUnitsByLang.set(lang, map);
        }
        return map;
    }

    function getDialectLessonMap(lang = getSelectedLanguage()) {
        let map = dialectLessonMapByLang.get(lang);
        if (!map) {
            map = new Map();
            dialectLessonMapByLang.set(lang, map);
        }
        return map;
    }

    function syncActiveDialectAliases(lang = getSelectedLanguage()) {
        const unitMap = getDialectUnitMap(lang);
        dialectUnits.clear();
        dialectLessons600.length = 0;
        for (const [u, lessons] of unitMap.entries()) {
            dialectUnits.set(u, lessons);
            dialectLessons600.push(...lessons);
        }
    }

    function applyActiveCultureAliases(entry) {
        if (!entry) {
            cultureLessonsData = [];
            culturePrerequisites.clear();
            cultureReviewOrigins.clear();
            return;
        }
        cultureLessonsData = entry.lessons;
        culturePrerequisites.clear();
        cultureReviewOrigins.clear();
        for (const [k, v] of entry.prerequisites.entries()) culturePrerequisites.set(k, v);
        for (const [k, v] of entry.reviewOrigins.entries()) cultureReviewOrigins.set(k, v);
    }

    async function loadDialectUnitForLanguage(unit, lang = getSelectedLanguage()) {
        const unitMap = getDialectUnitMap(lang);
        if (unitMap.has(unit)) {
            if (lang === getSelectedLanguage() && !dialectUnits.has(unit)) {
                dialectUnits.set(unit, unitMap.get(unit));
                dialectLessons600.push(...unitMap.get(unit));
            }
            return unitMap.get(unit);
        }

        let data;
        try {
            data = await fetchLearningDatasetJson(`/data/shards/dialect/${lang}/unit-${padShardUnit(unit)}.json`, 'lessons');
        } catch (shardErr) {
            try {
                data = await fetchLearningDatasetJson(`/api/lessons/dialect-unit/${unit}?lang=${encodeURIComponent(lang)}`, 'lessons');
            } catch (apiLangErr) {
                data = await fetchLearningDatasetJson(`/api/lessons/dialect-unit/${unit}`, 'lessons');
            }
        }

        if (Number.isFinite(data?.total) && data.total > 0) {
            dialectTotal = data.total;
        }
        const lessons = Array.isArray(data?.lessons) ? data.lessons : [];
        if (lessons.length && !unitMap.has(unit)) {
            unitMap.set(unit, lessons);
            const lessonMap = getDialectLessonMap(lang);
            for (const lesson of lessons) {
                lessonMap.set(Number(lesson.id), lesson);
            }
        }
        if (lang === getSelectedLanguage() && lessons.length && !dialectUnits.has(unit)) {
            dialectUnits.set(unit, lessons);
            dialectLessons600.push(...lessons);
        }
        return lessons;
    }

    async function loadCultureForLanguage(lang = getSelectedLanguage()) {
        if (cultureByLang.has(lang)) {
            const cachedEntry = cultureByLang.get(lang);
            if (lang === getSelectedLanguage() && cultureLessonsData !== cachedEntry.lessons) {
                applyActiveCultureAliases(cachedEntry);
            }
            return cachedEntry;
        }

        let data;
        try {
            data = await fetchLearningDatasetJson(`/data/shards/culture/${lang}.json`, 'lessons');
        } catch (shardErr) {
            data = await fetchLearningDatasetJson('/data/culture_lessons_100.json', 'lessons');
        }

        const lessons = Array.isArray(data?.lessons) ? data.lessons : [];
        const lessonMap = new Map();
        const prerequisites = new Map();
        const reviewOrigins = new Map();

        for (const lesson of lessons) {
            lessonMap.set(Number(lesson.id), lesson);
        }

        if (Array.isArray(data?.prerequisites) && Array.isArray(data?.reviewOrigins)) {
            for (const [id, prereq] of data.prerequisites) prerequisites.set(Number(id), Number(prereq));
            for (const [id, origin] of data.reviewOrigins) reviewOrigins.set(Number(id), Number(origin));
        } else {
            const firstAppearance = new Map();
            let previousCoreLesson = 0;
            for (const lesson of lessons) {
                const practice = (lesson.practice_test || []).map(({ question, options, answer }) => [question, options, answer]);
                const key = JSON.stringify([lesson.story_ar || lesson.story_en || '', practice]);
                const original = firstAppearance.get(key);
                prerequisites.set(lesson.id, original || previousCoreLesson);
                if (original) {
                    reviewOrigins.set(lesson.id, original);
                } else {
                    firstAppearance.set(key, lesson.id);
                    previousCoreLesson = lesson.id;
                }
            }
        }

        const entry = { lessons, lessonMap, prerequisites, reviewOrigins };
        cultureByLang.set(lang, entry);
        if (lang === getSelectedLanguage()) {
            applyActiveCultureAliases(entry);
            learningDataState.culture = lessons.length ? 'ready' : 'unavailable';
            updateLearningDatasetUI();
        }
        return entry;
    }

    function scheduleAdjacentUnitPrefetch(track, unit, lang = getSelectedLanguage()) {
        if (typeof window === 'undefined') return;
        if (typeof navigator !== 'undefined' && navigator.connection?.saveData) return;

        if (idlePrefetchHandle !== null) {
            if (idlePrefetchIsCallback && typeof window.cancelIdleCallback === 'function') {
                window.cancelIdleCallback(idlePrefetchHandle);
            } else {
                window.clearTimeout(idlePrefetchHandle);
            }
            idlePrefetchHandle = null;
        }

        const runPrefetch = () => {
            idlePrefetchHandle = null;
            const maxUnits = Math.ceil((dialectTotal || 600) / lessonUnitSize);
            if (track === 'dialect') {
                const nextU = unit + 1;
                const pNext = nextU <= maxUnits && !getDialectUnitMap(lang).has(nextU)
                    ? loadDialectUnitForLanguage(nextU, lang).catch(() => {})
                    : Promise.resolve();
                pNext.then(() => {
                    if (unit > 1 && !getDialectUnitMap(lang).has(unit - 1)) {
                        return loadDialectUnitForLanguage(unit - 1, lang).catch(() => {});
                    }
                }).then(() => {
                    if (!cultureByLang.has(lang)) {
                        return loadCultureForLanguage(lang).catch(() => {});
                    }
                });
            } else if (!getDialectUnitMap(lang).has(1)) {
                loadDialectUnitForLanguage(1, lang).catch(() => {});
            }
        };

        if (typeof window.requestIdleCallback === 'function') {
            idlePrefetchIsCallback = true;
            idlePrefetchHandle = window.requestIdleCallback(runPrefetch, { timeout: 1200 });
        } else {
            idlePrefetchIsCallback = false;
            idlePrefetchHandle = window.setTimeout(runPrefetch, 350);
        }
    }

    function ensureActiveTrackLanguageLoaded(lang = getSelectedLanguage()) {
        syncActiveDialectAliases(lang);
        applyActiveCultureAliases(cultureByLang.get(lang) || null);
        if (document.getElementById('duolingo-snake-view')) {
            showLessonUnit(currentTrack, currentLessonOffset);
        }
    }

    function learningControlText(key) {
        const labels = {
            en: { review: 'Review', retry: 'Try again', resume: 'Continue learning', previous: 'Previous unit', next: 'Next unit', lesson: 'Lesson number', completed: 'Completed', active: 'Available', locked: 'Locked', correct: 'Correct', incorrect: 'Incorrect', tryAgain: 'Try another answer', phrases: 'Egyptian phrase library', search: 'Search phrases', translate: 'Text to translate into Egyptian Arabic', empty: 'No matching phrases' },
            ar: { review: 'مراجعة', retry: 'حاول مرة أخرى', resume: 'تابع التعلّم', previous: 'الوحدة السابقة', next: 'الوحدة التالية', lesson: 'رقم الدرس', completed: 'مكتمل', active: 'متاح', locked: 'مغلق', correct: 'إجابة صحيحة', incorrect: 'إجابة غير صحيحة', tryAgain: 'جرّب إجابة أخرى', phrases: 'مكتبة العبارات المصرية', search: 'ابحث عن عبارة', translate: 'النص المراد ترجمته إلى اللهجة المصرية', empty: 'لا توجد عبارات مطابقة' },
            fr: { review: 'Révision', retry: 'Réessayer', resume: 'Reprendre', previous: 'Unité précédente', next: 'Unité suivante', lesson: 'Numéro de la leçon', completed: 'Terminée', active: 'Disponible', locked: 'Verrouillée', correct: 'Bonne réponse', incorrect: 'Réponse incorrecte', tryAgain: 'Essayez une autre réponse', phrases: 'Expressions égyptiennes', search: 'Rechercher une expression', translate: 'Texte à traduire en arabe égyptien', empty: 'Aucune expression trouvée' },
            am: { review: 'ክለሳ', retry: 'ደግመው ይሞክሩ', resume: 'መማር ይቀጥሉ', previous: 'ያለፈው ክፍል', next: 'ቀጣዩ ክፍል', lesson: 'የትምህርት ቁጥር', completed: 'ተጠናቋል', active: 'ይገኛል', locked: 'ተቆልፏል', correct: 'ትክክል', incorrect: 'ስህተት', tryAgain: 'ሌላ መልስ ይሞክሩ', phrases: 'የግብፅ ሐረጎች', search: 'ሐረጎችን ፈልጉ', translate: 'ወደ ግብፅ አረብኛ የሚተረጎም ጽሑፍ', empty: 'ተዛማጅ ሐረግ የለም' },
            so: { review: 'Dib-u-eegis', retry: 'Mar kale isku day', resume: 'Sii wad barashada', previous: 'Qaybtii hore', next: 'Qaybta xigta', lesson: 'Lambarka casharka', completed: 'La dhammeeyay', active: 'La heli karo', locked: 'Xiran', correct: 'Sax', incorrect: 'Khalad', tryAgain: 'Isku day jawaab kale', phrases: 'Weedhaha Masaarida', search: 'Raadi weedho', translate: 'Qoraalka loo turjumayo Carabiga Masar', empty: 'Weedho ku habboon lama helin' },
            ti: { review: 'ምኽላስ', retry: 'እንደገና ፈትን', resume: 'ምምሃር ቀጽል', previous: 'ዝሓለፈ ክፋል', next: 'ቀጻሊ ክፋል', lesson: 'ቁጽሪ ትምህርቲ', completed: 'ተዛዚሙ', active: 'ይርከብ', locked: 'ተዓጽዩ', correct: 'ቅኑዕ', incorrect: 'ጌጋ', tryAgain: 'ካልእ መልሲ ፈትን', phrases: 'ሓረጋት ግብጺ', search: 'ሓረጋት ድለ', translate: 'ናብ ዓረብኛ ግብጺ ዝትርጎም ጽሑፍ', empty: 'ዝሰማማዕ ሓረግ የለን' },
            sw: { review: 'Marudio', retry: 'Jaribu tena', resume: 'Endelea kujifunza', previous: 'Sehemu iliyotangulia', next: 'Sehemu inayofuata', lesson: 'Nambari ya somo', completed: 'Limekamilika', active: 'Linapatikana', locked: 'Limefungwa', correct: 'Sahihi', incorrect: 'Si sahihi', tryAgain: 'Jaribu jibu lingine', phrases: 'Misemo ya Misri', search: 'Tafuta misemo', translate: 'Maandishi ya kutafsiri kwa Kiarabu cha Misri', empty: 'Hakuna misemo inayolingana' },
            ha: { review: 'Bita', retry: 'Sake gwadawa', resume: 'Ci gaba da koyo', previous: 'Sashen da ya gabata', next: 'Sashe na gaba', lesson: 'Lambar darasi', completed: 'An kammala', active: 'Akwai', locked: 'A kulle', correct: 'Daidai', incorrect: 'Ba daidai ba', tryAgain: 'Gwada wata amsa', phrases: 'Jimlolin Masar', search: 'Nemo jimloli', translate: 'Rubutun da za a fassara zuwa Larabcin Masar', empty: 'Ba a sami jimla ba' },
            om: { review: 'Irra-deebii', retry: 'Irra deebi’ii yaali', resume: 'Barachuu itti fufi', previous: 'Kutaa darbe', next: 'Kutaa itti aanu', lesson: 'Lakkoofsa barnootaa', completed: 'Xumurame', active: 'Ni argama', locked: 'Cufame', correct: 'Sirrii', incorrect: 'Dogoggora', tryAgain: 'Deebii biraa yaali', phrases: 'Gaaleewwan Masrii', search: 'Gaaleewwan barbaadi', translate: 'Barruu gara Arabiffa Masriitti hiikamu', empty: 'Gaaleen walsimu hin jiru' },
        };
        return labels[getSelectedLanguage()][key];
    }

    function updateLearningDatasetUI() {
        const controls = {
            'btn-previous-unit': 'previous', 'btn-next-unit': 'next',
            'phrase-library-title': 'phrases', 'phrase-library-search-label': 'search',
        };
        Object.entries(controls).forEach(([id, key]) => {
            const element = document.getElementById(id);
            if (element) element.textContent = learningControlText(key);
        });
        document.getElementById('lesson-jump-input')?.setAttribute('aria-label', learningControlText('lesson'));
        const dialectCount = document.getElementById('dialect-lessons-count');
        const cultureCount = document.getElementById('culture-lessons-count');
        const cultureStatus = document.getElementById('culture-track-status');
        const jumpInput = document.getElementById('lesson-jump-input');
        const dialectLabel = document.getElementById('track-dialect-label');
        const cultureLabel = document.getElementById('track-culture-label');
        const streakLabel = document.getElementById('user-streak-label');

        const cultureTotal = cultureLessonsData.length;

        if (dialectCount) dialectCount.textContent = dialectTotal || 'Unavailable';
        if (cultureCount) cultureCount.textContent = cultureTotal || 'Unavailable';
        if (jumpInput) jumpInput.max = currentTrack === 'dialect' ? dialectTotal : cultureTotal;
        if (dialectLabel) dialectLabel.innerHTML = `${escapeHtml(getLanguageRuntimeText('trackDialect'))} (${dialectTotal || '—'} ${escapeHtml(getLanguageRuntimeText('lessonsLabel', getSelectedLanguage()))})`;
        if (cultureLabel) {
            const count = cultureTotal - cultureReviewOrigins.size;
            cultureLabel.textContent = `${getLanguageRuntimeText('trackCulture')} (${count || '—'} ${getLanguageRuntimeText('lessonsLabel')})`;
        }
        if (streakLabel) streakLabel.textContent = getLanguageRuntimeText('daysLabel');
        if (cultureStatus) {
            cultureStatus.innerHTML = cultureTotal
                ? `<i class="fa-solid fa-database"></i> ${escapeHtml(getLanguageRuntimeText('datasetAvailable'))}`
                : escapeHtml(getLanguageRuntimeText(learningDataState.culture === 'unavailable' ? 'datasetUnavailable' : 'loadingDataset'));
            cultureStatus.style.borderColor = cultureTotal ? 'var(--emerald)' : 'var(--coral)';
            cultureStatus.style.color = cultureTotal ? 'var(--emerald)' : 'var(--coral)';
        }
        const titleEl = document.getElementById('current-track-title');
        if (titleEl) titleEl.innerHTML = `<i class="fa-solid fa-route text-gold"></i> <span>${escapeHtml(getLearningTrackTitle(currentTrack))}</span>`;
    }

    function getTrackTotal(track = currentTrack) {
        return track === 'dialect' ? dialectTotal : cultureLessonsData.length;
    }

    function nextLesson(track) {
        const completed = track === 'dialect' ? getCompletedDialectLessons() : getCompletedCultureLessons();
        if (track === 'culture' && cultureLessonsData.length) {
            return cultureLessonsData.find(lesson => !cultureReviewOrigins.has(lesson.id) && !completed.includes(lesson.id))?.id;
        }
        let id = 1;
        const total = getTrackTotal(track);
        while (id <= total && completed.includes(id)) id++;
        return id <= total ? id : undefined;
    }

    async function showLessonUnit(track, id) {
        currentLessonOffset = id;
        const unit = Math.ceil(id / lessonUnitSize);
        const lang = getSelectedLanguage();

        if (track === 'dialect') {
            syncActiveDialectAliases(lang);
            if (dialectUnits.has(unit)) {
                learningDataState.dialect = 'ready';
                renderDuolingoSnakePath();
                scheduleAdjacentUnitPrefetch('dialect', unit, lang);
                return;
            }
        } else if (cultureByLang.has(lang)) {
            applyActiveCultureAliases(cultureByLang.get(lang));
            learningDataState.culture = cultureLessonsData.length ? 'ready' : 'unavailable';
            renderDuolingoSnakePath();
            scheduleAdjacentUnitPrefetch('culture', unit, lang);
            return;
        }

        learningDataState[track] = 'loading';
        renderDuolingoSnakePath();
        try {
            if (track === 'dialect') {
                await loadDialectUnitForLanguage(unit, lang);
            } else {
                await loadCultureForLanguage(lang);
            }
        } catch (error) {
            console.warn('Unable to load lesson unit:', error.message);
        }
        if (currentTrack !== track || currentLessonOffset !== id) return;
        const ready = track === 'culture' ? cultureLessonsData.length > 0 : dialectUnits.has(unit);
        learningDataState[track] = ready ? 'ready' : 'unavailable';
        renderDuolingoSnakePath();
        if (ready) {
            scheduleAdjacentUnitPrefetch(track, unit, lang);
        }
    }

    previousUnit?.addEventListener('click', () => showLessonUnit(currentTrack, (Math.ceil(currentLessonOffset / lessonUnitSize) - 2) * lessonUnitSize + 1));
    nextUnit?.addEventListener('click', () => showLessonUnit(currentTrack, Math.ceil(currentLessonOffset / lessonUnitSize) * lessonUnitSize + 1));

    function jumpToLesson() {
        const lesson = Number(inputJump.value);
        const total = getTrackTotal();
        if (!Number.isInteger(lesson) || lesson < 1 || lesson > total) {
            jumpStatus.textContent = `${learningControlText('lesson')}: 1–${total}`;
            inputJump.setAttribute('aria-invalid', 'true');
            inputJump.focus();
            return;
        }
        inputJump.removeAttribute('aria-invalid');
        jumpStatus.textContent = '';
        const track = currentTrack;
        showLessonUnit(track, lesson).then(() => {
            if (currentTrack === track && inputJump.valueAsNumber === lesson) {
                document.querySelector(`[data-lesson-id="${lesson}"]`)?.focus();
            }
        });
    }

    btnJump?.addEventListener('click', jumpToLesson);
    inputJump?.addEventListener('keydown', event => {
        if (event.key === 'Enter') jumpToLesson();
    });
    continueLearning?.addEventListener('click', async () => {
        const track = currentTrack;
        const lesson = resumableLesson(track) || nextLesson(track);
        if (!lesson) return;
        await showLessonUnit(track, lesson);
        if (currentTrack === track && currentLessonOffset === lesson && learningDataState[track] === 'ready') {
            document.querySelector(`[data-lesson-id="${lesson}"]`)?.click();
        }
    });
    learningReminderContinue?.addEventListener('click', () => continueLearning?.click());
    learningReminderDismiss?.addEventListener('click', () => {
        localStorage.setItem(learningReminderStorageKey(), learningDay());
        refreshLearningReminder();
        continueLearning?.focus();
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) refreshLearningReminder();
    });

    function selectLearningTrack(track) {
        currentTrack = track;
        btnTrackDialect?.classList.toggle('active', track === 'dialect');
        btnTrackCulture?.classList.toggle('active', track === 'culture');
        btnTrackDialect?.setAttribute('aria-pressed', String(track === 'dialect'));
        btnTrackCulture?.setAttribute('aria-pressed', String(track === 'culture'));
        if (inputJump) {
            inputJump.value = '';
            inputJump.removeAttribute('aria-invalid');
        }
        if (jumpStatus) jumpStatus.textContent = '';
        showLessonUnit(track, nextLesson(track) || 1).then(() => {
            if (currentTrack === track && currentLessonOffset === 1 && nextLesson(track) > 1) {
                showLessonUnit(track, nextLesson(track));
            }
        });
        const activeLang = getSelectedLanguage();
        if (track === 'dialect' && !cultureByLang.has(activeLang)) {
            loadCultureForLanguage(activeLang).catch(() => {
                if (!cultureLessonsData.length) {
                    learningDataState.culture = 'unavailable';
                    updateLearningDatasetUI();
                }
            });
        }
    }

    btnTrackDialect?.addEventListener('click', () => selectLearningTrack('dialect'));
    btnTrackCulture?.addEventListener('click', () => selectLearningTrack('culture'));
    safeInitSection('learning-hub', () => {
        if (btnTrackDialect) selectLearningTrack(localStorage.getItem('saleem_learning_last_lesson')?.startsWith('culture:') ? 'culture' : 'dialect');
    });

    function getCompletedDialectLessons() {
        try {
            return JSON.parse(localStorage.getItem('saleem_completed_dialect_lessons') || '[]');
        } catch (e) {
            return [];
        }
    }

    function getCompletedCultureLessons() {
        try {
            return JSON.parse(localStorage.getItem('saleem_completed_culture_lessons') || '[]');
        } catch (e) {
            return [];
        }
    }

    function learningDay(offset = 0) {
        const today = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
        }).formatToParts(new Date());
        const parts = Object.fromEntries(today.map(({ type, value }) => [type, Number(value)]));
        return new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offset)).toISOString().slice(0, 10);
    }

    function getLearningStreak() {
        const lastDay = localStorage.getItem('saleem_learning_day');
        return lastDay && lastDay !== learningDay() && lastDay !== learningDay(-1)
            ? 0 : Number(localStorage.getItem('saleem_user_streak') || 0);
    }

    function learningReminderStorageKey() {
        const learner = localStorage.getItem('saleem_user_id') || 'guest';
        return `saleem_learning_reminder_dismissed:${learner}`;
    }

    function refreshLearningReminder() {
        if (!learningReminder || !continueLearning) return;
        const today = learningDay();
        learningReminder.hidden = continueLearning.disabled ||
            localStorage.getItem('saleem_learning_day') === today ||
            localStorage.getItem(learningReminderStorageKey()) === today;
        if (learningReminder.hidden) return;

        const copy = {
            en: ['Ready for your next lesson? A little practice today can help you reach your learning goals.', 'Dismiss for today'],
            ar: ['جاهز للدرس التالي؟ قليل من التدريب اليوم يساعدك على تحقيق أهدافك.', 'إخفاء لليوم'],
            fr: ['Prêt pour la prochaine leçon ? Un peu de pratique aujourd’hui vous rapproche de vos objectifs.', 'Masquer pour aujourd’hui'],
            so: ['Ma diyaar u tahay casharka xiga? Tababar yar maanta ayaa kuu dhoweynaya yoolalkaaga.', 'Qari maanta'],
            am: ['ለሚቀጥለው ትምህርት ዝግጁ ነዎት? ዛሬ ትንሽ ልምምድ ወደ ግብዎ ያቀርብዎታል።', 'ለዛሬ ደብቅ'],
            ti: ['ንዝቕጽል ትምህርቲ ድሉው ዲኻ? ሎሚ ቁሩብ ልምምድ ናብ ዕላማኻ የቕርበካ።', 'ንሎሚ ሕባእ'],
            sw: ['Uko tayari kwa somo linalofuata? Mazoezi kidogo leo yatakusaidia kufikia malengo yako.', 'Ficha kwa leo'],
            ha: ['Ka shirya don darasi na gaba? Ɗan atisaye yau zai taimaka maka ka cimma burinka.', 'Ɓoye na yau'],
            om: ['Barnoota itti aanuuf qophoofteettaa? Shaakalli xiqqaan har’aa galma keetti si dhiheessa.', 'Har’a dhoksi'],
        };
        const [message, dismiss] = copy[getSelectedLanguage()] || copy.en;
        const name = getCleanUserFirstName();
        learningReminderMessage.textContent = name ? `\u2068${name}\u2069, ${message}` : message;
        learningReminderContinue.textContent = learningControlText('resume');
        learningReminderDismiss.textContent = dismiss;
    }

    function recordLearningDay() {
        const today = learningDay();
        if (localStorage.getItem('saleem_learning_day') === today) return;
        localStorage.setItem('saleem_user_streak', String(getLearningStreak() + 1));
        localStorage.setItem('saleem_learning_day', today);
    }

    function persistLocalProgressBackup() {
        const payload = {
            id: 'learning_progress',
            dialect: getCompletedDialectLessons(),
            culture: getCompletedCultureLessons(),
            xp: parseInt(localStorage.getItem('saleem_user_xp') || '0', 10) || 0,
            streak: getLearningStreak(),
            learningDay: localStorage.getItem('saleem_learning_day') || '',
            lastLesson: localStorage.getItem('saleem_learning_last_lesson') || '',
            updatedAt: new Date().toISOString(),
        };
        openSaleemIndexedDB((db) => {
            if (!db.objectStoreNames.contains('profiles')) return;
            const tx = db.transaction('profiles', 'readwrite');
            tx.objectStore('profiles').put(payload);
        });
    }

    function restoreLocalProgressFromIndexedDB() {
        openSaleemIndexedDB((db) => {
            if (!db.objectStoreNames.contains('profiles')) return;
            const tx = db.transaction('profiles', 'readonly');
            const getReq = tx.objectStore('profiles').get('learning_progress');
            getReq.onsuccess = () => {
                const backup = getReq.result;
                if (!backup) return;
                const mergedDialect = Array.from(new Set([...getCompletedDialectLessons(), ...(backup.dialect || [])])).sort((a, b) => a - b);
                const mergedCulture = Array.from(new Set([...getCompletedCultureLessons(), ...(backup.culture || [])])).sort((a, b) => a - b);
                localStorage.setItem('saleem_completed_dialect_lessons', JSON.stringify(mergedDialect));
                localStorage.setItem('saleem_completed_culture_lessons', JSON.stringify(mergedCulture));
                const localXP = parseInt(localStorage.getItem('saleem_user_xp') || '0', 10) || 0;
                if ((backup.xp || 0) > localXP) {
                    localStorage.setItem('saleem_user_xp', String(backup.xp));
                }
                if (!localStorage.getItem('saleem_learning_day') && backup.learningDay) {
                    localStorage.setItem('saleem_learning_day', backup.learningDay);
                    localStorage.setItem('saleem_user_streak', String(backup.streak || 0));
                }
                updateLocalLearningStats();
                renderDuolingoSnakePath();
            };
        });
    }

    async function syncTrackLessonCompletionToServer(track, lessonId, score = 0, xpEarned = 0) {
        persistLocalProgressBackup();
        if (!API.getToken()) return;
        try {
            await API.fetch('/lessons/track-progress', {
                method: 'POST',
                body: JSON.stringify({
                    track,
                    lesson_id: Number(lessonId),
                    score: Number(score) || 0,
                    xp_earned: Number(xpEarned) || 0,
                    learning_day: learningDay(),
                }),
            });
        } catch (err) {
            console.warn('Cloud lesson progress sync queued locally:', err?.message || err);
        }
    }

    async function syncLearningProgressFromServer() {
        if (!API.getToken()) return;
        try {
            const data = await API.fetch('/user/progress');
            const serverDialect = Array.isArray(data?.track_progress?.dialect) ? data.track_progress.dialect.map(Number).filter(Number.isSafeInteger) : [];
            const serverCulture = Array.isArray(data?.track_progress?.culture) ? data.track_progress.culture.map(Number).filter(Number.isSafeInteger) : [];
            const localDialect = getCompletedDialectLessons().map(Number).filter(Number.isSafeInteger);
            const localCulture = getCompletedCultureLessons().map(Number).filter(Number.isSafeInteger);

            const mergedDialect = Array.from(new Set([...localDialect, ...serverDialect])).sort((a, b) => a - b);
            const mergedCulture = Array.from(new Set([...localCulture, ...serverCulture])).sort((a, b) => a - b);

            localStorage.setItem('saleem_completed_dialect_lessons', JSON.stringify(mergedDialect));
            localStorage.setItem('saleem_completed_culture_lessons', JSON.stringify(mergedCulture));

            const serverXP = Number(data?.streak?.xp_points || 0);
            const localXP = parseInt(localStorage.getItem('saleem_user_xp') || '0', 10) || 0;
            if (serverXP > localXP) {
                localStorage.setItem('saleem_user_xp', String(serverXP));
            }
            const serverStreak = Number(data?.streak?.current_streak || 0);
            if (serverStreak > getLearningStreak()) {
                localStorage.setItem('saleem_user_streak', String(serverStreak));
                if (data?.streak?.last_activity_date) {
                    localStorage.setItem('saleem_learning_day', data.streak.last_activity_date);
                }
            }

            persistLocalProgressBackup();
            updateLocalLearningStats();
            renderDuolingoSnakePath();

            // Push any local-only completions up to the cloud DB
            const serverDialectSet = new Set(serverDialect);
            const serverCultureSet = new Set(serverCulture);
            for (const id of localDialect) {
                if (!serverDialectSet.has(id)) {
                    syncTrackLessonCompletionToServer('dialect', id, 100, 200);
                }
            }
            for (const id of localCulture) {
                if (!serverCultureSet.has(id)) {
                    syncTrackLessonCompletionToServer('culture', id, 100, 150);
                }
            }
        } catch (err) {
            console.warn('Learning progress cloud hydration offline:', err?.message || err);
        }
    }

    restoreLocalProgressFromIndexedDB();

    function updateLocalLearningStats() {
        const dialectCompleted = getCompletedDialectLessons();
        const cultureCompleted = getCompletedCultureLessons();
        const wordsLearned = dialectCompleted.length * 10;
        const phrasesMastered = wordsLearned;
        const xp = parseInt(localStorage.getItem('saleem_user_xp') || '0', 10) || 0;
        const currentStreak = getLearningStreak();
        const level = xp >= 1000 ? ['3', 'Advanced'] : xp >= 500 ? ['2', 'Intermediate'] : ['1', 'Beginner'];
        const wordsEl = document.getElementById('stat-words-learned');
        const phrasesEl = document.getElementById('stat-phrases-mastered');
        const streakEl = document.getElementById('stat-streak-days');
        const levelEl = document.getElementById('stat-level');
        const levelLabelEl = document.getElementById('stat-level-label');
        const headerStreakEl = document.getElementById('user-streak-count');
        const headerXpEl = document.getElementById('user-xp-count');
        if (wordsEl) wordsEl.textContent = String(wordsLearned);
        if (phrasesEl) phrasesEl.textContent = String(phrasesMastered);
        if (streakEl) streakEl.textContent = `🔥 ${currentStreak} ${getLanguageRuntimeText('daysLabel')}`;
        if (levelEl) levelEl.textContent = `${getSelectedLanguage() === 'en' ? 'Level' : 'المستوى'} ${level[0]}`;
        if (levelLabelEl) levelLabelEl.textContent = level[1];
        if (headerStreakEl) headerStreakEl.textContent = String(currentStreak);
        if (headerXpEl) headerXpEl.textContent = xp.toLocaleString();
        refreshLearningReminder();
        return cultureCompleted.length;
    }

    function getLearningTrackTitle(track, lang = getSelectedLanguage()) {
        const label = getLearningUiText(track === 'dialect' ? 'progressionDialect' : 'progressionCulture', lang);
        const reviews = track === 'culture' ? cultureReviewOrigins.size : 0;
        const count = getTrackTotal(track) - reviews;
        const units = `${count || '—'} ${getLearningUiText('lessons', lang)}`;
        return `${label} (${units}${reviews ? ` · ${learningControlText('review')} ${reviews}` : ''})`;
    }

    function getLocalizedLessonTitle(lesson, id, lang = getSelectedLanguage()) {
        if (lang === 'en') return lesson.title_en || `${getLearningUiText('lesson', lang)} ${id}`;
        if (lang === 'ar') return lesson.title_ar || `${getLearningUiText('lesson', lang)} ${id}`;
        return `${getLearningUiText('lesson', lang)} ${id}`;
    }

    // Render Duolingo Curved Snake Path for 600 Lessons (Zero Initial State)
    function renderDuolingoSnakePath() {
        const container = document.getElementById('duolingo-snake-view');
        if (!container) return;

        let html = '';
        const userXP = parseInt(localStorage.getItem('saleem_user_xp') || '0');
        const userStreak = getLearningStreak();
        const completed = currentTrack === 'dialect' ? getCompletedDialectLessons() : getCompletedCultureLessons();
        const unit = Math.ceil(currentLessonOffset / lessonUnitSize);
        const start = (unit - 1) * lessonUnitSize;
        const lessons = currentTrack === 'dialect'
            ? dialectUnits.get(unit)
            : cultureLessonsData.slice(start, start + lessonUnitSize);
        const state = learningDataState[currentTrack];
        if (continueLearning) continueLearning.disabled = state !== 'ready' || !(resumableLesson(currentTrack) || nextLesson(currentTrack));
        updateLessonStartLabel();
        refreshLearningReminder();
        if (btnJump) btnJump.disabled = !getTrackTotal();
        if (previousUnit) previousUnit.disabled = unit <= 1;
        if (nextUnit) nextUnit.disabled = unit * lessonUnitSize >= getTrackTotal();

        if (!lessons?.length) {
            const streakEl = document.getElementById('user-streak-count');
            const xpEl = document.getElementById('user-xp-count');
            if (streakEl) streakEl.innerText = userStreak;
            if (xpEl) xpEl.innerText = userXP.toLocaleString();
            const message = state === 'unavailable' ? 'datasetUnavailable' : 'loadingDataset';
            container.innerHTML = `<p role="status">${escapeHtml(getLanguageRuntimeText(message))}</p>`;
            if (state === 'unavailable') {
                const retry = document.createElement('button');
                retry.className = 'btn btn-outline';
                retry.textContent = learningControlText('retry');
                retry.addEventListener('click', () => showLessonUnit(currentTrack, currentLessonOffset));
                container.append(retry);
            }
            updateLearningDatasetUI();
            return;
        }

        const offsets = [0, 70, 120, 70, 0, -70, -120, -70, 0, 60];
        for (const lesson of lessons) {
            const id = Number(lesson.id);
            const reviewOf = currentTrack === 'culture' ? cultureReviewOrigins.get(id) : lesson.review;
            const prerequisite = currentTrack === 'culture' ? culturePrerequisites.get(id) : id - 1;
            const status = completed.includes(id) ? 'completed'
                : !prerequisite || completed.includes(prerequisite) ? 'active' : 'locked';
            const icon = { completed: 'fa-check', active: currentTrack === 'dialect' ? 'fa-comments' : 'fa-landmark', locked: 'fa-lock' }[status];
            const lessonTitle = getLocalizedLessonTitle(lesson, id);
            const title = escapeHtml(reviewOf ? `${learningControlText('review')} · ${lessonTitle}` : lessonTitle);
            html += `
                <button type="button" class="duolingo-snake-node ${status}" data-lesson-id="${id}"
                    aria-label="${title} — ${escapeHtml(learningControlText(status))}"
                    aria-disabled="${status === 'locked'}" style="--lesson-offset: ${offsets[(id - 1) % offsets.length]}px;">
                    <i class="fa-solid ${icon}" aria-hidden="true"></i>
                    <span class="node-label">${title}</span>
                </button>`;
        }

        container.innerHTML = html;
        container.querySelectorAll('[data-lesson-id]').forEach(button => {
            button.addEventListener('click', () => {
                if (button.getAttribute('aria-disabled') === 'true') return;
                const id = Number(button.dataset.lessonId);
                if (currentTrack === 'dialect') window.openDialectLessonModal(id);
                else window.openCultureLessonModal(id);
            });
        });

        const trackTitle = document.getElementById('current-track-title');
        if (trackTitle) {
            trackTitle.innerHTML = `<i class="fa-solid fa-route text-gold"></i> <span>${escapeHtml(getLearningTrackTitle(currentTrack))}</span>`;
        }
        updateLearningDatasetUI();

        // Update streak & XP displays
        const streakEl = document.getElementById('user-streak-count');
        const xpEl = document.getElementById('user-xp-count');
        if (streakEl) streakEl.innerText = userStreak;
        if (xpEl) xpEl.innerText = userXP.toLocaleString();

        updateLocalLearningStats();
    }

    // Resolve only records from the checked-in dataset. Missing content stays missing.
    // INTERACTIVE 2-STEP DUOLINGO LESSON (10 WORDS + 20 QUIZ QUESTIONS)
    // -------------------------------------------------------------
    // Multilingual Adaptation Engine for Lessons & Quizzes
    function getMultilingualLessonText(key, params = {}) {
        const lang = getSelectedLanguage();

        const translations = {
            en: {
                step1_header: `Lesson ${params.lessonId}: Step 1 - Study Words (${params.wordIdx + 1} / 10)`,
                word_count: `Word ${params.wordIdx + 1} of 10`,
                spoken_pron: `🗣️ Spoken Pronunciation:`,
                meaning_label: `Meaning in Your Selected Language:`,
                usage_example: `Real Usage Example:`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> Previous Word`,
                next_word: `Next Word <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `Start 20-Question Practice Quiz <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `Lesson ${params.lessonId}: Step 2 - 20 Practice Questions`,
                question_count: `Question ${params.quizIdx + 1} of 20`,
                q1_text: `What is the meaning of the Egyptian Arabic phrase: '${params.word}'?`,
                q2_text: `Select the correct Egyptian Arabic phrase for: '${params.english}'`,
                explanation_text: `'${params.word}' in Egyptian Arabic means: '${params.english}' (Spoken pronunciation: ${params.pron}).`,
                correct_ans: `🎉 Correct Answer! (+10 XP)`,
                incorrect_ans: `❌ Incorrect! Try again.`,
                next_q: `Next Question <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `Congratulations! Lesson ${params.lessonId} Mastered!`,
                summary_sub: `You studied 10 real Egyptian words and answered 20 practice questions in your language.`,
                score_label: `Quiz Score`,
                xp_label: `XP Awarded`,
                continue_btn: 'Continue'
            },
            am: {
                step1_header: `ትምህርት ${params.lessonId}: ደረጃ 1 - ቃላትን ማጥናት (${params.wordIdx + 1} / 10)`,
                word_count: `ቃል ${params.wordIdx + 1} ከ 10`,
                spoken_pron: `🗣️ የሚነበብበት መንገድ:`,
                meaning_label: `በመረጡት ቋንቋ ትርጉም:`,
                usage_example: `የእውነተኛ አጠቃቀም ምሳሌ:`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> የቀደመው ቃል`,
                next_word: `ቀጣይ ቃል <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `የ 20 ጥያቄዎች ልምምድ ጀምር <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `ትምህርት ${params.lessonId}: ደረጃ 2 - 20 የልምምድ ጥያቄዎች`,
                question_count: `ጥያቄ ${params.quizIdx + 1} ከ 20`,
                q1_text: `የግብፅ ዓረብኛ ቃል ትርጉም ምንድን ነው: '${params.word}'?`,
                q2_text: `ለዚህ ትርጉም ትክክለኛውን የግብፅ ቃል ይምረጡ: '${params.english}'`,
                explanation_text: `'${params.word}' በግብፅ ዓረብኛ ማለት: '${params.english}' ማለት ነው (የአነባበብ ቋንቋ: ${params.pron})።`,
                correct_ans: `🎉 ትክክለኛ መልስ! (+10 XP)`,
                incorrect_ans: `❌ ስህተት! እንደገና ይሞክሩ።`,
                next_q: `ቀጣይ ጥያቄ <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `እንኳን ደስ አለዎት! ትምህርት ${params.lessonId} ተጠናቋል!`,
                summary_sub: `10 የግብፅ ቃላትን አጥንተው 20 ጥያቄዎችን በቋንቋዎ መልሰዋል።`,
                score_label: `የፈተና ውጤት`,
                xp_label: `የተሸለሙት XP`,
                continue_btn: 'ቀጥል'
            },
            so: {
                step1_header: `Casharka ${params.lessonId}: Tallaabada 1 - Barashada Erayada (${params.wordIdx + 1} / 10)`,
                word_count: `Erayga ${params.wordIdx + 1} ee 10`,
                spoken_pron: `🗣️ Ku dhawaaqida:`,
                meaning_label: `Macnaha luqaddaada:`,
                usage_example: `Tusaalaha isticmaalka dhabta ah:`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> Eraygii Hore`,
                next_word: `Erayga Xiga <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `Biloow Imtixaanka 20ka Su'aalood <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `Casharka ${params.lessonId}: Tallaabada 2 - 20 Su'aalood`,
                question_count: `Su'aasha ${params.quizIdx + 1} ee 20`,
                q1_text: `Maxay ka dhigan tahay kelmada Masariga ah: '${params.word}'?`,
                q2_text: `Dooro kelmada Masariga ah ee u dhiganta: '${params.english}'`,
                explanation_text: `'${params.word}' af-Masari waxay ka dhigan tahay: '${params.english}' (Ku dhawaaqida: ${params.pron}).`,
                correct_ans: `🎉 Jawaab Sahiih ah! (+10 XP)`,
                incorrect_ans: `❌ Qaldan! Dob u baro.`,
                next_q: `Su'aasha Xigta <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `Hambalyo! Waxaad dhamaysay Casharka ${params.lessonId}!`,
                summary_sub: `Waxaad baratay 10 eray oo Masari ah waxaanad ka jawaabtay 20 su'aalood.`,
                score_label: `Dhibcaha Imtixaanka`,
                xp_label: `XP-ga la helay`,
                continue_btn: 'Sii wad'
            },
            ti: {
                step1_header: `ትምህርቲ ${params.lessonId}: ደረጃ 1 - ቃላት ምምሃር (${params.wordIdx + 1} / 10)`,
                word_count: `ቃል ${params.wordIdx + 1} ካብ 10`,
                spoken_pron: `🗣️ ኣነባብባ:`,
                meaning_label: `ትርጉም ብቋንቋኹም:`,
                usage_example: `ኣብ ሓቀኛ ህይወት ኣጠቓቕማ:`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> ዝሓለፈ ቃል`,
                next_word: `ዝቕጽል ቃል <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `ናይ 20 ሕቶታት ፈተና ጀምር <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `ትምህርቲ ${params.lessonId}: ደረጃ 2 - 20 ሕቶታት`,
                question_count: `ሕቶ ${params.quizIdx + 1} ካብ 20`,
                q1_text: `ናይ ግብጺ ዓረብኛ ቃል ትርጉም እንታይ እዩ: '${params.word}'?`,
                q2_text: `ነዚ ትርጉም ዝኸውን ናይ ግብጺ ቃል ሕረዩ: '${params.english}'`,
                explanation_text: `'${params.word}' ብግብጺ ዓረብኛ ማለት: '${params.english}' እዩ።`,
                correct_ans: `🎉 ቅኑዕ መልሲ! (+10 XP)`,
                incorrect_ans: `❌ ጌጋ! እንደገና ፈትኑ።`,
                next_q: `ዝቕጽል ሕቶ <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `እንኳዕ ደስበለኩም! ትምህርቲ ${params.lessonId} ተወዲኡ!`,
                summary_sub: `10 ናይ ግብጺ ቃላት ተመሂርኩም 20 ሕቶታት መሊስኩም።`,
                score_label: `ውጽኢት ፈተና`,
                xp_label: `ዝተረኽበ XP`,
                continue_btn: 'ቀጽል'
            },
            fr: {
                step1_header: `Leçon ${params.lessonId} : Étape 1 - Étudier les mots (${params.wordIdx + 1} / 10)`,
                word_count: `Mot ${params.wordIdx + 1} sur 10`,
                spoken_pron: `🗣️ Prononciation parlée :`,
                meaning_label: `Signification dans votre langue :`,
                usage_example: `Exemple d'utilisation réelle :`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> Mot précédent`,
                next_word: `Mot suivant <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `Commencer le quiz de 20 questions <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `Leçon ${params.lessonId} : Étape 2 - Quiz de 20 questions`,
                question_count: `Question ${params.quizIdx + 1} sur 20`,
                q1_text: `Que signifie l'expression égyptienne : '${params.word}' ?`,
                q2_text: `Sélectionnez la phrase égyptienne correcte pour : '${params.english}'`,
                explanation_text: `'${params.word}' en arabe égyptien signifie : '${params.english}' (Prononciation : ${params.pron}).`,
                correct_ans: `🎉 Bonne réponse ! (+10 XP)`,
                incorrect_ans: `❌ Incorrect ! Réessayez.`,
                next_q: `Question suivante <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `Félicitations ! Leçon ${params.lessonId} maîtrisée !`,
                summary_sub: `Vous avez étudié 10 mots égyptiens réels et répondu à 20 questions de pratique.`,
                score_label: `Score du quiz`,
                xp_label: `XP attribués`,
                continue_btn: 'Continuer'
            },
            sw: {
                step1_header: `Somo la ${params.lessonId}: Hatua ya 1 - Jifunze Maneno (${params.wordIdx + 1} / 10)`,
                word_count: `Neno la ${params.wordIdx + 1} kati ya 10`,
                spoken_pron: `🗣️ Matamshi ya kusema:`,
                meaning_label: `Maana katika lugha yako:`,
                usage_example: `Mfano wa matumizi halisi:`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> Neno lililopita`,
                next_word: `Neno linalofuata <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `Anza Maswali 20 ya Mazoezi <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `Somo la ${params.lessonId}: Hatua ya 2 - Maswali 20`,
                question_count: `Swali la ${params.quizIdx + 1} kati ya 20`,
                q1_text: `Nini maana ya neno la Kiarabu cha Misri: '${params.word}'?`,
                q2_text: `Chagua neno sahihi la Kiarabu cha Misri kwa: '${params.english}'`,
                explanation_text: `'${params.word}' kwa Kiarabu cha Misri ina maana: '${params.english}' (Matamshi: ${params.pron}).`,
                correct_ans: `🎉 Jibu Sahihi! (+10 XP)`,
                incorrect_ans: `❌ Siyo sahihi! Jaribu tena.`,
                next_q: `Swali linalofuata <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `Hongera! Somo la ${params.lessonId} limekamilika!`,
                summary_sub: `Umejifunza maneno 10 ya Kiarabu cha Misri na kujibu maswali 20.`,
                score_label: `Alama za Jaribio`,
                xp_label: `XP Zilizopatikana`,
                continue_btn: 'Endelea'
            },
            ha: {
                step1_header: `Darasi ${params.lessonId}: Mataki na 1 - Koyi Kalmomi (${params.wordIdx + 1} / 10)`,
                word_count: `Kalma ta ${params.wordIdx + 1} cikin 10`,
                spoken_pron: `Furucin magana:`,
                meaning_label: `Ma'ana a cikin harshenka:`,
                usage_example: `Misalin amfani na gaske:`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> Kalmar baya`,
                next_word: `Kalma ta gaba <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `Fara tambayoyin atisaye 20 <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `Darasi ${params.lessonId}: Mataki na 2 - Tambayoyin atisaye 20`,
                question_count: `Tambaya ta ${params.quizIdx + 1} cikin 20`,
                q1_text: `Menene ma'anar kalmar Larabcin Masar: '${params.word}'?`,
                q2_text: `Zabi kalmar Larabcin Masar da ta dace da: '${params.english}'`,
                explanation_text: `'${params.word}' a Larabcin Masar na nufin: '${params.english}' (Furuci: ${params.pron}).`,
                correct_ans: `Amsa daidai! (+10 XP)`,
                incorrect_ans: `Ba daidai ba. Sake gwadawa.`,
                next_q: `Tambaya ta gaba <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `Taya murna! Ka kware a Darasi ${params.lessonId}!`,
                summary_sub: `Ka koyi kalmomin Masar guda 10 kuma ka amsa tambayoyin atisaye 20.`,
                score_label: `Sakamakon tambayoyi`,
                xp_label: `XP da aka samu`,
                continue_btn: 'Ci gaba'
            },
            om: {
                step1_header: `Barnoota ${params.lessonId}: Tarkaanfii 1 - Jechoota baradhu (${params.wordIdx + 1} / 10)`,
                word_count: `Jechoota ${params.wordIdx + 1} keessaa 10`,
                spoken_pron: `Akkaataa dubbii:`,
                meaning_label: `Hiika afaan keetii:`,
                usage_example: `Fakkeenya itti fayyadama dhugaa:`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> Jecha darbe`,
                next_word: `Jecha itti aanu <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `Shaakala gaaffii 20 jalqabi <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `Barnoota ${params.lessonId}: Tarkaanfii 2 - Gaaffilee shaakalaa 20`,
                question_count: `Gaaffii ${params.quizIdx + 1} keessaa 20`,
                q1_text: `Hiikni jecha Arabiffaa Gibxii '${params.word}' maali?`,
                q2_text: `Jechoota Arabiffaa Gibxii sirrii kan '${params.english}' filadhu`,
                explanation_text: `'${params.word}' Afaan Arabaa Gibxiitiin jechuun: '${params.english}' (Dubbisa: ${params.pron}).`,
                correct_ans: `Deebii sirrii! (+10 XP)`,
                incorrect_ans: `Sirrii miti. Irra deebi'i.`,
                next_q: `Gaaffii itti aanu <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `Baga gammaddan! Barnoota ${params.lessonId} xumurteetta!`,
                summary_sub: `Jechoota Arabaa Gibxii 10 barattee gaaffilee shaakalaa 20 deebiste.`,
                score_label: `Qabxii qormaataa`,
                xp_label: `XP argame`,
                continue_btn: 'Itti fufi'
            },
            ar: {
                step1_header: `الدرس ${params.lessonId}: الخطوة 1 - دراسة المفردات (${params.wordIdx + 1} / 10)`,
                word_count: `الكلمة ${params.wordIdx + 1} من 10`,
                spoken_pron: `🗣️ طريقة النطق:`,
                meaning_label: `المعنى باللغة المختارة:`,
                usage_example: `مثال الاستخدام الحقيقي:`,
                prev_word: `<i class="fa-solid fa-arrow-left"></i> الكلمة السابقة`,
                next_word: `الكلمة التالية <i class="fa-solid fa-arrow-right"></i>`,
                start_quiz: `ابدأ اختبار الـ 20 سؤالاً <i class="fa-solid fa-gamepad"></i>`,
                step2_header: `الدرس ${params.lessonId}: الخطوة 2 - 20 سؤالاً تفاعلياً`,
                question_count: `السؤال ${params.quizIdx + 1} من 20`,
                q1_text: `ما معنى الكلمة أو العبارة المصرية: '${params.word}'؟`,
                q2_text: `اختر العبارة المصرية المناسبة للترجمة: '${params.english}'`,
                explanation_text: `عبارة '${params.word}' تعني بالإنجليزي: '${params.english}' (النطق: ${params.pron}).`,
                correct_ans: `🎉 إجابة صحيحة وممتازة! (+10 XP)`,
                incorrect_ans: `❌ إجابة خاطئة! حاول مرة أخرى.`,
                next_q: `السؤال التالي <i class="fa-solid fa-arrow-right"></i>`,
                congrats: `تهانينا! تم إتقان الدرس ${params.lessonId} بنجاح!`,
                summary_sub: `درست 10 كلمات مصرية حقيقية وأجبت عن 20 سؤالاً تفاعلياً.`,
                score_label: `نتيجة الاختبار`,
                xp_label: `مكافأة XP`,
                continue_btn: 'متابعة'
            }
        };

        const dict = translations[lang] || {};
        // Never expose English as a hidden third-language fallback. Egyptian
        // Arabic is the only permitted fallback when the selected UI language
        // has no lesson-control translation.
        return dict[key] || translations.ar[key] || getLanguageRuntimeText('translationUnavailable', lang);
    }

    function getLocalizedDialectWord(word, lang = getSelectedLanguage()) {
        if (lang === 'en' && word.english && word.example_english) {
            return { meaning: word.english, example: word.example_english };
        }
        if (lang === 'ar' && word.meaning && word.example) {
            return { meaning: word.meaning, example: word.example };
        }
        if (LANGUAGE_METADATA[lang] && lang !== 'en' && lang !== 'ar' && word[`meaning_${lang}`] && word[`example_${lang}`]) {
            return { meaning: word[`meaning_${lang}`], example: word[`example_${lang}`] };
        }
        return null;
    }

    function getLocalizedDialectQuestion(question, lang = getSelectedLanguage()) {
        if (lang === 'en' && question.question_en && Array.isArray(question.options)) {
            return { ...question, prompt: question.question_en, displayOptions: question.options, displayExplanation: question.explanation_en || question.options[question.answer] };
        }
        if (lang === 'ar' && question.question && Array.isArray(question.options)) {
            if (Array.isArray(question.options_ar) && question.explanation_ar) {
                return {
                    ...question,
                    prompt: question.question,
                    displayOptions: question.options_ar,
                    displayExplanation: question.explanation_ar
                };
            }
            const word = dialectLessons600.flatMap(lesson => lesson.words || []).find(candidate => question.question.includes(`'${candidate.word}'`) || question.options[question.answer] === candidate.word);
            const displayOptions = question.options_ar || question.options.map(option => {
                if (/[\u0600-\u06FF]/.test(option)) return option;
                const vocabularyMatch = dialectLessons600.flatMap(lesson => lesson.words || []).find(candidate => candidate.english === option);
                const phraseMatch = phrasesLibraryData.find(phrase => phrase.en === option);
                return vocabularyMatch?.meaning || phraseMatch?.eg || '\u063a\u064a\u0631 \u0645\u062a\u0627\u062d';
            });
            const displayExplanation = word
                ? `\u0639\u0628\u0627\u0631\u0629 '${word.word}' \u062a\u0639\u0646\u064a: '${word.meaning}' (\u0627\u0644\u0646\u0637\u0642: ${word.pronunciation}).`
                : question.explanation.replace(/\([^)]*\)/g, '').replace(/\u0628\u0627\u0644\u0625\u0646\u062c\u0644\u064a\u0632\u064a:\s*'[^']*'/g, '');
            return { ...question, prompt: question.question, displayOptions, displayExplanation };
        }
        if (LANGUAGE_METADATA[lang] && lang !== 'en' && lang !== 'ar' && question[`question_${lang}`] && Array.isArray(question[`options_${lang}`]) && question[`explanation_${lang}`]) {
            return {
                ...question,
                prompt: question[`question_${lang}`],
                displayOptions: question[`options_${lang}`],
                displayExplanation: question[`explanation_${lang}`]
            };
        }
        return null;
    }

    function renderTranslationUnavailable(container, detail = '') {
        if (!container) return;
        container.innerHTML = `
            <div style="text-align:center; padding:32px 20px; color:var(--text-muted);" dir="${LANGUAGE_METADATA[getSelectedLanguage()].dir}">
                <strong style="display:block; color:var(--warm-sand); margin-bottom:8px;">${escapeHtml(getLanguageRuntimeText('translationUnavailable'))}</strong>
                <span>${escapeHtml(detail || getLanguageRuntimeText('egyptianArabicOnly'))}</span>
            </div>
        `;
    }

    const lessonPage = document.getElementById('lesson-page');
    const lessonActivity = document.getElementById('lesson-activity');
    const lessonCompanion = document.getElementById('lesson-companion-copy');
    const lessonMascot = lessonPage?.querySelector('.lesson-mascot');
    const lessonExit = document.getElementById('lesson-exit');
    let everydayLesson;
    let lessonReturnFocus;
    let lessonIdleTimer;

    const lessonExtraCopy = {
        en: ['Exit lesson', 'Listen', 'Say it aloud', 'Build the sentence', 'Match words and meanings', 'Fill in the blank', 'Check answer', 'Hint', 'Accuracy', 'Review mistakes', 'Vocabulary', 'Reset words', 'Try again'],
        ar: ['اخرج من الدرس', 'اسمع', 'قلها بصوت عالٍ', 'رتّب الجملة', 'وصّل الكلمات بمعانيها', 'اكمل الفراغ', 'تحقّق من الإجابة', 'تلميح', 'الدقة', 'راجع الأخطاء', 'المفردات', 'أعد ترتيب الكلمات', 'حاول مرة تانية'],
        fr: ['Quitter la leçon', 'Écouter', 'Dire à voix haute', 'Construire la phrase', 'Associer mots et sens', 'Compléter le blanc', 'Vérifier', 'Indice', 'Précision', 'Revoir les erreurs', 'Vocabulaire', 'Réinitialiser les mots', 'Réessayer'],
        so: ['Ka bax casharka', 'Dhageyso', 'Kor u sheeg', 'Dhis jumladda', 'Isku aaddi erayada iyo macnahooda', 'Buuxi meesha bannaan', 'Hubi jawaabta', 'Tilmaan', 'Saxnaanta', 'Dib u eeg khaladaadka', 'Erayada', 'Dib u bilow erayada', 'Mar kale isku day'],
        am: ['ከትምህርቱ ውጣ', 'ያዳምጡ', 'ጮክ ብለው ይናገሩ', 'ዓረፍተ ነገሩን ይገንቡ', 'ቃላትን ከፍቺዎቻቸው ጋር ያዛምዱ', 'ክፍት ቦታውን ይሙሉ', 'መልሱን ያረጋግጡ', 'ፍንጭ', 'ትክክለኛነት', 'ስህተቶችን ይከልሱ', 'ቃላት', 'ቃላትን ዳግም አስጀምር', 'ደግመው ይሞክሩ'],
        ti: ['ካብ ትምህርቲ ውጻእ', 'ስማዕ', 'ዓው ኢልካ ተዛረብ', 'ሓረግ ስራሕ', 'ቃላትን ትርጉማትን ኣዛምድ', 'ባዶ ቦታ ምላእ', 'መልሲ ኣረጋግጽ', 'ፍንጪ', 'ልክዕነት', 'ጌጋታት ከልስ', 'ቃላት', 'ቃላት ዳግም ጀምር', 'ደጊምካ ፈትን'],
        sw: ['Toka kwenye somo', 'Sikiliza', 'Sema kwa sauti', 'Unda sentensi', 'Linganisha maneno na maana', 'Jaza nafasi', 'Kagua jibu', 'Kidokezo', 'Usahihi', 'Kagua makosa', 'Msamiati', 'Anza maneno upya', 'Jaribu tena'],
        ha: ['Fita daga darasi', 'Saurara', 'Faɗa da murya', 'Gina jimla', 'Haɗa kalmomi da ma’anoni', 'Cike gurbin', 'Duba amsa', 'Alama', 'Daidaito', 'Bita kurakurai', 'Kalmomi', 'Sake saita kalmomi', 'Sake gwadawa'],
        om: ['Barnoota keessaa ba’i', 'Dhaggeeffadhu', 'Sagalee ol kaasii dubbadhu', 'Hima ijaari', 'Jechootaa fi hiika walitti firoomsi', 'Bakka duwwaa guuti', 'Deebii ilaali', 'Akeeka', 'Sirrummaa', 'Dogoggora irra deebi’i', 'Jechoota', 'Jechoota deebisi', 'Irra deebi’ii yaali'],
    };

    function lessonControls() {
        const language = getSelectedLanguage();
        const [exit, listen, speak, build, match, fill, check, hint, accuracy, review, vocabulary, reset, retry] =
            lessonExtraCopy[language] || lessonExtraCopy.en;
        return { exit, listen, speak, build, match, fill, check, hint, accuracy, review, vocabulary, reset, retry,
            next: getMultilingualLessonText('continue_btn') };
    }

    function felfelReact(mood, fallback) {
        if (!lessonCompanion || !lessonMascot) return;
        const lines = {
            en: {
                ready: ['I’m Felfel. Let’s give those ears a workout!', 'I’m Felfel. I brought the ears, you bring the curiosity.'],
                correct: ['My ears heard that loud and clear!', 'That answer put a spring in my tail.'],
                incorrect: ['Oops, even big ears miss things. See the clue below.', 'A little detour. Let’s look at what fits.'],
                streak: ['My tail can barely keep up with this streak!', 'Look at you go! That’s a streak.'],
                thinking: ['Time to put on my thinking ears.', 'Take your time. My ears aren’t going anywhere.'],
                complete: ['Victory hops! Those words are coming with us.', 'I practiced this celebration all morning. You earned it!'],
            },
            ar: {
                ready: ['أنا فلفل. يلا نمرّن وداننا!', 'أنا فلفل. أنا جبت الودان وإنت هات الفضول.'],
                correct: ['وداني سمعت الإجابة صح!', 'إجابة خلّت ديلي يرقص!'],
                incorrect: ['حتى الودان الكبيرة بتفوّت حاجات. شوف التوضيح تحت.', 'لفة صغيرة. تعالى نشوف الإجابة المناسبة.'],
                streak: ['ديلي مش ملاحق على الإجابات الصح!', 'بص عليك! كام إجابة صح ورا بعض.'],
                thinking: ['وقت تشغيل ودان التفكير.', 'خد وقتك. وداني مستنياك.'],
                complete: ['يلا نحتفل! الكلمات دي هتيجي معانا.', 'اتمرّنت على الرقصة دي الصبح. تستاهلها!'],
            },
        }[getSelectedLanguage()]?.[mood];
        const choices = lines?.filter(line => line !== lessonCompanion.textContent);
        const line = choices?.length ? choices[Math.floor(Math.random() * choices.length)] : fallback;
        lessonMascot.removeAttribute('data-mood');
        void lessonMascot.offsetWidth;
        lessonMascot.dataset.mood = mood;
        lessonCompanion.textContent = line || 'Felfel';
    }

    function lessonDraftKey(track, id = 'recent') {
        const account = localStorage.getItem('saleem_user_id') || 'guest';
        const version = track === 'dialect' ? 'v2' : 'v1';
        return `saleem_lesson_draft:${version}:${account}:${getSelectedLanguage()}:${track}:${id}`;
    }

    function resumableLesson(track) {
        const id = Number(localStorage.getItem(lessonDraftKey(track)));
        return Number.isInteger(id) && id > 0 && id <= getTrackTotal(track) &&
            localStorage.getItem(lessonDraftKey(track, id)) ? id : null;
    }

    function updateLessonStartLabel() {
        if (!continueLearning) return;
        const start = {
            en: 'Start learning', ar: 'ابدأ التعلّم', fr: 'Commencer à apprendre', so: 'Bilow barashada',
            am: 'መማር ይጀምሩ', ti: 'ምምሃር ጀምር', sw: 'Anza kujifunza', ha: 'Fara koyo', om: 'Barachuu jalqabi',
        };
        const hasProgress = resumableLesson(currentTrack) || (currentTrack === 'dialect'
            ? getCompletedDialectLessons().length : getCompletedCultureLessons().length);
        continueLearning.textContent = hasProgress ? learningControlText('resume') : start[getSelectedLanguage()];
    }

    function saveLessonDraft() {
        const { track, id, index, answers, feedback } = everydayLesson;
        localStorage.setItem(lessonDraftKey(track, id), JSON.stringify({ index, answers, feedback }));
        localStorage.setItem(lessonDraftKey(track), String(id));
    }

    function buildDialectActivities(lesson, lang) {
        const words = (lesson.words || []).map(word => ({ ...word, copy: getLocalizedDialectWord(word, lang) }));
        const questions = (lesson.questions || []).map(question => getLocalizedDialectQuestion(question, lang));
        if (!words.length || !questions.length || words.some(word => !word.copy) ||
            questions.some(question => !question || !question.displayOptions[question.answer])) return [];

        const cards = words.map(word => ({ type: 'study', word }));
        const practice = [];
        const distinct = words.filter((word, index) => words.findIndex(candidate =>
            candidate.word === word.word || candidate.copy.meaning === word.copy.meaning) === index);
        if (distinct.length >= 3) {
            const [first, second, third] = distinct;
            practice.push({ type: 'listen', audio: first.word, options: [second.copy.meaning, first.copy.meaning, third.copy.meaning],
                answer: 1, explanation: `${first.word} — ${first.copy.meaning}` });
            practice.push({ type: 'match', pairs: distinct.slice(0, 3),
                explanation: distinct.slice(0, 3).map(word => `${word.word} — ${word.copy.meaning}`).join(' · ') });
        }
        const example = words.find(word => {
            const tokens = word.example?.trim().split(/\s+/) || [];
            return tokens.length >= 3 && tokens.length <= 10 && new Set(tokens).size > 1;
        });
        if (example) {
            const tokens = example.example.trim().split(/\s+/);
            practice.push({ type: 'build', word: example, tokens, explanation: example.example });
            practice.push({ type: 'fill', word: example, tokens, explanation: example.example });
        }
        practice.push({ type: 'pronunciation', word: words[0] });
        const quiz = questions.map(question => ({
            type: 'choice', core: true, prompt: question.prompt, options: question.displayOptions,
            answer: Number(question.answer), explanation: question.displayExplanation,
        }));
        return [...cards, ...practice, ...quiz];
    }

    function buildCultureActivities(lesson, lang) {
        const story = lesson[`story_${lang}`];
        const questions = (lesson.practice_test || []).map(question => ({
            type: 'choice', core: true,
            prompt: question[`question_${lang}`] || (lang === 'ar' || lang === 'en' ? question.question : ''),
            options: question[`options_${lang}`] || (lang === 'ar' || lang === 'en' ? question.options : null),
            explanation: question[`explanation_${lang}`] || (lang === 'ar' || lang === 'en' ? question.explanation : ''),
            answer: Number(question.answer),
        }));
        if (!story || !questions.length || questions.some(q => !q.prompt || !q.options?.[q.answer] || !q.explanation)) return [];
        return [{ type: 'story', story }, ...questions];
    }

    function openEverydayLesson(track, lessonId) {
        if (!lessonPage || !lessonActivity) return;
        const id = Number(lessonId);
        const lang = getSelectedLanguage();
        const lesson = track === 'dialect'
            ? getDialectLessonMap(lang).get(id) || dialectLessons600.find(item => Number(item.id) === id)
            : cultureByLang.get(lang)?.lessonMap.get(id) || cultureLessonsData.find(item => Number(item.id) === id);
        const activities = lesson ? (track === 'dialect' ? buildDialectActivities(lesson, lang) : buildCultureActivities(lesson, lang)) : [];
        let draft;
        if (activities.length) {
            try { draft = JSON.parse(localStorage.getItem(lessonDraftKey(track, id))); } catch {}
        }
        const index = Number.isInteger(draft?.index) && draft.index >= 0 && draft.index < activities.length ? draft.index : 0;
        const answers = Array.isArray(draft?.answers) ? draft.answers.slice(0, index + 1) : [];
        const feedback = typeof draft?.feedback === 'boolean' ? draft.feedback : null;
        everydayLesson = { track, id, activities, index, answers, feedback };
        if (lessonPage.hidden) lessonReturnFocus = document.activeElement;
        lessonPage.hidden = false;
        lessonPage.dir = LANGUAGE_METADATA[lang].dir;
        document.querySelector('.app-layout')?.setAttribute('inert', '');
        document.getElementById('bottom-nav')?.setAttribute('inert', '');
        const title = lesson?.[`title_${lang}`] || `${getLearningUiText('lesson')} ${id}`;
        const review = track === 'culture' ? cultureReviewOrigins.has(id) : lesson?.review;
        document.getElementById('lesson-page-title').textContent = review
            ? `${learningControlText('review')} · ${title}` : title;
        lessonExit.textContent = lessonControls().exit;
        renderEverydayActivity();
    }

    function closeEverydayLesson() {
        if (!lessonPage || lessonPage.hidden) return;
        clearTimeout(lessonIdleTimer);
        window.speechSynthesis?.cancel();
        currentAudio?.pause();
        lessonPage.hidden = true;
        document.querySelector('.app-layout')?.removeAttribute('inert');
        document.getElementById('bottom-nav')?.removeAttribute('inert');
        const lessonId = lessonReturnFocus?.dataset.lessonId;
        renderDuolingoSnakePath();
        const replacement = lessonId && document.querySelector(`[data-lesson-id="${lessonId}"]`);
        (replacement || (lessonReturnFocus?.isConnected ? lessonReturnFocus : continueLearning))?.focus();
    }

    function renderLessonProgress(current, total) {
        const percent = total ? Math.round(current * 100 / total) : 0;
        const progress = document.getElementById('lesson-progress');
        progress.setAttribute('aria-valuenow', String(percent));
        const bar = progress.querySelector('span');
        if (bar) bar.style.inlineSize = `${percent}%`;
        document.getElementById('lesson-progress-label').textContent = total ? `${current} / ${total}` : '';
    }

    function showLessonStep(body, type = 'results') {
        lessonActivity.innerHTML = `<div class="lesson-step" data-activity="${type}">${body}</div>`;
        const title = lessonActivity.querySelector('h2');
        title?.setAttribute('tabindex', '-1');
        title?.focus();
        lessonPage.scrollTop = 0;
    }

    function lessonButton(label, id, outline = false) {
        return `<button type="button" id="${id}" class="btn ${outline ? 'btn-outline' : 'btn-primary'}">${escapeHtml(label)}</button>`;
    }

    function lessonAudio(label) {
        return `<button type="button" id="lesson-audio" class="btn btn-outline"><i class="fa-solid fa-volume-high" aria-hidden="true"></i> ${escapeHtml(label)}</button>`;
    }

    function renderEverydayActivity() {
        clearTimeout(lessonIdleTimer);
        const { activities, index, feedback } = everydayLesson;
        const copy = lessonControls();
        const activity = activities[index];
        if (!activity) {
            renderLessonProgress(0, 0);
            renderTranslationUnavailable(lessonActivity, getLanguageRuntimeText('coverageNotice'));
            lessonExit.focus();
            return;
        }
        saveLessonDraft();
        renderLessonProgress(index + Number(feedback !== null), activities.length);
        felfelReact(['build', 'match', 'fill'].includes(activity.type) ? 'thinking' : 'ready', copy.hint);
        const { word, type } = activity;
        let body;
        if (type === 'study' || type === 'pronunciation') {
            const meaning = type === 'study'
                ? `<p><strong>${escapeHtml(word.copy.meaning)}</strong></p><p class="lesson-example" dir="auto">${escapeHtml(word.copy.example)}</p>`
                : `<h3>${escapeHtml(copy.speak)}</h3>`;
            body = `<h2 dir="rtl" lang="ar-EG">${escapeHtml(word.word)}</h2><p dir="ltr">${escapeHtml(word.pronunciation)}</p>
                ${meaning}<div class="lesson-actions">${lessonAudio(copy.listen)}${lessonButton(copy.next, 'lesson-next')}</div>`;
        } else if (type === 'story') {
            body = `<h2>${escapeHtml(getLanguageRuntimeText('startPractice'))}</h2><p dir="auto">${formatTrustedText(activity.story)}</p>
                <div class="lesson-actions">${lessonButton(copy.next, 'lesson-next')}</div>`;
        } else if (type === 'choice' || type === 'listen') {
            body = `<h2 dir="auto">${escapeHtml(activity.prompt || copy.listen)}</h2>
                ${type === 'listen' ? `<div>${lessonAudio(copy.listen)}</div>
                    <details class="lesson-review"><summary>${escapeHtml(copy.hint)}</summary>
                    <p lang="ar-EG" dir="rtl">${escapeHtml(activity.audio)}</p></details>` : ''}
                <div class="lesson-answers">${activity.options.map((option, index) =>
                    `<button type="button" class="btn btn-outline" data-lesson-answer="${index}" dir="auto">${escapeHtml(option)}</button>`).join('')}</div>`;
        } else if (type === 'build') {
            body = `<h2>${escapeHtml(copy.build)}</h2><p dir="auto">${escapeHtml(word.copy.example)}</p>
                <div id="lesson-word-order" class="lesson-word-order" lang="ar-EG" dir="rtl" aria-label="${escapeHtml(copy.build)}"></div>
                <div id="lesson-word-bank" class="lesson-word-bank" lang="ar-EG" dir="rtl"></div>
                <div class="lesson-actions">${lessonButton(copy.reset, 'lesson-reset', true)}${lessonButton(copy.check, 'lesson-check')}</div>`;
        } else if (type === 'match') {
            const indices = [1, 2, 0];
            body = `<h2>${escapeHtml(copy.match)}</h2><div class="lesson-match">${activity.pairs.map(pair =>
                `<label><span dir="rtl" lang="ar-EG">${escapeHtml(pair.word)}</span><select class="form-control" data-lesson-match>
                    <option value="">—</option>${indices.map(i => `<option value="${i}">${escapeHtml(activity.pairs[i].copy.meaning)}</option>`).join('')}
                </select></label>`).join('')}</div><div>${lessonButton(copy.check, 'lesson-check')}</div>`;
        } else {
            const missing = Math.floor(activity.tokens.length / 2);
            const sentence = activity.tokens.map((token, index) => index === missing ? '____' : token).join(' ');
            body = `<h2>${escapeHtml(copy.fill)}</h2><p class="lesson-example" lang="ar-EG" dir="rtl">${escapeHtml(sentence)}</p>
                <form id="lesson-fill-form" class="lesson-actions"><input class="form-control" id="lesson-fill" required autocomplete="off"
                    dir="rtl" lang="ar-EG" aria-label="${escapeHtml(copy.fill)}"><button class="btn btn-primary">${escapeHtml(copy.check)}</button></form>`;
        }
        const hasAnswer = !['study', 'story', 'pronunciation'].includes(type);
        const hint = word?.pronunciation || (type === 'match' ? activity.pairs[0].word + ' — ' + activity.pairs[0].copy.meaning : activity.explanation);
        showLessonStep(body + (hasAnswer ? `<details id="lesson-hint" class="lesson-review" hidden>
            <summary>${escapeHtml(copy.hint)}</summary><p dir="auto"></p></details>
            <div id="lesson-feedback" aria-live="polite"></div>` : ''), type);
        lessonActivity.querySelector('#lesson-audio')?.addEventListener('click', () => window.speakText(activity.audio || word.word, 'ar-EG'));
        lessonActivity.querySelector('#lesson-next')?.addEventListener('click', advanceEverydayLesson);
        lessonActivity.querySelectorAll('[data-lesson-answer]').forEach(button => button.addEventListener('click',
            () => answerEverydayLesson(Number(button.dataset.lessonAnswer) === activity.answer)));
        if (type === 'build') wireLessonWordBank(activity.tokens);
        if (type === 'match') {
            const selects = [...lessonActivity.querySelectorAll('[data-lesson-match]')];
            const check = lessonActivity.querySelector('#lesson-check');
            check.disabled = true;
            selects.forEach(select => select.addEventListener('change', () => { check.disabled = selects.some(item => item.value === ''); }));
            check.addEventListener('click', () => answerEverydayLesson(selects.every((select, i) => Number(select.value) === i)));
        }
        if (type === 'fill') lessonActivity.querySelector('#lesson-fill-form').addEventListener('submit', event => {
            event.preventDefault();
            const normalize = value => value.trim().replace(/[\u0640\u064B-\u065F]/g, '').replace(/[أإآ]/g, 'ا').replace(/[^\p{L}\p{N}]/gu, '');
            answerEverydayLesson(normalize(lessonActivity.querySelector('#lesson-fill').value) === normalize(activity.tokens[Math.floor(activity.tokens.length / 2)]));
        });
        if (feedback !== null) showEverydayFeedback();
        else if (hasAnswer && hint) lessonIdleTimer = setTimeout(() => {
            const hintPanel = lessonActivity.querySelector('#lesson-hint');
            if (!hintPanel || lessonPage.hidden) return;
            felfelReact('thinking', copy.hint);
            hintPanel.querySelector('p').textContent = hint;
            hintPanel.hidden = false;
        }, 22000);
    }

    function wireLessonWordBank(tokens) {
        const bank = lessonActivity.querySelector('#lesson-word-bank');
        const order = lessonActivity.querySelector('#lesson-word-order');
        const check = lessonActivity.querySelector('#lesson-check');
        const pool = tokens.map((_, index) => index).reverse();
        const selected = [];
        function draw(focusIndex) {
            bank.innerHTML = '';
            order.innerHTML = '';
            check.disabled = selected.length !== tokens.length;
            for (const index of [...selected, ...pool]) {
                const inOrder = selected.includes(index);
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn btn-outline';
                button.textContent = tokens[index];
                button.draggable = !inOrder;
                button.addEventListener('dragstart', event => event.dataTransfer.setData('text/plain', String(index)));
                button.addEventListener('click', () => {
                    if (inOrder) {
                        selected.splice(selected.indexOf(index), 1);
                        pool.push(index);
                        draw(index);
                    } else add(index);
                });
                (inOrder ? order : bank).appendChild(button);
                if (index === focusIndex) button.focus();
            }
        }
        function add(index) {
            if (!pool.includes(index)) return;
            pool.splice(pool.indexOf(index), 1);
            selected.push(index);
            draw(index);
        }
        order.addEventListener('dragover', event => event.preventDefault());
        order.addEventListener('drop', event => {
            event.preventDefault();
            const value = event.dataTransfer.getData('text/plain');
            if (/^\d+$/.test(value)) add(Number(value));
        });
        lessonActivity.querySelector('#lesson-reset').addEventListener('click', () => {
            pool.push(...selected.splice(0));
            draw();
        });
        check.addEventListener('click', () => answerEverydayLesson(selected.every((index, i) => tokens[index] === tokens[i])));
        draw();
    }

    function answerEverydayLesson(correct) {
        if (everydayLesson.feedback !== null) return;
        clearTimeout(lessonIdleTimer);
        everydayLesson.answers[everydayLesson.index] ??= correct;
        everydayLesson.feedback = correct;
        saveLessonDraft();
        showEverydayFeedback();
    }

    function showEverydayFeedback() {
        const { activities, index, answers, feedback, track } = everydayLesson;
        const copy = lessonControls();
        const activity = activities[index];
        const panel = lessonActivity.querySelector('#lesson-feedback');
        if (!panel) return;
        const needsRetry = track === 'culture' && !feedback;
        lessonActivity.querySelectorAll('button, input, select').forEach(control => { control.disabled = true; });
        const scored = answers.filter(value => typeof value === 'boolean');
        const streak = feedback && scored.length >= 3 && scored.slice(-3).every(Boolean);
        felfelReact(feedback ? (streak ? 'streak' : 'correct') : 'incorrect',
            learningControlText(feedback ? 'correct' : 'tryAgain'));
        panel.className = 'lesson-feedback';
        panel.dataset.correct = String(feedback);
        panel.innerHTML = `<strong>${escapeHtml(learningControlText(feedback ? 'correct' : 'incorrect'))}</strong>
            <p dir="auto">${escapeHtml(activity.explanation)}</p>
            <div>${lessonButton(needsRetry ? copy.retry : copy.next, 'lesson-feedback-next')}</div>`;
        const next = panel.querySelector('button');
        next.addEventListener('click', () => {
            if (needsRetry) {
                everydayLesson.feedback = null;
                renderEverydayActivity();
            } else advanceEverydayLesson();
        }, { once: true });
        renderLessonProgress(index + Number(!needsRetry), activities.length);
        next.focus();
    }

    function advanceEverydayLesson() {
        if (!everydayLesson || lessonPage.hidden) return;
        everydayLesson.feedback = null;
        everydayLesson.index++;
        if (everydayLesson.index < everydayLesson.activities.length) renderEverydayActivity();
        else completeEverydayLesson();
    }

    function completeEverydayLesson() {
        clearTimeout(lessonIdleTimer);
        const { track, id, answers, activities } = everydayLesson;
        const completed = track === 'culture' ? getCompletedCultureLessons() : getCompletedDialectLessons();
        const firstCompletion = !completed.includes(id);
        const score = activities.filter((activity, index) => activity.core && answers[index] === true).length;
        const xp = firstCompletion ? (track === 'culture' ? 50 : 200 + score * 10) : 0;
        if (firstCompletion) {
            completed.push(id);
            completed.sort((a, b) => a - b);
            const key = track === 'culture' ? 'saleem_completed_culture_lessons' : 'saleem_completed_dialect_lessons';
            localStorage.setItem(key, JSON.stringify(completed));
            localStorage.setItem('saleem_learning_last_lesson', `${track}:${id}`);
            recordLearningDay();
            localStorage.setItem('saleem_user_xp', String((Number(localStorage.getItem('saleem_user_xp')) || 0) + xp));
            syncTrackLessonCompletionToServer(track, id, track === 'culture' ? 100 : score, xp);
        }
        localStorage.removeItem(lessonDraftKey(track, id));
        if (localStorage.getItem(lessonDraftKey(track)) === String(id)) localStorage.removeItem(lessonDraftKey(track));
        updateLocalLearningStats();
        renderLessonProgress(activities.length, activities.length);
        const copy = lessonControls();
        const correct = answers.filter(value => value === true).length;
        const total = answers.filter(value => typeof value === 'boolean').length;
        const mistakes = activities.filter((_, index) => answers[index] === false);
        const vocabulary = activities.filter(activity => activity.type === 'study');
        const metrics = [
            [copy.accuracy, `${Math.round(100 * correct / (total || 1))}%`],
            [getMultilingualLessonText('score_label'), `${correct} / ${total}`],
            [getMultilingualLessonText('xp_label'), `+${xp} XP`],
            [getUiTranslation('dailyStreak'), `${getLearningStreak()} ${getLanguageRuntimeText('daysLabel')}`],
        ];
        const name = getCleanUserFirstName();
        const encouragement = getMultilingualLessonText('summary_sub');
        showLessonStep(`<h2>${escapeHtml(getMultilingualLessonText('congrats', { lessonId: id }))}</h2>
            <p dir="auto">${name ? `<bdi>${escapeHtml(name)}</bdi>, ` : ''}${escapeHtml(encouragement)}</p>
            <dl class="lesson-results">${metrics.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>
            ${vocabulary.length ? `<details class="lesson-review"><summary>${escapeHtml(copy.vocabulary)} (${vocabulary.length})</summary>
                <ul>${vocabulary.map(({ word }) => `<li><bdi>${escapeHtml(word.word)}</bdi> · ${escapeHtml(word.copy.meaning)}</li>`).join('')}</ul></details>` : ''}
            ${mistakes.length ? `<details class="lesson-review"><summary>${escapeHtml(copy.review)} (${mistakes.length})</summary>
                <ol>${mistakes.map(item => `<li dir="auto">${item.prompt ? `<strong>${escapeHtml(item.prompt)}</strong><br>` : ''}${escapeHtml(item.explanation)}</li>`).join('')}</ol></details>` : ''}
            <div class="lesson-actions">${lessonButton(learningControlText('resume'), 'lesson-finish')}</div>`);
        felfelReact('complete', encouragement);
        lessonActivity.querySelector('#lesson-finish')?.addEventListener('click', async () => {
            closeEverydayLesson();
            if (currentTrack === track && nextLesson(track)) continueLearning?.click();
        }, { once: true });
    }

    lessonExit?.addEventListener('click', closeEverydayLesson);
    lessonPage?.addEventListener('keydown', event => {
        if (event.key === 'Escape') lessonExit?.click();
    });
    window.openDialectLessonModal = id => openEverydayLesson('dialect', id);
    window.openCultureLessonModal = id => openEverydayLesson('culture', id);
    window.nextLessonWord = advanceEverydayLesson;



    function openLessonDialog(dialog) {
        if (dialog.style.display !== 'flex') lessonDialogTriggers.set(dialog, document.activeElement);
        dialog.style.display = 'flex';
        dialog.querySelector('button')?.focus();
    }

    function closeLessonDialog(dialog, rerender = false) {
        const trigger = lessonDialogTriggers.get(dialog);
        dialog.style.display = 'none';
        if (rerender) renderDuolingoSnakePath();
        const replacement = trigger?.dataset.lessonId
            ? document.querySelector(`[data-lesson-id="${trigger.dataset.lessonId}"]`) : null;
        (replacement || trigger)?.focus();
    }

    for (const track of ['dialect', 'culture']) {
        const dialog = document.getElementById(`${track}-modal`);
        if (!dialog) continue;
        dialog.querySelector('button').addEventListener('click', () => closeLessonDialog(dialog));
        dialog.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                closeLessonDialog(dialog);
                return;
            }
            if (event.key !== 'Tab') return;
            const controls = [...dialog.querySelectorAll('button:not(:disabled), a[href]')];
            const first = controls[0];
            const last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        });
    }

    // Dialect 10 Phrases Daily Quest Modal
    window.openDialectQuestModal = function(levelId, levelName) {
        const modal = document.getElementById('dialect-modal');
        const content = document.getElementById('dialect-modal-content');
        if (!modal || !content) return;

        const samplePhrases = [
            { word: "إزيك يا باشا", pron: "Izayyak ya basha", eng: "How are you sir?", exp: "Standard polite Egyptian greeting." },
            { word: "على جنب يا اسطى", pron: "Ala gamb ya osta", eng: "Pull over driver please", exp: "Essential microbus/taxi phrase." },
            { word: "قشطة وزي الفل", pron: "Ashta w zai el-fol", eng: "Awesome and super fine", exp: "Popular positive expression." },
            { word: "خلصانة بشياكة", pron: "Khalsana b sheyaka", eng: "It's a deal in style!", exp: "Slang for deal agreed gracefully." },
            { word: "ربنا يخليك ويحفظك", pron: "Rabbena yekhalik", eng: "May God preserve you", exp: "Traditional Egyptian blessing." },
            { word: "بكام ده يا معلم", pron: "Bikam dah ya ma'allem", eng: "How much is this?", exp: "Market bargaining phrase." },
            { word: "تسلم إيدك", pron: "Teslam idak", eng: "Well done / Great job", exp: "Praise for good work or meal." },
            { word: "ألف سلامة عليك", pron: "Alf salama 'aleik", eng: "Get well soon", exp: "Compassionate illness greeting." },
            { word: "منور يا كبير", pron: "Menawwar ya kabeer", eng: "You brighten the place boss", exp: "Warm welcome." },
            { word: "على راسي من فوق", pron: "Ala rasi men foq", eng: "With my pleasure / My honor", exp: "Expression of deep respect." }
        ];

        content.innerHTML = `
            <div style="text-align: center; margin-bottom: 16px;">
                <span class="tag" style="border-color: var(--emerald); color: var(--emerald);"><i class="fa-solid fa-fire text-gold"></i> Daily 10 Egyptian Phrases Quest</span>
                <h2 style="font-size: 20px; color: var(--text-light); margin-top: 6px;">${levelName}</h2>
            </div>

            <div style="display: flex; flex-direction: column; gap: 10px; max-height: 50vh; overflow-y: auto; padding-right: 6px;">
                ${samplePhrases.map((p, idx) => `
                    <div style="padding: 10px 14px; background: var(--surface-dark); border-radius: 12px; border-left: 4px solid var(--emerald); display: flex; align-items: center; justify-content: space-between;">
                        <div>
                            <strong style="font-size: 16px; color: var(--warm-sand);">${idx + 1}. ${p.word}</strong>
                            <p style="font-size: 12px; color: var(--text-muted); margin: 2px 0 0 0;">🗣️ <em>${p.pron}</em> — ${p.eng}</p>
                        </div>
                        <button class="btn btn-outline" style="padding: 4px 10px; font-size: 11px;" onclick="speakText('${p.word}', 'ar-EG')">
                            <i class="fa-solid fa-volume-high"></i>
                        </button>
                    </div>
                `).join('')}
            </div>

            <button class="btn btn-primary" style="width: 100%; justify-content: center; margin-top: 18px; padding: 14px;" onclick="claimDialectXP(100)">
                <i class="fa-solid fa-circle-check"></i> Complete Quest & Claim 100 XP
            </button>
        `;

        openLessonDialog(modal);
    };

    window.claimDialectXP = function(xp) {
        let currentXP = parseInt(localStorage.getItem('saleem_user_xp') || '0', 10) || 0;
        currentXP += xp;
        localStorage.setItem('saleem_user_xp', currentXP);
        persistLocalProgressBackup();
        updateLocalLearningStats();

        document.getElementById('dialect-modal').style.display = 'none';
        renderDuolingoSnakePath();
    };

    // Initial render call (only when selectLearningTrack did not already initialize)
    if (!btnTrackDialect) renderDuolingoSnakePath();

    // -------------------------------------------------------------
    // 7. GOOGLE MAPS API LEGAL INSTITUTIONS ACCESS SYSTEM
    // -------------------------------------------------------------
    const legalInstitutionsData = [];
    const instGrid = document.getElementById('institutions-directory-grid');
    const instCatChips = document.getElementById('institution-category-chips');
    const instSearchInput = document.getElementById('institution-search-input');
    const findHelpButton = document.getElementById('find-help-btn');
    const chooseAreaButton = document.getElementById('choose-area-btn');
    const searchAreaButton = document.getElementById('search-area-btn');
    const manualAreaPanel = document.getElementById('manual-area-panel');
    const serviceStatus = document.getElementById('service-location-status');
    const governorateSelect = document.getElementById('service-governorate');
    const citySelect = document.getElementById('service-city');
    const serviceSort = document.getElementById('service-sort');
    const institutionMap = document.getElementById('institution-map');
    let serviceMap, institutionMarkers, institutionMapKey;
    let serviceCoordinates = null;
    let savedServiceLocation = null;
    let serviceAreaSave = Promise.resolve();
    let gpsProfileSave = Promise.resolve();
    const contactInput = document.getElementById('profile-contact-email');
    const removeGps = document.getElementById('profile-remove-gps');
    let serviceLocationWatch = null;
    let serviceArea = null;
    let serviceAreaAccount;
    let serviceAreaRevision = 0;
    let serviceStatusKey = 'servicePermission';
    let serviceLocationRequest = 0;

    function refreshServiceResults() {
        const category = instCatChips?.querySelector('.chip-btn.active')?.dataset.instCat || 'all';
        renderInstitutionsDirectoryUI(category, instSearchInput?.value || '');
    }

    function renderServiceMap(results) {
        if (!institutionMap) return;
        const points = results.filter(item => item.lat !== null && item.lng !== null);
        const location = serviceCoordinates || (!serviceArea && savedServiceLocation);
        const userPoint = location && [location.latitude, location.longitude];
        institutionMap.hidden = (!points.length && !userPoint) || !window.L;
        if (institutionMap.hidden || !institutionMap.clientWidth) {
            institutionMapKey = undefined;
            return;
        }
        const L = window.L;
        if (!serviceMap) {
            serviceMap = L.map(institutionMap, { scrollWheelZoom: false, maxZoom: 19, zoomControl: true });
            L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 19,
                referrerPolicy: 'strict-origin-when-cross-origin',
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
            }).addTo(serviceMap);
            institutionMarkers = L.featureGroup().addTo(serviceMap);
        }
        const language = getSelectedLanguage();
        const key = JSON.stringify([language, Boolean(serviceCoordinates), userPoint, points.map(item => [item.id, item.distanceKm])]);
        serviceMap.invalidateSize();
        if (key === institutionMapKey) return;
        institutionMapKey = key;
        institutionMarkers.clearLayers();
        if (userPoint) {
            const labels = {
                en: 'Your location', ar: 'موقعك', fr: 'Votre position', so: 'Goobtaada',
                am: 'አካባቢዎ', ti: 'ቦታኻ', sw: 'Eneo lako', ha: 'Wurinka', om: 'Bakka kee',
            };
            const label = document.createElement('span');
            label.dir = 'auto';
            label.textContent = serviceCoordinates ? (labels[language] || labels.en) : privateProfileText('gps');
            const icon = L.divIcon({ html: '🧭', className: 'service-user-pin', iconSize: [38, 38], iconAnchor: [19, 19] });
            L.marker(userPoint, { icon, title: label.textContent, alt: label.textContent, zIndexOffset: 1000 })
                .bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -12] })
                .addTo(institutionMarkers);
        }
        const directions = getAppActionText('directions');
        for (const item of points) {
            const popup = document.createElement('div');
            popup.dir = 'auto';
            const title = document.createElement('strong');
            title.textContent = item.name;
            const address = document.createElement('p');
            address.textContent = item.address;
            const link = document.createElement('a');
            link.href = serviceDirections(item);
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = directions;
            popup.append(title, address, link);
            L.marker([item.lat, item.lng], { title: item.name, alt: item.name }).bindPopup(popup).addTo(institutionMarkers);
        }
        const focus = userPoint
            ? points.filter(item => item.distanceKm <= 100).sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 5)
            : points;
        const bounds = focus.map(item => [item.lat, item.lng]);
        if (userPoint) bounds.push(userPoint);
        serviceMap.fitBounds(bounds, { padding: [40, 40], maxZoom: 14, animate: false });
    }

    function serviceDirections(item) {
        const destination = `${item.lat},${item.lng}`;
        return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&dir_action=navigate&hl=${encodeURIComponent(getSelectedLanguage())}`;
    }

    function serviceCoordinate(value, bound) {
        if (value == null || String(value).trim() === '') return null;
        const number = Number(value);
        return Number.isFinite(number) && Math.abs(number) <= bound ? number : null;
    }

    function serviceDistance(item) {
        const location = serviceCoordinates || (!serviceArea && savedServiceLocation);
        if (!location || item.lat === null || item.lng === null) return null;
        const radians = Math.PI / 180;
        const lat = location.latitude * radians;
        const destinationLat = item.lat * radians;
        const deltaLng = (item.lng - location.longitude) * radians;
        const a = Math.sin((destinationLat - lat) / 2) ** 2 +
            Math.cos(lat) * Math.cos(destinationLat) * Math.sin(deltaLng / 2) ** 2;
        return 12742 * Math.asin(Math.sqrt(Math.min(1, a)));
    }


    function normalizeInstitutionCategory(category) {
        const key = String(category || '').toLowerCase();
        if (key === 'healthcare') return 'health';
        if (key === 'education' || key === 'employment' || key === 'refugee_support' || key === 'ngo' || key === 'government' || key === 'training' || key === 'programming' || key === 'pharmacy') return key;
        return key || 'legal';
    }

    function renderInstitutionsDirectoryUI(selectedCat = 'all', searchQuery = '') {
        if (!instGrid) return;
        instGrid.innerHTML = '';
        const selectedLanguage = getSelectedLanguage();
        const isArabic = selectedLanguage === 'ar';

        let filtered = legalInstitutionsData.filter(item => serviceCoordinates || !serviceArea ||
            (item.governorate === serviceArea.governorate && (!serviceArea.city || item.city === serviceArea.city)));
        if (selectedCat !== 'all') {
            filtered = filtered.filter(i => i.cat === selectedCat);
        }
        if (searchQuery.trim().length > 0) {
            const q = searchQuery.toLowerCase().trim();
            filtered = filtered.filter(i => i.name.toLowerCase().includes(q) || i.address.toLowerCase().includes(q) || i.phrase.toLowerCase().includes(q) || i.services.toLowerCase().includes(q));
        }

        filtered = filtered.map(item => ({ ...item, distanceKm: serviceDistance(item) }));
        if (serviceSort?.value === 'recently-verified') {
            filtered.sort((a, b) => (b.sourceCheckedAt || '').localeCompare(a.sourceCheckedAt || ''));
        } else if (serviceCoordinates || (!serviceArea && savedServiceLocation)) {
            filtered.sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));
        }
        renderServiceMap(filtered);

        if (filtered.length === 0) {
            instGrid.innerHTML = `
                <div class="empty-state" style="grid-column: 1 / -1;">
                    <i class="fa-solid fa-map-location-dot"></i>
                    <h4>${escapeHtml(getLanguageRuntimeText('serviceNoResults', selectedLanguage))}</h4>
                    <p>${escapeHtml(getLanguageRuntimeText('coverageNotice', selectedLanguage))}</p>
                </div>
            `;
            return;
        }

        filtered.forEach(inst => {
            const card = document.createElement('div');
            card.className = 'card action-card';
            card.style.padding = '16px';
            card.style.margin = '0';
            card.style.background = 'var(--bg-dark)';
            card.style.border = '1px solid var(--glass-border)';

            const docsListHTML = inst.docs.map(d => `<li style="font-size: 11px; color: var(--text-light); margin-bottom: 2px;">- ${escapeHtml(d)}</li>`).join('');
            const showSourceLanguageDetails = selectedLanguage === 'en' || isArabic;
            const phone = inst.phone.split('/')[0].replace(/[^+\d]/g, '');
            const sourceHTML = inst.sourceUrl ? `
                <div style="padding: 8px 10px; background: rgba(232, 171, 99, 0.1); border-left: 3px solid var(--warm-sand); border-radius: 6px; margin-bottom: 12px;">
                    <strong style="font-size: 10px; color: var(--warm-sand); display: block;">${escapeHtml(getAppActionText('sourceChecked'))}${inst.sourceCheckedAt ? ` ${escapeHtml(inst.sourceCheckedAt)}` : ''}</strong>
                    <a href="${escapeHtml(inst.sourceUrl)}" target="_blank" rel="noopener noreferrer" style="font-size: 11px; color: var(--text-light);">${escapeHtml(inst.sourceName || getAppActionText('officialSource'))}</a>
                    ${showSourceLanguageDetails && inst.trustNote ? `<p style="font-size: 11px; color: var(--text-muted); margin: 4px 0 0 0;">${escapeHtml(inst.trustNote)}</p>` : ''}
                </div>
            ` : '';

            card.innerHTML = `
                <div style="display: flex; align-items: flex-start; justify-content: space-between; margin-bottom: 8px;">
                    <span class="tag tag-ngo" style="font-size: 10px;">${escapeHtml(getUiTranslation(({ unhcr: 'catUnhcr', immigration: 'catImmigration', health: 'catHealth', legal: 'catLegal', police: 'catPolice' }[inst.cat] || 'verifiedServices'), selectedLanguage))}</span>
                    ${showSourceLanguageDetails && inst.wait ? `<span style="font-size: 10px; color: var(--emerald); font-weight: 600;"><i class="fa-solid fa-clock"></i> ${escapeHtml(inst.wait)}</span>` : ''}
                </div>
                <h3 style="font-size: 16px; color: #fff; margin-bottom: 6px;">${escapeHtml(inst.name)}</h3>
                <p style="font-size: 12px; color: var(--text-muted); margin-bottom: 8px;"><i class="fa-solid fa-location-dot text-gold"></i> ${escapeHtml(inst.address || '')}${inst.distanceKm !== null && inst.distanceKm !== undefined ? ` · ${escapeHtml(new Intl.NumberFormat(selectedLanguage, { maximumFractionDigits: 1 }).format(inst.distanceKm))} km` : ''}</p>
                ${inst.services ? `<p dir="auto">${escapeHtml(inst.services)}</p>` : ''}
                ${inst.languages ? `<p dir="auto">${escapeHtml(inst.languages)}</p>` : ''}
                ${showSourceLanguageDetails && inst.hours ? `<p style="font-size: 11px; color: var(--warm-sand); margin-bottom: 10px;">${escapeHtml(inst.hours)}</p>` : ''}

                ${showSourceLanguageDetails && inst.docs.length ? `<div style="padding: 8px 10px; background: var(--surface-dark); border-radius: 8px; margin-bottom: 10px;">
                    <strong style="font-size: 11px; color: var(--warm-sand); display: block; margin-bottom: 4px;"><i class="fa-solid fa-clipboard-check"></i> ${escapeHtml(getAppActionText('requiredDocs'))}:</strong>
                    <ul style="list-style: none; padding: 0; margin: 0;">${docsListHTML}</ul>
                </div>` : ''}

                ${showSourceLanguageDetails && inst.phrase ? `<div style="padding: 8px 10px; background: rgba(16, 185, 129, 0.1); border-left: 3px solid var(--emerald); border-radius: 6px; margin-bottom: 12px;"><strong style="font-size: 10px; color: var(--emerald); display: block;">💡 ${isArabic ? 'عبارة مصرية مفيدة' : 'Useful Phrase to Say:'}</strong><span style="font-size: 12px; color: #fff;">"${escapeHtml(inst.phrase)}"</span></div>` : ''}
                ${sourceHTML}

                <div style="display: flex; gap: 8px; align-items: center; margin-top: auto;">
                    ${phone ? `<a href="tel:${escapeHtml(phone)}" class="btn btn-primary" style="padding: 6px 12px; font-size: 11px; text-decoration: none; flex: 1; justify-content: center;"><i class="fa-solid fa-phone"></i> ${escapeHtml(getAppActionText('call'))}</a>` : ''}
                    ${inst.lat !== null && inst.lng !== null ? `<a href="${escapeHtml(serviceDirections(inst))}" target="_blank" rel="noopener noreferrer" class="btn btn-outline" style="padding: 6px 12px; font-size: 11px; text-decoration: none; flex: 1; justify-content: center;">
                        <i class="fa-solid fa-diamond-turn-right"></i> ${escapeHtml(getAppActionText('directions'))}
                    </a>` : ''}
                </div>
            `;
            if (inst.services && selectedLanguage !== 'en') {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'btn btn-outline';
                button.textContent = getAppActionText('translate');
                const translation = document.createElement('div');
                translation.setAttribute('role', 'status');
                const translate = () => translateInlineContent({
                    cacheKey: `service:${inst.id}`,
                    text: [inst.services, inst.hours, inst.languages, ...inst.docs].filter(Boolean).join('\n'),
                    container: translation,
                    triggerBtn: button,
                    retryCall: translate,
                });
                button.addEventListener('click', translate);
                card.append(button, translation);
            }
            instGrid.appendChild(card);
        });
    }

    async function loadServerResources() {
        try {
            const resources = [];
            for (let page = 1; page <= 1000; page++) {
                const data = await API.fetch(`/resources?limit=100&page=${page}&status=verified`);
                const batch = data?.resources || [];
                resources.push(...batch);
                if (batch.length < 100) break;
            }
            if (resources.length) {
                const mapped = resources.filter(r => r.verification_status === 'verified' && !r.is_demo_data).map(r => ({
                    id: r.id,
                    name: r.name,
                    cat: r.id === 'res-1' ? 'unhcr' : normalizeInstitutionCategory(r.category),
                    type: String(r.category || '').toUpperCase(),
                    address: r.address || r.location || '',
                    phone: r.phone || '',
                    hours: r.hours || '',
                    wait: r.wait_time || '',
                    services: r.services || r.description || '',
                    languages: r.languages || '',
                    docs: Array.isArray(r.required_documents) ? r.required_documents : [],
                    phrase: r.useful_phrase || 'محتاج مساعدة من فضلكم',
                    lat: serviceCoordinate(r.latitude, 90),
                    lng: serviceCoordinate(r.longitude, 180),
                    governorate: r.governorate || '',
                    city: r.city || '',
                    sourceName: r.source_name,
                    sourceUrl: r.source_url,
                    sourceCheckedAt: r.source_checked_at,
                    trustNote: r.trust_note
                }));

                const existingIds = new Set(legalInstitutionsData.map(i => i.id));
                mapped.forEach(m => {
                    if (!existingIds.has(m.id)) legalInstitutionsData.push(m);
                });
                populateAreaSelectors();
                updateServiceLocationCopy();
                refreshServiceResults();
            }
        } catch (e) {
            console.warn('Resources server sync offline fallback:', e);
        }
    }

    function updateServiceLocationCopy() {
        const language = getSelectedLanguage();
        const liveLabels = {
            en: ['Live location follows you while this map is open.', 'Stop live location'],
            ar: ['يتحدّث موقعك مباشرةً ما دامت هذه الخريطة مفتوحة.', 'إيقاف الموقع المباشر'],
            fr: ['Votre position est actualisée tant que cette carte est ouverte.', 'Arrêter la localisation en direct'],
            so: ['Goobtaada way cusboonaataa inta khariidaddu furan tahay.', 'Jooji goobta tooska ah'],
            am: ['ይህ ካርታ ክፍት ሲሆን አካባቢዎ ይዘምናል።', 'ቀጥታ አካባቢን አቁም'],
            ti: ['እዚ ካርታ ክፉት ከሎ ቦታኻ ይሕደስ።', 'ቀጥታዊ ቦታ ደው ኣብል'],
            sw: ['Eneo lako husasishwa ramani hii ikiwa wazi.', 'Zima eneo la moja kwa moja'],
            ha: ['Ana sabunta wurinka yayin da wannan taswira take buɗe.', 'Dakatar da wurin kai tsaye'],
            om: ['Kaartaan kun banaa yeroo ta’u bakki kee ni haaromfama.', 'Bakka kallattii dhaabi'],
        };
        const [liveDescription, stopLabel] = liveLabels[language];
        const text = key => getLanguageRuntimeText(key, getSelectedLanguage());
        const labels = {
            'find-help-label': serviceLocationWatch !== null ? stopLabel
                : API.getToken() ? `${text('serviceFindHelp')} · ${privateProfileText('saveGps')}` : text('serviceFindHelp'),
            'choose-area-label': text('serviceChooseArea'),
            'search-area-label': text('serviceSearchArea'),
            'service-governorate-label': text('serviceGovernorate'),
            'service-city-label': text('serviceCity'),
            'service-sort-label': text('serviceSort')
        };
        Object.entries(labels).forEach(([id, value]) => { const element = document.getElementById(id); if (element) element.textContent = value; });
        if (findHelpButton) findHelpButton.dataset.savesGps = String(Boolean(API.getToken()) && serviceLocationWatch === null);
        if (serviceStatus) {
            const areaLabel = [serviceArea?.governorate, serviceArea?.city]
                .filter((value, index, values) => value && values.indexOf(value) === index).join(' · ');
            serviceStatus.textContent = serviceStatusKey === 'servicePermission'
                ? liveDescription : text(serviceStatusKey);
            if (serviceStatusKey === 'serviceChooseArea' && areaLabel) serviceStatus.textContent += ` · ${areaLabel}`;
        }
        if (serviceSort) {
            const selected = serviceSort.value || 'best-match';
            serviceSort.innerHTML = `<option value="nearest">${escapeHtml(text('serviceNearest'))}</option><option value="best-match">${escapeHtml(text('serviceBestMatch'))}</option><option value="recently-verified">${escapeHtml(text('serviceRecentlyVerified'))}</option>`;
            serviceSort.value = selected;
        }
    }

    function populateAreaSelectors() {
        if (!governorateSelect || !citySelect) return;
        const governorates = [...new Set(legalInstitutionsData.map(item => item.governorate).filter(Boolean))].sort();
        governorateSelect.innerHTML = governorates.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
        if (governorates.includes(serviceArea?.governorate)) governorateSelect.value = serviceArea.governorate;
        populateServiceCities();
        if (serviceArea?.city && governorateSelect.value === serviceArea.governorate) citySelect.value = serviceArea.city;
    }

    function readServiceArea(value) {
        try {
            const area = JSON.parse(value);
            return typeof area?.governorate === 'string' && area.governorate && typeof area.city === 'string'
                ? { governorate: area.governorate, city: area.city } : null;
        } catch {
            return null;
        }
    }

    function privateProfileText(key) {
        const en = {
            locations: 'Saved locations', area: 'Manual area', gps: 'Saved GPS location',
            remove: 'Remove saved GPS', contact: 'Contact information', email: 'Contact email',
            save: 'Save', saveGps: 'Save GPS to my profile', saved: 'Saved to your profile.',
            failed: 'Could not save to your profile. Try again.',
        };
        const ar = {
            locations: 'المواقع المحفوظة', area: 'المنطقة المختارة يدويًا', gps: 'موقع GPS المحفوظ',
            remove: 'احذف موقع GPS المحفوظ', contact: 'بيانات التواصل', email: 'البريد الإلكتروني للتواصل',
            save: 'حفظ', saveGps: 'احفظ موقعي في ملفي الشخصي', saved: 'تم الحفظ في ملفك الشخصي.',
            failed: 'تعذّر الحفظ في ملفك الشخصي. جرّب مرة تانية.',
        };
        return (getSelectedLanguage() === 'ar' ? ar : en)[key];
    }

    function renderPrivateProfile() {
        document.querySelectorAll('[data-profile-setting]').forEach(element => {
            element.textContent = privateProfileText(element.dataset.profileSetting);
        });
        const area = document.getElementById('profile-saved-area');
        const gps = document.getElementById('profile-saved-gps');
        if (area) area.textContent = serviceArea
            ? [...new Set([serviceArea.city, serviceArea.governorate].filter(Boolean))].join(' · ') : '—';
        if (gps) gps.textContent = savedServiceLocation
            ? `${savedServiceLocation.latitude}, ${savedServiceLocation.longitude}` : '—';
        if (removeGps) removeGps.hidden = !savedServiceLocation || !API.getToken();
    }

    function savePrivateGps(location, token = API.getToken()) {
        if (!token) return;
        const status = document.getElementById('profile-location-status');
        gpsProfileSave = gpsProfileSave.then(async () => {
            if (API.getToken() !== token) return;
            try {
                await API.fetch('/auth/profile', { method: 'PUT', body: JSON.stringify({ service_location: location }) });
                if (API.getToken() !== token) return;
                savedServiceLocation = location;
                if (status) status.textContent = privateProfileText('saved');
                renderPrivateProfile();
                refreshServiceResults();
            } catch {
                if (status && API.getToken() === token) status.textContent = privateProfileText('failed');
            }
        });
    }

    async function restoreServiceArea() {
        if (!instGrid) return;
        const token = API.getToken();
        const account = localStorage.getItem('saleem_user_id') || 'guest';
        if (serviceAreaAccount?.token === token && serviceAreaAccount.account === account) return;
        serviceAreaAccount = { token, account };
        const revision = ++serviceAreaRevision;
        const key = `saleem_service_area:${account}`;
        serviceArea = readServiceArea(localStorage.getItem(key));
        savedServiceLocation = null;
        if (contactInput) contactInput.value = '';
        renderPrivateProfile();
        if (serviceArea && !serviceCoordinates) serviceStatusKey = 'serviceChooseArea';
        populateAreaSelectors();
        updateServiceLocationCopy();
        refreshServiceResults();
        if (!token) return;
        try {
            const data = await API.fetch('/auth/me');
            if (API.getToken() !== token || revision !== serviceAreaRevision) return;
            serviceArea = readServiceArea(data.user?.service_area) || serviceArea;
            savedServiceLocation = JSON.parse(data.user?.service_location || 'null');
            if (contactInput && document.activeElement !== contactInput) contactInput.value = data.user?.contact_email || '';
            if (serviceArea) localStorage.setItem(key, JSON.stringify(serviceArea));
            if (serviceArea && !serviceCoordinates) serviceStatusKey = 'serviceChooseArea';
            renderPrivateProfile();
            populateAreaSelectors();
            updateServiceLocationCopy();
            refreshServiceResults();
        } catch {
            if (revision === serviceAreaRevision) serviceAreaAccount = undefined;
        }
    }

    function populateServiceCities() {
        if (!governorateSelect || !citySelect) return;
        const cities = [...new Set(legalInstitutionsData
            .filter(item => item.governorate === governorateSelect.value)
            .map(item => item.city).filter(Boolean))].sort();
        citySelect.innerHTML = `<option value="">${escapeHtml(getUiTranslation('allInstitutions'))}</option>` +
            cities.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join('');
    }

    function stopServiceLocation(status = 'servicePermission') {
        if (serviceLocationWatch === null) return;
        serviceLocationRequest++;
        navigator.geolocation.clearWatch(serviceLocationWatch);
        serviceLocationWatch = null;
        serviceCoordinates = null;
        serviceStatusKey = status === 'servicePermission' && serviceArea ? 'serviceChooseArea' : status;
        if (serviceSort?.value === 'nearest') serviceSort.value = 'best-match';
        updateServiceLocationCopy();
        refreshServiceResults();
    }

    function toggleServiceLocation() {
        if (serviceLocationWatch !== null) {
            stopServiceLocation();
            return;
        }
        const request = ++serviceLocationRequest;
        const token = findHelpButton?.dataset.savesGps === 'true' ? API.getToken() : null;
        const fallback = key => {
            if (request !== serviceLocationRequest) return;
            stopServiceLocation(key);
            serviceStatusKey = key;
            if (manualAreaPanel) manualAreaPanel.hidden = false;
            updateServiceLocationCopy();
        };
        if (!navigator.geolocation) {
            fallback('serviceGpsUnavailable');
            return;
        }
        serviceLocationWatch = navigator.geolocation.watchPosition(position => {
            if (request !== serviceLocationRequest) return;
            const firstFix = serviceCoordinates === null;
            if (!firstFix && serviceDistance({ lat: position.coords.latitude, lng: position.coords.longitude }) < 0.02) return;
            serviceCoordinates = position.coords;
            serviceStatusKey = 'serviceNearest';
            if (firstFix) {
                savePrivateGps({ latitude: position.coords.latitude, longitude: position.coords.longitude }, token);
                if (serviceSort) serviceSort.value = 'nearest';
                if (manualAreaPanel) manualAreaPanel.hidden = true;
                updateServiceLocationCopy();
            }
            refreshServiceResults();
        }, error => fallback(error.code === 1 ? 'serviceLocationDenied' : 'serviceGpsUnavailable'),
        { enableHighAccuracy: false, maximumAge: 0, timeout: 10000 });
        updateServiceLocationCopy();
    }

    async function loadUserStats() {
        if (!API.getToken()) return;
        await syncLearningProgressFromServer();
        try {
            const data = await API.fetch('/user/stats');
            if (data && data.streak) {
                const streakEl = document.getElementById('stat-streak-days');
                const wordsEl = document.getElementById('stat-words-learned');
                const phrasesEl = document.getElementById('stat-phrases-mastered');
                const localCompleted = getCompletedDialectLessons();
                const localWords = localCompleted.length * 10;
                const localStreak = getLearningStreak();

                const bestStreak = Math.max(Number(data.streak.current_streak || 0), localStreak);
                const bestWords = Math.max(Number(data.streak.total_words_learned || 0), localWords);
                const bestPhrases = Math.max(Number(data.streak.total_phrases_mastered || 0), localWords);

                if (streakEl) streakEl.textContent = `🔥 ${bestStreak} ${getLanguageRuntimeText('daysLabel')}`;
                if (wordsEl) wordsEl.textContent = String(bestWords);
                if (phrasesEl) phrasesEl.textContent = String(bestPhrases);
            }
        } catch (e) {
            console.warn('Stats sync offline:', e);
        }
    }

    if (instCatChips) {
        instCatChips.querySelectorAll('.chip-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                instCatChips.querySelectorAll('.chip-btn').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                const cat = btn.getAttribute('data-inst-cat');
                const query = instSearchInput ? instSearchInput.value : '';
                renderInstitutionsDirectoryUI(cat, query);
            });
        });
    }

    if (instSearchInput) {
        instSearchInput.addEventListener('input', (e) => {
            const activeBtn = instCatChips ? instCatChips.querySelector('.chip-btn.active') : null;
            const cat = activeBtn ? activeBtn.getAttribute('data-inst-cat') : 'all';
            renderInstitutionsDirectoryUI(cat, e.target.value);
        });
    }

    findHelpButton?.addEventListener('click', toggleServiceLocation);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) stopServiceLocation();
    });
    window.addEventListener('pagehide', () => stopServiceLocation());
    chooseAreaButton?.addEventListener('click', () => {
        if (manualAreaPanel) manualAreaPanel.hidden = !manualAreaPanel.hidden;
    });
    governorateSelect?.addEventListener('change', () => {
        populateServiceCities();
        saveManualServiceArea();
    });
    citySelect?.addEventListener('change', saveManualServiceArea);
    searchAreaButton?.addEventListener('click', saveManualServiceArea);
    function saveManualServiceArea() {
        if (!governorateSelect?.value) return;
        const area = { governorate: governorateSelect.value, city: citySelect?.value || '' };
        stopServiceLocation();
        serviceAreaRevision++;
        serviceArea = area;
        const account = localStorage.getItem('saleem_user_id') || 'guest';
        const token = API.getToken();
        serviceAreaAccount = { token, account };
        localStorage.setItem(`saleem_service_area:${account}`, JSON.stringify(area));
        serviceStatusKey = 'serviceChooseArea';
        if (serviceSort) serviceSort.value = 'best-match';
        updateServiceLocationCopy();
        renderPrivateProfile();
        refreshServiceResults();
        if (!token) return;
        serviceAreaSave = serviceAreaSave.then(async () => {
            if (API.getToken() !== token) return;
            try {
                await API.fetch('/auth/profile', { method: 'PUT', body: JSON.stringify({ service_area: area }) });
            } catch {
                // The manual selection remains available on this device.
            }
        });
    }
    removeGps?.addEventListener('click', () => {
        stopServiceLocation();
        savePrivateGps(null);
    });
    document.getElementById('profile-contact-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        const status = document.getElementById('profile-contact-status');
        const token = API.getToken();
        const button = event.submitter;
        if (button) button.disabled = true;
        try {
            if (!token) throw new Error('Sign-in required');
            await API.fetch('/auth/profile', { method: 'PUT', body: JSON.stringify({ contact_email: contactInput.value }) });
            if (API.getToken() === token) status.textContent = privateProfileText('saved');
        } catch {
            if (API.getToken() === token) status.textContent = privateProfileText('failed');
        } finally {
            if (button) button.disabled = false;
        }
    });
    serviceSort?.addEventListener('change', refreshServiceResults);

    safeInitSection('verified-services', () => {
        updateServiceLocationCopy();
        renderPrivateProfile();
        refreshServiceResults();
        restoreServiceArea();
        loadServerResources();
        loadUserStats();
    });
});
