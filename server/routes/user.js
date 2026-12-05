// =============================================================
// User Routes - Profile, progress, saved items
// =============================================================
const express = require('express');
const router = express.Router();
const { authenticateToken, optionalAuth } = require('../middleware/auth');

// GET /api/user/progress - Get all learning progress (legacy + 600 dialect & 100 culture track progress)
router.get('/progress', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        if (durableDb) {
            const [progress, trackProg, streak] = await Promise.all([
                durableDb.getProgress(req.user.id),
                durableDb.getTrackLessonProgress(req.user.id),
                durableDb.getStreak(req.user.id),
            ]);
            return res.json({
                progress,
                track_progress: { dialect: trackProg.dialect, culture: trackProg.culture },
                streak: streak || {},
            });
        }
        const progress = db.prepare(`
            SELECT up.*, l.title_en as lesson_title, l.difficulty, lc.name_en as category_name, lc.icon as category_icon
            FROM user_progress up
            JOIN lessons l ON up.lesson_id = l.id
            JOIN lesson_categories lc ON l.category_id = lc.id
            WHERE up.user_id = ?
            ORDER BY up.started_at DESC
        `).all(req.user.id);

        const trackRows = db.prepare(`
            SELECT lesson_id, track FROM lesson_progress
            WHERE user_id = ? AND (progress_percentage >= 100 OR completed_at IS NOT NULL)
            ORDER BY lesson_id ASC
        `).all(req.user.id);
        const track_progress = {
            dialect: trackRows.filter(r => r.track !== 'culture').map(r => Number(r.lesson_id)),
            culture: trackRows.filter(r => r.track === 'culture').map(r => Number(r.lesson_id)),
        };

        const streak = db.prepare('SELECT * FROM user_streaks WHERE user_id = ?').get(req.user.id);

        res.json({ progress, track_progress, streak: streak || {} });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load progress.' });
    }
});

// GET /api/user/saved-resources
router.get('/saved-resources', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        if (durableDb) {
            const contentDb = req.app.locals.contentDb || db;
            const saved = await durableDb.getSavedResources(req.user.id);
            const resources = saved.map((item) => contentDb.prepare('SELECT * FROM resources WHERE id = ?').get(item.resource_id)).filter(Boolean).map((resource, index) => ({ ...resource, saved_at: saved[index].saved_at }));
            return res.json({ resources });
        }
        const saved = db.prepare(`
            SELECT r.*, sr.saved_at
            FROM saved_resources sr
            JOIN resources r ON sr.resource_id = r.id
            WHERE sr.user_id = ?
            ORDER BY sr.saved_at DESC
        `).all(req.user.id);

        saved.forEach(r => {
            try { r.required_documents = JSON.parse(r.required_documents || '[]'); } catch(e) { r.required_documents = []; }
        });

        res.json({ resources: saved });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load saved resources.' });
    }
});

// GET /api/user/registered-events
router.get('/registered-events', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        if (durableDb) {
            const registrations = await durableDb.getRegisteredEvents(req.user.id);
            const publicEventIds = new Set(db.prepare('SELECT id FROM events WHERE is_demo_data = 0').all().map(event => event.id));
            return res.json({ events: registrations.filter(registration => publicEventIds.has(registration.event_id)) });
        }
        const events = db.prepare(`
            SELECT e.*, er.registered_at
            FROM event_registrations er
            JOIN events e ON er.event_id = e.id
            WHERE er.user_id = ? AND e.is_demo_data = 0
            ORDER BY e.date ASC
        `).all(req.user.id);

        res.json({ events });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load registered events.' });
    }
});

// GET /api/user/stats
router.get('/stats', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        if (durableDb) return res.json(await durableDb.getUserStats(req.user.id));
        const streak = db.prepare('SELECT * FROM user_streaks WHERE user_id = ?').get(req.user.id);
        const completedLessons = db.prepare("SELECT COUNT(*) as count FROM user_progress WHERE user_id = ? AND status = 'completed'").get(req.user.id);
        const completedTrack = db.prepare("SELECT COUNT(*) as count FROM lesson_progress WHERE user_id = ? AND (progress_percentage >= 100 OR completed_at IS NOT NULL)").get(req.user.id);
        const savedResources = db.prepare('SELECT COUNT(*) as count FROM saved_resources WHERE user_id = ?').get(req.user.id);
        const registeredEvents = db.prepare('SELECT COUNT(*) as count FROM event_registrations WHERE user_id = ?').get(req.user.id);
        const chatMessages = db.prepare(`
            SELECT COUNT(*) as count FROM chat_messages cm
            JOIN chat_conversations cc ON cm.conversation_id = cc.id
            WHERE cc.user_id = ? AND cm.role = 'user'
        `).get(req.user.id);

        res.json({
            streak: streak || { current_streak: 0, total_lessons_completed: 0, total_words_learned: 0, xp_points: 0, level: 'beginner' },
            completed_lessons: Math.max(completedLessons.count, completedTrack.count),
            saved_resources: savedResources.count,
            registered_events: registeredEvents.count,
            ai_messages_sent: chatMessages.count,
        });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load stats.' });
    }
});

function formatPublicLearnerName(rawName) {
    const clean = String(rawName || '').trim().replace(/\s+/g, ' ');
    if (!clean) return 'Saleem Learner';
    const parts = clean.split(' ');
    if (parts.length === 1) return parts[0].slice(0, 24);
    return `${parts[0].slice(0, 18)} ${parts[1][0].toUpperCase()}.`;
}

// GET /api/user/leaderboard - Public privacy-safe leaderboard of real Saleem learners
router.get('/leaderboard', optionalAuth, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const limit = Math.min(30, Math.max(1, parseInt(req.query.limit, 10) || 15));

        const rows = durableDb && typeof durableDb.getLeaderboard === 'function'
            ? await durableDb.getLeaderboard(limit)
            : db.prepare(`
                SELECT u.id, u.name, u.nationality,
                       COALESCE(s.xp_points, 0) AS xp_points,
                       COALESCE(s.current_streak, 0) AS current_streak,
                       COALESCE(s.total_lessons_completed, 0) AS total_lessons_completed
                FROM users u
                LEFT JOIN user_streaks s ON s.user_id = u.id
                WHERE u.role = 'user' AND COALESCE(u.is_active, 1) = 1 AND COALESCE(s.xp_points, 0) > 0
                ORDER BY xp_points DESC, current_streak DESC, u.created_at ASC
                LIMIT ?
            `).all(limit);

        const leaderboard = rows.map((row, idx) => ({
            rank: idx + 1,
            name: formatPublicLearnerName(row.name),
            nationality: row.nationality || 'Egypt',
            xp_points: Number(row.xp_points) || 0,
            current_streak: Number(row.current_streak) || 0,
            lessons_completed: Number(row.total_lessons_completed) || 0,
            is_me: Boolean(req.user && row.id === req.user.id),
        }));

        res.json({ leaderboard });
    } catch (err) {
        res.status(err.status || 500).json({ error: 'Failed to load leaderboard.' });
    }
});

module.exports = router;
