import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oppidum-rss-test-'));
process.env.OPPIDUM_DATA_DIR = dataDir;
process.env.APP_URL = 'https://oppidum.test';

const Fastify = (await import('fastify')).default;
const cookie = (await import('@fastify/cookie')).default;
const { registerRoutes } = await import('./routes.ts');
const { registerSecurityHeaders } = await import('./headers.ts');
const { HttpError } = await import('./errors.ts');
const { normalizeWidgetConfig } = await import('@oppidum/shared');
const { parseRssFeedXml, clearRssFeedCache } = await import('./rssService.ts');

const app = Fastify({ logger: false, trustProxy: '127.0.0.1' });
app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, code: err.code, ...(err.extra || {}) });
  if (err instanceof ZodError) return reply.code(422).send({ error: 'Some fields need attention.', code: 'VALIDATION_FAILED' });
  return reply.code(500).send({ error: 'Something went wrong on the server.', code: 'SERVER_ERROR' });
});
await app.register(cookie);
await registerRoutes(app);
registerSecurityHeaders(app);
await app.ready();

test.after(async () => {
  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let cookies: Record<string, string> = {};
function absorb(res: any) {
  const raw = res.headers['set-cookie'];
  const arr = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const c of arr) {
    const kv = String(c).split(';')[0]!;
    const i = kv.indexOf('=');
    if (i > 0) cookies[kv.slice(0, i)] = kv.slice(i + 1);
  }
}
async function admin(method: string, url: string, payload?: any) {
  const res = await app.inject({
    method: method as any,
    url,
    payload,
    headers: {
      cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '),
      ...(method !== 'GET' ? { 'x-csrf-token': cookies.oppidum_csrf || '' } : {}),
    },
  });
  absorb(res);
  return res;
}
async function displayGet(token: string, url: string) {
  return app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
}

test('rss widget: config normalization, RSS/Atom parsing, caching and display snapshot', async () => {
  assert.deepEqual(normalizeWidgetConfig('rss', {}), {
    url: '',
    title: '',
    maxItems: 8,
    showSummary: true,
    showDate: true,
    refreshMinutes: 15,
  });
  assert.deepEqual(normalizeWidgetConfig('rss', { url: ' https://news.example.test/rss.xml ', title: '  My News  ', maxItems: 99, showSummary: false, refreshMinutes: 1 }), {
    url: 'https://news.example.test/rss.xml',
    title: 'My News',
    maxItems: 20,
    showSummary: false,
    showDate: true,
    refreshMinutes: 5,
  });
  assert.throws(() => normalizeWidgetConfig('rss', { url: 'javascript:alert(1)' }), /http:\/\/ or https:\/\//);
  assert.throws(() => normalizeWidgetConfig('rss', { url: 'not a url' }), /valid http/);
  assert.throws(() => normalizeWidgetConfig('rss', { url: 'https://user:pass@example.test/rss.xml' }), /username or password/);

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Example News</title>
    <link>https://news.example.test/</link>
    <item>
      <title><![CDATA[First &amp; headline]]></title>
      <link>https://news.example.test/first</link>
      <description><![CDATA[<p>Hello <b>world</b> &amp; friends</p><script>alert(1)</script>]]></description>
      <pubDate>Mon, 22 Dec 2026 08:30:00 GMT</pubDate>
      <guid>story-1</guid>
    </item>
    <item>
      <title>Second headline</title>
      <link>/second</link>
      <description>Plain summary</description>
      <dc:date>2026-12-21T18:00:00Z</dc:date>
    </item>
  </channel>
</rss>`;
  const parsedRss = parseRssFeedXml(rssXml, 'https://news.example.test/rss.xml');
  assert.equal(parsedRss.title, 'Example News');
  assert.equal(parsedRss.site_url, 'https://news.example.test/');
  assert.equal(parsedRss.items.length, 2);
  assert.equal(parsedRss.items[0]!.title, 'First & headline');
  assert.equal(parsedRss.items[0]!.summary, 'Hello world & friends');
  assert.equal(parsedRss.items[0]!.link, 'https://news.example.test/first');
  assert.equal(parsedRss.items[0]!.published_at, '2026-12-22T08:30:00.000Z');
  assert.equal(parsedRss.items[1]!.link, 'https://news.example.test/second');
  assert.equal(parsedRss.items[1]!.published_at, '2026-12-21T18:00:00.000Z');

  const atomXml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Example Blog</title>
  <link href="https://blog.example.test/" rel="alternate" />
  <entry>
    <title>Atom post</title>
    <link rel="alternate" href="https://blog.example.test/post-1" />
    <id>tag:blog.example.test,2026:1</id>
    <updated>2026-12-20T12:00:00Z</updated>
    <summary>An Atom summary</summary>
  </entry>
</feed>`;
  const parsedAtom = parseRssFeedXml(atomXml, 'https://blog.example.test/atom.xml');
  assert.equal(parsedAtom.title, 'Example Blog');
  assert.equal(parsedAtom.site_url, 'https://blog.example.test/');
  assert.equal(parsedAtom.items.length, 1);
  assert.equal(parsedAtom.items[0]!.title, 'Atom post');
  assert.equal(parsedAtom.items[0]!.link, 'https://blog.example.test/post-1');
  assert.equal(parsedAtom.items[0]!.summary, 'An Atom summary');
  assert.equal(parsedAtom.items[0]!.published_at, '2026-12-20T12:00:00.000Z');

  const manyItems = Array.from({ length: 25 }, (_, i) => `<item><title>Item ${i + 1}</title><link>https://many.example.test/${i + 1}</link></item>`).join('');
  const parsedMany = parseRssFeedXml(`<rss version="2.0"><channel><title>Many</title>${manyItems}</channel></rss>`, 'https://many.example.test/rss.xml');
  assert.equal(parsedMany.items.length, 20);

  assert.throws(() => parseRssFeedXml('<html><body>Not a feed</body></html>', 'https://news.example.test/'), /did not return an RSS or Atom feed/);

  clearRssFeedCache();
  let rssFetchCount = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === 'string' ? input : String(input.url || input);
    if (url === 'https://news.example.test/rss.xml') {
      rssFetchCount++;
      return new Response(rssXml, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    }
    if (url === 'https://blog.example.test/atom.xml') {
      return new Response(atomXml, { status: 200, headers: { 'content-type': 'application/atom+xml' } });
    }
    if (url === 'https://broken.example.test/feed.xml') {
      return new Response('nope', { status: 503 });
    }
    return new Response('unmocked ' + url, { status: 500 });
  }) as typeof fetch;

  try {
    const setup = await app.inject({
      method: 'POST',
      url: '/api/setup',
      payload: { householdName: 'RSS Test', timezone: 'Europe/London', adminName: 'Admin', adminEmail: 'admin@example.com', password: 'adminpassword123' },
    });
    assert.equal(setup.statusCode, 200, setup.body);
    absorb(setup);

    const start = await app.inject({ method: 'POST', url: '/api/display/pair/start', payload: {} });
    const approve = await admin('POST', `/api/admin/display-pairings/${start.json().pairing_id}/approve`, { name: 'Kitchen TV', view_member_id: null });
    assert.equal(approve.statusCode, 200, approve.body);
    const displayId = approve.json().display.id as string;
    const poll = await app.inject({ method: 'POST', url: '/api/display/pair/poll', payload: { pairing_id: start.json().pairing_id, poll_token: start.json().poll_token } });
    assert.equal(poll.statusCode, 200, poll.body);
    const displayToken = poll.json().token as string;

    const badBoard = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
      board: {
        version: 1,
        theme: { preset: 'sunny' },
        widgets: [{ id: 'rss-main', type: 'rss', x: 0, y: 0, w: 4, h: 4, config: { url: 'ftp://feeds.example.test/rss.xml' } }],
      },
    });
    assert.equal(badBoard.statusCode, 400, badBoard.body);
    assert.equal(badBoard.json().code, 'BOARD_INVALID');

    const saved = await admin('PUT', `/api/admin/displays/${displayId}/board`, {
      board: {
        version: 1,
        name: 'News board',
        theme: { preset: 'sunny' },
        widgets: [
          { id: 'rss-main', type: 'rss', x: 0, y: 0, w: 4, h: 4, config: { url: 'https://news.example.test/rss.xml', title: '', maxItems: 3, showSummary: true, showDate: true, refreshMinutes: 15 } },
          { id: 'rss-atom', type: 'rss', x: 4, y: 0, w: 4, h: 4, config: { url: 'https://blog.example.test/atom.xml', maxItems: 4 } },
          { id: 'rss-broken', type: 'rss', x: 8, y: 0, w: 4, h: 4, config: { url: 'https://broken.example.test/feed.xml' } },
        ],
      },
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().board.widgets[0].config.refreshMinutes, 15);

    const snap1 = await displayGet(displayToken, '/api/display/snapshot');
    assert.equal(snap1.statusCode, 200, snap1.body);
    const feeds = snap1.json().rss_feeds;
    assert.equal(feeds.length, 3);
    const news = feeds.find((f: any) => f.url === 'https://news.example.test/rss.xml');
    assert.equal(news.title, 'Example News');
    assert.equal(news.items.length, 2);
    assert.equal(news.items[0].summary, 'Hello world & friends');
    const atom = feeds.find((f: any) => f.url === 'https://blog.example.test/atom.xml');
    assert.equal(atom.title, 'Example Blog');
    assert.equal(atom.items[0].link, 'https://blog.example.test/post-1');
    const broken = feeds.find((f: any) => f.url === 'https://broken.example.test/feed.xml');
    assert.equal(broken.items.length, 0);
    assert.match(broken.error, /HTTP 503/);

    const snap2 = await displayGet(displayToken, '/api/display/snapshot');
    assert.equal(snap2.statusCode, 200, snap2.body);
    assert.equal(rssFetchCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
    clearRssFeedCache();
  }
});
