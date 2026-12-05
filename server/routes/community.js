// =============================================================
// Community Routes - Posts, replies, reviews
// =============================================================
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const { authenticateToken, optionalAuth } = require('../middleware/auth');
const { sanitizeHtml, isValidLength } = require('../middleware/sanitize');

router.use((req, res, next) => {
    if (['1', 'true'].includes(process.env.VERCEL) && !req.app.locals.userDb) {
        return res.status(503).json({ error: 'Persistent database is temporarily unavailable.' });
    }
    next();
});

function publicEntry({ author_id, author_name, author_nationality, replies, image_jpeg, has_image, ...entry }) {
    const result = { ...entry, author_name: 'Anonymous learner' };
    if (has_image || image_jpeg) result.image_url = '/api/community/posts/' + encodeURIComponent(entry.id) + '/image';
    if (replies) result.replies = replies.map(publicEntry);
    return result;
}

// GET /api/community/posts
router.get('/posts', optionalAuth, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const category = typeof req.query.category === 'string' ? req.query.category.trim().slice(0, 60) : '';
        const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 120) : '';
        const page = Math.min(10000, Math.max(1, parseInt(req.query.page, 10) || 1));
        const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
        const offset = (page - 1) * limit;
        const feedOnly = req.query.view === 'feed';
        const includeDemo = req.user?.role === 'admin' && ['1', 'true'].includes(req.query.include_demo);

        if (durableDb) {
            const [posts, categories] = await Promise.all([
                durableDb.listCommunityPosts({ category, search, offset, limit: limit + 1, includeDemo, feedOnly }),
                durableDb.listCommunityCategories(),
            ]);
            return res.json({ posts: posts.slice(0, limit).map(publicEntry), categories, hasMore: posts.length > limit });
        }

        const replyCount = feedOnly ? ', (SELECT COUNT(*) FROM post_replies WHERE post_id = community_posts.id) AS reply_count' : '';
        let query = `SELECT id, title, body, category, is_pinned, is_moderated, is_demo_data, created_at, updated_at, image_jpeg IS NOT NULL AS has_image${replyCount} FROM community_posts WHERE 1=1`;
        const params = [];

        if (!includeDemo) {
            query += ' AND is_demo_data = 0';
        }

        if (category && category !== 'all') {
            query += ' AND LOWER(category) = LOWER(?)';
            params.push(category);
        }

        if (search) {
            query += ` AND (instr(LOWER(title), LOWER(?)) > 0 OR instr(LOWER(body), LOWER(?)) > 0
                OR EXISTS (SELECT 1 FROM post_replies WHERE post_id = community_posts.id AND instr(LOWER(body), LOWER(?)) > 0))`;
            params.push(search, search, search);
        }
        query += ' ORDER BY is_pinned DESC, created_at DESC, id DESC LIMIT ? OFFSET ?';
        params.push(limit + 1, offset);

        const posts = db.prepare(query).all(...params);
        const hasMore = posts.length > limit;
        if (hasMore) posts.pop();
        const categories = db.prepare(`SELECT MIN(TRIM(category)) AS category FROM community_posts
            WHERE is_demo_data = 0 AND TRIM(category) <> '' GROUP BY LOWER(TRIM(category)) ORDER BY 1`).all()
            .map(row => row.category);

        if (!feedOnly) {
            const getReplies = db.prepare('SELECT * FROM post_replies WHERE post_id = ? ORDER BY created_at, id');
            posts.forEach(post => { post.replies = getReplies.all(post.id); });
        }

        res.json({ posts: posts.map(publicEntry), categories, hasMore });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to load community posts.' });
    }
});

router.get('/posts/:id', async (req, res) => {
    try {
        const { db, userDb } = req.app.locals;
        const id = req.params.id;
        const post = userDb
            ? await userDb.one('SELECT * FROM community_posts WHERE id = $1 AND is_demo_data = 0', [id])
            : db.prepare('SELECT * FROM community_posts WHERE id = ? AND is_demo_data = 0').get(id);
        if (!post) return res.status(404).json({ error: 'Post not found.' });
        post.replies = userDb
            ? await userDb.many('SELECT * FROM post_replies WHERE post_id = $1 ORDER BY created_at, id', [id])
            : db.prepare('SELECT * FROM post_replies WHERE post_id = ? ORDER BY created_at, id').all(id);
        res.set('Cache-Control', 'no-store').json({ post: publicEntry(post) });
    } catch (err) {
        res.status(err.status || 500).json({ error: 'Failed to load post.' });
    }
});

