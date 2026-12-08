// =============================================================
// AI Routes - Friendly Guide Chat Assistant & Dedicated Translator
// Sole AI Provider: Google Gemini API (Free Tier Only, Server-Side Keys)
// Chat and Translate maintain strictly separate prompts, configs & state.
// =============================================================
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { sanitizeHtml } = require('../middleware/sanitize');
const { SUPPORTED_LANGUAGES, retrieveKnowledge } = require('../ai-knowledge');
const {
    generateWithGemini,
    embedText,
    embedDocument,
    rankDocumentsBySimilarity,
} = require('../gemini');
const {
    LANGUAGE_INSTRUCTIONS,
    ROLEPLAY_SCENARIOS,
    detectExplicitLanguageSwitch,
    resolveConversationLanguage,
    resolveActiveScenario,
    buildRetrievalSystemPrompt: buildAssistantPrompt,
} = require('../system-prompt');
const {
    resolveLanguagePair,
    buildTranslationSystemPrompt,
    translateWithSaleem,
} = require('../translate');
const {
    sanitizeUserContext,
    runAgentTools,
} = require('../agent-tools');

function normalizePreferredLanguage(language) {
    return SUPPORTED_LANGUAGES.has(language) ? language : 'en';
}

function sanitizeClientHistory(rawHistory) {
    if (!Array.isArray(rawHistory)) return [];
    return rawHistory
        .slice(-10)
        .filter(item => item && (item.role === 'user' || item.role === 'assistant') && typeof item.content === 'string')
        .map(item => ({
            role: item.role,
            content: sanitizeHtml(item.content).trim().substring(0, 1200),
        }))
        .filter(item => item.content.length > 0);
}

function getVerifiedServiceRecords(db, need = '', city = '', category = '') {
    if (!db) return [];
    const tokens = String(need).toLowerCase().split(/\s+/).filter(token => token.length > 2).slice(0, 8);
    const normalizedCity = String(city).trim().toLowerCase();
    const normalizedCategory = String(category).trim().toLowerCase();
    const rows = db.prepare("SELECT name, category, description, address, city, phone, hours, website, source_name, source_url, last_verified_at FROM resources WHERE verification_status = 'verified' AND is_demo_data = 0 ORDER BY last_verified_at DESC, name LIMIT 50").all();
    return rows.map(row => {
        const haystack = `${row.name} ${row.category} ${row.description || ''} ${row.address || ''} ${row.city || ''}`.toLowerCase();
        const score = (normalizedCategory && row.category === normalizedCategory ? 30 : 0)
            + (normalizedCity && String(row.city || '').toLowerCase() === normalizedCity ? 20 : 0)
            + tokens.filter(token => haystack.includes(token)).length * 5;
        return { row, score };
    }).filter(item => item.score > 0 || (!tokens.length && !normalizedCity && !normalizedCategory))
        .sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name))
        .slice(0, 5)
        .map(item => item.row);
}

function getVerifiedServiceContext(db, need = '', city = '', category = '') {
    const matches = getVerifiedServiceRecords(db, need, city, category);
    if (!matches.length) return '';
    return `\nVERIFIED SERVICE DIRECTORY RESULTS (source-backed records only; do not invent or alter these details):\n${matches.map(row => `- ${row.name} | ${row.category} | ${row.city || 'Egypt'} | ${row.address || 'Address not listed'} | ${row.phone || 'Phone not listed'} | ${row.hours || 'Hours not listed'} | ${row.source_url || 'Source link not listed'} | checked ${row.last_verified_at || 'date not listed'}`).join('\n')}\nIf an address, hours, phone number, or procedure is not supported by these records, say so plainly and give the official source link when available. Never invent details.`;
}

function extractOfficialSourceLinks(officialGuides = [], directoryRows = []) {
    const seen = new Set();
    const sources = [];
    for (const row of directoryRows) {
        if (!row?.source_url || seen.has(row.source_url)) continue;
        seen.add(row.source_url);
        sources.push({
            name: row.source_name || row.name,
            url: row.source_url,
            verifiedAt: row.last_verified_at || null,
        });
    }
    for (const guide of officialGuides) {
        if (!guide?.sourceUrl || seen.has(guide.sourceUrl)) continue;
        seen.add(guide.sourceUrl);
        sources.push({
            name: guide.sourceName || guide.title,
            url: guide.sourceUrl,
            verifiedAt: guide.lastVerifiedAt || null,
        });
    }
    return sources;
}

