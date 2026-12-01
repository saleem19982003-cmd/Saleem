// =============================================================
// TTS Routes - Directs clients to built-in free browser Web Speech API
// (All third-party paid TTS providers and API keys have been removed)
// =============================================================
const express = require('express');
const router = express.Router();

// POST /api/tts/speak - Browser speech synthesis fallback signal
router.post('/speak', (req, res) => {
    const { text } = req.body || {};

    if (!text || String(text).trim().length === 0) {
        return res.status(400).json({ error: 'Text is required.' });
    }

    return res.status(503).json({
        error: 'Server-side TTS provider is disabled. Use browser Web Speech API as fallback.',
        fallback: true,
    });
});

module.exports = router;
