// =============================================================
// Tests: Supabase Anonymous Authentication Endpoints
// =============================================================
const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');

const { createServer } = require('node:http');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const sendRequest = require('./http-request');

const dbDirectory = mkdtempSync(path.join(tmpdir(), 'saleem-auth-test-'));
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-for-anon-auth-tests-2026';
process.env.DATABASE_PATH = path.join(dbDirectory, 'test.db');
process.env.VERCEL = '0';
mock.method(require('dotenv'), 'config', () => ({}));
mock.method(require('../server/postgres'), 'createPostgresStore', () => null);

const sessions = new Map();
const auth = require('../server/middleware/auth');
mock.method(auth, 'verifySupabaseUser', async token => sessions.get(token));
const app = require('../server/index');
const server = createServer(app);

after(() => {
    app.locals.db.close();
    rmSync(dbDirectory, { recursive: true, force: true });
});

function sessionHeaders(id) {
    const token = 'test-session-' + id;
    sessions.set(token, { id, is_anonymous: true });
    return { 'X-Supabase-Access-Token': token };
}

async function request(method, url, body = null, headers = {}) {
    const id = body?.new_user_id || body?.supabase_uid;
    const proof = id ? sessionHeaders(id) : {};
    if (url.endsWith('/migrate-identity') && body?.old_user_id) {
        proof.Authorization = 'Bearer ' + auth.generateToken({ id: body.old_user_id, role: 'user' });
    }
    const response = await sendRequest(server, url, {
        method,
        headers: { ...proof, ...headers },
        body: body ?? undefined,
    });
    return { status: response.status, data: JSON.parse(response.body) };
}

it('saves a listed service area on the signed-in account and rejects GPS data', async () => {
    const registration = await request('POST', '/api/auth/register-anon', {
        supabase_uid: 'test-service-area-user',
        name: 'Service area learner',
    });
    assert.equal(registration.status, 201);
    const headers = { Authorization: `Bearer ${registration.data.token}` };
    const area = { governorate: 'Cairo', city: 'Cairo' };
    const update = await request('PUT', '/api/auth/profile', { service_area: area }, headers);
    assert.equal(update.status, 200);
    const rejected = await request('PUT', '/api/auth/profile', {
        service_area: { ...area, latitude: 30, longitude: 31 },
    }, headers);
    assert.equal(rejected.status, 400);
    const profile = await request('GET', '/api/auth/me', null, headers);
    assert.equal(profile.status, 200);
    assert.deepEqual(JSON.parse(profile.data.user.service_area), area);

    const gps = { latitude: 30.0444, longitude: 31.2357 };
    const settings = await request('PUT', '/api/auth/profile', {
        service_location: gps, contact_email: 'learner@example.com',
    }, headers);
    assert.equal(settings.status, 200);
    const saved = await request('GET', '/api/auth/me', null, headers);
    assert.deepEqual(JSON.parse(saved.data.user.service_location), gps);
    assert.deepEqual(JSON.parse(saved.data.user.service_area), area);
    assert.equal(saved.data.user.contact_email, 'learner@example.com');
    assert.notEqual(saved.data.user.email, saved.data.user.contact_email);
    const clear = await request('PUT', '/api/auth/profile', { service_location: null, contact_email: '' }, headers);
    assert.equal(clear.status, 200);
    assert.equal(clear.data.user.service_location, null);
    assert.equal(clear.data.user.contact_email, null);
});

