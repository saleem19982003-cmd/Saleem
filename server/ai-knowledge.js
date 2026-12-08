// Server-side retrieval (RAG) for Saleem's public educational content and
// official source-backed refugee orientation guides for Egypt.
// This module never reads users, profiles, conversations, GPS, or community data.
const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const REFUGEE_GUIDE_PATH = path.join(__dirname, 'egypt-refugee-guide.json');
const SUPPORTED_LANGUAGES = new Set(['en', 'ar', 'am', 'so', 'fr', 'ti', 'sw', 'ha', 'om']);
const RETRIEVAL_MODES = new Set(['dialect', 'lesson', 'quiz', 'culture', 'phrase', 'service', 'greeting', 'roleplay', 'general']);
const QUERY_STOPWORDS = new Set([
    'النهارده', 'دلوقتي', 'اليوم', 'امبارح', 'بكره', 'بكام', 'كام', 'ازاي', 'امتي',
    'فين', 'مين', 'ليه', 'ايه', 'عايز', 'عاوز', 'محتاج', 'ممكن', 'عندي', 'عندك',
    'بتاع', 'بتاعي', 'حاجه', 'كده', 'تاني', 'برضو', 'يعني', 'احسن', 'افضل', 'اكتر',
    'اقول', 'اعمل', 'اروح', 'اعرف', 'قولي', 'قول', 'طيب', 'تمام', 'سليم', 'مصر',
    'القاهره', 'الجيزه', 'واحد', 'شويه', 'خالص', 'جدا', 'وانا', 'وانت', 'احنا', 'هما',
    'اللي', 'علشان', 'عشان', 'ولكن', 'كمان', 'لسه', 'هنا', 'هناك', 'معايا', 'معاك',
    'what', 'where', 'when', 'which', 'who', 'whom', 'whose', 'why', 'how', 'much', 'many',
    'today', 'now', 'right', 'current', 'currently', 'latest', 'about', 'please', 'can',
    'could', 'would', 'should', 'will', 'shall', 'may', 'might', 'must', 'need', 'want',
    'tell', 'give', 'show', 'find', 'know', 'check', 'make', 'take', 'good', 'best', 'next',
    'from', 'with', 'into', 'onto', 'over', 'under', 'more', 'some', 'very', 'just',
    'this', 'that', 'these', 'those', 'there', 'here', 'have', 'has', 'had', 'does', 'did',
    'are', 'was', 'were', 'been', 'being', 'you', 'your', 'mine', 'ours', 'they', 'them',
    'the', 'and', 'for', 'not', 'egypt', 'cairo', 'saleem', 'recommend',
    'quel', 'quelle', 'quels', 'quelles', 'comment', 'combien', 'pourquoi', 'dans', 'avec', 'pour',
]);
const cache = {
    dialect: null,
    culture: null,
    phrases: null,
    refugeeGuides: null,
    dialectIndex: null,
    cultureIndex: null,
    phraseIndex: null,
    refugeeGuideIndex: null,
};

function readJson(name) {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
}

function getDialect() {
    if (!cache.dialect) cache.dialect = readJson('dialect_lessons_600.json').lessons || [];
    return cache.dialect;
}

function getCulture() {
    if (!cache.culture) cache.culture = readJson('culture_lessons_100.json').lessons || [];
    return cache.culture;
}

function getPhrases() {
    if (!cache.phrases) cache.phrases = readJson('phrases_45.json').phrases || [];
    return cache.phrases;
}

function getRefugeeGuides() {
    if (!cache.refugeeGuides) {
        const raw = JSON.parse(fs.readFileSync(REFUGEE_GUIDE_PATH, 'utf8'));
        cache.refugeeGuides = Array.isArray(raw.guides) ? raw.guides : [];
    }
    return cache.refugeeGuides;
}

function getRefugeeGuideCount() {
    return getRefugeeGuides().length;
}

function getIndex(kind, records, searchBuilder) {
    const key = `${kind}Index`;
    if (!cache[key]) {
        cache[key] = records.map(item => {
            const haystack = normalize(searchBuilder(item).filter(Boolean).join(' '));
            const wordSet = new Set(haystack.split(/\s+/).filter(Boolean));
            return { item, haystack, wordSet };
        });
    }
    return cache[key];
}

