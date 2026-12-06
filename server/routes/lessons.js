// =============================================================
// Lessons Routes - Learning content, vocabulary, quizzes
// =============================================================
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const { authenticateToken, optionalAuth } = require('../middleware/auth');

// GET /api/lessons/categories - Get all lesson categories
router.get('/categories', async (req, res) => {
    try {
        const db = req.app.locals.contentDb || req.app.locals.db;
        const categories = db.prepare('SELECT * FROM lesson_categories WHERE is_active = 1 ORDER BY sort_order').all();
        res.json({ categories });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load categories.' });
    }
});

// GET /api/lessons - Get all lessons (with optional category filter)
router.get('/', optionalAuth, async (req, res) => {
    try {
        const db = req.app.locals.contentDb || req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const { category, difficulty } = req.query;

        let query = 'SELECT l.*, lc.name_en as category_name, lc.icon as category_icon FROM lessons l JOIN lesson_categories lc ON l.category_id = lc.id WHERE l.is_active = 1';
        const params = [];

        if (category) {
            query += ' AND l.category_id = ?';
            params.push(category);
        }
        if (difficulty) {
            query += ' AND l.difficulty = ?';
            params.push(difficulty);
        }

        query += ' ORDER BY lc.sort_order, l.sort_order';

        const lessons = db.prepare(query).all(...params);

        // If user is authenticated, attach progress
        if (req.user) {
            const progress = durableDb
                ? await durableDb.getProgress(req.user.id)
                : db.prepare('SELECT lesson_id, status, score, completed_at FROM user_progress WHERE user_id = ?').all(req.user.id);
            const progressMap = {};
            progress.forEach(p => { progressMap[p.lesson_id] = p; });
            lessons.forEach(l => { l.progress = progressMap[l.id] || null; });
        }

        res.json({ lessons });
    } catch (err) {
        console.error('Lessons fetch error:', err);
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load lessons.' });
    }
});

const dialectUnitSize = 15;
const SUPPORTED_SHARD_LANGS = new Set(['en', 'ar', 'fr', 'am', 'so', 'ti', 'sw', 'ha', 'om']);
const dialectMasterPath = path.join(__dirname, '../../data/dialect_lessons_600.json');
const dialectOffsetsPath = path.join(__dirname, '../../data/shards/dialect/byte-offsets.json');
const dialectIndexPath = path.join(__dirname, '../../data/shards/dialect/index.json');
const dialectShardsRoot = path.join(__dirname, '../../data/shards/dialect');

let dialectCurriculum;
let dialectOffsetsMeta;
const dialectUnitLru = new Map();
const MAX_UNIT_LRU = 4;

function getDialectOffsetsMeta() {
    if (dialectOffsetsMeta !== undefined) return dialectOffsetsMeta;
    try {
        if (fs.existsSync(dialectOffsetsPath)) {
            dialectOffsetsMeta = JSON.parse(fs.readFileSync(dialectOffsetsPath, 'utf8'));
            return dialectOffsetsMeta;
        }
    } catch (err) {
        console.warn('Dialect byte-offsets fallback notice:', err.message);
    }
    dialectOffsetsMeta = null;
    return null;
}

function readDialectUnitSlice(unit) {
    if (dialectUnitLru.has(unit)) {
        const cached = dialectUnitLru.get(unit);
        dialectUnitLru.delete(unit);
        dialectUnitLru.set(unit, cached);
        return cached;
    }

    const meta = getDialectOffsetsMeta();
    if (meta && meta.offsets) {
        const range = meta.offsets[String(unit)];
        if (!range) return { total: meta.total || 600, lessons: null };
        const [startByte, byteLength] = range;
        const fd = fs.openSync(dialectMasterPath, 'r');
        try {
            const buf = Buffer.allocUnsafe(byteLength);
            fs.readSync(fd, buf, 0, byteLength, startByte);
            const lessons = JSON.parse('[' + buf.toString('utf8') + ']');
            const result = { total: meta.total || 600, lessons };
            if (dialectUnitLru.size >= MAX_UNIT_LRU) {
                const oldestKey = dialectUnitLru.keys().next().value;
                dialectUnitLru.delete(oldestKey);
            }
            dialectUnitLru.set(unit, result);
            return result;
        } finally {
            fs.closeSync(fd);
        }
    }

    dialectCurriculum ??= JSON.parse(fs.readFileSync(dialectMasterPath, 'utf8')).lessons;
    const offset = (unit - 1) * dialectUnitSize;
    if (offset >= dialectCurriculum.length) {
        return { total: dialectCurriculum.length, lessons: null };
    }
    return {
        total: dialectCurriculum.length,
        lessons: dialectCurriculum.slice(offset, offset + dialectUnitSize),
    };
}

