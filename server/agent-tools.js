// =============================================================
// Saleem AI Agent Tools — Live Search, Currency, Weather,
// Community Tips, Learner Profile Context & Smart Follow-Ups
// 100% Free Public APIs (zero billing, zero API keys, strict timeouts)
// =============================================================

const { sanitizeHtml } = require('./middleware/sanitize');

const GENERIC_NAMES = new Set([
    'you',
    'user',
    'guest',
    'anonymous',
    'anonymous learner',
    'learner',
    'saleem user',
    'متعلم',
    'مجهول',
]);

const WIKI_LANG_MAP = Object.freeze({
    en: 'en',
    ar: 'ar',
    fr: 'fr',
    sw: 'sw',
    so: 'so',
    am: 'am',
    ha: 'ha',
    om: 'om',
    ti: 'en',
});

const EGYPT_CITIES = Object.freeze([
    { name: 'Cairo', lat: 30.0444, lon: 31.2357, rx: /\b(?:cairo|qahira|maadi|nasr\s*city|heliopolis|zamalek|downtown|ramses|ain\s*shams)\b|(?:القاهره|القاهرة|المعادي|مدينة\s*نصر|مصر\s*الجديده|رمسيس)/i },
    { name: 'Giza', lat: 30.0131, lon: 31.2089, rx: /\b(?:giza|faisal|haram|dokki|mohandessin|6th\s*of\s*october|october\s*city)\b|(?:الجيزه|الجيزة|فيصل|الهرم|الدقي|المهندسين|اكتوبر|أكتوبر)/i },
    { name: 'Alexandria', lat: 31.2001, lon: 29.9187, rx: /\b(?:alexandria|alex|iskandariya)\b|(?:الاسكندريه|الإسكندرية|اسكندريه|اسكندرية)/i },
    { name: 'Aswan', lat: 24.0889, lon: 32.8998, rx: /\b(?:aswan)\b|(?:اسوان|أسوان)/i },
    { name: 'Luxor', lat: 25.6872, lon: 32.6396, rx: /\b(?:luxor)\b|(?:الاقصر|الأقصر)/i },
    { name: 'Sharm El-Sheikh', lat: 27.9158, lon: 34.3299, rx: /\b(?:sharm)\b|(?:شرم\s*الشيخ)/i },
    { name: 'Hurghada', lat: 27.2579, lon: 33.8116, rx: /\b(?:hurghada)\b|(?:الغردقه|الغردقة)/i },
    { name: 'Mansoura', lat: 31.0409, lon: 31.3785, rx: /\b(?:mansoura)\b|(?:المنصوره|المنصورة)/i },
    { name: 'Port Said', lat: 31.2653, lon: 32.3019, rx: /\b(?:port\s*said)\b|(?:بورسعيد)/i },
    { name: 'Tanta', lat: 30.7865, lon: 31.0004, rx: /\b(?:tanta)\b|(?:طنطا)/i },
]);

const WEATHER_DESCRIPTIONS = Object.freeze({
    0: 'Clear sky',
    1: 'Mainly clear',
    2: 'Partly cloudy',
    3: 'Overcast',
    45: 'Foggy',
    48: 'Foggy',
    51: 'Light drizzle',
    53: 'Moderate drizzle',
    55: 'Dense drizzle',
    61: 'Slight rain',
    63: 'Moderate rain',
    65: 'Heavy rain',
    80: 'Rain showers',
    95: 'Thunderstorm',
});

// Lightweight in-memory TTL caches so repeat questions on warm serverless instances are instant
const fxCache = { data: null, expiresAt: 0 };
const weatherCache = new Map();

function cleanName(raw) {
    const cleaned = sanitizeHtml(String(raw || ''))
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .slice(0, 48);
    if (!cleaned || cleaned.length < 2) return '';
    if (GENERIC_NAMES.has(cleaned.toLowerCase())) return '';
    return cleaned;
}

function clampInt(value, min = 0, max = 1000000) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, Math.floor(n)));
}