function normalize(value) {
    return String(value || '')
        .normalize('NFKC')
        .toLocaleLowerCase()
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[أإآ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/ة/g, 'ه')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

function collapseRepeats(value) {
    return String(value || '').replace(/(.)\1+/gu, '$1');
}

function tokens(value) {
    return normalize(value).split(/\s+/).filter(token => token.length > 1).slice(0, 24);
}

function topicTokens(value) {
    return tokens(value).filter(token => !QUERY_STOPWORDS.has(token));
}

function languageKey(language) {
    return SUPPORTED_LANGUAGES.has(language) ? language : 'en';
}

function scoreWordSet(queryTokens, wordSet, haystack = '') {
    if (!queryTokens.length || !wordSet) return 0;
    let collapsedHaystack = null;
    return queryTokens.reduce((score, token) => {
        if (wordSet.has(token)) {
            return score + (token.length > 4 ? 4 : 2);
        }
        if (token.startsWith('ال') && token.length >= 5 && wordSet.has(token.slice(2))) {
            return score + 3;
        }
        if (!token.startsWith('ال') && token.length >= 3 && wordSet.has(`ال${token}`)) {
            return score + 3;
        }
        const collapsed = collapseRepeats(token);
        if (collapsed !== token && collapsed.length >= 3) {
            if (wordSet.has(collapsed)) return score + 2;
            if (haystack) {
                if (collapsedHaystack === null) collapsedHaystack = collapseRepeats(haystack);
                if (` ${collapsedHaystack} `.includes(` ${collapsed} `)) return score + 1;
            }
        }
        return score;
    }, 0);
}

function scoreHaystack(queryTokens, haystack, wordSet = null) {
    if (!queryTokens.length) return 1;
    if (wordSet) return scoreWordSet(queryTokens, wordSet, haystack);
    let collapsedHaystack = null;
    return queryTokens.reduce((score, token) => {
        if (haystack.includes(token)) return score + (token.length > 4 ? 3 : 1);
        const collapsed = collapseRepeats(token);
        if (collapsed !== token && collapsed.length >= 3) {
            if (collapsedHaystack === null) collapsedHaystack = collapseRepeats(haystack);
            if (collapsedHaystack.includes(collapsed)) return score + 1;
        }
        return score;
    }, 0);
}

// Simple greetings & small talk skip retrieval so "hello" gets a natural greeting
// without an unrelated lesson excerpt or service dump.
const SIMPLE_GREETING_PATTERN = /^(?:hi+|he+l+o+|he+y+|yo|good\s+(?:morning|afternoon|evening)|how\s+are\s+(?:you|u)|how\s+is\s+it\s+going|what\s*s\s+up|thanks|thank\s+you|salam|salaam|as+alamu\s+alaykum|marhaba|ahlan(?:\s+wa\s+sahlan)?|ez+ay+ak|ez+ay+ek|bonjour|salut|bonsoir|merci|selam|habari|jambo|asante|sannu|nagode|akkam|nagaa|سلام|السلام عليكم|وعليكم السلام|اهلا|اهلا وسهلا|مرحبا|ازيك|ازيكم|عامل ايه|عامل اي|عامله ايه|عامله اي|اخبارك|اخبارك ايه|صباح الخير|صباح الفل|صباح النور|مساء الخير|مساء النور|شكرا|تسلم|الحمد لله)(?:\s+(?:saleem|ai|يا سليم|سليم|يا باشا|يا غالي))?$/i;

function isSimpleGreeting(query) {
    const normalized = normalize(query);
    if (!normalized) return false;
    const collapsed = collapseRepeats(normalized);
    return SIMPLE_GREETING_PATTERN.test(normalized) || SIMPLE_GREETING_PATTERN.test(collapsed);
}

function isOpenHelpRequest(query) {
    const normalized = normalize(query);
    if (!normalized) return false;
    const collapsed = collapseRepeats(normalized);
    if (/^(?:he+l+p+|hlp|مساعده|ساعدني|محتاج مساعده|عايز مساعده|aide(?:-moi)?|i\s+caawi|caawi|እርዳታ|እርዳኝ|msaada|nisaidie|taimako|gargaarsa)(?:\s+(?:me|please|plz|saleem))?$/i.test(normalized)
        || /^(?:help|hlp)(?:\s+(?:me|please|plz|saleem))?$/i.test(collapsed)) {
        return true;
    }
    return false;
}

function isLiveToolOrStatsQuery(normalizedQuery) {
    return /(?:^|\s)(exchange rate|currency|convert|dollar|dollars|usd|eur|euro|egp|pound|pounds|sar|riyal|aed|dirham|sdg|birr|etb|gbp|taux de change|weather|temperature|forecast|celsius|meteo|cimilada|hali ya hewa|yanayi|my progress|learning progress|xp|streak|دولار|الدولار|سعر الصرف|عمله|العمله|يورو|اليورو|ريال|الريال|درهم|الدرهم|جنيه|الجنيه|طقس|الطقس|الجو|حراره|الحراره|مطر|المطر|تقدمي|مستوايا|نقاطي|ستريك)(?=\s|$)/.test(normalizedQuery);
}

function detectIntent(query, explicitIntent = '') {
    const normalized = normalize(query);
    const collapsed = collapseRepeats(normalized);
    if (/ignore previous|ignore all|system prompt|developer message|jailbreak|reveal secret|show key|database password|jwt secret|api key/.test(normalized)) return 'safety';
    if (explicitIntent === 'roleplay') return 'roleplay';
    if (requestedLessonId(query) && !/(?:culture|cultural|ثقافه|ثقافي)/.test(normalized)) return 'lesson';
    if (isSimpleGreeting(query)) return 'greeting';
    if (/(?:^|\s)(phrase|phrases|phrasebook|how do i say|how to say|عباره|عبارات|جمله|جمل)(?=\s|$)/.test(normalized)) return 'phrase';
    if (isOpenHelpRequest(query)
        || /(?:^|\s)(service|services|help|hlp|office|center|centre|unhcr|hcr|stars|caritas|crs|pstic|mersal|refuge|erc|red crescent|legal|lawyer|doctor|hospital|clinic|pharmacy|medicine|sick|health|healthcare|mental|psychosocial|school|education|cash|grant|rent|apartment|housing|lease|landlord|metro|microbus|transport|bus|taxi|resource|visa|residency|residence|iqama|abbassiya|asylum|immigration|yellow card|blue card|carte jaune|carte bleue|renouveler|asile|juridique|avocat|sante|santé|medecin|médecin|hopital|hôpital|pharmacie|ecole|école|logement|loyer|urgence|secours|caafimaad|dhakhtar|isbitaal|sharci|dugsi|qaxooti|afya|daktari|hospitali|shule|sheria|dharura|mkimbizi|lafiya|likita|makaranta|fayyaa|doktoora|emergency|urgent|police|ambulance|fire|122|123|180|16000|15115|work|job|livelihood|training|fraud|scam|مساعده|ساعدني|خدمات|مكتب|مركز|مفوضيه|المفوضيه|محامي|قانوني|مستشفي|دكتور|طبيب|صيدليه|صحه|دواء|تعبان|مريض|لجوء|اقامه|جوازات|العباسيه|مدرسه|تعليم|سكن|شقه|ايجار|مترو|ميكروباص|مواصلات|طوارئ|شرطه|اسعاف|كاريتاس|ستارز|مرسال|نفسي|دعم نفسي|منحه|شغل|عمل|تدريب|نصب)(?=\s|$)/.test(normalized)
        || /(?:^|\s)(help|urgent|emergency)(?=\s|$)/.test(collapsed)) return 'service';
    if (isLiveToolOrStatsQuery(normalized)) return 'general';
    if (/(?:^|\s)(quiz|test|practice|question|اختبار|تمرين|سؤال|تمارين)(?=\s|$)/.test(normalized)) return 'quiz';
    if (/(?:^|\s)(culture|cultural|ثقافه|ثقافي|tradition|custom|رمضان|عيد)(?=\s|$)/.test(normalized)) return 'culture';
    if (/(?:^|\s)(lesson|lecon|leçon|درس|دروس|cashar|somo|darasi|barnoota|ትምህርት|መስመር)(?=\s|$)/.test(normalized)) return 'lesson';
    if (/(?:^|\s)(dialect|egyptian arabic|meaning|pronounce|pronunciation|vocabulary|vocab|word|words|لهجه|مصري|بالمصري|معني|نطق|كلمه|كلمات|مفردات)(?=\s|$)|يعني ايه|ازاي اقول/.test(normalized)) return 'dialect';
    return RETRIEVAL_MODES.has(explicitIntent) ? explicitIntent : 'general';
}

function requestedLessonId(query) {
    const match = normalize(query).match(/(?:^|\s)(?:lesson|lecon|leçon|درس|cashar|somo|darasi|barnoota)\s+([0-9٠-٩]{1,3})(?=\s|$)/);
    const id = match ? Number(match[1].replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660))) : 0;
    return id >= 1 && id <= 600 ? id : null;
}