function projectLessonForLang(lesson, lang) {
    return {
        id: lesson.id,
        title_ar: lesson.title_ar,
        title_en: lesson.title_en,
        ...(lesson.review ? { review: true } : {}),
        words: (lesson.words || []).map(w => {
            const base = { word: w.word, pronunciation: w.pronunciation, example: w.example, category: w.category, level: w.level };
            if (lang === 'en') {
                base.english = w.english;
                base.example_english = w.example_english;
            } else if (lang === 'ar') {
                base.meaning = w.meaning;
                base.english = w.english;
            } else {
                base[`meaning_${lang}`] = w[`meaning_${lang}`];
                base[`example_${lang}`] = w[`example_${lang}`];
            }
            return base;
        }),
        questions: (lesson.questions || []).map(q => {
            if (lang === 'en') return { question_en: q.question_en, options: q.options, answer: q.answer, explanation: q.explanation, explanation_en: q.explanation_en };
            if (lang === 'ar') return { question: q.question, options: q.options, options_ar: q.options_ar, answer: q.answer, explanation: q.explanation };
            return {
                answer: q.answer,
                [`question_${lang}`]: q[`question_${lang}`],
                [`options_${lang}`]: q[`options_${lang}`],
                [`explanation_${lang}`]: q[`explanation_${lang}`],
            };
        }),
    };
}

router.get('/dialect-index', (req, res) => {
    if (fs.existsSync(dialectIndexPath)) {
        return res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800').sendFile(dialectIndexPath);
    }
    const meta = getDialectOffsetsMeta();
    return res.set('Cache-Control', 'public, max-age=3600').json({
        total: meta?.total || 600,
        unitSize: dialectUnitSize,
        units: meta?.units || 40,
    });
});

router.get('/dialect-unit/:unit', (req, res) => {
    const unit = Number(req.params.unit);
    if (!Number.isSafeInteger(unit) || unit < 1) {
        return res.status(400).json({ error: 'Invalid unit number.' });
    }

    const requestedLang = typeof req.query.lang === 'string' ? req.query.lang.trim().toLowerCase() : '';
    if (SUPPORTED_SHARD_LANGS.has(requestedLang)) {
        const shardPath = path.join(dialectShardsRoot, requestedLang, `unit-${String(unit).padStart(2, '0')}.json`);
        if (fs.existsSync(shardPath)) {
            return res
                .set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800')
                .sendFile(shardPath);
        }
    }

    const { total, lessons } = readDialectUnitSlice(unit);
    if (!lessons) {
        return res.status(404).json({ error: 'Unit not found.' });
    }

    if (SUPPORTED_SHARD_LANGS.has(requestedLang)) {
        return res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800').json({
            total,
            unit,
            lang: requestedLang,
            lessons: lessons.map(l => projectLessonForLang(l, requestedLang)),
        });
    }

    return res.set('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400').json({
        total,
        lessons,
    });
});

