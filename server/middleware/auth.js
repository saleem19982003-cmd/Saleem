// =============================================================
// JWT Authentication Middleware
// =============================================================
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET;
const SESSION_VERSION = 2;
const ADMIN_AUTHORIZED_EMAIL = 'saleem19982003@gmail.com';

if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
    console.error('JWT_SECRET is not configured; public read routes remain available, authentication is disabled.');
}

function generateToken(user) {
    if (!JWT_SECRET) throw new Error('JWT_SECRET is not configured.');
    return jwt.sign(
        { id: user.id, email: user.email, role: user.role, name: user.name, sessionVersion: SESSION_VERSION },
        JWT_SECRET,
        { expiresIn: '7d' }
    );
}

function verifySession(token) {
    const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    if (decoded.sessionVersion !== SESSION_VERSION) throw new Error('Session must be renewed.');
    return decoded;
}

function authenticateToken(req, res, next) {
    if (!JWT_SECRET) {
        return res.status(503).json({ error: 'Authentication is temporarily unavailable until JWT_SECRET is configured.' });
    }
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Authentication required.' });
    }

    try {
        const decoded = verifySession(token);
        req.user = decoded;
        next();
    } catch (err) {
        return res.status(403).json({ error: 'Invalid or expired token.' });
    }
}

// Optional auth - allows unauthenticated access but attaches user if token present
function optionalAuth(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (token && JWT_SECRET) {
        try {
            const decoded = verifySession(token);
            req.user = decoded;
        } catch (err) {
            // Token invalid, continue without user
        }
    }
    next();
}

function requireAdmin(req, res, next) {
    if (req.user?.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required.' });
    }
    next();
}

async function verifySupabaseUser(token) {
    const url = process.env.SUPABASE_URL;
    const apiKey = process.env.SUPABASE_ANON_KEY;
    if (!token || !url || !apiKey) return null;

    try {
        const response = await fetch(new URL('/auth/v1/user', url), {
            headers: { apikey: apiKey, Authorization: `Bearer ${token}` },
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
        });
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}

async function requireAdminEmail(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(401).json({ error: 'Admin authentication required.' });
    }

    let user;
    let local = false;
    if (JWT_SECRET) {
        try {
            user = verifySession(token);
            local = true;
        } catch {
            // Supabase access tokens are verified by Supabase Auth below.
        }
    }

    if (!user) {
        const verified = await verifySupabaseUser(token);
        if (verified?.id && verified.email_confirmed_at && !verified.is_anonymous) user = verified;
    }

    if (!user?.email) {
        return res.status(401).json({ error: 'Invalid or expired administrator token.' });
    }

    const email = user.email.toLowerCase().trim();
    if (email !== ADMIN_AUTHORIZED_EMAIL || (local && user.role !== 'admin')) {
        return res.status(403).json({ error: 'Forbidden: Access restricted strictly to authorized administrator.' });
    }

    req.user = {
        id: user.sub || user.id,
        email: email,
        role: 'admin',
        name: user.name || user.user_metadata?.name || 'Saleem Admin'
    };
    next();
}

function requireModeratorOrAdmin(req, res, next) {
    if (req.user?.role !== 'admin' && req.user?.role !== 'moderator') {
        return res.status(403).json({ error: 'Moderator or admin access required.' });
    }
    next();
}

module.exports = {
    generateToken,
    authenticateToken,
    optionalAuth,
    requireAdmin,
    requireAdminEmail,
    verifySupabaseUser,
    requireModeratorOrAdmin,
    ADMIN_AUTHORIZED_EMAIL,
    JWT_SECRET
};
