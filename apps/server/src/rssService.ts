import { XMLParser } from 'fast-xml-parser';

export interface DisplayRssItem {
  id: string;
  title: string;
  link: string;
  summary: string;
  published_at: string | null;
}

export interface DisplayRssFeed {
  url: string;
  title: string;
  site_url: string;
  items: DisplayRssItem[];
  fetched_at: string | null;
  error?: string;
}

const FETCH_TIMEOUT_MS = 10_000;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_RSS_ITEMS = 20;
const MIN_REFRESH_MINUTES = 5;
const MAX_REFRESH_MINUTES = 120;
const ERROR_CACHE_MS = 2 * 60_000;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ['item', 'entry', 'link'].includes(name),
});

function toArray(value: any): any[] {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function xmlText(value: any): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(xmlText).filter(Boolean).join(' ');
  if (typeof value === 'object') {
    if (typeof value['#text'] === 'string' || typeof value['#text'] === 'number') return String(value['#text']);
    const parts: string[] = [];
    for (const [key, child] of Object.entries(value)) {
      if (key.startsWith('@_')) continue;
      const text = xmlText(child);
      if (text) parts.push(text);
    }
    return parts.join(' ');
  }
  return '';
}

function decodeEntities(input: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  const codePoint = (n: number) => (Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, num) => codePoint(parseInt(num, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => named[String(name).toLowerCase()] ?? m);
}

function cleanText(value: any, maxLength: number): string {
  let text = xmlText(value);
  if (!text) return '';
  text = text.replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ');
  text = text.replace(/<\s*br\s*\/?>/gi, ' ');
  text = text.replace(/<\/?[a-z][^>]*>/gi, ' ');
  text = decodeEntities(text);
  // Entities can hide markup; strip tags once more after decoding.
  text = text.replace(/<\/?[a-z][^>]*>/gi, ' ');
  text = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > maxLength) text = `${text.slice(0, maxLength - 1).trimEnd()}…`;
  return text;
}

