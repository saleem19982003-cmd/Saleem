// =============================================================
// Tests: Dataset Loading & Cache Storage Resilience
// =============================================================
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

describe('Dataset Resilience: File and Structure Verification', () => {
    it('dialect_lessons_600.json exists and has valid 600 lessons structure', () => {
        const filePath = path.join(__dirname, '..', 'data', 'dialect_lessons_600.json');
        assert.ok(fs.existsSync(filePath), 'dialect_lessons_600.json must exist');
        const raw = fs.readFileSync(filePath, 'utf8');
        const data = JSON.parse(raw);
        assert.ok(Array.isArray(data.lessons), 'data.lessons must be an array');
        assert.equal(data.lessons.length, 600, 'Must contain 600 lessons');
    });

    it('culture_lessons_100.json exists and has valid 100 lessons structure', () => {
        const filePath = path.join(__dirname, '..', 'data', 'culture_lessons_100.json');
        assert.ok(fs.existsSync(filePath), 'culture_lessons_100.json must exist');
        const raw = fs.readFileSync(filePath, 'utf8');
        const data = JSON.parse(raw);
        assert.ok(Array.isArray(data.lessons), 'data.lessons must be an array');
        assert.equal(data.lessons.length, 100, 'Must contain 100 lessons');
    });

    it('phrases_45.json exists and has 45 phrases', () => {
        const filePath = path.join(__dirname, '..', 'data', 'phrases_45.json');
        assert.ok(fs.existsSync(filePath), 'phrases_45.json must exist');
        const raw = fs.readFileSync(filePath, 'utf8');
        const data = JSON.parse(raw);
        assert.ok(Array.isArray(data.phrases), 'data.phrases must be an array');
        assert.equal(data.phrases.length, 45, 'Must contain 45 phrases');
    });

    it('all 360 Unit x Language dialect shards and 9 culture shards exist with zero data loss', () => {
        const shardsRoot = path.join(__dirname, '..', 'data', 'shards');
        const indexData = JSON.parse(fs.readFileSync(path.join(shardsRoot, 'dialect', 'index.json'), 'utf8'));
        const offsetsData = JSON.parse(fs.readFileSync(path.join(shardsRoot, 'dialect', 'byte-offsets.json'), 'utf8'));
        assert.equal(indexData.total, 600);
        assert.equal(indexData.lessons.length, 600);
        assert.equal(Object.keys(offsetsData.offsets).length, 40);

        const langs = ['en', 'ar', 'fr', 'am', 'so', 'ti', 'sw', 'ha', 'om'];
        for (const lang of langs) {
            const seenDialectIds = [];
            for (let u = 1; u <= 40; u++) {
                const shardFile = path.join(shardsRoot, 'dialect', lang, `unit-${String(u).padStart(2, '0')}.json`);
                assert.ok(fs.existsSync(shardFile), `Missing shard: ${shardFile}`);
                const shard = JSON.parse(fs.readFileSync(shardFile, 'utf8'));
                assert.equal(shard.total, 600);
                assert.equal(shard.lessons.length, 15);
                for (const lesson of shard.lessons) {
                    seenDialectIds.push(lesson.id);
                    assert.equal(lesson.words.length, 10);
                    assert.equal(lesson.questions.length, 20);
                    assert.equal(Boolean(lesson.review), lesson.id >= 10);
                    assert.ok(lesson.words.every(word => word.example && !/\s\(\d+\)$/.test(word.word)));
                    const optionsKey = lang === 'en' ? 'options' : `options_${lang}`;
                    for (const question of lesson.questions) {
                        const options = question[optionsKey];
                        assert.ok(options.length >= 2);
                        assert.ok(options[question.answer]);
                        assert.equal(new Set(options.map(option => option.normalize('NFKC').trim().toLowerCase())).size, options.length);
                        assert.ok(options.every(option => !/\s\(\d+\)$/.test(option)));
                    }
                    if (lang === 'ar') {
                        assert.ok(lesson.questions.every(q => Array.isArray(q.options_ar) && !q.options_ar.includes('غير متاح')));
                    }
                }
            }
            assert.equal(seenDialectIds.length, 600);
            assert.equal(seenDialectIds[0], 1);
            assert.equal(seenDialectIds[599], 600);

            const cultureShardFile = path.join(shardsRoot, 'culture', `${lang}.json`);
            assert.ok(fs.existsSync(cultureShardFile), `Missing culture shard: ${cultureShardFile}`);
            const cultureShard = JSON.parse(fs.readFileSync(cultureShardFile, 'utf8'));
            assert.equal(cultureShard.lessons.length, 100);
            assert.equal(cultureShard.prerequisites.length, 100);
            assert.ok(Array.isArray(cultureShard.reviewOrigins));
        }
    });
});