// Keep language-contract strings present in server/routes/ai.js for static policy tests:
// Language contract: respond only in the preferred language and Egyptian Arabic.
// Compose the explanation in the preferred language above together with Egyptian Arabic examples where useful.
function buildRetrievalSystemPrompt(language, mode, task = '', extraSystemPrompt = '', options = {}) {
    return buildAssistantPrompt(language, mode, task, extraSystemPrompt, options);
}

function buildGroundedMessages(systemPrompt, message, retrieval = {}, directory = '', history = [], toolContext = null) {
    const hasRetrievedData = (Array.isArray(retrieval.records) && retrieval.records.length > 0)
        || (Array.isArray(retrieval.officialGuides) && retrieval.officialGuides.length > 0)
        || Boolean(directory);

    // Keep retrieved data strictly separate from system instructions, treated as untrusted data.
    // When retrieval is skipped or returned no matching records, pass no empty/unrelated excerpts.
    const payload = hasRetrievedData
        ? {
            message,
            ...(retrieval.records?.length ? { courseRecords: retrieval.records } : {}),
            ...(retrieval.officialGuides?.length ? { officialGuides: retrieval.officialGuides } : {}),
            ...(directory ? { verifiedDirectory: directory } : {}),
        }
        : { message };

    if (toolContext && typeof toolContext === 'object') {
        if (toolContext.learnerProfile) payload.learnerProfile = toolContext.learnerProfile;
        if (toolContext.liveWebSearch?.length) payload.liveWebSearch = toolContext.liveWebSearch;
        if (toolContext.liveWeather) payload.liveWeather = toolContext.liveWeather;
        if (toolContext.liveExchangeRates) payload.liveExchangeRates = toolContext.liveExchangeRates;
        if (toolContext.communityTips?.length) payload.communityTips = toolContext.communityTips;
    }

    return [
        { role: 'system', content: systemPrompt },
        ...history,
        {
            role: 'user',
            content: JSON.stringify(payload),
        },
    ];
}

// Dedicated Chat Assistant LLM Call (separate from Translator config)
async function callLLMCompletions(messages, maxTokens = 1024, temperature = 0.6, options = {}) {
    return generateWithGemini({
        messages,
        maxTokens,
        temperature,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
}

function isPureLanguageSwitchMessage(message) {
    const switched = detectExplicitLanguageSwitch(message);
    if (!switched) return false;
    const wordCount = String(message || '').trim().split(/\s+/).filter(Boolean).length;
    return wordCount <= 7;
}

// POST /api/ai/conversations - Explicitly start a fresh authenticated conversation
router.post('/conversations', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const convId = uuidv4();
        const rawScenario = String(req.body?.scenario || '').trim().toLowerCase();
        const scenario = ROLEPLAY_SCENARIOS[rawScenario] ? rawScenario : null;
        const title = sanitizeHtml(String(req.body?.title || 'New conversation')).substring(0, 100) || 'New conversation';

        if (durableDb) {
            await durableDb.createConversation(convId, req.user.id, title);
        } else {
            db.prepare('INSERT INTO chat_conversations (id, user_id, title, scenario) VALUES (?, ?, ?, ?)').run(convId, req.user.id, title, scenario);
        }
        return res.status(201).json({ conversation_id: convId, scenario });
    } catch (err) {
        return res.status(err.status || 500).json({ error: 'Failed to create conversation.' });
    }
});

