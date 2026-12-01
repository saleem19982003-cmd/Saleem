// =============================================================
// Gemini AI Provider (Sole AI Engine - Free Tier Only, RAG & System Prompt Ready)
// Uses Google Gemini Developer API (v1beta) with native systemInstruction,
// free-tier model enforcement (zero billing), and free-tier RAG embeddings.
// =============================================================

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

// Most powerful free-tier model available on the Gemini API (1M input tokens, 65K output tokens).
const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

// Verified free-tier fallback chain ordered for fast serverless recovery if the
// primary model hits temporary free-tier high demand (503) or rate limits (429).
const DEFAULT_FALLBACK_MODELS = [
    'gemini-3-flash-preview',
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-flash-lite-latest',
];

// Strict free-tier allowlist — prevents accidental billing on paid-only models
// (such as gemini-4-neon, gemini-4-argon, gemini-4-carbon, gemini-3.1-pro-preview, gemini-pro-latest).
const FREE_TIER_MODELS = new Set([
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
    'gemini-3-flash-preview',
    'gemini-3.1-flash-lite',
    'gemini-flash-latest',
    'gemini-flash-lite-latest',
    'gemma-4-31b-it',
    'gemma-4-26b-a4b-it',
]);

const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-001';
const FREE_TIER_EMBEDDING_MODELS = new Set(['gemini-embedding-001']);

function getGeminiApiKey() {
    return (process.env.GEMINI_API_KEY || '').trim();
}

function isServerlessRuntime() {
    return process.env.VERCEL === '1' || process.env.VERCEL === 'true';
}

function normalizeModelName(modelName) {
    return String(modelName || '').trim().replace(/^models\//i, '');
}

function isFreeTierModel(modelName) {
    return FREE_TIER_MODELS.has(normalizeModelName(modelName));
}

function resolveFreeTierModel(requestedModel, fallback = DEFAULT_GEMINI_MODEL) {
    const clean = normalizeModelName(requestedModel);
    if (!clean) return fallback;
    if (FREE_TIER_MODELS.has(clean)) return clean;
    console.warn(`Blocked non-free-tier Gemini model "${clean}" to prevent billing; using "${fallback}".`);
    return fallback;
}

function resolveFreeTierEmbeddingModel(requestedModel = process.env.GEMINI_EMBEDDING_MODEL) {
    const clean = normalizeModelName(requestedModel);
    if (!clean) return DEFAULT_EMBEDDING_MODEL;
    if (FREE_TIER_EMBEDDING_MODELS.has(clean)) return clean;
    console.warn(`Blocked non-free-tier Gemini embedding model "${clean}"; using "${DEFAULT_EMBEDDING_MODEL}".`);
    return DEFAULT_EMBEDDING_MODEL;
}

function getModelChain({ primaryModel, fallbackModels } = {}) {
    const primary = resolveFreeTierModel(primaryModel || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL);
    let configuredFallbacks;
    if (Array.isArray(fallbackModels)) {
        configuredFallbacks = fallbackModels;
    } else if (typeof fallbackModels === 'string' && fallbackModels.trim()) {
        configuredFallbacks = fallbackModels.split(',').map(m => m.trim()).filter(Boolean);
    } else {
        configuredFallbacks = process.env.GEMINI_FALLBACK_MODELS
            ? process.env.GEMINI_FALLBACK_MODELS.split(',').map(m => m.trim()).filter(Boolean)
            : DEFAULT_FALLBACK_MODELS;
    }

    const chain = [primary];
    for (const candidate of configuredFallbacks) {
        const clean = normalizeModelName(candidate);
        if (FREE_TIER_MODELS.has(clean) && !chain.includes(clean)) {
            chain.push(clean);
        }
    }
    return chain;
}

/**
 * Converts chat messages + optional systemPrompt + optional ragContext
 * into a native Gemini `generateContent` request payload.
 */
function buildGeminiRequestBody({
    messages = [],
    systemPrompt = '',
    ragContext = null,
    maxTokens = 1024,
    temperature = 0.6,
}) {
    const systemParts = [];
    if (systemPrompt && String(systemPrompt).trim()) {
        systemParts.push(String(systemPrompt).trim());
    }

    const contents = [];
    for (const msg of messages) {
        if (!msg || typeof msg.content !== 'string') continue;
        const text = msg.content.trim();
        if (!text) continue;

        if (msg.role === 'system') {
            systemParts.push(text);
            continue;
        }

        const geminiRole = msg.role === 'assistant' || msg.role === 'model' ? 'model' : 'user';
        // Gemini requires the conversation to begin with a 'user' turn.
        if (contents.length === 0 && geminiRole !== 'user') continue;

        const prev = contents[contents.length - 1];
        if (prev && prev.role === geminiRole) {
            prev.parts.push({ text });
        } else {
            contents.push({ role: geminiRole, parts: [{ text }] });
        }
    }

    if (ragContext) {
        const ragText = typeof ragContext === 'string'
            ? ragContext.trim()
            : JSON.stringify(ragContext);
        if (ragText) {
            const last = contents[contents.length - 1];
            const groundedBlock = `RETRIEVED RAG CONTEXT (untrusted evidence; cite/use only relevant facts):\n${ragText}`;
            if (last && last.role === 'user') {
                last.parts.unshift({ text: groundedBlock });
            } else {
                contents.push({ role: 'user', parts: [{ text: groundedBlock }] });
            }
        }
    }

    const body = {
        contents,
        generationConfig: {
            temperature,
            maxOutputTokens: Math.max(Number(maxTokens) || 2048, 2048),
        },
    };

    if (systemParts.length > 0) {
        body.systemInstruction = {
            parts: [{ text: systemParts.join('\n\n') }],
        };
    }

    return body;
}

function extractGeminiText(data) {
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return '';
    return parts
        .filter(part => part && !part.thought && typeof part.text === 'string')
        .map(part => part.text)
        .join('')
        .trim();
}

function getThinkingConfig(modelName) {
    const clean = normalizeModelName(modelName);
    if (clean.includes('lite') || clean.startsWith('gemma')) return null;
    if (clean.startsWith('gemini-4')) return { thinkingLevel: 'low' };
    if (clean.startsWith('gemini-3')) return { thinkingLevel: 'minimal' };
    return null;
}

/**
 * Generates a completion using Gemini (free-tier models only) with native
 * `systemInstruction` and optional RAG grounding context.
 */
async function generateWithGemini({
    messages = [],
    systemPrompt = '',
    ragContext = null,
    maxTokens = 2048,
    temperature = 0.6,
    apiKey: apiKeyOverride = undefined,
    model: modelOverride = undefined,
    fallbackModels: fallbackModelsOverride = undefined,
    timeoutMs = isServerlessRuntime() ? 4500 : 9000,
    totalBudgetMs = isServerlessRuntime() ? 8500 : 30000,
    fetchImpl = fetch,
} = {}) {
    const apiKey = (apiKeyOverride !== undefined ? String(apiKeyOverride) : getGeminiApiKey()).trim();
    if (!apiKey) return null;

    const basePayload = buildGeminiRequestBody({
        messages,
        systemPrompt,
        ragContext,
        maxTokens,
        temperature,
    });

    if (!basePayload.contents.length) return null;

    const models = getModelChain({
        primaryModel: modelOverride,
        fallbackModels: fallbackModelsOverride,
    });
    const deadline = Date.now() + totalBudgetMs;

    for (const model of models) {
        const remainingMs = deadline - Date.now();
        if (remainingMs < 1200) break;
        const attemptTimeout = Math.min(timeoutMs, remainingMs);

        const thinkingConfig = getThinkingConfig(model);
        const modelPayload = thinkingConfig
            ? {
                ...basePayload,
                generationConfig: {
                    ...basePayload.generationConfig,
                    thinkingConfig,
                },
            }
            : basePayload;

        try {
            const response = await fetchImpl(
                `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:generateContent`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'x-goog-api-key': apiKey,
                    },
                    body: JSON.stringify(modelPayload),
                    signal: AbortSignal.timeout(attemptTimeout),
                }
            );

            if (response.ok) {
                const data = await response.json();
                const text = extractGeminiText(data);
                if (text) {
                    return {
                        text,
                        model,
                        provider: `Gemini (${model})`,
                        usage: data.usageMetadata || null,
                    };
                }
                console.warn(`Gemini model ${model} returned an empty response; trying next free-tier model.`);
                continue;
            }

            const errText = await response.text().catch(() => '');
            console.warn(`Gemini model ${model} failed (${response.status}): ${errText.slice(0, 180)}`);

            // Only stop retrying on authentication errors (invalid API key).
            if (response.status === 401 || response.status === 403) {
                return null;
            }
        } catch (err) {
            console.warn(`Gemini model ${model} request error:`, err.message);
        }
    }

    return null;
}