describe('Anonymous Auth: POST /api/auth/register-anon', () => {
    const testUid = 'test-supabase-uid-' + Date.now();

    it('rejects registration without proof of ownership or with proof for a different account', async () => {
        const body = { supabase_uid: testUid, name: 'Learner' };
        for (const headers of [{ 'X-Supabase-Access-Token': '' }, sessionHeaders('different-account')]) {
            const res = await request('POST', '/api/auth/register-anon', body, headers);
            assert.equal(res.status, 401);
        }
    });

    it('should register a new anonymous user with valid data', async () => {
        const res = await request('POST', '/api/auth/register-anon', {
            supabase_uid: testUid,
            name: 'Test Anon User',
            nationality: 'Sudan',
            preferred_language: 'ar',
        });
        assert.equal(res.status, 201, `Expected 201, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.token, 'Should return a JWT token');
        assert.ok(res.data.user, 'Should return user object');
        assert.equal(res.data.user.id, testUid, 'User ID should match Supabase UID');
        assert.equal(res.data.user.name, 'Test Anon User');
        assert.equal(res.data.user.nationality, 'Sudan');
    });

    it('should handle duplicate registration (upsert)', async () => {
        const res = await request('POST', '/api/auth/register-anon', {
            supabase_uid: testUid,
            name: 'Updated Name',
            nationality: 'Egypt',
            preferred_language: 'en',
        });
        // Should succeed (upsert behavior)
        assert.equal(res.status, 201);
        assert.ok(res.data.token);
    });

    it('should reject missing supabase_uid', async () => {
        const res = await request('POST', '/api/auth/register-anon', {
            name: 'No UID User',
            nationality: 'Egypt',
        });
        assert.equal(res.status, 400);
        assert.ok(res.data.error);
    });

    it('should reject missing name', async () => {
        const res = await request('POST', '/api/auth/register-anon', {
            supabase_uid: 'another-test-uid-1234567890',
        });
        assert.equal(res.status, 400);
        assert.ok(res.data.error);
    });

    it('should reject short supabase_uid', async () => {
        const res = await request('POST', '/api/auth/register-anon', {
            supabase_uid: 'short',
            name: 'Test',
        });
        assert.equal(res.status, 400);
    });
});

describe('Anonymous Auth: POST /api/auth/migrate-identity', () => {
    const legacyId = 'SLM-' + Date.now();
    const newId = 'supabase-new-uid-' + Date.now();

    it('rejects migration without ownership of the source and destination', async () => {
        const body = { old_user_id: legacyId, new_user_id: newId };
        assert.equal((await request('POST', '/api/auth/migrate-identity', body, { Authorization: '' })).status, 401);
        const otherOwner = auth.generateToken({ id: 'different-owner', role: 'user' });
        assert.equal((await request('POST', '/api/auth/migrate-identity', body, { Authorization: `Bearer ${otherOwner}` })).status, 403);
        assert.equal((await request('POST', '/api/auth/migrate-identity', body, sessionHeaders('different-destination'))).status, 401);
    });

    // First register the legacy user
    before(async () => {
        await request('POST', '/api/auth/register-anon', {
            supabase_uid: legacyId,
            name: 'Legacy User',
            nationality: 'Ethiopia',
            preferred_language: 'am',
        });
    });

    it('should migrate a legacy user to a new Supabase UID and match auth.users.id = public.users.id', async () => {
        const res = await request('POST', '/api/auth/migrate-identity', {
            old_user_id: legacyId,
            new_user_id: newId,
        });
        assert.equal(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(res.data)}`);
        assert.ok(res.data.token, 'Should return a new JWT token');
        assert.ok(res.data.migrated, 'Should indicate migration happened');
        assert.equal(res.data.user.id, newId, 'Public user ID must equal the new Auth UUID');
        assert.equal(res.data.user.name, 'Legacy User');
    });

    it('should support /auth/migrate-identity reverse proxy alias', async () => {
        const testOld = 'SLM-alias-' + Date.now();
        const testNew = 'supabase-alias-uid-' + Date.now();
        await request('POST', '/api/auth/register-anon', {
            supabase_uid: testOld,
            name: 'Alias User',
            nationality: 'Sudan',
            preferred_language: 'ar',
        });
        const res = await request('POST', '/auth/migrate-identity', {
            old_user_id: testOld,
            new_user_id: testNew,
        });
        assert.equal(res.status, 200);
        assert.equal(res.data.user.id, testNew);
    });

    it('should reject migration with non-existent old_user_id', async () => {
        const res = await request('POST', '/api/auth/migrate-identity', {
            old_user_id: 'nonexistent-user-id-9999',
            new_user_id: 'some-new-uid-1234567890',
        });
        assert.equal(res.status, 404);
        assert.ok(res.data.error);
    });

    it('should reject migration with same old and new IDs', async () => {
        const res = await request('POST', '/api/auth/migrate-identity', {
            old_user_id: 'same-id-test-1234567890',
            new_user_id: 'same-id-test-1234567890',
        });
        assert.equal(res.status, 400);
    });

    it('should reject migration with missing fields', async () => {
        const res = await request('POST', '/api/auth/migrate-identity', {
            old_user_id: 'only-old-id',
        });
        assert.equal(res.status, 400);
    });
});