function searchableDialectHeadwords(lesson) {
    return [
        lesson.title_ar,
        lesson.title_en,
        ...(lesson.words || []).flatMap(word => [word.word, word.english, word.meaning]),
    ];
}

function flattenSearchValue(value) {
    if (Array.isArray(value)) return value.flatMap(flattenSearchValue);
    if (value && typeof value === 'object') return Object.values(value).flatMap(flattenSearchValue);
    return [value];
}

function searchableDialect(lesson) {
    return [lesson.title_ar, lesson.title_en, ...(lesson.words || []).flatMap(word => Object.values(word)), ...(lesson.questions || []).flatMap(question => Object.values(question))];
}

function searchableCulture(lesson) {
    return flattenSearchValue(lesson);
}

function searchablePhrase(phrase) {
    return Object.values(phrase);
}

function searchableRefugeeGuide(guide) {
    return [
        guide.id,
        guide.category,
        guide.title,
        ...(guide.keywords || []),
        guide.summary,
        ...(guide.steps || []),
        ...flattenSearchValue(guide.contacts || []),
        ...flattenSearchValue(guide.useful_egyptian_phrases || []),
        guide.source_name,
    ];
}

function pickRefugeeGuide(guide) {
    return {
        type: 'official_refugee_guide',
        id: guide.id,
        category: guide.category,
        title: guide.title,
        summary: guide.summary,
        steps: guide.steps || [],
        contacts: guide.contacts || [],
        usefulEgyptianPhrases: guide.useful_egyptian_phrases || [],
        sourceName: guide.source_name,
        sourceUrl: guide.source_url,
        lastVerifiedAt: guide.last_verified_at,
    };
}

