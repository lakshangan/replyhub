// Reading outside sources: RSS/Atom feeds, Hacker News, Google News searches,
// and plain web pages (watched for new links). No dependencies, no X reads.
//
// Politeness: a clear User-Agent, conditional requests (ETag / Last-Modified),
// a timeout, and each source is read at most every few minutes.

const USER_AGENT = 'ReplyHubEngine/1.0 (news monitor)';
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 3 * 1024 * 1024;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

export function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

export function stripTags(s) {
  return decodeEntities(
    String(s || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim() : '';
}

function attr(block, name, attrName) {
  const m = block.match(new RegExp(`<${name}\\b[^>]*\\b${attrName}=["']([^"']+)["'][^>]*>`, 'i'));
  return m ? m[1] : '';
}

function toIso(s) {
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** RSS 2.0 and Atom. */
export function parseFeed(xml) {
  const items = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks.slice(0, 100)) {
    const title = stripTags(tag(b, 'title'));
    let link = decodeEntities(tag(b, 'link'));
    if (!link || link.startsWith('<')) link = attr(b, 'link', 'href');
    const guid = stripTags(tag(b, 'guid')) || stripTags(tag(b, 'id')) || link || title;
    const published = toIso(tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date'));
    const summary = stripTags(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content')).slice(0, 600);
    if (title) items.push({ guid, title, url: link || null, published, summary });
  }
  return items;
}

/** Fetch with conditional headers. Returns { status, text, etag, lastModified } (text null on 304). */
export async function politeFetch(url, { etag, lastModified, accept } = {}) {
  const headers = { 'User-Agent': USER_AGENT, Accept: accept || '*/*' };
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;
  const res = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 304) return { status: 304, text: null, etag, lastModified };
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) throw new Error(`Response too large (${Math.round(buf.byteLength / 1024)} KB)`);
  return {
    status: res.status,
    text: new TextDecoder('utf-8').decode(buf),
    etag: res.headers.get('etag') || null,
    lastModified: res.headers.get('last-modified') || null,
  };
}

export function googleNewsUrl(query) {
  const q = encodeURIComponent(String(query || '').trim());
  return `https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`;
}

/** Hacker News front page via the public Algolia API (points = how hot it is). */
async function fetchHn(source) {
  const url = source.url || 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=40';
  const r = await politeFetch(url, { accept: 'application/json' });
  const data = JSON.parse(r.text || '{}');
  return {
    items: (data.hits || []).map((h) => ({
      guid: `hn-${h.objectID}`,
      title: h.title || h.story_title || '',
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      published: toIso(h.created_at),
      summary: `${h.points ?? 0} points · ${h.num_comments ?? 0} comments on Hacker News`,
      nativeScore: h.points ?? 0,
    })),
    etag: null,
    lastModified: null,
    notModified: false,
  };
}

/**
 * Plain web page: every new link under `link_prefix` is a new item.
 * The first look only records what is already there (so we do not flood).
 */
function extractLinks(html, pageUrl, prefix) {
  const out = new Map();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let abs;
    try {
      abs = new URL(decodeEntities(m[1]), pageUrl);
    } catch {
      continue;
    }
    const base = new URL(pageUrl);
    if (abs.host !== base.host) continue;
    const p = abs.pathname.replace(/\/$/, '');
    const pre = (prefix || base.pathname).replace(/\/$/, '');
    if (!p.startsWith(`${pre}/`) || p.length < pre.length + 4) continue;
    const text = stripTags(m[2]);
    if (text.length < 12) continue; // menu links, "Read more"
    const key = `${abs.origin}${p}`;
    if (!out.has(key) || text.length > out.get(key).title.length) {
      out.set(key, { guid: key, title: text.slice(0, 220), url: key, published: null, summary: '' });
    }
  }
  return [...out.values()];
}

async function fetchPage(source) {
  const r = await politeFetch(source.url, { etag: source.etag, lastModified: source.last_modified, accept: 'text/html' });
  if (r.status === 304) return { items: [], etag: r.etag, lastModified: r.lastModified, notModified: true };
  return { items: extractLinks(r.text, source.url, source.link_prefix), etag: r.etag, lastModified: r.lastModified, notModified: false };
}

async function fetchRss(url, source) {
  const r = await politeFetch(url, {
    etag: source.etag,
    lastModified: source.last_modified,
    accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml',
  });
  if (r.status === 304) return { items: [], etag: r.etag, lastModified: r.lastModified, notModified: true };
  return { items: parseFeed(r.text), etag: r.etag, lastModified: r.lastModified, notModified: false };
}

/** Read one source. */
export async function fetchSource(source) {
  switch (source.kind) {
    case 'rss':
      return fetchRss(source.url, source);
    case 'gnews':
      return fetchRss(googleNewsUrl(source.url), source);
    case 'hn':
      return fetchHn(source);
    case 'page':
      return fetchPage(source);
    default:
      throw new Error(`Unknown source kind: ${source.kind}`);
  }
}
