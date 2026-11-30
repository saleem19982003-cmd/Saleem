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
    for (const url of ['/', '/app', '/app.js', '/data/phrases_45.json', '/assets/saleem-app-first-open.png']) {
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
