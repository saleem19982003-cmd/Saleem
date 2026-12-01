const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const gemini = require('../server/gemini');
const aiRouter = require('../server/routes/ai');

const ROOT = path.resolve(__dirname, '..');

test('no legacy AI providers or old API keys remain anywhere in source code', () => {
    const forbidden = /(GROQ_API_KEY|DEEPSEEK_API_KEY|OPENROUTER_API_KEY|ELEVENLABS_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GOOGLE_MAPS_API_KEY|api\.groq\.com|api\.deepseek\.com|openrouter\.ai|api\.elevenlabs\.io|llama-3\.3-70b|deepseek-r1|deepseek-chat)/i;
    const filesToCheck = [
        '.env.example',
        'README.md',
        'app.js',
        'server/index.js',
        'server/gemini.js',
        'server/system-prompt.js',
        'server/routes/ai.js',
        'server/routes/tts.js',
        'scripts/eval_ai_model.py',
        'scripts/verify_speech.py',
    ];

    for (const rel of filesToCheck) {
        const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.doesNotMatch(content, forbidden, `Found legacy AI provider reference in ${rel}`);
    }
});

test('Gemini API key is never exposed in client-facing files', () => {
    const clientFiles = ['app.js', 'app.html', 'index.html', 'sw.js', 'vercel.json'];
    for (const rel of clientFiles) {
        const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.doesNotMatch(content, /AQ\.[A-Za-z0-9_-]{20,}/, `Found Gemini key in ${rel}`);
        assert.doesNotMatch(content, /GEMINI_API_KEY/, `Found GEMINI_API_KEY reference in ${rel}`);
    }
});

test('free-tier guard defaults to gemini-4-hydrogen and blocks paid-only models', () => {
    assert.equal(gemini.DEFAULT_GEMINI_MODEL, 'gemini-4-hydrogen');
    assert.equal(gemini.isFreeTierModel('gemini-4-hydrogen'), true);
    assert.equal(gemini.isFreeTierModel('gemini-3.8-flash'), true);
    assert.equal(gemini.isFreeTierModel('gemini-3-flash-preview'), true);
    assert.equal(gemini.isFreeTierModel('gemini-3.5-flash-lite'), true);

    for (const paidModel of [
        'gemini-4-neon',
        'gemini-4-argon',
        'gemini-4-carbon',
        'gemini-3.1-pro-preview',
        'gemini-pro-latest',
    ]) {
        assert.equal(gemini.isFreeTierModel(paidModel), false);
        assert.equal(gemini.resolveFreeTierModel(paidModel), 'gemini-4-hydrogen');
    }

    assert.equal(gemini.resolveFreeTierEmbeddingModel('gemini-embedding-001'), 'gemini-embedding-001');
    assert.equal(gemini.resolveFreeTierEmbeddingModel('paid-embedding-xyz'), 'gemini-embedding-001');
});

test('system prompting and RAG context map cleanly to Gemini native systemInstruction', () => {
    const prevEnvPrompt = process.env.GEMINI_SYSTEM_PROMPT;
    try {
        process.env.GEMINI_SYSTEM_PROMPT = 'Always keep replies concise and welcoming.';
        const sysPrompt = aiRouter.buildRetrievalSystemPrompt('en', 'lesson', 'Focus on lesson 1.');
        assert.match(sysPrompt, /Always keep replies concise and welcoming\./);
        assert.match(sysPrompt, /Task mode: lesson\./);

        const body = gemini.buildGeminiRequestBody({
            messages: [
                { role: 'system', content: sysPrompt },
                { role: 'user', content: 'How do I greet someone?' },
                { role: 'assistant', content: 'Say Ahlan (أهلاً).' },
                { role: 'user', content: 'Give one more example.' },
            ],
            ragContext: [{ id: 1, phrase: 'إزيك', meaning: 'How are you' }],
            maxTokens: 512,
            temperature: 0.4,
        });

        assert.ok(body.systemInstruction?.parts?.[0]?.text.includes('Always keep replies concise and welcoming.'));
        assert.equal(body.contents.length, 3);
        assert.equal(body.contents[0].role, 'user');
        assert.equal(body.contents[1].role, 'model');
        assert.equal(body.contents[2].role, 'user');
        assert.match(body.contents[2].parts[0].text, /RETRIEVED RAG CONTEXT/);
        assert.match(body.contents[2].parts[0].text, /إزيك/);
    } finally {
        if (prevEnvPrompt === undefined) delete process.env.GEMINI_SYSTEM_PROMPT;
        else process.env.GEMINI_SYSTEM_PROMPT = prevEnvPrompt;
    }
});

