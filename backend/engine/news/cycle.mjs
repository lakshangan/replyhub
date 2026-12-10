// One news pass: read due sources, group new items into stories, update heat.
// If a story became hot, re-score recent X posts so ones about it move up.
import { getDb, parseJson } from '../db.mjs';
import { rescoreRecent } from '../learning/scoring.mjs';
import { pollDueSources } from './sources.mjs';
import { clusterNewItems, HOT_HEAT, refreshStoryHeat } from './stories.mjs';

export async function runNewsCycle(rootDir = process.cwd()) {
  const db = getDb(rootDir);
  const hotBefore = new Set(db.prepare('SELECT id FROM news_stories WHERE heat >= ?').all(HOT_HEAT).map((r) => r.id));
  const results = await pollDueSources(rootDir);
  const clustered = clusterNewItems(rootDir);
  refreshStoryHeat(rootDir);
  const hotNow = db.prepare('SELECT id, title, official, keywords FROM news_stories WHERE heat >= ? AND dismissed = 0').all(HOT_HEAT);
  const newlyHot = hotNow.filter((s) => !hotBefore.has(s.id));
  if (newlyHot.length) rescoreRecent(3, rootDir);
  const added = results.reduce((a, r) => a + (r.added || 0), 0);
  const errors = results.filter((r) => r.error);
  return {
    sourcesRead: results.length,
    newItems: added,
    clustered,
    errors: errors.map((e) => `${e.name}: ${e.error}`),
    newlyHot: newlyHot.map((s) => ({ id: s.id, title: s.title, official: Boolean(s.official), keywords: parseJson(s.keywords, []).slice(0, 5) })),
  };
}
