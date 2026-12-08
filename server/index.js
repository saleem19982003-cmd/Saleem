// =============================================================
// SALEEM Production Server
// Express.js backend with SQLite, JWT auth, AI proxy, rate limiting
// =============================================================
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const os = require('os');
const { initializeDatabase, seedDatabase } = require('./database');
const { createPostgresStore, hasPostgresConfig } = require('./postgres');

const app = express();
const PORT = process.env.PORT || 3000;
// Vercel forwards the client address through X-Forwarded-For; trust the
// single platform proxy so rate limiting uses the real client boundary.
app.set('trust proxy', 1);

// Initialize database
const isVercelRuntime = process.env.VERCEL === '1' || process.env.VERCEL === 'true';
// Vercel's deployed bundle is immutable. Keep the existing local path for
// development, but use its writable ephemeral directory in serverless runs.
const dbPath = isVercelRuntime ? path.join(os.tmpdir(), 'saleem-content.db') : (process.env.DATABASE_PATH || './data/saleem.db');
const db = initializeDatabase(path.resolve(__dirname, '..', dbPath));
seedDatabase(db, { contentOnly: isVercelRuntime && hasPostgresConfig() });
const userDb = createPostgresStore();

// The SQLite database is content-only in production. Durable user-owned data
// uses the server-side Supabase PostgreSQL store when configured.
app.locals.db = db;
app.locals.contentDb = db;
app.locals.userDb = userDb;
app.locals.hasPostgresConfig = hasPostgresConfig();

// =============================================================
// MIDDLEWARE
// =============================================================

// Security headers
app.use(helmet({
    contentSecurityPolicy: false, // We serve inline scripts
    crossOriginEmbedderPolicy: false,
}));

// CORS configuration
const allowedAdminOrigins = (process.env.ADMIN_CORS_ORIGIN || process.env.CORS_ORIGIN || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

const defaultPermittedOrigins = [
    'https://saleem-analytics.vercel.app',
    'https://analytics.saleem.app',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:3001'
];

const allPermittedOrigins = new Set([...allowedAdminOrigins, ...defaultPermittedOrigins]);

const corsOptions = {
    origin: function (origin, callback) {
        if (!origin) return callback(null, true);
        // If configured with explicit origins, check membership
        if (allPermittedOrigins.has(origin)) {
            return callback(null, origin);
        }
        // Public endpoints allow general origins
        return callback(null, true);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Supabase-Access-Token'],
    credentials: true,
};
app.use(cors(corsOptions));

// Explicit strict origin guard on /api/admin routes
app.use('/api/admin', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !allPermittedOrigins.has(origin)) {
        return res.status(403).json({ error: 'CORS policy: Unauthorized admin origin.' });
    }
    next();
});

// Body parsers
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Global rate limiting: 1000 requests per 15 minutes per IP
const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1000,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests, please try again later.' },
});
app.use(globalLimiter);

// Request logging (development only)
app.use((req, res, next) => {
    if (process.env.NODE_ENV !== 'production') {
        console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
    }
    next();
});

// =============================================================
// ROUTES
// =============================================================
const authRouter = require('./routes/auth');
app.use('/api/auth', authRouter);
app.use('/auth', authRouter); // Compatibility alias for reverse proxies
app.use('/api/lessons', require('./routes/lessons'));
app.use('/api/resources', require('./routes/resources'));
app.use('/api/events', require('./routes/events'));
app.use('/api/community', require('./routes/community'));
app.use('/api/ai', require('./routes/ai'));
app.use('/api/user', require('./routes/user'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/analytics', require('./routes/analytics'));
app.use('/api/tts', require('./routes/tts'));

// Public configuration endpoint — exposes only client-safe values
const publicConfigHandler = (req, res) => {
    res.json({
        supabase_url: process.env.SUPABASE_URL || null,
        supabase_anon_key: process.env.SUPABASE_ANON_KEY || null,
    });
};
app.get('/api/config/public', publicConfigHandler);
app.get('/config/public', publicConfigHandler);

app.get('/api/health', async (req, res) => {
    if (userDb) {
        try {
            await userDb.ready();
        } catch (error) {
            console.error('PostgreSQL readiness check failed:', error.message);
            return res.status(503).json({ status: 'unavailable' });
        }
    }
    return res.json({ status: 'ok' });
});

// =============================================================
// STATIC FILES - Serve the frontend
// =============================================================
const publicRoot = path.join(__dirname, '..');
const publicFiles = [
    'index.html',
    'app.html',
    'app.js',
    'demo-preview.js',
    'styles.css',
    'landing.css',
    'favicon.svg',
    'manifest.json',
    'sw.js',
    'data/dialect_lessons_600.json',
    'data/culture_lessons_100.json',
    'data/phrases_45.json',
    'downloads/saleem-v1.0.0.apk',
    'downloads/saleem-app.zip',
];

const noCacheAssetOptions = {
    root: publicRoot,
    headers: { 'Cache-Control': 'no-cache, must-revalidate' },
};
for (const file of publicFiles) {
    const opts = /\.(?:html|js|css)$/i.test(file) ? noCacheAssetOptions : { root: publicRoot };
    app.get('/' + file, (req, res) => res.sendFile(file, opts));
}
app.use('/assets', express.static(path.join(publicRoot, 'assets'), { index: false, redirect: false }));
app.use('/data/shards', express.static(path.join(publicRoot, 'data', 'shards'), {
    index: false,
    redirect: false,
    maxAge: '365d',
    immutable: true,
}));
app.get('/app', (req, res) => res.sendFile('app.html', noCacheAssetOptions));
app.get('/', (req, res) => res.sendFile('index.html', noCacheAssetOptions));

// =============================================================
// ERROR HANDLING
// =============================================================
app.use((err, req, res, next) => {
    console.error(`[ERROR] ${err.message}`, err.stack);
    res.status(err.status || 500).json({
        error: process.env.NODE_ENV === 'production'
            ? 'An internal server error occurred.'
            : err.message,
    });
});

// 404 handler
app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'API endpoint not found.' });
    }
    res.status(404).sendFile(path.join(__dirname, '..', 'index.html'));
});

// =============================================================
// START SERVER
// =============================================================
if (require.main === module) app.listen(PORT, () => {
    console.log(`
╔══════════════════════════════════════════════════╗
║        🌍 SALEEM Server Running                  ║
║        Port: ${PORT}                               ║
║        ENV: ${process.env.NODE_ENV || 'development'}                    ║
║        DB: ${dbPath}                  ║
║        http://localhost:${PORT}                      ║
╚══════════════════════════════════════════════════╝
    `);
});

module.exports = app;