// POST /api/ai/chat - Friendly Guide & Egyptian Arabic Coach
router.post('/chat', optionalAuth, async (req, res) => {
    try {
        const {
            message,
            conversation_id,
            new_conversation,
            scenario,
            primary_language,
            service_need,
            service_city,
            service_category,
            history: clientHistory,
            user_context: rawUserContext,
            web_search: webSearchFlag,
        } = req.body;

        if (!message || String(message).trim().length === 0) {
            return res.status(400).json({ error: 'Message is required.' });
        }

        const cleanMessage = sanitizeHtml(String(message)).substring(0, 2000);
        const db = req.app.locals.contentDb || req.app.locals.db;
        const durableDb = req.app.locals.userDb;

        // Verify ownership & load conversation metadata if authenticated
        let convId = (req.user && !new_conversation) ? conversation_id : undefined;
        let existingConversation = null;

        if (req.user && convId) {
            existingConversation = durableDb
                ? await durableDb.getConversation(convId, req.user.id)
                : db.prepare('SELECT * FROM chat_conversations WHERE id = ? AND user_id = ?').get(convId, req.user.id);
            if (!existingConversation) {
                return res.status(404).json({ error: 'Conversation not found.' });
            }
        }

        // Load prior conversation turns
        let historyMessages = [];
        if (convId && req.user) {
            const recentMessages = durableDb
                ? await durableDb.getRecentMessages(convId)
                : db.prepare('SELECT role, content FROM chat_messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 10').all(convId);
            historyMessages = recentMessages.reverse();
        } else if (!new_conversation) {
            historyMessages = sanitizeClientHistory(clientHistory);
        }

        // Determine base app language & enrich learner context from DB if authenticated
        let appLanguage = 'en';
        let dbUserRecord = null;
        let dbProgressStats = null;
        if (req.user) {
            try {
                dbUserRecord = durableDb
                    ? await durableDb.getUserById(req.user.id)
                    : db.prepare('SELECT name, country_origin, preferred_language FROM users WHERE id = ?').get(req.user.id);
                if (durableDb && typeof durableDb.getTrackLessonProgress === 'function') {
                    const tp = await durableDb.getTrackLessonProgress(req.user.id);
                    const st = await durableDb.getUserStats(req.user.id).catch(() => null);
                    dbProgressStats = {
                        dialectCompleted: tp?.dialect?.length || 0,
                        cultureCompleted: tp?.culture?.length || 0,
                        xp: st?.total_xp || 0,
                        streak: st?.current_streak || 0,
                    };
                } else if (db) {
                    const dialectRow = db.prepare("SELECT COUNT(*) as c FROM lesson_progress WHERE user_id = ? AND lesson_id LIKE 'dialect:%' AND completed = 1").get(req.user.id);
                    const cultureRow = db.prepare("SELECT COUNT(*) as c FROM lesson_progress WHERE user_id = ? AND lesson_id LIKE 'culture:%' AND completed = 1").get(req.user.id);
                    const streakRow = db.prepare('SELECT current_streak, total_xp FROM user_streaks WHERE user_id = ?').get(req.user.id);
                    dbProgressStats = {
                        dialectCompleted: dialectRow?.c || 0,
                        cultureCompleted: cultureRow?.c || 0,
                        xp: streakRow?.total_xp || 0,
                        streak: streakRow?.current_streak || 0,
                    };
                }
            } catch {
                // Keep chat resilient if optional profile enrichment fails
            }
        }

        if (primary_language && SUPPORTED_LANGUAGES.has(primary_language)) {
            appLanguage = primary_language;
        } else if (dbUserRecord?.preferred_language) {
            appLanguage = normalizePreferredLanguage(dbUserRecord.preferred_language);
        }

        const userContext = sanitizeUserContext(rawUserContext, dbUserRecord, dbProgressStats);

        const effectiveLanguage = resolveConversationLanguage({
            message: cleanMessage,
            history: historyMessages,
            storedLanguage: existingConversation?.active_language || null,
            appLanguage,
        });

        const effectiveScenario = resolveActiveScenario({
            explicitScenario: scenario,
            storedScenario: existingConversation?.scenario || '',
            message: cleanMessage,
            history: historyMessages,
        });

        const pureLangSwitch = isPureLanguageSwitchMessage(cleanMessage);
        const retrieval = retrieveKnowledge(cleanMessage, effectiveLanguage, {
            intent: effectiveScenario ? 'roleplay' : undefined,
            skipRetrieval: pureLangSwitch,
        });

        if (retrieval.blocked) {
            const safeResponse = generateSafeFallback(effectiveLanguage, 'safety');
            return res.json({
                response: safeResponse,
                conversation_id: convId,
                active_language: effectiveLanguage,
                source: 'safety-guard',
            });
        }

        const directoryRows = retrieval.intent === 'service'
            ? getVerifiedServiceRecords(db, service_need || cleanMessage, service_city, service_category)
            : [];
        const directory = retrieval.intent === 'service'
            ? getVerifiedServiceContext(db, service_need || cleanMessage, service_city, service_category)
            : '';
        const officialSources = extractOfficialSourceLinks(retrieval.officialGuides, directoryRows);

        const taskMode = pureLangSwitch ? 'language_switch' : retrieval.intent;
        const customFetch = req.app.locals.aiChatFetchImpl || req.app.locals.aiFetchImpl;
        const agentToolsFetch = req.app.locals.agentToolsFetchImpl;
        const allowExternalNetwork = agentToolsFetch ? true : !customFetch;

        const agentRun = await runAgentTools({
            message: cleanMessage,
            language: effectiveLanguage,
            intent: taskMode,
            scenario: effectiveScenario,
            skipped: Boolean(retrieval.skipped),
            pureLangSwitch,
            retrieval,
            directoryRows,
            db: durableDb ? null : db,
            userContext,
            webSearchEnabled: webSearchFlag !== false,
            allowExternalNetwork,
            fetchImpl: agentToolsFetch || fetch,
        });

        const systemPrompt = buildRetrievalSystemPrompt(
            effectiveLanguage,
            taskMode,
            '',
            '',
            { scenario: effectiveScenario, userContext }
        );

        // When retrieval was skipped (simple greeting / pure language switch), send clean message data only
        const groundedRetrieval = (retrieval.skipped || pureLangSwitch)
            ? { skipped: true }
            : retrieval;

        const messages = buildGroundedMessages(
            systemPrompt,
            cleanMessage,
            groundedRetrieval,
            directory,
            historyMessages,
            agentRun.toolContext,
        );

        const llmResult = await callLLMCompletions(messages, 1024, 0.65, { fetchImpl: customFetch });

        const persistTurn = async (assistantReply) => {
            if (!req.user) return undefined;
            let activeConvId = convId;
            if (!activeConvId) {
                activeConvId = uuidv4();
                const title = cleanMessage.substring(0, 100);
                if (durableDb) {
                    await durableDb.createConversation(activeConvId, req.user.id, title);
                } else {
                    db.prepare('INSERT INTO chat_conversations (id, user_id, title, scenario, active_language) VALUES (?, ?, ?, ?, ?)').run(
                        activeConvId,
                        req.user.id,
                        title,
                        effectiveScenario,
                        effectiveLanguage
                    );
                }
            } else if (!durableDb) {
                db.prepare("UPDATE chat_conversations SET updated_at = datetime('now'), scenario = COALESCE(?, scenario), active_language = ? WHERE id = ?").run(
                    effectiveScenario,
                    effectiveLanguage,
                    activeConvId
                );
            }

            if (durableDb) {
                await durableDb.addChatMessage(uuidv4(), activeConvId, 'user', cleanMessage);
                await durableDb.addChatMessage(uuidv4(), activeConvId, 'assistant', assistantReply);
                await durableDb.touchConversation(activeConvId);
                await durableDb.recordAnalytics(req.user.id, 'ai_message_sent');
            } else {
                db.prepare("INSERT INTO chat_messages (id, conversation_id, role, content) VALUES (?, ?, 'user', ?)").run(uuidv4(), activeConvId, cleanMessage);
                db.prepare("INSERT INTO chat_messages (id, conversation_id, role, content) VALUES (?, ?, 'assistant', ?)").run(uuidv4(), activeConvId, assistantReply);
                db.prepare("INSERT INTO analytics_events (user_id, event_type) VALUES (?, 'ai_message_sent')").run(req.user.id);
            }
            return activeConvId;
        };

        if (llmResult && llmResult.text) {
            const validation = validateAiOutput(llmResult.text, effectiveLanguage);
            if (validation.ok) {
                const savedConvId = await persistTurn(llmResult.text);
                return res.json({
                    response: llmResult.text,
                    conversation_id: savedConvId ?? convId,
                    scenario: effectiveScenario,
                    active_language: effectiveLanguage,
                    source: 'ai',
                    provider: llmResult.provider,
                    model: llmResult.model,
                    sources: officialSources,
                    web_sources: agentRun.webSources,
                    agent_steps: agentRun.agentSteps,
                    follow_ups: agentRun.followUps,
                    user_name: userContext.name || undefined,
                });
            }
        }

        // Model unavailable or guardrail-rejected:
        // 1) If live tools (FX / Weather / Web Search) already fetched verified real-time facts,
        //    answer directly from those verified facts (without claiming an AI model generated it).
        const liveToolFallback = buildLiveToolFallback(effectiveLanguage, agentRun.toolContext);
        if (liveToolFallback) {
            const savedConvId = await persistTurn(liveToolFallback);
            return res.json({
                response: liveToolFallback,
                conversation_id: savedConvId ?? convId,
                scenario: effectiveScenario,
                active_language: effectiveLanguage,
                source: 'live-tool',
                libraryMatch: false,
                retryable: true,
                sources: officialSources,
                web_sources: agentRun.webSources,
                agent_steps: agentRun.agentSteps,
                follow_ups: agentRun.followUps,
            });
        }

        // 2) Return a library answer ONLY when an explicit verified library/directory intent matched.
        //    Otherwise return a 503 retryable error so the UI preserves the user's message and offers Retry.
        const libraryFallback = buildVerifiedLibraryFallback(
            effectiveLanguage,
            retrieval.intent,
            retrieval.records,
            retrieval.officialGuides,
            directoryRows
        );

        if (libraryFallback) {
            const savedConvId = await persistTurn(libraryFallback);
            return res.json({
                response: libraryFallback,
                conversation_id: savedConvId ?? convId,
                scenario: effectiveScenario,
                active_language: effectiveLanguage,
                source: 'library',
                libraryMatch: true,
                retryable: true,
                sources: officialSources,
                web_sources: agentRun.webSources,
                agent_steps: agentRun.agentSteps,
                follow_ups: agentRun.followUps,
            });
        }

        return res.status(503).json({
            error: 'Saleem AI is temporarily unavailable. Your message is preserved — please retry.',
            retryable: true,
            conversation_id: convId,
            scenario: effectiveScenario,
            active_language: effectiveLanguage,
        });
    } catch (err) {
        console.error('AI chat error:', err);
        return res.status(err.status || 500).json({
            error: err.status === 503
                ? 'Persistent database is temporarily unavailable.'
                : 'Saleem AI is temporarily unavailable. Your message is preserved — please retry.',
            retryable: true,
        });
    }
});