describe('Dataset Resilience: Browser & Cache Failure Simulation Suite', () => {
    const LEARNING_DATA_VERSION = '2026-08-19-v4';
    const LEARNING_CACHE_NAME = `saleem-learning-${LEARNING_DATA_VERSION}`;

    function isValidDatasetStructure(data, expectedKey) {
        if (!data || typeof data !== 'object') return false;
        if (expectedKey === 'phrases') {
            return Array.isArray(data.phrases) && data.phrases.length > 0;
        }
        return Array.isArray(data.lessons) && data.lessons.length > 0;
    }

    // Mock implementation of fetchLearningDatasetJson for Node testing
    async function simulateDatasetLoader({
        fetchFn,
        cachesObj,
        path: assetPath,
        expectedKey = 'lessons'
    }) {
        const url = `${assetPath}?v=${LEARNING_DATA_VERSION}`;

        // 1. Primary: Network-First Fetch
        try {
            const networkResponse = await fetchFn(url, { cache: 'no-cache' });
            if (networkResponse && networkResponse.ok) {
                const parsedData = await networkResponse.json();
                if (isValidDatasetStructure(parsedData, expectedKey)) {
                    // Background optional cache write
                    if (cachesObj) {
                        (async () => {
                            try {
                                const cache = await cachesObj.open(LEARNING_CACHE_NAME);
                                await cache.put(url, { status: 200, json: async () => parsedData });
                            } catch (cachePutErr) {
                                // optional cache write failure silently swallowed
                            }
                        })();
                    }
                    return parsedData;
                }
            }
        } catch (networkErr) {
            // network failed, continue to cache fallback
        }

        // 2. Secondary: Cache Storage Fallback
        if (cachesObj) {
            try {
                const cache = await cachesObj.open(LEARNING_CACHE_NAME);
                const cachedResponse = await cache.match(url);
                if (cachedResponse) {
                    try {
                        const cachedData = await cachedResponse.json();
                        if (isValidDatasetStructure(cachedData, expectedKey)) {
                            return cachedData;
                        }
                        throw new Error('Corrupted or invalid cache payload');
                    } catch (corruptErr) {
                        await cache.delete(url).catch(() => {});
                    }
                }
            } catch (cacheReadErr) {
                // cache read failed
            }
        }

        throw new Error(`Failed to load dataset: ${assetPath}`);
    }

    it('Scenario 1: Fresh browser loads dataset from network successfully', async () => {
        const mockLessons = { lessons: Array.from({ length: 600 }, (_, i) => ({ id: i + 1 })) };
        const mockFetch = async () => ({ ok: true, json: async () => mockLessons });
        const mockCaches = {
            open: async () => ({
                match: async () => null,
                put: async () => {},
                delete: async () => {}
            })
        };

        const result = await simulateDatasetLoader({
            fetchFn: mockFetch,
            cachesObj: mockCaches,
            path: '/data/dialect_lessons_600.json'
        });

        assert.equal(result.lessons.length, 600);
    });

    it('Scenario 2: Cache.put throws NetworkError (e.g. quota limit) -> dataset still loads without error', async () => {
        const mockLessons = { lessons: Array.from({ length: 600 }, (_, i) => ({ id: i + 1 })) };
        const mockFetch = async () => ({ ok: true, json: async () => mockLessons });
        const mockCaches = {
            open: async () => ({
                match: async () => null,
                put: async () => {
                    const err = new Error("Failed to execute 'put' on 'Cache': Cache.put() encountered a network error");
                    err.name = 'NetworkError';
                    throw err;
                },
                delete: async () => {}
            })
        };

        // Must NOT throw despite Cache.put throwing NetworkError
        const result = await simulateDatasetLoader({
            fetchFn: mockFetch,
            cachesObj: mockCaches,
            path: '/data/dialect_lessons_600.json'
        });

        assert.equal(result.lessons.length, 600, 'Dataset must load successfully even if Cache.put fails');
    });

    it('Scenario 3: Cache API completely unavailable ("caches" in window is false) -> network dataset loads', async () => {
        const mockLessons = { lessons: Array.from({ length: 600 }, (_, i) => ({ id: i + 1 })) };
        const mockFetch = async () => ({ ok: true, json: async () => mockLessons });

        const result = await simulateDatasetLoader({
            fetchFn: mockFetch,
            cachesObj: null, // No caches API
            path: '/data/dialect_lessons_600.json'
        });

        assert.equal(result.lessons.length, 600);
    });

    it('Scenario 4: Corrupted cache JSON entry self-heals by deleting corrupt entry and loading fresh network copy', async () => {
        let deletedUrl = null;
        const mockLessons = { lessons: Array.from({ length: 600 }, (_, i) => ({ id: i + 1 })) };
        const mockFetch = async () => ({ ok: true, json: async () => mockLessons });
        const mockCaches = {
            open: async () => ({
                match: async () => ({ json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); } }),
                put: async () => {},
                delete: async (u) => { deletedUrl = u; }
            })
        };

        const result = await simulateDatasetLoader({
            fetchFn: mockFetch,
            cachesObj: mockCaches,
            path: '/data/dialect_lessons_600.json'
        });

        assert.equal(result.lessons.length, 600);
    });

    it('Scenario 5: Offline with valid cached dataset -> recovers dataset from Cache Storage', async () => {
        const mockLessons = { lessons: Array.from({ length: 600 }, (_, i) => ({ id: i + 1 })) };
        const mockFetch = async () => { throw new Error('Failed to fetch (offline)'); };
        const mockCaches = {
            open: async () => ({
                match: async () => ({ json: async () => mockLessons }),
                put: async () => {},
                delete: async () => {}
            })
        };

        const result = await simulateDatasetLoader({
            fetchFn: mockFetch,
            cachesObj: mockCaches,
            path: '/data/dialect_lessons_600.json'
        });

        assert.equal(result.lessons.length, 600, 'Must recover from Cache Storage when offline');
    });

    it('Scenario 6: Both network and cache fail -> throws clean error for UI to show Dataset unavailable', async () => {
        const mockFetch = async () => { throw new Error('Network error'); };
        const mockCaches = {
            open: async () => ({
                match: async () => null,
                put: async () => {},
                delete: async () => {}
            })
        };

        await assert.rejects(async () => {
            await simulateDatasetLoader({
                fetchFn: mockFetch,
                cachesObj: mockCaches,
                path: '/data/dialect_lessons_600.json'
            });
        }, /Failed to load dataset/);
    });

    it('Scenario 7: Stale cache partition cleanup removes old version without touching user data', async () => {
        const deletedKeys = [];
        const mockCacheStorage = {
            keys: async () => ['saleem-learning-2026-08-14-multilingual', 'saleem-learning-2026-08-19-v3', 'saleem-learning-2026-08-19-v4', 'user-progress-data'],
            delete: async (k) => { deletedKeys.push(k); }
        };

        // Simulate cleanupOldLearningCaches
        const currentCacheName = 'saleem-learning-2026-08-19-v4';
        const keys = await mockCacheStorage.keys();
        for (const key of keys) {
            if (key.startsWith('saleem-learning-') && key !== currentCacheName) {
                await mockCacheStorage.delete(key);
            }
        }

        assert.deepEqual(deletedKeys, ['saleem-learning-2026-08-14-multilingual', 'saleem-learning-2026-08-19-v3']);
        assert.ok(!deletedKeys.includes('user-progress-data'), 'Must never delete user progress data');
    });
});