function sanitizeUserContext(rawContext = {}, dbUser = null, dbStats = null) {
    const raw = (rawContext && typeof rawContext === 'object') ? rawContext : {};
    const name = cleanName(raw.name) || cleanName(dbUser?.name) || '';
    const country = sanitizeHtml(String(raw.country || dbUser?.country_origin || ''))
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 48);

    const dialectCompleted = Math.max(
        clampInt(raw.dialect_completed, 0, 600),
        clampInt(dbStats?.dialectCompleted, 0, 600)
    );
    const cultureCompleted = Math.max(
        clampInt(raw.culture_completed, 0, 100),
        clampInt(dbStats?.cultureCompleted, 0, 100)
    );
    const xp = Math.max(
        clampInt(raw.xp, 0, 1000000),
        clampInt(dbStats?.xp, 0, 1000000)
    );
    const streak = Math.max(
        clampInt(raw.streak, 0, 3650),
        clampInt(dbStats?.streak, 0, 3650)
    );

    const nextDialectLesson = clampInt(raw.next_dialect_lesson || (dialectCompleted + 1), 1, 600);
    const nextCultureLesson = clampInt(raw.next_culture_lesson || (cultureCompleted + 1), 1, 100);

    return {
        name: name || null,
        country: country || null,
        xp,
        streak,
        dialectCompleted,
        dialectTotal: 600,
        cultureCompleted,
        cultureTotal: 100,
        nextDialectLesson,
        nextCultureLesson,
    };
}

function isWeatherQuery(message) {
    return /\b(?:weather|temperature|forecast|rain|hot|cold|humid|degrees|celsius|météo|temps|cimilada|hali ya hewa|yanayi)\b|(?:الطقس|الجو|درج[ةه]\s*الحرار[ةه]|المطر|حر\s+النهارده|برد\s+النهارده)/i.test(String(message || ''));
}

function isCurrencyQuery(message) {
    return /\b(?:exchange\s*rate|currency|convert|dollar|usd|eur|euro|egp|pound|pounds|sar|riyal|aed|dirham|sdg|sudanese|birr|etb|shilling|gbp|taux\s*de\s*change)\b|(?:سعر\s*الدولار|الدولار\s*بكام|سعر\s*الصرف|تحويل\s*العمل[ةه]|الجنيه\s*المصري|الريال\s*بكام|اليورو\s*بكام|الدرهم\s*بكام|الجنيه\s*السوداني)/i.test(String(message || ''));
}

function isCommunityQuery(message) {
    return /\b(?:community|forum|other\s+users|people\s+say|tips\s+from|reviews|recommend|neighborhoods?|areas?\s+to\s+live)\b|(?:المجتمع|الناس\s+بتقول|تجارب\s+الناس|نصايح|أفضل\s+منطق[ةه]|احسن\s+منطق[ةه]|فين\s+أسكن|فين\s+اسكن)/i.test(String(message || ''));
}

function isExplicitSearchQuery(message) {
    return /\b(?:search|look\s*up|find\s+info|google|web\s*search|latest|current|who\s+is|what\s+is|where\s+is|tell\s+me\s+about|history\s+of|how\s+far|population|capital|metro\s*line|university|airport|museum|pyramids|news)\b|(?:ابحث|دور\s*لي|دوّر|عايز\s*اعرف\s*عن|معلومات\s*عن|ايه\s*هو|إيه\s*هو|مين\s*هو|فين\s+يقع|تاريخ\s+|جامع[ةه]\s+|مطار\s+|متحف|أهرامات|الاهرامات|مترو)/i.test(String(message || ''));
}