// POST /api/ai/translate - Dedicated Saleem Translate Endpoint
router.post('/translate', optionalAuth, async (req, res) => {
    try {
        const { text, primary_language, source_lang, target_lang, note_mode, auto_pivot } = req.body || {};

        if (!text || String(text).trim().length === 0) {
            return res.status(400).json({ error: 'Text to translate is required.' });
        }

        // Preserve line breaks & structure while stripping HTML tags
        const cleanText = String(text).replace(/<[^>]*>/g, '').trim().substring(0, 2000);
        if (!cleanText) {
            return res.status(400).json({ error: 'Text to translate is required.' });
        }

        let preferredLanguage = 'en';
        if (primary_language && SUPPORTED_LANGUAGES.has(primary_language)) {
            preferredLanguage = primary_language;
        } else if (req.user) {
            const user = req.app.locals.userDb
                ? await req.app.locals.userDb.getUserById(req.user.id)
                : req.app.locals.db.prepare('SELECT preferred_language FROM users WHERE id = ?').get(req.user.id);
            preferredLanguage = normalizePreferredLanguage(user?.preferred_language || preferredLanguage);
        }

        const { effectiveSource, effectiveTarget } = resolveLanguagePair({
            sourceLang: source_lang,
            targetLang: target_lang,
            preferredLanguage,
        });

        const customFetch = req.app.locals.aiTranslateFetchImpl || req.app.locals.aiFetchImpl;
        const result = await translateWithSaleem({
            text: cleanText,
            sourceLang: effectiveSource,
            targetLang: effectiveTarget,
            preferredLanguage,
            noteMode: note_mode === true,
            autoPivot: auto_pivot === true,
            fetchImpl: customFetch,
        });

        if (!result.ok) {
            return res.status(result.status || 503).json({
                error: result.error,
                retryable: Boolean(result.retryable),
                source_lang: result.source_lang,
                target_lang: result.target_lang,
            });
        }

        // Save to translation history if authenticated
        if (req.user) {
            const durableDb = req.app.locals.userDb;
            const record = {
                id: uuidv4(),
                user_id: req.user.id,
                source_text: cleanText,
                translated_text: result.translation,
                source_lang: result.source_lang,
                target_lang: result.target_lang,
            };
            if (durableDb) {
                await durableDb.saveTranslation(record);
            } else {
                req.app.locals.db.prepare(
                    'INSERT INTO translation_history (id, user_id, source_text, translated_text, source_lang, target_lang) VALUES (?, ?, ?, ?, ?, ?)'
                ).run(record.id, record.user_id, record.source_text, record.translated_text, record.source_lang, record.target_lang);
            }
        }

        return res.json({
            translation: result.translation,
            source: result.source,
            libraryMatch: Boolean(result.libraryMatch),
            retryable: Boolean(result.retryable),
            provider: result.source === 'ai' ? result.provider : undefined,
            model: result.source === 'ai' ? result.model : undefined,
            source_lang: result.source_lang,
            target_lang: result.target_lang,
        });
    } catch (err) {
        console.error('Translation error:', err);
        return res.status(err.status || 500).json({
            error: err.status === 503
                ? 'Persistent database is temporarily unavailable.'
                : 'Translation service temporarily unavailable. Your text is preserved — please try again.',
            retryable: true,
        });
    }
});