router.get('/posts/:id/image', async (req, res) => {
    try {
        const { db, userDb } = req.app.locals;
        const id = req.params.id;
        const post = userDb
            ? await userDb.one('SELECT image_jpeg FROM community_posts WHERE id = $1 AND is_demo_data = 0', [id])
            : db.prepare('SELECT image_jpeg FROM community_posts WHERE id = ? AND is_demo_data = 0').get(id);
        if (!post?.image_jpeg) return res.status(404).json({ error: 'Image not found.' });
        res.set({ 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
        res.type('image/jpeg').send(Buffer.from(post.image_jpeg, 'base64'));
    } catch (err) {
        res.status(err.status || 500).json({ error: 'Failed to load image.' });
    }
});

// POST /api/community/posts
router.post('/posts', authenticateToken, async (req, res) => {
    try {
        const db = req.app.locals.db;
        const durableDb = req.app.locals.userDb;
        const { title, body, category, image } = req.body;
        if (image !== undefined) {
            if (typeof image !== 'string' || image.length > 1_398_104 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) {
                return res.status(400).json({ error: 'Attach a JPEG image up to 1 MB.' });
            }
            const bytes = Buffer.from(image, 'base64');
            if (bytes.length < 5 || bytes.length > 1024 * 1024 || !bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ||
                !bytes.subarray(-2).equals(Buffer.from([255, 217])) || bytes.toString('base64') !== image) {
                return res.status(400).json({ error: 'Invalid JPEG image.' });
            }
        }

        if (!title || !isValidLength(title, 3, 200)) {
            return res.status(400).json({ error: 'Title must be 3-200 characters.' });
        }
        if (body !== undefined && (typeof body !== 'string' || body.length > 4000)) {
            return res.status(400).json({ error: 'Post details must be 4000 characters or fewer.' });
        }

        const cleanCategory = typeof category === 'string' ? category.trim().replace(/\s+/g, ' ') : '';
        if (cleanCategory && (cleanCategory.length > 60 || !/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} &'-]*$/u.test(cleanCategory) || cleanCategory.toLowerCase() === 'all')) {
            return res.status(400).json({ error: 'Use a category name up to 60 characters.' });
        }

        if (durableDb) {
            const post = await durableDb.createCommunityPost({ id: uuidv4(), author_id: req.user.id, title: sanitizeHtml(title), body: sanitizeHtml(body || title), category: cleanCategory || 'general', image_jpeg: image ?? null });
            return res.status(201).json({ post: publicEntry(post) });
        }

        const id = uuidv4();

        db.prepare(`
            INSERT INTO community_posts (id, author_id, author_name, author_nationality, title, body, category, image_jpeg)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, req.user.id, 'Anonymous learner', null, sanitizeHtml(title), sanitizeHtml(body || title), cleanCategory || 'general', image ?? null);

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

        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
            return res.status(400).json({ error: 'Rating must be 1-5.' });
        }
        if (help_text !== undefined && (typeof help_text !== 'string' || help_text.length > 1000)) {
            return res.status(400).json({ error: 'Feedback must be 1000 characters or fewer.' });
        }

        if (durableDb) {
            const review = await durableDb.createReview({ id: uuidv4(), author_id: req.user.id, rating, help_text: sanitizeHtml(help_text || ''), improvement_text: sanitizeHtml(improvement_text || '') });
            return res.status(201).json({ review: publicEntry(review) });
        }

        const id = uuidv4();

        db.prepare(`
            INSERT INTO reviews (id, author_id, author_name, author_nationality, rating, help_text, improvement_text)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, req.user.id, 'Anonymous learner', null, rating, sanitizeHtml(help_text || ''), sanitizeHtml(improvement_text || ''));

        const review = db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
        res.status(201).json({ review: publicEntry(review) });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.status === 503 ? 'Persistent database is temporarily unavailable.' : 'Failed to submit review.' });
    }
});

module.exports = router;