async function fetchEgyptWeather(message, fetchImpl = fetch, timeoutMs = 1800) {
    const matchedCity = EGYPT_CITIES.find(c => c.rx.test(String(message || ''))) || EGYPT_CITIES[0];
    const cacheKey = matchedCity.name;
    const cached = weatherCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.data;
    }

    try {
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${matchedCity.lat}&longitude=${matchedCity.lon}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=Africa%2FCairo`;
        const res = await fetchImpl(url, {
            headers: { 'User-Agent': 'SaleemAgent/1.0 (https://saleem-eight.vercel.app)' },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return null;
        const json = await res.json();
        const cur = json?.current;
        if (!cur || typeof cur.temperature_2m !== 'number') return null;

        const data = {
            city: matchedCity.name,
            temperatureC: Math.round(cur.temperature_2m * 10) / 10,
            humidityPercent: cur.relative_humidity_2m,
            windKmh: cur.wind_speed_10m,
            condition: WEATHER_DESCRIPTIONS[cur.weather_code] || 'Clear / Mild',
            observedAt: cur.time || new Date().toISOString(),
            sourceUrl: 'https://open-meteo.com/',
        };
        weatherCache.set(cacheKey, { data, expiresAt: Date.now() + 15 * 60 * 1000 });
        return data;
    } catch {
        return null;
    }
}

async function fetchEgyptExchangeRates(fetchImpl = fetch, timeoutMs = 1800) {
    if (fxCache.data && fxCache.expiresAt > Date.now()) {
        return fxCache.data;
    }

    try {
        const res = await fetchImpl('https://open.er-api.com/v6/latest/USD', {
            headers: { 'User-Agent': 'SaleemAgent/1.0 (https://saleem-eight.vercel.app)' },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return null;
        const json = await res.json();
        const rates = json?.rates;
        if (!rates || !rates.EGP) return null;

        const egpPerUsd = rates.EGP;
        const round2 = (v) => Math.round(v * 100) / 100;
        const data = {
            updatedAt: json.time_last_update_utc || new Date().toUTCString(),
            egpPerUsd: round2(egpPerUsd),
            egpPerEur: rates.EUR ? round2(egpPerUsd / rates.EUR) : null,
            egpPerGbp: rates.GBP ? round2(egpPerUsd / rates.GBP) : null,
            egpPerSar: rates.SAR ? round2(egpPerUsd / rates.SAR) : null,
            egpPerAed: rates.AED ? round2(egpPerUsd / rates.AED) : null,
            sdgPerEgp: rates.SDG ? round2(rates.SDG / egpPerUsd) : null,
            etbPerEgp: rates.ETB ? round2(rates.ETB / egpPerUsd) : null,
            sosPerEgp: rates.SOS ? round2(rates.SOS / egpPerUsd) : null,
            kesPerEgp: rates.KES ? round2(rates.KES / egpPerUsd) : null,
            note: 'Approximate mid-market reference rates; official bank/ATM rates in Egypt may vary slightly.',
            sourceUrl: 'https://www.exchangerate-api.com/',
        };
        fxCache.data = data;
        fxCache.expiresAt = Date.now() + 30 * 60 * 1000;
        return data;
    } catch {
        return null;
    }
}

function cleanWikiSnippet(raw) {
    return String(raw || '')
        .replace(/<[^>]+>/g, '')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
        .replace(/&#039;/g, "'")
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 260);
}

function extractSearchQuery(message) {
    return String(message || '')
        .replace(/^(?:please\s+)?(?:can\s+you\s+)?(?:search(?:\s+for)?|look\s*up|google|find(?:\s+info\s+about)?|tell\s+me\s+about|ابحث(?:\s+عن)?|دور(?:\s+لي)?(?:\s+عن)?|دوّر(?:\s+على)?|عايز\s+اعرف(?:\s+عن)?)\s+/i, '')
        .replace(/[?!؟]+$/g, '')
        .trim()
        .slice(0, 120);
}

async function searchWikipedia(query, langCode = 'en', fetchImpl = fetch, timeoutMs = 1800) {
    const wikiLang = WIKI_LANG_MAP[langCode] || 'en';
    const url = `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&format=json&utf8=1`;
    try {
        const res = await fetchImpl(url, {
            headers: { 'User-Agent': 'SaleemAgent/1.0 (https://saleem-eight.vercel.app)' },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return [];
        const json = await res.json();
        const items = Array.isArray(json?.query?.search) ? json.query.search : [];
        return items.slice(0, 3).map(item => ({
            title: String(item.title || '').trim(),
            snippet: cleanWikiSnippet(item.snippet),
            url: `https://${wikiLang}.wikipedia.org/wiki/${encodeURIComponent(String(item.title || '').replace(/\s+/g, '_'))}`,
            source: `Wikipedia (${wikiLang.toUpperCase()})`,
        })).filter(item => item.title && item.snippet);
    } catch {
        return [];
    }
}