test('generateWithGemini uses x-goog-api-key header, strips thought parts, and falls back across free-tier models', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    const prevModel = process.env.GEMINI_MODEL;
    const prevFallbacks = process.env.GEMINI_FALLBACK_MODELS;
    try {
        process.env.GEMINI_API_KEY = 'test-free-tier-key';
        process.env.GEMINI_MODEL = 'gemini-4-hydrogen';
        process.env.GEMINI_FALLBACK_MODELS = 'gemini-3.8-flash,gemini-3.5-flash-lite';

        const calls = [];
        const mockFetch = async (url, opts) => {
            calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
            if (calls.length === 1) {
                return { ok: false, status: 503, text: async () => 'High demand' };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    candidates: [{
                        content: {
                            parts: [
                                { thought: true, text: 'internal reasoning' },
                                { text: 'أهلاً! إزيك؟' },
                            ],
                        },
                    }],
                }),
            };
        };

        const result = await gemini.generateWithGemini({
            messages: [
                { role: 'system', content: 'Custom system instruction' },
                { role: 'user', content: 'Say hi' },
            ],
            fetchImpl: mockFetch,
        });

        assert.equal(calls.length, 2);
        assert.match(calls[0].url, /models\/gemini-4-hydrogen:generateContent$/);
        assert.match(calls[1].url, /models\/gemini-3\.8-flash:generateContent$/);
        assert.doesNotMatch(calls[0].url, /test-free-tier-key/);
        assert.equal(calls[0].headers['x-goog-api-key'], 'test-free-tier-key');
        assert.equal(calls[0].body.systemInstruction.parts[0].text, 'Custom system instruction');
        assert.equal(result.model, 'gemini-3.8-flash');
        assert.equal(result.provider, 'Gemini (gemini-3.8-flash)');
        assert.equal(result.text, 'أهلاً! إزيك؟');
    } finally {
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
        if (prevModel === undefined) delete process.env.GEMINI_MODEL; else process.env.GEMINI_MODEL = prevModel;
        if (prevFallbacks === undefined) delete process.env.GEMINI_FALLBACK_MODELS; else process.env.GEMINI_FALLBACK_MODELS = prevFallbacks;
    }
});

test('RAG embedding and cosine similarity ranking helpers work with gemini-embedding-001', async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    try {
        process.env.GEMINI_API_KEY = 'test-free-tier-key';
        let calledUrl = '';
        let calledBody = null;
        const mockFetch = async (url, opts) => {
            calledUrl = url;
            calledBody = JSON.parse(opts.body);
            return {
                ok: true,
                status: 200,
                json: async () => ({ embedding: { values: [1, 0, 0] } }),
            };
        };

        const vec = await gemini.embedDocument('Cairo metro lines', { title: 'Transport', fetchImpl: mockFetch });
        assert.match(calledUrl, /models\/gemini-embedding-001:embedContent$/);
        assert.equal(calledBody.taskType, 'RETRIEVAL_DOCUMENT');
        assert.equal(calledBody.title, 'Transport');
        assert.deepEqual(vec, [1, 0, 0]);

        const ranked = gemini.rankDocumentsBySimilarity([1, 0, 0], [
            { id: 'unrelated', embedding: [0, 1, 0] },
            { id: 'exact', embedding: [1, 0, 0] },
            { id: 'partial', embedding: [0.7, 0.7, 0] },
        ], 2);

        assert.equal(ranked.length, 2);
        assert.equal(ranked[0].id, 'exact');
        assert.equal(ranked[1].id, 'partial');
    } finally {
        if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
    }
});

test('official Egypt refugee RAG knowledge base covers all core pillars with official URLs', () => {
    const knowledge = require('../server/ai-knowledge');
    const guides = knowledge.getRefugeeGuides();
    assert.ok(guides.length >= 12, 'Should include at least 12 official refugee support guides');
    for (const guide of guides) {
        assert.ok(guide.id && guide.title && guide.summary, `Guide ${guide.id} missing core fields`);
        assert.match(guide.source_url, /^https?:\/\//, `Guide ${guide.id} must cite an official URL`);
    }

    // Simple greetings skip retrieval; open help requests pull core official guides
    assert.equal(knowledge.isSimpleGreeting('hello'), true);
    assert.equal(knowledge.isSimpleGreeting('عامل اي'), true);
    assert.equal(knowledge.isSimpleGreeting('bonjour'), true);
    assert.equal(knowledge.isOpenHelpRequest('hellp'), true);

    const greetingResult = knowledge.retrieveKnowledge('عامل اي', 'ar');
    assert.equal(greetingResult.intent, 'greeting');
    assert.equal(greetingResult.skipped, true);
    assert.equal(greetingResult.records.length, 0);
    assert.equal(greetingResult.officialGuides.length, 0);

    const helpResult = knowledge.retrieveKnowledge('hellp', 'en');
    assert.equal(helpResult.intent, 'service');
    assert.ok(helpResult.officialGuides.length >= 3);

    const unhcrAr = knowledge.retrieveKnowledge('عايز اجدد الكارت الاصفر في المفوضية', 'ar');
    assert.equal(unhcrAr.intent, 'service');
    assert.equal(unhcrAr.officialGuides[0].id, 'unhcr-registration-documents');

    const healthFr = knowledge.retrieveKnowledge('Je suis malade, quel hôpital ou médecin pour les réfugiés ?', 'fr');
    assert.ok(healthFr.officialGuides.some(g => g.id === 'healthcare-medical-services'));

    const schoolEn = knowledge.retrieveKnowledge('How can my children enroll in school with CRS grants?', 'en');
    assert.ok(schoolEn.officialGuides.some(g => g.id === 'education-schools-crs-stars'));

    const emergency = knowledge.retrieveKnowledge('emergency police ambulance child helpline', 'en');
    assert.ok(emergency.officialGuides.some(g => g.id === 'emergency-protection-hotlines'));
});

test('multilingual output guard permits official source URLs in non-English agent responses', () => {
    const arabicReply = 'أهلاً بيك! لتجديد الكارت الأصفر اتصل بخط معلومات المفوضية 0231330000 أو راجع الرابط الرسمي: https://help.unhcr.org/egypt/en/contacts/';
    assert.equal(aiRouter.validateAiOutput(arabicReply, 'ar').ok, true);

    const frenchReply = 'Voici les coordonnées officielles du HCR Égypte (0231330000) : https://help.unhcr.org/egypt/en/contacts/ et StARS : https://stars-egypt.org/';
    assert.equal(aiRouter.validateAiOutput(frenchReply, 'fr').ok, true);
});