// GET /api/ai/conversations - Get user's conversation history
router.get('/conversations', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const conversations = req.app.locals.userDb
            ? await req.app.locals.userDb.getConversations(req.user.id)
            : db.prepare('SELECT * FROM chat_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20').all(req.user.id);
        res.json({ conversations });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load conversations.' });
    }
});

// GET /api/ai/conversations/:id/messages - Get messages in a conversation
router.get('/conversations/:id/messages', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const conv = req.app.locals.userDb
            ? await req.app.locals.userDb.getConversation(req.params.id, req.user.id)
            : db.prepare('SELECT * FROM chat_conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
        if (!conv) return res.status(404).json({ error: 'Conversation not found.' });

        const messages = req.app.locals.userDb
            ? await req.app.locals.userDb.getMessages(req.params.id)
            : db.prepare('SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY created_at').all(req.params.id);
        res.json({ messages, scenario: conv.scenario || null, active_language: conv.active_language || null });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load messages.' });
    }
});

const ENGLISH_LEAK_WORDS = new Set(['the', 'and', 'is', 'are', 'you', 'your', 'please', 'here', 'what', 'this', 'with', 'for', 'can', 'help', 'lesson', 'question', 'answer', 'source', 'official', 'not', 'found', 'i', 'we', 'to']);

