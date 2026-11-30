// =============================================================
// Community Routes - Posts, replies, reviews
// =============================================================
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { sanitizeHtml, isValidLength } = require('../middleware/sanitize');

function publicEntry({ author_id, author_name, author_nationality, replies, ...entry }) {
    const result = { ...entry, author_name: 'Anonymous learner' };
    if (replies) result.replies = replies.map(publicEntry);
    return result;
}

// GET /api/community/posts
router.get('/posts', optionalAuth, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const { category, page = 1, limit = 20 } = req.query;
        const includeDemo = req.user?.role === 'admin' && ['1', 'true'].includes(req.query.include_demo);

        if (durableDb) {
            const posts = await durableDb.listCommunityPosts({ category, page, limit, includeDemo });
            return res.json({ posts: posts.map(publicEntry) });
        }

        let query = 'SELECT * FROM community_posts WHERE 1=1';
        const params = [];

        if (!includeDemo) {
            query += ' AND is_demo_data = 0';
        }

        if (category && category !== 'all') {
            query += ' AND category = ?';
            params.push(category);
        }

        const offset = (parseInt(page) - 1) * parseInt(limit);
        query += ' ORDER BY is_pinned DESC, created_at DESC LIMIT ? OFFSET ?';
        params.push(parseInt(limit), offset);

        const posts = db.prepare(query).all(...params);

        // Attach replies
        posts.forEach(post => {
            post.replies = db.prepare('SELECT * FROM post_replies WHERE post_id = ? ORDER BY created_at ASC').all(post.id);
        });

        res.json({ posts: posts.map(publicEntry) });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load community posts.' });
    }
});

// POST /api/community/posts
router.post('/posts', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const { title, body, category } = req.body;

        if (!title || !isValidLength(title, 3, 200)) {
            return res.status(400).json({ error: 'Title must be 3-200 characters.' });
        }

        if (durableDb) {
            const post = await durableDb.createCommunityPost({ id: uuidv4(), author_id: req.user.id, title: sanitizeHtml(title), body: sanitizeHtml(body || title), category: category || 'general' });
            return res.status(201).json({ post: publicEntry(post) });
        }

        const id = uuidv4();

        db.prepare(`
            INSERT INTO community_posts (id, author_id, author_name, author_nationality, title, body, category)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, req.user.id, 'Anonymous learner', null, sanitizeHtml(title), sanitizeHtml(body || title), category || 'general');

        const post = db.prepare('SELECT * FROM community_posts WHERE id = ?').get(id);
        post.replies = [];
        res.status(201).json({ post: publicEntry(post) });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to create post.' });
    }
});

// POST /api/community/posts/:id/reply
router.post('/posts/:id/reply', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const { body } = req.body;

        if (!body || !isValidLength(body, 1, 2000)) {
            return res.status(400).json({ error: 'Reply text is required.' });
        }

        if (durableDb) {
            const post = await durableDb.one('SELECT id FROM community_posts WHERE id = $1 AND is_demo_data = 0', [req.params.id]);
            if (!post) return res.status(404).json({ error: 'Post not found.' });
            const reply = await durableDb.createReply({ id: uuidv4(), post_id: req.params.id, author_id: req.user.id, body: sanitizeHtml(body) });
            return res.status(201).json({ reply: publicEntry(reply) });
        }

        const post = db.prepare('SELECT id FROM community_posts WHERE id = ? AND is_demo_data = 0').get(req.params.id);
        if (!post) return res.status(404).json({ error: 'Post not found.' });

        const id = uuidv4();

        db.prepare(`
            INSERT INTO post_replies (id, post_id, author_id, author_name, author_nationality, body)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(id, req.params.id, req.user.id, 'Anonymous learner', null, sanitizeHtml(body));

        const reply = db.prepare('SELECT * FROM post_replies WHERE id = ?').get(id);
        res.status(201).json({ reply: publicEntry(reply) });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to submit reply.' });
    }
});

// GET /api/community/reviews
router.get('/reviews', async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        if (durableDb) {
            const reviews = await durableDb.getReviews();
            const total = await durableDb.getReviewSummary();
            return res.json({ reviews: reviews.map(publicEntry), total_count: total.count, average_rating: total.avg_rating ? parseFloat(Number(total.avg_rating).toFixed(1)) : 0 });
        }
        const reviews = db.prepare('SELECT * FROM reviews WHERE is_demo_data = 0 ORDER BY created_at DESC LIMIT 50').all();
        const total = db.prepare('SELECT COUNT(*) as count, AVG(rating) as avg_rating FROM reviews WHERE is_demo_data = 0').get();

        res.json({ reviews: reviews.map(publicEntry), total_count: total.count, average_rating: total.avg_rating ? parseFloat(total.avg_rating.toFixed(1)) : 0 });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load reviews.' });
    }
});

// POST /api/community/reviews
router.post('/reviews', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const { rating, help_text, improvement_text } = req.body;

        if (!rating || rating < 1 || rating > 5) {
            return res.status(400).json({ error: 'Rating must be 1-5.' });
        }
        if (!help_text || !isValidLength(help_text, 5, 1000)) {
            return res.status(400).json({ error: 'Please describe how Saleem helped you (5+ characters).' });
        }

        if (durableDb) {
            const review = await durableDb.createReview({ id: uuidv4(), author_id: req.user.id, rating, help_text: sanitizeHtml(help_text), improvement_text: sanitizeHtml(improvement_text || '') });
            return res.status(201).json({ review: publicEntry(review) });
        }

        const id = uuidv4();

        db.prepare(`
            INSERT INTO reviews (id, author_id, author_name, author_nationality, rating, help_text, improvement_text)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, req.user.id, 'Anonymous learner', null, rating, sanitizeHtml(help_text), sanitizeHtml(improvement_text || ''));

        const review = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
        res.status(201).json({ review: publicEntry(review) });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to submit review.' });
    }
});

module.exports = router;
