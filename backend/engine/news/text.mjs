// Tiny text tools for matching news with posts: tokens, stop words, matching.

const STOP = new Set(
  `a about above after again against all also am an and any are as at be because been before being below between both
  but by can could did do does doing down during each few for from further had has have having he her here hers him his
  how i if in into is it its itself just let me more most my no nor not now of off on once only or other our ours out over
  own same she should so some such than that the their them then there these they this those through to too under until
  up very was we were what when where which while who whom why will with would you your yours new says said say report
  reports news update updates today latest via amid after over just first big how why what week year years day days
  could may might one two three get gets got make makes made back still more most much many like use uses used using
  launch launches launched announces announced announce introduces introducing release releases released`
    .split(/\s+/)
    .filter(Boolean)
);

/** Lowercase content words (3+ chars), lightly normalised, de-duplicated. */
export function tokenize(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[’']s\b/g, '')
    .split(/[^a-z0-9$#.+-]+/)
    .map((w) => w.replace(/^[.+-]+|[.+-]+$/g, ''))
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
  const out = [];
  const seen = new Set();
  for (let w of words) {
    if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    if (!seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out.slice(0, 40);
}

/** How many of `keywords` appear in `text` (as whole words). */
export function keywordHits(text, keywords) {
  const words = new Set(tokenize(text));
  let n = 0;
  for (const k of keywords) if (words.has(k)) n += 1;
  return n;
}

const TOPIC_RULES = [
  ['Macro & policy', /\b(fed|fomc|federal reserve|powell|interest rates?|rate (cut|hike)s?|inflation|cpi|jobs report|treasury|tariffs?|sec|white house|executive order|regulation|congress)\b/i],
  ['Vibe coding', /\b(vibe coding|cursor|claude code|copilot|coding agents?|windsurf|codex)\b/i],
  ['Multimodal AI', /\b(video generation|image generation|voice ai|multimodal|sora|veo|text-to-video)\b/i],
  ['Web3', /\b(crypto|bitcoin|btc|ethereum|eth|solana|stablecoins?|defi|blockchain|crypto etf|binance|coinbase)\b/i],
  ['AI & data', /\b(ai|llms?|gpt[-\w]*|openai|anthropic|claude|gemini|deepseek|qwen|llama|nvidia|ai models?|agents?|machine learning)\b/i],
];

/** Google News titles end with " - Publisher"; split it off. */
export function splitPublisher(title) {
  const m = String(title || '').match(/^(.*\S)\s+[-–]\s+([^-–]{2,60})$/);
  return m ? { title: m[1], publisher: m[2].trim() } : { title: String(title || ''), publisher: null };
}

/** Topic tags for a story (free text, not limited to the post categories). */
export function storyTopics(text, hint) {
  const topics = new Set();
  if (hint) topics.add(hint);
  for (const [name, re] of TOPIC_RULES) if (re.test(text)) topics.add(name);
  return [...topics].slice(0, 3);
}