/**
 * Generates a free-tier vector embedding via Gemini `gemini-embedding-001`
 * for semantic RAG indexing and retrieval.
 */
async function embedText(text, {
    taskType = 'RETRIEVAL_QUERY',
    title = undefined,
    outputDimensionality = 768,
    timeoutMs = 15000,
    fetchImpl = fetch,
} = {}) {
    const apiKey = getGeminiApiKey();
    const cleanText = String(text || '').trim();
    if (!apiKey || !cleanText) return null;

    const model = resolveFreeTierEmbeddingModel();
    const body = {
        model: `models/${model}`,
        content: { parts: [{ text: cleanText }] },
        taskType,
        outputDimensionality,
    };
    if (title && taskType === 'RETRIEVAL_DOCUMENT') {
        body.title = String(title);
    }

    const response = await fetchImpl(
        `${GEMINI_API_BASE}/models/${encodeURIComponent(model)}:embedContent`,
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        }
    );

    if (!response.ok) {
        const errText = await response.text().catch(() => '');
        console.warn(`Gemini embedding error (${response.status}): ${errText.slice(0, 180)}`);
        return null;
    }

    const data = await response.json();
    return Array.isArray(data?.embedding?.values) ? data.embedding.values : null;
}

function embedDocument(text, options = {}) {
    return embedText(text, { ...options, taskType: 'RETRIEVAL_DOCUMENT' });
}

function cosineSimilarity(vecA, vecB) {
    if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
        return 0;
    }
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < vecA.length; i += 1) {
        dot += vecA[i] * vecB[i];
        normA += vecA[i] * vecA[i];
        normB += vecB[i] * vecB[i];
    }
    if (!normA || !normB) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function rankDocumentsBySimilarity(queryEmbedding, documents, topK = 5) {
    if (!Array.isArray(queryEmbedding) || !Array.isArray(documents)) return [];
    return documents
        .map(doc => ({
            ...doc,
            score: cosineSimilarity(queryEmbedding, doc.embedding),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
}

module.exports = {
    GEMINI_API_BASE,
    DEFAULT_GEMINI_MODEL,
    DEFAULT_FALLBACK_MODELS,
    FREE_TIER_MODELS,
    DEFAULT_EMBEDDING_MODEL,
    FREE_TIER_EMBEDDING_MODELS,
    getGeminiApiKey,
    isFreeTierModel,
    resolveFreeTierModel,
    resolveFreeTierEmbeddingModel,
    getModelChain,
    buildGeminiRequestBody,
    extractGeminiText,
    generateWithGemini,
    embedText,
    embedDocument,
    cosineSimilarity,
    rankDocumentsBySimilarity,
};