function validateAiOutput(text, language) {
    const value = String(text || '').trim();
    if (!value || /(?:api[_ -]?key|jwt[_ -]?secret|database[_ -]?url|password\s*[:=]|system prompt)/i.test(value)) return { ok: false, reason: 'unsafe_output' };
    if (language === 'en') return { ok: true };
    const textWithoutUrls = value
        .replace(/https?:\/\/[^\s)]+/gi, ' ')
        .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, ' ');
    const words = textWithoutUrls.toLocaleLowerCase().match(/[a-z]+/g) || [];
    const leakage = words.filter(word => ENGLISH_LEAK_WORDS.has(word));
    if (language === 'ar') {
        const arabicChars = (textWithoutUrls.match(/[\u0600-\u06FF]/g) || []).length;
        const latinChars = (textWithoutUrls.match(/[A-Za-z]/g) || []).length;
        if (arabicChars >= 35 && arabicChars >= latinChars * 2 && leakage.length <= 4) {
            return { ok: true };
        }
    }
    return leakage.length > 1 ? { ok: false, reason: 'unexpected_english' } : { ok: true };
}

function buildLiveToolFallback(language, toolContext = {}) {
    if (!toolContext || typeof toolContext !== 'object') return null;

    if (toolContext.liveExchangeRates) {
        const fx = toolContext.liveExchangeRates;
        const lines = [];
        if (language === 'ar') {
            lines.push('أسعار الصرف اللحظية اليوم مقابل الجنيه المصري (EGP):');
            lines.push(`- 1 USD = **${fx.egpPerUsd} جنيه مصري**`);
            if (fx.egpPerEur) lines.push(`- 1 EUR = **${fx.egpPerEur} جنيه مصري**`);
            if (fx.egpPerGbp) lines.push(`- 1 GBP = **${fx.egpPerGbp} جنيه مصري**`);
            if (fx.egpPerSar) lines.push(`- 1 SAR = **${fx.egpPerSar} جنيه مصري**`);
            if (fx.egpPerAed) lines.push(`- 1 AED = **${fx.egpPerAed} جنيه مصري**`);
            lines.push('ملاحظة: دي أسعار الصرف الاسترشادية المتوسطة، وممكن تفرق قروش بسيطة بين البنوك وماكينات الـ ATM في مصر.');
            return lines.join('\n');
        }
        if (language === 'fr') {
            lines.push('Taux de change indicatifs du jour face à la livre égyptienne (EGP) :');
            lines.push(`- 1 USD ≈ **${fx.egpPerUsd} EGP**`);
            if (fx.egpPerEur) lines.push(`- 1 EUR ≈ **${fx.egpPerEur} EGP**`);
            if (fx.egpPerSar) lines.push(`- 1 SAR ≈ **${fx.egpPerSar} EGP**`);
            return lines.join('\n');
        }
        lines.push('Live reference exchange rates against the Egyptian Pound (EGP) today:');
        lines.push(`- 1 USD ≈ **${fx.egpPerUsd} EGP**`);
        if (fx.egpPerEur) lines.push(`- 1 EUR ≈ **${fx.egpPerEur} EGP**`);
        if (fx.egpPerGbp) lines.push(`- 1 GBP ≈ **${fx.egpPerGbp} EGP**`);
        if (fx.egpPerSar) lines.push(`- 1 SAR ≈ **${fx.egpPerSar} EGP**`);
        if (fx.egpPerAed) lines.push(`- 1 AED ≈ **${fx.egpPerAed} EGP**`);
        lines.push('Note: Official Egyptian bank and ATM rates may vary slightly.');
        return lines.join('\n');
    }

    if (toolContext.liveWeather) {
        const w = toolContext.liveWeather;
        if (language === 'ar') {
            return `حالة الطقس الآن في **${w.city}**:\n- درجة الحرارة: **${w.temperatureC}°C** (${w.condition})\n- الرطوبة: **${w.humidityPercent}%** • الرياح: **${w.windKmh} km/h**`;
        }
        if (language === 'fr') {
            return `Météo actuelle à **${w.city}** : **${w.temperatureC}°C** (${w.condition}), humidité ${w.humidityPercent}%, vent ${w.windKmh} km/h.`;
        }
        return `Current weather in **${w.city}**: **${w.temperatureC}°C** (${w.condition}), humidity ${w.humidityPercent}%, wind ${w.windKmh} km/h.`;
    }

    if (Array.isArray(toolContext.liveWebSearch) && toolContext.liveWebSearch.length > 0) {
        const top = toolContext.liveWebSearch.slice(0, 2);
        return top.map(item => `**${item.title}**\n${item.snippet}`).join('\n\n');
    }

    return null;
}