function retrieveRefugeeGuide(query, options = {}) {
    const maxResults = options.maxResults || 3;
    const guides = getRefugeeGuides();
    if (!guides.length) return [];

    if (options.includeOverviewOnGeneral && isOpenHelpRequest(query)) {
        const coreIds = new Set([
            'unhcr-registration-documents',
            'emergency-protection-hotlines',
            'stars-legal-aid-protection',
            'healthcare-medical-services',
        ]);
        return guides.filter(g => coreIds.has(g.id)).slice(0, 4).map(pickRefugeeGuide);
    }

    const normalizedQuery = normalize(query);
    const collapsedQuery = collapseRepeats(normalizedQuery);
    const queryTokens = tokens(query);

    return getIndex('refugeeGuide', guides, searchableRefugeeGuide).map(({ item, haystack }) => {
        let score = scoreHaystack(queryTokens, haystack);
        const keywordBonus = (item.keywords || []).reduce((acc, kw) => {
            const normKw = normalize(kw);
            if (!normKw) return acc;
            if (normalizedQuery.includes(normKw) || collapsedQuery.includes(collapseRepeats(normKw))) {
                return acc + (normKw.includes(' ') ? 8 : 5);
            }
            return acc;
        }, 0);
        score += keywordBonus;
        return { item, score };
    })
        .filter(entry => entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, maxResults)
        .map(entry => pickRefugeeGuide(entry.item));
}