// POST /api/lessons/track-progress - Save Dialect (1-600) or Culture (1-100) lesson completion
router.post('/track-progress', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const userId = req.user.id;
        const track = req.body?.track === 'culture' ? 'culture' : 'dialect';
        const lessonId = Number(req.body?.lesson_id);
        const maxLesson = track === 'culture' ? 100 : 600;

        if (!Number.isSafeInteger(lessonId) || lessonId < 1 || lessonId > maxLesson) {
            return res.status(400).json({ error: `Invalid ${track} lesson_id (expected 1-${maxLesson}).` });
        }

        const quizScore = Math.max(0, Math.min(100, Number(req.body?.score) || 0));
        const defaultXp = track === 'culture' ? 150 : 200 + (quizScore * 10);
        const xpEarned = Math.max(0, Math.min(1000, Number.isFinite(Number(req.body?.xp_earned)) ? Number(req.body.xp_earned) : defaultXp));
        const rawDay = typeof req.body?.learning_day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.learning_day)
            ? req.body.learning_day
            : new Date().toISOString().split('T')[0];

        if (durableDb) {
            const result = await durableDb.saveTrackLessonProgress({
                id: uuidv4(),
                userId,
                track,
                lessonId,
                quizScore,
                xpEarned,
                learningDay: rawDay,
            });
            return res.json({
                saved: true,
                track,
                lesson_id: lessonId,
                already_completed: result.alreadyCompleted,
                streak: result.streak || {},
                track_progress: {
                    dialect: result.trackProgress.dialect,
                    culture: result.trackProgress.culture,
                },
            });
        }

        const existing = db.prepare(
            'SELECT id, completed_at, progress_percentage, quiz_score FROM lesson_progress WHERE user_id = ? AND lesson_id = ? AND track = ?'
        ).get(userId, lessonId, track);
        const alreadyCompleted = Boolean(existing && (existing.completed_at || Number(existing.progress_percentage) >= 100));

        if (existing) {
            const bestScore = Math.max(Number(existing.quiz_score) || 0, quizScore);
            db.prepare(
                "UPDATE lesson_progress SET progress_percentage = 100, quiz_score = ?, completed_at = COALESCE(completed_at, datetime('now')), updated_at = datetime('now') WHERE id = ?"
            ).run(bestScore, existing.id);
        } else {
            db.prepare(
                "INSERT INTO lesson_progress (id, user_id, lesson_id, track, progress_percentage, quiz_score, completed_at, updated_at) VALUES (?, ?, ?, ?, 100, ?, datetime('now'), datetime('now'))"
            ).run(uuidv4(), userId, lessonId, track, quizScore);
        }

        const rows = db.prepare(
            'SELECT lesson_id, track FROM lesson_progress WHERE user_id = ? AND (progress_percentage >= 100 OR completed_at IS NOT NULL) ORDER BY lesson_id ASC'
        ).all(userId);
        const dialect = rows.filter(r => r.track !== 'culture').map(r => Number(r.lesson_id));
        const culture = rows.filter(r => r.track === 'culture').map(r => Number(r.lesson_id));
        const totalCompleted = dialect.length + culture.length;
        const wordsLearned = dialect.length * 10;

        let streak = db.prepare('SELECT * FROM user_streaks WHERE user_id = ?').get(userId);
        if (!streak) {
            const level = xpEarned >= 1000 ? 'advanced' : xpEarned >= 500 ? 'intermediate' : 'beginner';
            db.prepare(`
                INSERT INTO user_streaks (id, user_id, current_streak, longest_streak, last_activity_date, total_words_learned, total_phrases_mastered, total_lessons_completed, xp_points, level)
                VALUES (?, ?, 1, 1, ?, ?, ?, ?, ?, ?)
            `).run(uuidv4(), userId, rawDay, wordsLearned, wordsLearned, totalCompleted, xpEarned, level);
        } else {
            let newStreak = Number(streak.current_streak || 0);
            if (streak.last_activity_date !== rawDay) {
                const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];
                newStreak = streak.last_activity_date === yesterday ? newStreak + 1 : 1;
            }
            const longest = Math.max(newStreak, Number(streak.longest_streak || 0));
            const nextXp = Number(streak.xp_points || 0) + (alreadyCompleted ? 0 : xpEarned);
            const nextLevel = nextXp >= 1000 ? 'advanced' : nextXp >= 500 ? 'intermediate' : 'beginner';
            db.prepare(`
                UPDATE user_streaks SET
                    current_streak = ?,
                    longest_streak = ?,
                    last_activity_date = ?,
                    total_words_learned = MAX(COALESCE(total_words_learned, 0), ?),
                    total_phrases_mastered = MAX(COALESCE(total_phrases_mastered, 0), ?),
                    total_lessons_completed = MAX(COALESCE(total_lessons_completed, 0), ?),
                    xp_points = ?,
                    level = ?
                WHERE user_id = ?
            `).run(newStreak, longest, rawDay, wordsLearned, wordsLearned, totalCompleted, nextXp, nextLevel, userId);
        }

        if (!alreadyCompleted) {
            db.prepare("INSERT INTO analytics_events (user_id, event_type, lesson_id, event_data) VALUES (?, 'lesson_completed', ?, ?)").run(
                userId,
                lessonId,
                JSON.stringify({ track, lesson_id: lessonId, score: quizScore })
            );
        }

        const updatedStreak = db.prepare('SELECT * FROM user_streaks WHERE user_id = ?').get(userId) || {};
        return res.json({
            saved: true,
            track,
            lesson_id: lessonId,
            already_completed: alreadyCompleted,
            streak: updatedStreak,
            track_progress: { dialect, culture },
        });
    } catch (err) {
        console.error('Track lesson progress save error:', err);
        return res.status(err.status || 500).json({
            error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to save lesson progress.',
        });
    }
});

