const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const sendRequest = require('./http-request');
const { after, mock, test } = require('node:test');

const dbDirectory = mkdtempSync(path.join(tmpdir(), 'saleem-public-test-'));
process.env.DATABASE_PATH = path.join(dbDirectory, 'test.db');
process.env.VERCEL = '0';
mock.method(require('dotenv'), 'config', () => ({}));
const postgres = require('../server/postgres');
const ready = mock.fn(async () => {});
mock.method(postgres, 'createPostgresStore', () => ({ ready }));
const app = require('../server/index');
const server = createServer(app);

after(() => {
    app.locals.db.close();
    rmSync(dbDirectory, { recursive: true, force: true });
});

const request = (url, options) => sendRequest(server, url, options);

test('serves public app files while keeping internal files private', async () => {
    for (const url of ['/', '/app', '/app.js', '/data/phrases_45.json', '/data/shards/dialect/en/unit-01.json', '/data/shards/culture/en.json', '/assets/saleem-app-first-open.png']) {
        assert.equal((await request(url)).status, 200, url);
    }
    for (const url of ['/data/saleem.db', '/server/index.js', '/package.json', '/.env']) {
        assert.equal((await request(url)).status, 404, url);
    }
});

test('public health returns only a status, even when diagnostics are requested', async () => {
    assert.deepEqual(await request('/api/health?diagnostics=postgres'), {
        status: 200,
        body: '{"status":"ok"}',
    });
    ready.mock.mockImplementationOnce(async () => { throw new Error('test readiness failure'); });
    assert.deepEqual(await request('/api/health'), {
        status: 503,
        body: '{"status":"unavailable"}',
    });
});

test('dialect units return bounded lesson data with the original IDs', async () => {
    for (const [unit, firstId, lastId] of [[1, 1, 15], [2, 16, 30], [40, 586, 600]]) {
        const response = await request(`/api/lessons/dialect-unit/${unit}`);
        assert.equal(response.status, 200);
        const data = JSON.parse(response.body);
        assert.equal(data.total, 600);
        assert.deepEqual(data.lessons.map(lesson => lesson.id),
            Array.from({ length: 15 }, (_, index) => firstId + index));
        assert.equal(data.lessons.at(-1).id, lastId);
        assert.ok(data.lessons.every(lesson => lesson.words.length === 10 && lesson.questions.length === 20));
    }
    assert.equal((await request('/api/lessons/dialect-unit/0')).status, 400);
    assert.equal((await request('/api/lessons/dialect-unit/41')).status, 404);

    const t0 = performance.now();
    const projectedRes = await request('/api/lessons/dialect-unit/1?lang=fr');
    const elapsedMs = performance.now() - t0;
    assert.equal(projectedRes.status, 200);
    const projected = JSON.parse(projectedRes.body);
    assert.equal(projected.total, 600);
    assert.equal(projected.lang, 'fr');
    assert.equal(projected.lessons.length, 15);
    assert.ok(projected.lessons[0].words[0].meaning_fr);
    assert.equal(projected.lessons[0].words[0].meaning_so, undefined);
    assert.ok(elapsedMs < 250, `Expected projected shard response <250ms, took ${elapsedMs.toFixed(1)}ms`);
});