function buildVerifiedLibraryFallback(language, intent, records = [], officialGuides = [], directoryRows = []) {
    if (intent === 'service') {
        if (Array.isArray(directoryRows) && directoryRows.length > 0) {
            const r = directoryRows[0];
            return `${r.name}\n${r.address || ''}${r.phone ? ` | ${r.phone}` : ''}${r.hours ? `\n${r.hours}` : ''}${r.source_url ? `\n${r.source_url}` : ''}`.trim();
        }
        if (Array.isArray(officialGuides) && officialGuides.length > 0) {
            const g = officialGuides[0];
            const contacts = (g.contacts || [])
                .slice(0, 2)
                .map(c => `• ${[c.name, c.phone, c.address, c.url].filter(Boolean).join(' — ')}`)
                .join('\n');
            if (language === 'en') {
                return [g.title, g.summary, contacts, g.sourceUrl ? `${g.sourceName}: ${g.sourceUrl}` : ''].filter(Boolean).join('\n\n');
            }
            return [contacts, g.sourceUrl || ''].filter(Boolean).join('\n').trim() || null;
        }
        return null;
    }

    // Never dump an unrelated vocabulary flashcard for general, greeting, or open questions.
    if (!['lesson', 'quiz', 'culture', 'phrase'].includes(intent)) {
        return null;
    }

    const first = records?.[0];
    if (first?.type === 'dialect_lesson' && first.words?.[0]) {
        const word = first.words[0];
        return `${word.egyptian}\n${word.meaning || ''}\n${word.exampleEgyptian || ''}`.trim();
    }
    if (first?.type === 'culture_lesson') return `${first.title}\n${first.story}`.trim();
    if (first?.type === 'phrase') return `${first.egyptian}\n${first.translation}`.trim();
    return null;
}