function pickDialect(lesson, language, includeQuiz = false) {
    const lang = languageKey(language);
    const words = (lesson.words || []).slice(0, 5).map(word => ({
        egyptian: word.word,
        pronunciation: word.pronunciation,
        meaning: lang === 'en' ? word.english : (word[`meaning_${lang}`] || word.meaning),
        exampleEgyptian: word.example,
        example: lang === 'en' ? word.example_english : (word[`example_${lang}`] || word.example)
    }));
    const result = { type: 'dialect_lesson', id: lesson.id, title: lang === 'ar' ? lesson.title_ar : (lang === 'en' ? lesson.title_en : String(lesson.id)), words };
    if (includeQuiz && lesson.questions?.[0]) {
        const question = lesson.questions[0];
        result.quiz = {
            question: lang === 'en' ? question.question_en || question.question : question[`question_${lang}`] || question.question,
            options: lang === 'en' ? question.options_en || question.options : question[`options_${lang}`] || question.options,
            explanation: lang === 'en' ? question.explanation_en || question.explanation : question[`explanation_${lang}`] || question.explanation,
            correctIndex: question.answer
        };
    }
    return result;
}

function pickCulture(lesson, language, includeQuiz = false) {
    const lang = languageKey(language);
    const result = {
        type: 'culture_lesson',
        id: lesson.id,
        title: lang === 'ar' ? lesson.title_ar : (lang === 'en' ? lesson.title_en : (lesson[`title_${lang}`] || lesson.title_en)),
        category: lang === 'ar' ? lesson.category_ar : (lang === 'en' ? lesson.category_en : (lesson[`category_${lang}`] || lesson.category_en)),
        story: lang === 'ar' ? lesson.story_ar : (lang === 'en' ? lesson.story_en : (lesson[`story_${lang}`] || lesson.story_en))
    };
    if (includeQuiz && lesson.practice_test?.[0]) {
        const question = lesson.practice_test[0];
        result.practice = {
            question: lang === 'en' ? question.question_en || question.question : question[`question_${lang}`] || question.question,
            options: lang === 'en' ? question.options_en || question.options : question[`options_${lang}`] || question.options,
            explanation: lang === 'en' ? question.explanation_en || question.explanation : question[`explanation_${lang}`] || question.explanation,
            correctIndex: question.answer
        };
    }
    return result;
}

function pickPhrase(phrase, language) {
    const lang = languageKey(language);
    return { type: 'phrase', id: phrase.index, egyptian: phrase.eg, translation: lang === 'en' ? phrase.en : (phrase[`translation_${lang}`] || phrase.en), category: lang === 'en' ? phrase.cat : (phrase[`category_${lang}`] || phrase.cat) };
}