function extractLink(value: any, baseUrl: string): string {
  let fallback = '';
  for (const candidate of toArray(value)) {
    let raw = '';
    if (typeof candidate === 'string') raw = candidate;
    else if (candidate && typeof candidate === 'object') {
      raw = typeof candidate['@_href'] === 'string' ? candidate['@_href'] : xmlText(candidate);
    }
    if (!raw || !raw.trim()) continue;
    let resolved: URL;
    try {
      resolved = new URL(raw.trim(), baseUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
    const link = resolved.toString().slice(0, 500);
    const rel = candidate && typeof candidate === 'object' && typeof candidate['@_rel'] === 'string' ? candidate['@_rel'] : '';
    if (!rel || rel === 'alternate') return link;
    if (!fallback) fallback = link;
  }
  return fallback;
}

function parseDateValue(value: any): string | null {
  const raw = xmlText(value).trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function parseRssFeedXml(xml: string, feedUrl: string): DisplayRssFeed {
  let doc: any;
  try {
    doc = xmlParser.parse(xml);
  } catch {
    throw new Error('Could not read that feed as XML.');
  }
  if (!doc || typeof doc !== 'object') throw new Error('That URL did not return an RSS or Atom feed.');

  let titleRaw: any = '';
  let siteUrl = '';
  let rawItems: any[] = [];
  let atom = false;

  if (doc.rss && doc.rss.channel) {
    const channel = Array.isArray(doc.rss.channel) ? doc.rss.channel[0] : doc.rss.channel;
    titleRaw = channel?.title;
    siteUrl = extractLink(channel?.link, feedUrl);
    rawItems = toArray(channel?.item);
  } else if (doc.RDF) {
    const rdf = doc.RDF;
    const channel = Array.isArray(rdf.channel) ? rdf.channel[0] : rdf.channel;
    titleRaw = channel?.title;
    siteUrl = extractLink(channel?.link, feedUrl);
    rawItems = toArray(rdf.item);
  } else if (doc.feed) {
    atom = true;
    const feed = Array.isArray(doc.feed) ? doc.feed[0] : doc.feed;
    titleRaw = feed?.title;
    siteUrl = extractLink(feed?.link, feedUrl);
    rawItems = toArray(feed?.entry);
  } else {
    throw new Error('That URL did not return an RSS or Atom feed.');
  }

  const items: DisplayRssItem[] = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    let title: string;
    let link: string;
    let summary: string;
    let published: string | null;
    let id: string;
    if (atom) {
      title = cleanText(item.title, 240) || '(untitled)';
      link = extractLink(item.link, feedUrl);
      summary = cleanText(item.summary ?? item.content ?? item.description, 600);
      published = parseDateValue(item.published ?? item.updated ?? item.created);
      id = cleanText(item.id, 300) || link || `${feedUrl}#${items.length + 1}`;
    } else {
      title = cleanText(item.title, 240) || '(untitled)';
      link = extractLink(item.link, feedUrl);
      summary = cleanText(item.description ?? item.encoded ?? item.content ?? item.summary, 600);
      published = parseDateValue(item.pubDate ?? item.date ?? item.published ?? item.updated ?? item.created);
      id = cleanText(item.guid ?? item.id, 300) || link || `${feedUrl}#${items.length + 1}`;
    }
    items.push({ id, title, link, summary, published_at: published });
    if (items.length >= MAX_RSS_ITEMS) break;
  }

  return {
    url: feedUrl,
    title: cleanText(titleRaw, 120),
    site_url: siteUrl,
    items,
    fetched_at: null,
  };
}

async function fetchFeedXml(url: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: {
        Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5',
        'User-Agent': 'Oppidum RSS Widget',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Could not reach that feed.');
  }
  if (!res.ok) throw new Error(`Feed returned HTTP ${res.status}.`);
  const declaredLength = Number(res.headers.get('content-length') || 0);
  if (declaredLength > MAX_FEED_BYTES) throw new Error('That feed is too large.');
  try {
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_FEED_BYTES) {
          await reader.cancel().catch(() => {});
          throw new Error('That feed is too large.');
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
    }
    const data = await res.arrayBuffer();
    if (data.byteLength > MAX_FEED_BYTES) throw new Error('That feed is too large.');
    return Buffer.from(data).toString('utf8');
  } catch (err) {
    if (err instanceof Error && err.message === 'That feed is too large.') throw err;
    throw new Error('Could not read that feed.');
  }
}

interface CacheEntry {
  expiresAt: number;
  value: DisplayRssFeed;
}

const feedCache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<DisplayRssFeed>>();

export function clearRssFeedCache(): void {
  feedCache.clear();
  inflight.clear();
}

async function loadFeed(url: string, refreshMinutes: number): Promise<DisplayRssFeed> {
  const cached = feedCache.get(url);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.value;
  const existing = inflight.get(url);
  if (existing) return existing;
  const request = (async () => {
    try {
      const parsed = parseRssFeedXml(await fetchFeedXml(url), url);
      const ttlMs = Math.max(MIN_REFRESH_MINUTES, Math.min(MAX_REFRESH_MINUTES, refreshMinutes)) * 60_000;
      const value: DisplayRssFeed = { ...parsed, fetched_at: new Date().toISOString() };
      feedCache.set(url, { expiresAt: Date.now() + ttlMs, value });
      return value;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not load that feed.';
      const previous = cached?.value;
      const value: DisplayRssFeed = previous
        ? { ...previous, error: message }
        : { url, title: '', site_url: '', items: [], fetched_at: null, error: message };
      feedCache.set(url, { expiresAt: Date.now() + ERROR_CACHE_MS, value });
      return value;
    }
  })();
  inflight.set(url, request);
  try {
    return await request;
  } finally {
    inflight.delete(url);
  }
}

export async function buildDisplayRssFeeds(
  boards: Array<{ widgets?: Array<{ type?: string; config?: Record<string, any> }> }>,
): Promise<DisplayRssFeed[]> {
  const refs = new Map<string, number>();
  for (const board of boards) {
    for (const widget of board?.widgets || []) {
      if (widget?.type !== 'rss') continue;
      const rawUrl = typeof widget.config?.url === 'string' ? widget.config.url.trim() : '';
      if (!rawUrl) continue;
      let url: string;
      try {
        const parsed = new URL(rawUrl);
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) continue;
        url = parsed.toString();
      } catch {
        continue;
      }
      const n = Number(widget.config?.refreshMinutes);
      const refresh = Number.isFinite(n) ? Math.max(MIN_REFRESH_MINUTES, Math.min(MAX_REFRESH_MINUTES, Math.round(n))) : 15;
      const previous = refs.get(url);
      refs.set(url, previous === undefined ? refresh : Math.min(previous, refresh));
    }
  }
  if (!refs.size) return [];
  return Promise.all([...refs.entries()].map(([url, refreshMinutes]) => loadFeed(url, refreshMinutes)));
}