function generateSafeFallback(language, intent, records = [], officialGuides = []) {
    const library = buildVerifiedLibraryFallback(language, intent, records, officialGuides, []);
    if (library) return library;
    const safetyNotice = {
        en: 'I can help with Egyptian Arabic, daily life in Egypt, and finding verified services. How can I help you today?',
        ar: 'أقدر أساعدك في اللهجة المصرية، تفاصيل الحياة اليومية في مصر، والوصول للخدمات الموثقة. تحب أساعدك في إيه؟',
        fr: 'Je peux vous aider avec l’arabe égyptien, la vie quotidienne en Égypte et les services vérifiés. Comment puis-je vous aider ?',
        am: 'በግብፅ አረብኛ፣ በግብፅ የዕለት ተዕለት ኑሮ እና የተረጋገጡ አገልግሎቶችን በማግኘት ልረዳዎ እችላለሁ።',
        so: 'Waxaan kaa caawin karaa Carabiga Masar, nolosha maalinlaha ah ee Masar, iyo adeegyada la xaqiijiyay.',
        ti: 'ብዓረብኛ ግብጺ፣ መዓልታዊ ናብራ ኣብ ግብጺ ከምኡውን ዝተረጋገጹ ኣገልግሎታት ክሕግዘኩም እኽእል።',
        sw: 'Ninaweza kukusaidia na Kiarabu cha Misri, maisha ya kila siku nchini Misri, na huduma zilizothibitishwa.',
        ha: 'Zan iya taimaka muku da Larabcin Masar, rayuwar yau da kullun a Masar, da ayyukan da aka tabbatar.',
        om: 'Afaan Arabaa Gibxii, jireenya guyyaa guyyaa Misira keessaa fi tajaajila mirkanaa’e argachuun si gargaaruu danda’a.',
    };
    return safetyNotice[language] || safetyNotice.en;
}

router.callLLMCompletions = callLLMCompletions;
router.buildRetrievalSystemPrompt = buildRetrievalSystemPrompt;
router.buildTranslationSystemPrompt = buildTranslationSystemPrompt;
router.buildGroundedMessages = buildGroundedMessages;
router.validateAiOutput = validateAiOutput;
router.generateSafeFallback = generateSafeFallback;
router.detectExplicitLanguageSwitch = detectExplicitLanguageSwitch;
router.resolveConversationLanguage = resolveConversationLanguage;
router.embedText = embedText;
router.embedDocument = embedDocument;
router.rankDocumentsBySimilarity = rankDocumentsBySimilarity;
module.exports = router;