describe('Anonymous Auth: GET /api/config/public', () => {
    it('should return Supabase config (possibly null if not configured)', async () => {
        const res = await request('GET', '/api/config/public');
        assert.equal(res.status, 200);
        assert.ok('supabase_url' in res.data, 'Should contain supabase_url key');
        assert.ok('supabase_anon_key' in res.data, 'Should contain supabase_anon_key key');
    });

    it('should NOT expose service role key or secrets', async () => {
        const res = await request('GET', '/api/config/public');
        const keys = Object.keys(res.data);
        for (const key of keys) {
            assert.ok(!key.includes('service_role'), `Should not expose ${key}`);
            assert.ok(!key.includes('secret'), `Should not expose ${key}`);
            assert.ok(!key.includes('password'), `Should not expose ${key}`);
        }
    });
});

describe('Anonymous Auth: Security Checks', () => {
    it('serves a public photo and discussion separately from the community feed', async () => {
        const learner = await request('POST', '/api/auth/register-anon', {
            supabase_uid: 'community-photo-learner', name: 'Guest',
        });
        const headers = { Authorization: `Bearer ${learner.data.token}` };
        const image = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==';
        assert.equal((await request('POST', '/api/community/posts', {
            title: 'Invalid photo', image: Buffer.from('<svg/>').toString('base64'),
        }, headers)).status, 400);
        const created = await request('POST', '/api/community/posts', {
            title: 'A photo for the discussion', image,
        }, headers);
        assert.equal(created.status, 201);
        const { id, image_url: imageUrl } = created.data.post;
        assert.equal(imageUrl, `/api/community/posts/${id}/image`);
        assert.equal(created.data.post.image_jpeg, undefined);
        assert.equal((await sendRequest(server, imageUrl)).status, 200);
        assert.equal(app.locals.db.prepare('SELECT image_jpeg FROM community_posts WHERE id = ?').get(id).image_jpeg, image);
        assert.equal((await request('POST', `/api/community/posts/${id}/reply`, { body: 'Thanks for sharing!' }, headers)).status, 201);
        const feed = await request('GET', '/api/community/posts?view=feed&q=Thanks%20for%20sharing');
        assert.equal(feed.data.posts[0].reply_count, 1);
        assert.equal(feed.data.posts[0].replies, undefined);
        assert.equal(feed.data.posts[0].image_url, imageUrl);
        const thread = await request('GET', `/api/community/posts/${id}`);
        assert.equal(thread.status, 200);
        assert.equal(thread.data.post.replies[0].body, 'Thanks for sharing!');
        assert.equal(thread.data.post.author_id, undefined);
        assert.equal(thread.data.post.image_jpeg, undefined);
        app.locals.db.prepare('UPDATE community_posts SET is_demo_data = 1 WHERE id = ?').run(id);
        assert.equal((await request('GET', `/api/community/posts/${id}`)).status, 404);
        assert.equal((await sendRequest(server, imageUrl)).status, 404);
    });

    it('searches post and reply text by category and accepts an optional review comment', async () => {
        const learner = await request('POST', '/api/auth/register-anon', {
            supabase_uid: 'community-search-learner', name: 'Guest',
        });
        assert.equal(learner.status, 201);
        const headers = { Authorization: `Bearer ${learner.data.token}` };
        const created = await request('POST', '/api/community/posts', {
            title: 'Useful transit question', category: '  Getting   Around ',
        }, headers);
        assert.equal(created.status, 201);
        assert.equal(created.data.post.category, 'Getting Around');
        const reply = await request('POST', `/api/community/posts/${created.data.post.id}/reply`, {
            body: 'Try the blue shuttle',
        }, headers);
        assert.equal(reply.status, 201);
        const feed = await request('GET', '/api/community/posts?category=getting%20around&q=BLUE%20SHUTTLE');
        assert.equal(feed.status, 200);
        assert.deepEqual(feed.data.posts.map(post => post.id), [created.data.post.id]);
        assert.ok(feed.data.categories.includes('Getting Around'));
        assert.equal(feed.data.hasMore, false);
        const review = await request('POST', '/api/community/reviews', { rating: 4 }, headers);
        assert.equal(review.status, 201);
        assert.equal(review.data.review.help_text, '');
    });

    it('keeps profile details and account IDs out of community responses', async () => {
        const uid = 'community-privacy-learner';
        const registration = await request('POST', '/api/auth/register-anon', {
            supabase_uid: uid,
            name: 'Private Profile Name',
            nationality: 'Sudan',
        });
        assert.equal(registration.status, 201);
        const headers = { Authorization: `Bearer ${registration.data.token}` };
        const post = await request('POST', '/api/community/posts', { title: 'Learning question' }, headers);
        assert.equal(post.status, 201);
        const reply = await request('POST', `/api/community/posts/${post.data.post.id}/reply`, { body: 'Learning response' }, headers);
        assert.equal(reply.status, 201);
        const review = await request('POST', '/api/community/reviews', { rating: 5, help_text: 'Helpful lessons' }, headers);
        assert.equal(review.status, 201);

        // Older records also need response filtering.
        app.locals.db.prepare('UPDATE community_posts SET author_name = ?, author_nationality = ? WHERE id = ?')
            .run('Private Profile Name', 'Sudan', post.data.post.id);
        const feed = await request('GET', '/api/community/posts');
        const reviews = await request('GET', '/api/community/reviews');
        assert.equal(feed.status, 200);
        assert.equal(reviews.status, 200);
        for (const entry of [post.data.post, reply.data.reply, review.data.review,
            feed.data.posts[0], feed.data.posts[0].replies[0], reviews.data.reviews[0]]) {
            assert.equal(entry.author_name, 'Anonymous learner');
            assert.equal(entry.author_id, undefined);
            assert.equal(entry.author_nationality, undefined);
        }
    });

    it('keeps demo events out of the listing, detail and registration endpoints', async () => {
        const demo = app.locals.db.prepare('SELECT id FROM events WHERE is_demo_data = 1 LIMIT 1').get();
        assert.ok(demo);
        const registration = await request('POST', '/api/auth/register-anon', {
            supabase_uid: 'event-privacy-learner',
            name: 'Learner',
        });
        assert.equal(registration.status, 201);
        const headers = { Authorization: `Bearer ${registration.data.token}` };
        const events = await request('GET', '/api/events?include_demo=1', null, headers);
        assert.equal(events.status, 200);
        assert.ok(events.data.events.every(event => !event.is_demo_data));
        assert.equal((await request('GET', `/api/events/${demo.id}`)).status, 404);
        assert.equal((await request('POST', `/api/events/${demo.id}/register`, null, headers)).status, 404);
    });

    it('password_hash should not be returned in register-anon response', async () => {
        const res = await request('POST', '/api/auth/register-anon', {
            supabase_uid: 'security-check-uid-' + Date.now(),
            name: 'Security Check',
            nationality: 'Other',
        });
        assert.equal(res.status, 201);
        assert.ok(!res.data.user.password_hash, 'password_hash must not be in response');
    });

    it('authenticated profile should not expose password_hash', async () => {
        // Register first to get a token
        const regRes = await request('POST', '/api/auth/register-anon', {
            supabase_uid: 'profile-security-uid-' + Date.now(),
            name: 'Profile Security',
            nationality: 'Other',
        });
        const token = regRes.data.token;

        const profileRes = await request('GET', '/api/auth/me', null, {
            Authorization: `Bearer ${token}`,
        });
        assert.equal(profileRes.status, 200);
        assert.ok(!profileRes.data.user?.password_hash, 'password_hash must not be in profile response');
    });
});