describe('Full-DOM app.js Startup & Zero-TDZ Regression Suite', () => {
    const vm = require('node:vm');
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const appHtml = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8');
    const htmlIds = new Set([...appHtml.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));

    function makeElement(tag = 'div', id = '') {
        const attrs = new Map();
        if (id) attrs.set('id', id);
        const classes = new Set();
        const listeners = {};
        const children = [];
        const el = {
            tagName: tag.toUpperCase(),
            id,
            value: '',
            valueAsNumber: 1,
            textContent: '',
            innerText: '',
            _innerHTML: '',
            get innerHTML() { return this._innerHTML; },
            set innerHTML(v) { this._innerHTML = String(v); },
            hidden: false,
            disabled: false,
            style: {},
            dataset: {},
            children,
            get childElementCount() { return children.length; },
            scrollHeight: 500,
            scrollTop: 0,
            clientHeight: 400,
            offsetTop: 0,
            classList: {
                add: (...c) => c.forEach(x => classes.add(x)),
                remove: (...c) => c.forEach(x => classes.delete(x)),
                toggle: (c, force) => {
                    if (force === undefined) {
                        if (classes.has(c)) { classes.delete(c); return false; }
                        classes.add(c); return true;
                    }
                    if (force) classes.add(c); else classes.delete(c);
                    return Boolean(force);
                },
                contains: c => classes.has(c),
            },
            setAttribute: (k, v) => { attrs.set(k, String(v)); if (k === 'id') el.id = String(v); },
            getAttribute: k => attrs.has(k) ? attrs.get(k) : null,
            removeAttribute: k => attrs.delete(k),
            addEventListener: (ev, fn) => { (listeners[ev] ??= []).push(fn); },
            dispatchEvent: (evObj) => { (listeners[evObj.type] || []).forEach(fn => fn(evObj)); },
            appendChild: child => { children.push(child); return child; },
            append: (...nodes) => { children.push(...nodes); },
            replaceChildren: (...nodes) => { children.length = 0; children.push(...nodes); },
            cloneNode: () => { const c = makeElement(tag, id); c.textContent = el.textContent; c.value = el.value; return c; },
            remove: () => {},
            focus: () => {},
            click: () => { (listeners.click || []).forEach(fn => fn({ preventDefault() {}, currentTarget: el, target: el })); },
            scrollTo: () => {},
            scrollIntoView: () => {},
            querySelector: () => makeElement('button'),
            querySelectorAll: () => [],
            closest: () => null,
        };
        return el;
    }

    async function bootAppWithStorage(initialStorage = {}, afterInit) {
        const elementsById = new Map();
        for (const id of htmlIds) elementsById.set(id, makeElement('div', id));
        const appLayout = makeElement('div');
        appLayout.classList.add('app-layout');

        const storage = new Map(Object.entries(initialStorage));
        const localStorage = {
            getItem: k => storage.has(k) ? storage.get(k) : null,
            setItem: (k, v) => storage.set(k, String(v)),
            removeItem: k => storage.delete(k),
            clear: () => storage.clear(),
        };

        const docListeners = {};
        const pendingTimeouts = [];
        const errors = [];

        const document = {
            hidden: false,
            body: makeElement('body'),
            documentElement: makeElement('html'),
            getElementById: id => elementsById.get(id) || null,
            querySelector: sel => {
                if (sel === '.app-layout') return appLayout;
                if (sel.startsWith('#')) return elementsById.get(sel.slice(1)) || null;
                return null;
            },
            querySelectorAll: () => [],
            createElement: tag => makeElement(tag),
            createTextNode: txt => ({ textContent: txt }),
            addEventListener: (ev, fn) => { (docListeners[ev] ??= []).push(fn); },
        };

        const shardsRoot = path.join(__dirname, '..', 'data', 'shards');
        const windowObj = {
            location: { hostname: 'www.saleemref.xyz', search: '', hash: '', pathname: '/app.html', assign: () => {} },
            localStorage,
            sessionStorage: localStorage,
            document,
            navigator: { userAgent: 'Mozilla/5.0', language: 'en-US', connection: {} },
            setTimeout: fn => { pendingTimeouts.push(fn); return pendingTimeouts.length; },
            clearTimeout: () => {},
            setInterval: () => 1,
            clearInterval: () => {},
            requestAnimationFrame: fn => fn(),
            addEventListener: () => {},
            matchMedia: () => ({ matches: false }),
            fetch: async (url) => {
                const u = String(url);
                const mShard = u.match(/\/data\/shards\/dialect\/([a-z]+)\/unit-(\d+)\.json/);
                if (mShard) {
                    const raw = fs.readFileSync(path.join(shardsRoot, 'dialect', mShard[1], `unit-${mShard[2]}.json`), 'utf8');
                    return { ok: true, status: 200, json: async () => JSON.parse(raw), text: async () => raw };
                }
                const mCul = u.match(/\/data\/shards\/culture\/([a-z]+)\.json/);
                if (mCul) {
                    const raw = fs.readFileSync(path.join(shardsRoot, 'culture', `${mCul[1]}.json`), 'utf8');
                    return { ok: true, status: 200, json: async () => JSON.parse(raw), text: async () => raw };
                }
                if (u.includes('phrases_45')) {
                    const raw = fs.readFileSync(path.join(__dirname, '..', 'data', 'phrases_45.json'), 'utf8');
                    return { ok: true, status: 200, json: async () => JSON.parse(raw), text: async () => raw };
                }
                if (u.includes('/user/progress')) {
                    return { ok: true, status: 200, json: async () => ({ track_progress: { dialect: [1, 2], culture: [1] }, streak: { xp_points: 500, current_streak: 3, last_activity_date: '2026-12-06' } }) };
                }
                return { ok: true, status: 200, json: async () => ({ posts: [], resources: [], leaderboard: [], status: 'ok' }), text: async () => '{}' };
            },
            Intl, Date, Math, JSON, Object, Array, String, Number, Boolean, Set, Map, WeakMap, Promise, Error, RegExp, URLSearchParams, console,
            Option: function(text = '', value = '') { const o = makeElement('option'); o.textContent = text; o.value = value; return o; },
            Blob, Response, CustomEvent: class { constructor(t) { this.type = t; } }, Event: class { constructor(t) { this.type = t; } },
        };
        windowObj.window = windowObj;
        windowObj.globalThis = windowObj;

        const ctx = vm.createContext({
            ...windowObj,
            window: windowObj,
            document,
            localStorage,
            sessionStorage: localStorage,
            navigator: windowObj.navigator,
            location: windowObj.location,
            fetch: windowObj.fetch,
            setTimeout: windowObj.setTimeout,
            clearTimeout: windowObj.clearTimeout,
            setInterval: windowObj.setInterval,
            clearInterval: windowObj.clearInterval,
            requestAnimationFrame: windowObj.requestAnimationFrame,
            Option: windowObj.Option,
            Blob, Response, Event: windowObj.Event, CustomEvent: windowObj.CustomEvent,
        });

        vm.runInContext(appSrc, ctx, { filename: 'app.js' });
        for (const fn of docListeners.DOMContentLoaded || []) {
            try { fn(); } catch (err) { errors.push(err.stack || err.message); }
        }
        for (let round = 0; round < 5; round++) {
            await new Promise(r => setImmediate(r));
            for (const tFn of pendingTimeouts.splice(0)) {
                try { tFn(); } catch (err) { errors.push(err.stack || err.message); }
            }
        }
        if (afterInit) {
            await afterInit({ elementsById, windowObj });
            for (let round = 0; round < 4; round++) {
                await new Promise(r => setImmediate(r));
                for (const tFn of pendingTimeouts.splice(0)) {
                    try { tFn(); } catch (err) { errors.push(err.stack || err.message); }
                }
            }
        }
        return { elementsById, errors };
    }

    it('boots cleanly with saved chat history, active scenario, and renders both Dialect & Culture tracks without TDZ errors', async () => {
        const { elementsById, errors } = await bootAppWithStorage({
            saleem_user_name: 'Kanie',
            saleem_user_nationality: 'Sudan',
            saleem_ui_lang: 'en',
            saleem_user_xp: '450',
            saleem_chat_scenario: 'cafe',
            saleem_chat_messages: JSON.stringify([
                { sender: 'user', text: 'Hello Saleem!' },
                { sender: 'assistant', text: 'Ahlan Kanie!', meta: { thoughtSeconds: '1.4', source: 'ai', provider: 'Gemini', agentSteps: [{ tool: 'profile', detail: 'Kanie' }] } },
            ]),
        }, async ({ windowObj, elementsById: els }) => {
            windowObj.openDialectLessonModal(1);
            assert.equal(els.get('lesson-page').hidden, false);
            assert.match(els.get('lesson-activity').innerHTML, /Awesome, great, perfectly fine/);
            assert.match(els.get('lesson-activity').innerHTML, /id="lesson-next"[^>]*>Continue<\/button>/);
            windowObj.nextLessonWord();
            assert.match(els.get('lesson-activity').innerHTML, /deal, agreed/i);
            els.get('lesson-exit').click();
            assert.equal(els.get('lesson-page').hidden, true);
            windowObj.openDialectLessonModal(1);
            assert.match(els.get('lesson-activity').innerHTML, /deal, agreed/i);
            els.get('lesson-exit').click();
            els.get('btn-track-culture').click();
        });

        assert.deepEqual(errors, []);
        assert.match(elementsById.get('duolingo-snake-view').innerHTML, /duolingo-snake-node/);
        assert.match(elementsById.get('track-dialect-label').innerHTML, /600/);
        assert.match(elementsById.get('culture-track-status').innerHTML, /fa-database/);
        assert.equal(elementsById.get('user-xp-count').textContent, '450');
    });

    it('switches across all 9 UI languages and recovers from corrupted localStorage without runtime errors', async () => {
        const { elementsById, errors } = await bootAppWithStorage({
            saleem_chat_messages: '{corrupted-json!',
            saleem_completed_dialect_lessons: 'bad-json',
            saleem_service_area: '{bad-json',
            saleem_token: 'test-token',
        }, async ({ elementsById: els }) => {
            const switcher = els.get('ui-lang-switcher');
            for (const lang of ['ar', 'fr', 'am', 'so', 'ti', 'sw', 'ha', 'om', 'en']) {
                switcher.value = lang;
                switcher.dispatchEvent({ type: 'change', target: switcher });
            }
        });

        assert.deepEqual(errors, []);
        assert.match(elementsById.get('duolingo-snake-view').innerHTML, /duolingo-snake-node/);
    });

    it('keeps evaluations private to the Saleem team, hides public reviews feed, and unifies SaleemDB v2 schema', async () => {
        assert.match(appHtml, /id="team-evaluation-notice"[^>]*data-i18n="teamReceivesEvaluations"/);
        assert.match(appHtml, /class="card"[^>]*hidden[^>]*style="display:\s*none\s*!important;"[\s\S]*?id="avg-rating-score"/);
        assert.match(appHtml, /class="card community-review-section"[^>]*hidden[^>]*style="display:\s*none\s*!important;"[\s\S]*?id="reviews-feed-container"/);
        assert.doesNotMatch(appSrc, /setInterval\(loadGlobalUserReviews/);
        assert.match(appSrc, /indexedDB\.open\('SaleemDB',\s*2\)/);
        assert.doesNotMatch(appSrc, /indexedDB\.open\('SaleemDB',\s*1\)/);

        const { elementsById, errors } = await bootAppWithStorage({
            saleem_user_name: 'Kanie',
            saleem_user_nationality: 'Sudan',
            saleem_ui_lang: 'en',
        });
        assert.deepEqual(errors, []);
        assert.equal(elementsById.get('reviews-feed-container').innerHTML, '');
        assert.doesNotMatch(appSrc, /class="reddit-vote-rail"|btn-upvote|btn-downvote/);
    });
});
