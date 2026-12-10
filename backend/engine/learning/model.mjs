// The virality model: a small logistic regression trained from scratch every day
// on our own labelled posts. Plain JavaScript, no dependencies.
//
// Until there is enough history (MIN_SAMPLES / MIN_POSITIVES) the engine uses a
// hand-tuned starting model, so predictions work from day one and get better as
// data comes in.
import { FEATURE_LABELS, FEATURE_NAMES } from './features.mjs';

export const MIN_SAMPLES = 150;
export const MIN_POSITIVES = 15;

const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

/** Hand-tuned starting weights (on raw features, no scaling). */
export function heuristicModel() {
  const w = Object.fromEntries(FEATURE_NAMES.map((n) => [n, 0]));
  Object.assign(w, {
    velocity: 0.9,
    views_velocity: 0.15,
    vs_author: 0.9,
    vs_followers: 0.35,
    acceleration: 0.5,
    conversation: 0.8,
    repost_ratio: 0.6,
    followers: 0.12,
    age: -0.35,
    topic_heat: 0.5,
    news_heat: 0.6,
    author_hit_rate: 2.5,
    starred: 0.3,
  });
  w['hook:Breaking / launch'] = 0.35;
  w['hook:Contrarian'] = 0.2;
  w['hook:Number / stat'] = 0.15;
  w['format:Video/GIF'] = 0.25;
  w['format:Image'] = 0.1;
  return {
    kind: 'heuristic',
    names: FEATURE_NAMES,
    weights: FEATURE_NAMES.map((n) => w[n]),
    bias: -4.2,
    mean: FEATURE_NAMES.map(() => 0),
    std: FEATURE_NAMES.map(() => 1),
  };
}

function standardize(x, model) {
  return x.map((v, i) => (v - model.mean[i]) / (model.std[i] || 1));
}

/** Probability (0..1) that the post goes viral, plus the top reasons. */
export function predict(model, x) {
  // A model trained on an older feature list can still score: map by name.
  const byName = new Map(FEATURE_NAMES.map((n, i) => [n, x[i]]));
  const xs = standardize(
    model.names.map((n) => byName.get(n) ?? 0),
    model
  );
  let z = model.bias;
  const contrib = [];
  for (let i = 0; i < xs.length; i += 1) {
    const c = model.weights[i] * xs[i];
    z += c;
    contrib.push({ name: model.names[i], c });
  }
  const reasons = contrib
    .filter((r) => Math.abs(r.c) > 0.15)
    .sort((a, b) => Math.abs(b.c) - Math.abs(a.c))
    .slice(0, 4)
    .map((r) => ({ label: FEATURE_LABELS[r.name] || r.name, impact: Number(r.c.toFixed(2)) }));
  return { p: sigmoid(z), reasons };
}

/**
 * Train a logistic regression with L2 regularisation.
 * samples: [{ x: number[], y: 0|1, w?: number }]  (w = sample weight, e.g. recency)
 */
export function trainLogistic(samples, { epochs = 400, lr = 0.15, l2 = 0.02 } = {}) {
  const n = samples.length;
  const d = FEATURE_NAMES.length;
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  for (const s of samples) for (let j = 0; j < d; j += 1) mean[j] += s.x[j] / n;
  for (const s of samples) for (let j = 0; j < d; j += 1) std[j] += (s.x[j] - mean[j]) ** 2 / n;
  for (let j = 0; j < d; j += 1) std[j] = Math.sqrt(std[j]) || 1;

  const X = samples.map((s) => s.x.map((v, j) => (v - mean[j]) / std[j]));
  const pos = samples.filter((s) => s.y === 1).length;
  // Balance classes: viral posts are rare, so each one counts more.
  const wPos = pos > 0 ? n / (2 * pos) : 1;
  const wNeg = n - pos > 0 ? n / (2 * (n - pos)) : 1;
  const sw = samples.map((s) => (s.w ?? 1) * (s.y === 1 ? wPos : wNeg));
  const swSum = sw.reduce((a, b) => a + b, 0) || 1;

  const weights = new Array(d).fill(0);
  let bias = Math.log((pos + 1) / (n - pos + 1));
  for (let epoch = 0; epoch < epochs; epoch += 1) {
    const g = new Array(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i += 1) {
      let z = bias;
      for (let j = 0; j < d; j += 1) z += weights[j] * X[i][j];
      const err = (sigmoid(z) - samples[i].y) * sw[i];
      gb += err;
      for (let j = 0; j < d; j += 1) g[j] += err * X[i][j];
    }
    const step = lr / (1 + epoch / 200);
    bias -= (step * gb) / swSum;
    for (let j = 0; j < d; j += 1) weights[j] -= step * (g[j] / swSum + l2 * weights[j]);
  }
  return { kind: 'logistic', names: FEATURE_NAMES, weights, bias, mean, std };
}

// ---------------------------------------------------------------- evaluation

/** Area under the ROC curve: 0.5 = coin flip, 1.0 = perfect ranking. */
export function auc(scored) {
  const pos = scored.filter((s) => s.y === 1).length;
  const neg = scored.length - pos;
  if (pos === 0 || neg === 0) return null;
  const sorted = [...scored].sort((a, b) => a.p - b.p);
  let rankSum = 0;
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].p === sorted[i].p) j += 1;
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) if (sorted[k].y === 1) rankSum += avgRank;
    i = j + 1;
  }
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

/**
 * How useful the scores were:
 *  - auc: how well viral posts were ranked above the rest
 *  - precisionAtThreshold: of the posts we flagged, how many really went viral
 *  - recallAtThreshold: of the viral posts, how many we flagged
 *  - precisionTop10: of the top 10% scores, how many went viral
 *  - brier: average squared error of the probabilities (lower is better)
 */
export function evaluate(scored, threshold = 0.5) {
  if (scored.length === 0) return { n: 0 };
  const flagged = scored.filter((s) => s.p >= threshold);
  const positives = scored.filter((s) => s.y === 1);
  const top = [...scored].sort((a, b) => b.p - a.p).slice(0, Math.max(1, Math.ceil(scored.length * 0.1)));
  const round = (v) => (v === null || v === undefined ? null : Number(v.toFixed(3)));
  return {
    n: scored.length,
    positives: positives.length,
    baseRate: round(positives.length / scored.length),
    auc: round(auc(scored)),
    precisionAtThreshold: flagged.length ? round(flagged.filter((s) => s.y === 1).length / flagged.length) : null,
    recallAtThreshold: positives.length ? round(positives.filter((s) => s.p >= threshold).length / positives.length) : null,
    precisionTop10: round(top.filter((s) => s.y === 1).length / top.length),
    brier: round(scored.reduce((a, s) => a + (s.p - s.y) ** 2, 0) / scored.length),
  };
}