// GET /api/lessons/:id - Get single lesson with content
router.get('/:id', optionalAuth, async (req, res) => {
    try {
        const db = req.app.locals.contentDb || req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const lesson = db.prepare('SELECT l.*, lc.name_en as category_name FROM lessons l JOIN lesson_categories lc ON l.category_id = lc.id WHERE l.id = ?').get(req.params.id);

        if (!lesson) {
            return res.status(404).json({ error: 'Lesson not found.' });
        }

        // Parse content JSON
        lesson.content = JSON.parse(lesson.content_json || '{}');

        // Get quiz questions
        const quizzes = db.prepare('SELECT * FROM quiz_questions WHERE lesson_id = ? ORDER BY sort_order').all(req.params.id);
        quizzes.forEach(q => { q.options = JSON.parse(q.options_json || '[]'); });

        // Get vocabulary
        const vocabulary = db.prepare('SELECT * FROM vocabulary WHERE lesson_id = ?').all(req.params.id);

        // Get user progress if authenticated
        let progress = null;
        if (req.user) {
            progress = durableDb
                ? await durableDb.getLessonProgress(req.user.id, req.params.id)
                : db.prepare('SELECT * FROM user_progress WHERE user_id = ? AND lesson_id = ?').get(req.user.id, req.params.id);
        }

        res.json({ lesson, quizzes, vocabulary, progress });
    } catch (err) {
        console.error('Lesson fetch error:', err);
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load lesson.' });
    }
});

// POST /api/lessons/:id/start - Start a lesson
router.post('/:id/start', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const lessonId = req.params.id;
        const userId = req.user.id;

        if (req.app.locals.userDb) {
            await req.app.locals.userDb.startLesson(userId, lessonId, uuidv4(), { lesson_id: lessonId });
            return res.json({ message: 'Lesson started.' });
        }

        // Check if progress exists
        const existing = db.prepare('SELECT * FROM user_progress WHERE user_id = ? AND lesson_id = ?').get(userId, lessonId);

        if (existing) {
            if (existing.status === 'not_started') {
                db.prepare("UPDATE user_progress SET status = 'in_progress', started_at = datetime('now') WHERE id = ?").run(existing.id);
            }
        } else {
            db.prepare("INSERT INTO user_progress (id, user_id, lesson_id, status) VALUES (?, ?, ?, 'in_progress')").run(uuidv4(), userId, lessonId);
        }

        // Track analytics
        db.prepare("INSERT INTO analytics_events (user_id, event_type, event_data) VALUES (?, 'lesson_started', ?)").run(userId, JSON.stringify({ lesson_id: lessonId }));

        res.json({ message: 'Lesson started.' });
    } catch (err) {
        console.error('Lesson start error:', err);
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to start lesson.' });
    }
});

// POST /api/lessons/:id/complete - Complete a lesson with quiz score
router.post('/:id/complete', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const lessonId = req.params.id;
        const userId = req.user.id;
        const { score } = req.body;

        if (req.app.locals.userDb) {
            await req.app.locals.userDb.completeLesson(userId, lessonId, uuidv4(), Number(score) || 0);
            return res.json({ message: 'Lesson completed!', score: Number(score) || 0 });
        }

        const existing = db.prepare('SELECT * FROM user_progress WHERE user_id = ? AND lesson_id = ?').get(userId, lessonId);

        if (existing) {
            db.prepare("UPDATE user_progress SET status = 'completed', score = ?, completed_at = datetime('now') WHERE id = ?").run(score || 0, existing.id);
        } else {
            db.prepare("INSERT INTO user_progress (id, user_id, lesson_id, status, score, completed_at) VALUES (?, ?, ?, 'completed', ?, datetime('now'))").run(uuidv4(), userId, lessonId, score || 0);
        }

        // Update streak
        const today = new Date().toISOString().split('T')[0];
        const streak = db.prepare('SELECT * FROM user_streaks WHERE user_id = ?').get(userId);

        if (streak) {
            let newStreak = streak.current_streak;
            if (streak.last_activity_date !== today) {
                const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];
                if (streak.last_activity_date === yesterday) {
                    newStreak = streak.current_streak + 1;
                } else {
                    newStreak = 1;
                }
            }

            const longestStreak = Math.max(newStreak, streak.longest_streak);
            db.prepare(`
                UPDATE user_streaks SET
                    current_streak = ?,
                    longest_streak = ?,
                    last_activity_date = ?,
                    total_lessons_completed = total_lessons_completed + 1,
                    xp_points = xp_points + ?
                WHERE user_id = ?
            `).run(newStreak, longestStreak, today, (score || 0) + 10, userId);
        }

        // Track analytics
        db.prepare("INSERT INTO analytics_events (user_id, event_type, event_data) VALUES (?, 'lesson_completed', ?)").run(userId, JSON.stringify({ lesson_id: lessonId, score }));

        res.json({ message: 'Lesson completed!', score });
    } catch (err) {
        console.error('Lesson complete error:', err);
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to complete lesson.' });
    }
});

module.exports = router;