describe('Anonymous Auth: Multi-Refresh Session Persistence Verification', () => {
    // Simulates the exact browser localStorage and Supabase auth session restoration across 5 page reloads
    class MockBrowserStorage {
        constructor() {
            this.store = new Map();
        }
        getItem(key) { return this.store.get(key) || null; }
        setItem(key, val) { this.store.set(key, String(val)); }
        removeItem(key) { this.store.delete(key); }
        clear() { this.store.clear(); }
    }

    // Mock client simulating Supabase JS v2 with persistent session storage
    class MockSupabaseClient {
        constructor(storage, storageKey) {
            this.storage = storage;
            this.storageKey = storageKey;
            this.createdAccounts = 0;
            this.auth = {
                getSession: async () => {
                    const raw = this.storage.getItem(this.storageKey);
                    if (raw) {
                        const parsed = JSON.parse(raw);
                        return { data: { session: parsed } };
                    }
                    return { data: { session: null } };
                },
                getUser: async () => {
                    const raw = this.storage.getItem(this.storageKey);
                    if (raw) {
                        const parsed = JSON.parse(raw);
                        return { data: { user: parsed.user } };
                    }
                    return { data: { user: null } };
                },
                signInAnonymously: async () => {
                    this.createdAccounts++;
                    const newUid = 'supabase-anon-persisted-' + Math.random().toString(36).substring(2, 12);
                    const session = {
                        access_token: 'mock-access-token-' + newUid,
                        refresh_token: 'mock-refresh-token-' + newUid,
                        user: { id: newUid, is_anonymous: true }
                    };
                    this.storage.setItem(this.storageKey, JSON.stringify(session));
                    return { data: { user: session.user, session } };
                }
            };
        }
    }

    // Logic simulating ensureAuthenticatedUser()
    async function simulateEnsureAuthenticatedUser(storage, sb) {
        const storageKey = 'saleem_supabase_auth_session';
        const { data: sessionData } = await sb.auth.getSession();
        if (sessionData?.session?.user?.id) {
            const uid = sessionData.session.user.id;
            storage.setItem('saleem_supabase_uid', uid);
            return { uid, source: 'supabase' };
        }
        const { data: userData } = await sb.auth.getUser().catch(() => ({ data: {} }));
        if (userData?.user?.id) {
            const uid = userData.user.id;
            storage.setItem('saleem_supabase_uid', uid);
            return { uid, source: 'supabase' };
        }
        const { data, error } = await sb.auth.signInAnonymously();
        if (error) throw error;
        const uid = data.user.id;
        storage.setItem('saleem_supabase_uid', uid);
        return { uid, source: 'supabase' };
    }

    it('should retain exactly the same auth.user.id across initial load and 5 consecutive refreshes', async () => {
        const browserStorage = new MockBrowserStorage();
        const storageKey = 'saleem_supabase_auth_session';

        // Load 0 (Initial signup)
        const sbInstance0 = new MockSupabaseClient(browserStorage, storageKey);
        const initialAuth = await simulateEnsureAuthenticatedUser(browserStorage, sbInstance0);
        const initialUid = initialAuth.uid;
        assert.ok(initialUid, 'Initial load must generate an Auth UUID');
        assert.equal(sbInstance0.createdAccounts, 1, 'Initial load must create exactly 1 anonymous account');

        // Register profile on backend
        const regRes = await request('POST', '/api/auth/register-anon', {
            supabase_uid: initialUid,
            name: 'Persistence User',
            nationality: 'Egypt',
            preferred_language: 'ar',
        });
        assert.equal(regRes.status, 201);
        assert.equal(regRes.data.user.id, initialUid, 'public.users.id must equal initial Auth UID');

        // Refresh 1
        const sbInstance1 = new MockSupabaseClient(browserStorage, storageKey);
        const refresh1 = await simulateEnsureAuthenticatedUser(browserStorage, sbInstance1);
        assert.equal(refresh1.uid, initialUid, 'Refresh 1 must retain initial Auth UID');
        assert.equal(sbInstance1.createdAccounts, 0, 'Refresh 1 must NOT create a new anonymous account');

        // Refresh 2
        const sbInstance2 = new MockSupabaseClient(browserStorage, storageKey);
        const refresh2 = await simulateEnsureAuthenticatedUser(browserStorage, sbInstance2);
        assert.equal(refresh2.uid, initialUid, 'Refresh 2 must retain initial Auth UID');
        assert.equal(sbInstance2.createdAccounts, 0, 'Refresh 2 must NOT create a new anonymous account');

        // Refresh 3
        const sbInstance3 = new MockSupabaseClient(browserStorage, storageKey);
        const refresh3 = await simulateEnsureAuthenticatedUser(browserStorage, sbInstance3);
        assert.equal(refresh3.uid, initialUid, 'Refresh 3 must retain initial Auth UID');
        assert.equal(sbInstance3.createdAccounts, 0, 'Refresh 3 must NOT create a new anonymous account');

        // Refresh 4
        const sbInstance4 = new MockSupabaseClient(browserStorage, storageKey);
        const refresh4 = await simulateEnsureAuthenticatedUser(browserStorage, sbInstance4);
        assert.equal(refresh4.uid, initialUid, 'Refresh 4 must retain initial Auth UID');
        assert.equal(sbInstance4.createdAccounts, 0, 'Refresh 4 must NOT create a new anonymous account');

        // Refresh 5
        const sbInstance5 = new MockSupabaseClient(browserStorage, storageKey);
        const refresh5 = await simulateEnsureAuthenticatedUser(browserStorage, sbInstance5);
        assert.equal(refresh5.uid, initialUid, 'Refresh 5 must retain initial Auth UID');
        assert.equal(sbInstance5.createdAccounts, 0, 'Refresh 5 must NOT create a new anonymous account');

        // Total accounts created across initial load and 5 reloads must remain 1
        assert.equal(initialAuth.uid, refresh1.uid);
        assert.equal(initialAuth.uid, refresh2.uid);
        assert.equal(initialAuth.uid, refresh3.uid);
        assert.equal(initialAuth.uid, refresh4.uid);
        assert.equal(initialAuth.uid, refresh5.uid);
    });

    it('should retain the same Auth UID during migration retry without creating additional anonymous users', async () => {
        const browserStorage = new MockBrowserStorage();
        const storageKey = 'saleem_supabase_auth_session';
        const legacyId = 'SLM-retry-' + Date.now();

        // 1. Setup legacy user on server
        await request('POST', '/api/auth/register-anon', {
            supabase_uid: legacyId,
            name: 'Retry Migration User',
            nationality: 'Somalia',
            preferred_language: 'so',
        });

        // 2. Browser resolves Auth UID
        const sb = new MockSupabaseClient(browserStorage, storageKey);
        const authResult = await simulateEnsureAuthenticatedUser(browserStorage, sb);
        const persistentUid = authResult.uid;

        // 3. First migration attempt succeeds and binds legacy data to persistent Auth UID
        const migRes = await request('POST', '/api/auth/migrate-identity', {
            old_user_id: legacyId,
            new_user_id: persistentUid,
        });
        assert.equal(migRes.status, 200);
        assert.equal(migRes.data.user.id, persistentUid, 'public.users.id must be migrated to Auth UUID');

        // 4. Reload page after migration
        const sbReload = new MockSupabaseClient(browserStorage, storageKey);
        const reloadAuth = await simulateEnsureAuthenticatedUser(browserStorage, sbReload);
        assert.equal(reloadAuth.uid, persistentUid, 'Reloaded Auth UID must be identical');
        assert.equal(sbReload.createdAccounts, 0, 'No extra account created on reload');
    });
});