async function searchDuckDuckGoInstant(query, fetchImpl = fetch, timeoutMs = 1800) {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
    try {
        const res = await fetchImpl(url, {
            headers: { 'User-Agent': 'SaleemAgent/1.0 (https://saleem-eight.vercel.app)' },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return [];
        const json = await res.json();
        const results = [];
        if (json?.AbstractText && json?.AbstractURL) {
            results.push({
                title: json.Heading || query,
                snippet: String(json.AbstractText).slice(0, 280),
                url: json.AbstractURL,
                source: json.AbstractSource || 'Web Search',
            });
        }
        if (Array.isArray(json?.RelatedTopics)) {
            for (const topic of json.RelatedTopics.slice(0, 2)) {
                if (topic?.Text && topic?.FirstURL) {
                    results.push({
                        title: String(topic.Text).split(' - ')[0].slice(0, 70),
                        snippet: String(topic.Text).slice(0, 220),
                        url: topic.FirstURL,
                        source: 'Web Search',
                    });
                }
            }
        }
        return results;
    } catch {
        return [];
    }
}

async function searchLiveWeb(message, language = 'en', fetchImpl = fetch, timeoutMs = 1800) {
    const cleanQuery = extractSearchQuery(message);
    if (!cleanQuery || cleanQuery.length < 2) {
        return { snippets: [], webSources: [] };
    }

    const preferLang = /[\u0600-\u06FF]/.test(cleanQuery) ? 'ar' : (WIKI_LANG_MAP[language] || 'en');
    const tasks = [
        searchWikipedia(cleanQuery, preferLang, fetchImpl, timeoutMs),
        searchDuckDuckGoInstant(cleanQuery, fetchImpl, timeoutMs),
    ];
    if (preferLang !== 'en') {
        tasks.push(searchWikipedia(cleanQuery, 'en', fetchImpl, timeoutMs));
    }

    const settled = await Promise.allSettled(tasks);
    const seenUrls = new Set();
    const snippets = [];
    const webSources = [];

    for (const outcome of settled) {
        if (outcome.status !== 'fulfilled' || !Array.isArray(outcome.value)) continue;
        for (const item of outcome.value) {
            if (!item?.url || !/^https?:\/\//i.test(item.url) || seenUrls.has(item.url)) continue;
            seenUrls.add(item.url);
            snippets.push({
                title: item.title,
                snippet: item.snippet,
                source: item.source,
                url: item.url,
            });
            webSources.push({
                name: item.title,
                url: item.url,
                source: item.source,
            });
            if (snippets.length >= 4) break;
        }
        if (snippets.length >= 4) break;
    }

    return { snippets, webSources };
}

function searchCommunityTips(db, message) {
    if (!db || typeof db.prepare !== 'function') return [];
    const tokens = String(message || '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter(t => t.length >= 3)
        .slice(0, 6);
    if (!tokens.length) return [];

    try {
        const rows = db.prepare(
            'SELECT title, description, category FROM community_posts ORDER BY created_at DESC LIMIT 30'
        ).all();
        if (!Array.isArray(rows) || !rows.length) return [];

        return rows
            .map(row => {
                const hay = `${row.title || ''} ${row.description || ''} ${row.category || ''}`.toLowerCase();
                const score = tokens.filter(t => hay.includes(t)).length;
                return { row, score };
            })
            .filter(item => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 3)
            .map(item => ({
                category: String(item.row.category || 'General').slice(0, 40),
                title: sanitizeHtml(String(item.row.title || '')).slice(0, 120),
                summary: sanitizeHtml(String(item.row.description || '')).slice(0, 200),
            }));
    } catch {
        return [];
    }
}

const FOLLOW_UP_BANK = Object.freeze({
    en: {
        greeting: ['Check my learning progress', 'Teach me 3 fun Egyptian phrases', 'Start a Cairo café roleplay'],
        service: ['Show emergency hotlines in Egypt', 'Practice asking for help in Egyptian Arabic', 'Search nearby verified services'],
        lesson: ['Quiz me on this lesson!', 'Give me a fun dialogue using these words', 'What should my next lesson be?'],
        culture: ['Tell me another Egyptian culture tip', 'Teach me a polite Egyptian greeting', 'Check my learning progress'],
        weather: ['What is the USD to EGP rate today?', 'Best places to visit in Cairo', 'Teach me weather words in Egyptian Arabic'],
        currency: ['What is the weather in Cairo today?', 'Teach me bargaining phrases in Egyptian Arabic', 'How much is the Cairo Metro?'],
        web: ['Tell me more details', 'Teach me Egyptian phrases for this', 'What else can you search for me?'],
        default: ['Teach me an Egyptian street phrase', 'What is USD to EGP today?', 'Practice a real-life Egypt roleplay'],
    },
    ar: {
        greeting: ['شوف تقدمي في الدروس', 'علّمني 3 جمل مصرية حلوة', 'يلا نعمل تمثيلية على القهوة'],
        service: ['إيه أرقام الطوارئ في مصر؟', 'علّمني أسأل عن المساعدة بالمصري', 'دورلي على أقرب خدمة موثقة'],
        lesson: ['اختبرني في الدرس ده!', 'اعملّي حوار مصري بالكلمات دي', 'إيه الدرس اللي عليه الدور؟'],
        culture: ['قولّي نصيحة تانية عن ثقافة مصر', 'علّمني تحية مصرية محترمة', 'شوف نقاطي والستريك بتاعي'],
        weather: ['الدولار بكام جنيه النهارده؟', 'أحلى أماكن في القاهرة', 'علّمني كلمات الجو بالمصري'],
        currency: ['الجو عامل إيه في القاهرة؟', 'علّمني الفصال في السوق بالمصري', 'تذكرة المترو بكام؟'],
        web: ['قولّي تفاصيل أكتر', 'علّمني جمل مصرية للموضوع ده', 'تقدر تبحث لي عن إيه تاني؟'],
        default: ['علّمني جملة مصرية روشة', 'الدولار بكام جنيه النهارده؟', 'يلا نلعب دور في القاهرة'],
    },
    fr: {
        greeting: ['Voir mes progrès', 'Apprends-moi 3 phrases égyptiennes', 'Jeu de rôle au café du Caire'],
        service: ['Numéros d’urgence en Égypte', 'Demander de l’aide en arabe égyptien', 'Chercher des services vérifiés'],
        lesson: ['Fais-moi un petit quiz !', 'Un dialogue amusant avec ces mots', 'Quelle est ma prochaine leçon ?'],
        default: ['Quel est le taux USD en EGP ?', 'Quel temps fait-il au Caire ?', 'Apprends-moi une expression locale'],
    },
});

function buildSmartFollowUps(language, primaryTopic = 'default') {
    const langBank = FOLLOW_UP_BANK[language] || FOLLOW_UP_BANK.en;
    return langBank[primaryTopic] || langBank.default || FOLLOW_UP_BANK.en.default;
}

/**
 * Orchestrates Saleem AI Agent tools for a chat turn:
 * - Learner profile personalization
 * - Verified guides & directory (from retrieval)
 * - Live Egypt weather (Open-Meteo)
 * - Live Egypt exchange rates (open.er-api)
 * - Live multilingual web search (Wikipedia + DuckDuckGo Instant Answer)
 * - Community Hub Q&A search
 */
async function runAgentTools({
    message = '',
    language = 'en',
    intent = 'general',
    scenario = null,
    skipped = false,
    pureLangSwitch = false,
    retrieval = {},
    directoryRows = [],
    db = null,
    userContext = null,
    webSearchEnabled = true,
    allowExternalNetwork = true,
    fetchImpl = fetch,
} = {}) {
    const agentSteps = [];
    const toolContext = {};
    let webSources = [];
    let primaryTopic = intent || 'default';

    if (userContext && (userContext.name || userContext.xp > 0 || userContext.dialectCompleted > 0 || userContext.cultureCompleted > 0)) {
        toolContext.learnerProfile = userContext;
        agentSteps.push({
            tool: 'profile',
            status: 'done',
            detail: userContext.name || 'learner',
        });
    }

    if (Array.isArray(retrieval.officialGuides) && retrieval.officialGuides.length > 0) {
        agentSteps.push({
            tool: 'verified_guides',
            status: 'done',
            count: retrieval.officialGuides.length,
        });
    }

    if (Array.isArray(directoryRows) && directoryRows.length > 0) {
        agentSteps.push({
            tool: 'verified_directory',
            status: 'done',
            count: directoryRows.length,
        });
    }

    if (Array.isArray(retrieval.records) && retrieval.records.length > 0) {
        agentSteps.push({
            tool: 'curriculum',
            status: 'done',
            count: retrieval.records.length,
        });
    }

    // Do not call external web tools for greetings, pure language switches, or active roleplay
    const canRunSearchTools = !skipped && !pureLangSwitch && !scenario;

    if (canRunSearchTools && isCommunityQuery(message)) {
        const communityTips = searchCommunityTips(db, message);
        if (communityTips.length > 0) {
            toolContext.communityTips = communityTips;
            agentSteps.push({
                tool: 'community',
                status: 'done',
                count: communityTips.length,
            });
        }
    }

    if (canRunSearchTools && allowExternalNetwork) {
        const asyncJobs = [];

        if (isWeatherQuery(message)) {
            primaryTopic = 'weather';
            asyncJobs.push(
                fetchEgyptWeather(message, fetchImpl).then(weather => {
                    if (weather) {
                        toolContext.liveWeather = weather;
                        agentSteps.push({ tool: 'weather', status: 'done', detail: weather.city });
                        webSources.push({ name: `Open-Meteo (${weather.city})`, url: weather.sourceUrl, source: 'Live Weather' });
                    }
                })
            );
        }

        if (isCurrencyQuery(message)) {
            primaryTopic = 'currency';
            asyncJobs.push(
                fetchEgyptExchangeRates(fetchImpl).then(fx => {
                    if (fx) {
                        toolContext.liveExchangeRates = fx;
                        agentSteps.push({ tool: 'currency', status: 'done', detail: `1 USD ≈ ${fx.egpPerUsd} EGP` });
                        webSources.push({ name: 'ExchangeRate-API (Live EGP)', url: fx.sourceUrl, source: 'Live FX' });
                    }
                })
            );
        }

        const shouldRunWebSearch = webSearchEnabled && (
            isExplicitSearchQuery(message)
            || (intent === 'general' && (!retrieval.records || retrieval.records.length === 0) && String(message).trim().split(/\s+/).length >= 3)
        );

        if (shouldRunWebSearch && !toolContext.liveWeather && !toolContext.liveExchangeRates) {
            asyncJobs.push(
                searchLiveWeb(message, language, fetchImpl).then(web => {
                    if (web && web.snippets.length > 0) {
                        toolContext.liveWebSearch = web.snippets;
                        webSources = webSources.concat(web.webSources);
                        agentSteps.push({ tool: 'web_search', status: 'done', count: web.snippets.length });
                        if (primaryTopic === 'general' || primaryTopic === 'default') {
                            primaryTopic = 'web';
                        }
                    }
                })
            );
        }

        if (asyncJobs.length > 0) {
            await Promise.allSettled(asyncJobs);
        }
    }

    // Deduplicate webSources
    const uniqueWebSources = [];
    const seen = new Set();
    for (const src of webSources) {
        if (!src?.url || seen.has(src.url)) continue;
        seen.add(src.url);
        uniqueWebSources.push(src);
    }

    const followUps = (pureLangSwitch || scenario)
        ? []
        : buildSmartFollowUps(language, primaryTopic);

    return {
        toolContext,
        agentSteps,
        webSources: uniqueWebSources,
        followUps,
    };
}

module.exports = {
    sanitizeUserContext,
    isWeatherQuery,
    isCurrencyQuery,
    isCommunityQuery,
    isExplicitSearchQuery,
    fetchEgyptWeather,
    fetchEgyptExchangeRates,
    searchLiveWeb,
    searchCommunityTips,
    buildSmartFollowUps,
    runAgentTools,
};