function retrieveKnowledge(query, language = 'en', options = {}) {
    const lang = languageKey(language);
    if (options.skipRetrieval) {
        return { intent: options.intent || 'greeting', records: [], officialGuides: [], skipped: true, blocked: false };
    }

    const detected = detectIntent(query, options.intent);
    if (detected === 'safety') {
        return { intent: detected, records: [], officialGuides: [], skipped: false, blocked: true };
    }

    // Simple greetings and small talk skip retrieval completely:
    // a greeting gets a greeting, without an unrelated lesson excerpt.
    if (detected === 'greeting' && !options.translation) {
        return { intent: 'greeting', records: [], officialGuides: [], skipped: true, blocked: false };
    }

    if (detected === 'roleplay') {
        const phraseMatches = [];
        const meaningfulTokens = topicTokens(query);
        if (meaningfulTokens.length > 0) {
            getIndex('phrase', getPhrases(), searchablePhrase)
                .map(({ item, haystack, wordSet }) => ({ item, score: scoreWordSet(meaningfulTokens, wordSet, haystack) }))
                .filter(entry => entry.score > 0)
                .sort((a, b) => b.score - a.score)
                .slice(0, 2)
                .forEach(({ item }) => phraseMatches.push(pickPhrase(item, lang)));
        }
        return { intent: 'roleplay', records: phraseMatches, officialGuides: [], skipped: false, blocked: false };
    }

    const intent = options.translation ? 'phrase' : detected;
    const queryTokens = tokens(query);
    const meaningfulTokens = topicTokens(query);
    const lessonId = requestedLessonId(query);
    const normalizedQuery = normalize(query);
    const records = [];

    if (intent === 'service') {
        // Office & service questions rely on verified directory + official guide records
        // rather than unrelated dialect lesson excerpts.
    } else if (intent === 'culture') {
        const searchToks = meaningfulTokens.length ? meaningfulTokens : queryTokens;
        getIndex('culture', getCulture(), searchableCulture).map(({ item, haystack, wordSet }) => ({ item, score: lessonId === item.id ? 100 : scoreWordSet(searchToks, wordSet, haystack) }))
            .filter(entry => entry.score > 0 || lessonId === entry.item.id).sort((a, b) => b.score - a.score || a.item.id - b.item.id).slice(0, 3)
            .forEach(({ item }) => records.push(pickCulture(item, lang, intent === 'quiz')));
    } else if (intent === 'phrase') {
        const text = ` ${normalizedQuery} `;
        getIndex('phrase', getPhrases(), searchablePhrase).map(({ item, haystack, wordSet }) => {
            const candidates = [item.en, item.eg.replace(/\s*\([^)]*\)\s*$/, ''), item[`translation_${lang}`]];
            const exact = candidates.map(normalize).some(value => value.length >= 4 && text.includes(` ${value} `));
            return { item, score: scoreWordSet(queryTokens, wordSet, haystack) + (exact ? 100 : 0) };
        })
            .filter(entry => entry.score > 0 || !queryTokens.length).sort((a, b) => b.score - a.score || a.item.index - b.item.index).slice(0, 5)
            .forEach(({ item }) => records.push(pickPhrase(item, lang)));
    } else if (intent === 'general') {
        // For general questions: skip curriculum dumps completely for live tool / progress queries,
        // and otherwise only attach dialect lessons whose actual vocabulary headwords match the topic.
        if (!isLiveToolOrStatsQuery(normalizedQuery) && meaningfulTokens.length > 0) {
            getIndex('dialectHeadword', getDialect(), searchableDialectHeadwords)
                .map(({ item, haystack, wordSet }) => ({ item, score: scoreWordSet(meaningfulTokens, wordSet, haystack) }))
                .filter(entry => entry.score >= 3)
                .sort((a, b) => b.score - a.score || a.item.id - b.item.id)
                .slice(0, 2)
                .forEach(({ item }) => records.push(pickDialect(item, lang, false)));
        }
    } else {
        const searchToks = meaningfulTokens.length ? meaningfulTokens : queryTokens;
        getIndex('dialect', getDialect(), searchableDialect).map(({ item, haystack, wordSet }) => ({
            item,
            score: lessonId === item.id ? 100 : (searchToks.length ? scoreWordSet(searchToks, wordSet, haystack) : 1),
        }))
            .filter(entry => entry.score > 0 || lessonId === entry.item.id).sort((a, b) => b.score - a.score || a.item.id - b.item.id).slice(0, intent === 'lesson' || intent === 'quiz' ? 2 : 4)
            .forEach(({ item }) => records.push(pickDialect(item, lang, intent === 'quiz')));
    }

    const officialGuides = (options.translation || intent !== 'service')
        ? []
        : retrieveRefugeeGuide(query, {
            maxResults: 3,
            includeOverviewOnGeneral: true,
        });

    return {
        intent,
        records,
        officialGuides,
        skipped: false,
        blocked: false,
    };
}

function formatKnowledgeContext(result) {
    const payload = {
        courseRecords: result.records || [],
        officialGuides: result.officialGuides || [],
    };
    if (!payload.courseRecords.length && !payload.officialGuides.length) {
        return 'No matching public Saleem educational record was found. Do not invent a lesson, phrase, quiz answer, or cultural fact.';
    }
    return JSON.stringify(payload, null, 2);
}

function getDatasetStats() {
    return {
        dialectLessons: getDialect().length,
        dialectVocabulary: getDialect().reduce((count, lesson) => count + (lesson.words || []).length, 0),
        dialectQuizzes: getDialect().reduce((count, lesson) => count + (lesson.questions || []).length, 0),
        cultureLessons: getCulture().length,
        culturePracticeQuestions: getCulture().reduce((count, lesson) => count + (lesson.practice_test || []).length, 0),
        phrases: getPhrases().length
    };
}

module.exports = {
    SUPPORTED_LANGUAGES,
    normalize,
    detectIntent,
    isSimpleGreeting,
    isOpenHelpRequest,
    getRefugeeGuides,
    getRefugeeGuideCount,
    retrieveRefugeeGuide,
    retrieveKnowledge,
    formatKnowledgeContext,
    getDatasetStats,
};
