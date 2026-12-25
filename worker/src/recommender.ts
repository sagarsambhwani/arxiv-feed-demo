import type {
  ApiPaper,
  InteractionAction,
  InteractionSignal,
  PaperFlashcard,
  PaperRow,
  ScoreBreakdown,
} from './types';

const STOPWORDS = new Set([
  'about', 'above', 'across', 'after', 'again', 'against', 'all', 'also', 'among', 'and',
  'any', 'approach', 'are', 'around', 'base', 'based', 'been', 'before', 'being', 'below',
  'best', 'better', 'between', 'both', 'but', 'can', 'core', 'cost', 'could', 'data',
  'demonstrate', 'different', 'does', 'during', 'each', 'easy', 'efficient', 'either',
  'evaluate', 'even', 'existing', 'experiments', 'fast', 'faster', 'first', 'for',
  'framework', 'free', 'from', 'full', 'further', 'general', 'given', 'hard', 'have',
  'here', 'high', 'higher', 'however', 'important', 'improve', 'improved', 'improves',
  'including', 'into', 'its', 'key', 'large', 'last', 'learning', 'less', 'like', 'long',
  'lower', 'main', 'make', 'makes', 'many', 'may', 'method', 'methods', 'model', 'models',
  'more', 'most', 'much', 'multiple', 'need', 'new', 'next', 'non', 'not', 'novel', 'now',
  'number', 'often', 'one', 'only', 'other', 'our', 'out', 'over', 'paper', 'performance',
  'present', 'previous', 'problem', 'propose', 'proposed', 'provide', 'provides', 'rate',
  'real', 'recent', 'results', 'same', 'scale', 'score', 'scores', 'set', 'sets',
  'several', 'short', 'show', 'shows', 'similar', 'simple', 'single', 'size', 'small',
  'some', 'state', 'step', 'steps', 'study', 'such', 'system', 'systems', 'task', 'tasks',
  'test', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this',
  'those', 'through', 'time', 'times', 'train', 'trained', 'training', 'two', 'under',
  'use', 'used', 'using', 'value', 'values', 'various', 'very', 'via', 'well', 'were',
  'what', 'when', 'where', 'which', 'while', 'with', 'within', 'without', 'work', 'would',
  'zero',
]);

const INTERACTION_WEIGHTS: Record<InteractionAction, number> = {
  more_like_this: 1.2,
  ai_ask: 0.75,
  bibtex_copy: 0.85,
  pdf_open: 0.55,
  html_open: 0.55,
  flashcard_open: 0.3,
  quick_pass: -0.35,
};

const TAU_POS_DAYS = 45;
const TAU_NEG_DAYS = 30;
const MMR_LAMBDA = 0.72;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, ' ')
    .split(' ')
    .map((t) => t.replace(/^-+|-+$/g, ''))
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
}

function buildDocFeatures(title: string, abstract: string): {
  tf: Map<string, number>;
  bigrams: string[];
} {
  const titleTokens = tokenize(title);
  const absTokens = tokenize(abstract);
  const tf = new Map<string, number>();

  for (const t of titleTokens) tf.set(t, (tf.get(t) ?? 0) + 2);
  for (const t of absTokens) tf.set(t, (tf.get(t) ?? 0) + 1);

  const bigrams: string[] = [];
  for (let i = 0; i < titleTokens.length - 1; i++) {
    bigrams.push(`${titleTokens[i]}_${titleTokens[i + 1]}`);
  }
  for (let i = 0; i < Math.min(absTokens.length - 1, 140); i++) {
    bigrams.push(`${absTokens[i]}_${absTokens[i + 1]}`);
  }

  return { tf, bigrams };
}

function splitAbstract(abstract: string): string[] {
  const cleaned = abstract.trim();
  if (!cleaned) return [];
  const paragraphs = cleaned.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (paragraphs.length > 1) return paragraphs;

  const sentences = cleaned.split(/(?<=[.!?])\s+(?=[A-Z])/);
  if (sentences.length <= 4) return [cleaned];

  const mid = Math.ceil(sentences.length / 2);
  return [sentences.slice(0, mid).join(' '), sentences.slice(mid).join(' ')];
}

function formatDisplayDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function parseCategories(json: string, fallback: string): string[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (Array.isArray(parsed)) {
      const clean = parsed.filter((c): c is string => typeof c === 'string' && c.length > 0);
      if (clean.length > 0) return clean;
    }
  } catch {
    // Fallback below
  }
  return [fallback];
}

function parseAuthors(row: PaperRow): string[] {
  if (row.authors_json) {
    try {
      const parsed = JSON.parse(row.authors_json) as unknown;
      if (Array.isArray(parsed)) {
        const clean = parsed
          .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
          .map((a) => a.trim().toLowerCase());
        if (clean.length > 0) return clean;
      }
    } catch {
      // Fallback below
    }
  }
  return row.authors
    .replace(/\s+et al\.?$/i, '')
    .split(',')
    .map((a) => a.trim().toLowerCase())
    .filter((a) => a.length >= 3 && a !== 'unknown authors');
}

function rowToFlashcard(row: PaperRow): PaperFlashcard | null {
  if (!row.fc_tldr || !row.fc_key_finding) return null;
  if (row.fc_version !== null && row.fc_version !== row.version) return null;
  return {
    tldr: row.fc_tldr,
    problem: row.fc_problem || null,
    approach: row.fc_approach || null,
    key_finding: row.fc_key_finding,
    limitations: row.fc_limitations || null,
  };
}

function decayWeight(iso: string | undefined, tauDays: number, nowMs: number): number {
  if (!iso) return 1;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 1;
  const ageDays = Math.max(0, (nowMs - ms) / 86_400_000);
  return Math.exp(-ageDays / tauDays);
}

function deterministicHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function cosineMaps(
  a: Map<string, number>,
  normA: number,
  b: Map<string, number>,
  normB: number,
): number {
  if (normA <= 0 || normB <= 0) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, v] of small.entries()) {
    const bv = big.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  return dot / (normA * normB);
}

function compileKeywordRegex(kw: string): RegExp {
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`);
}

export interface UserSignals {
  starredIds: Set<string>;
  viewedIds: Set<string>;
  skippedIds: Set<string>;
  starredUpdatedAt?: Map<string, string>;
  skippedUpdatedAt?: Map<string, string>;
  interactions?: InteractionSignal[];
  preferredCategories?: Set<string>;
  preferredKeywords?: string[];
  mutedKeywords?: string[];
  clientId?: string | null;
}

interface VecDoc {
  row: PaperRow;
  categories: string[];
  authors: string[];
  vec: Map<string, number>;
  norm: number;
}

interface ScoredCandidate {
  doc: VecDoc;
  rawScore: number;
  score: number;
  reason: string | null;
  matchedCategory: string | null;
  isExplore: boolean;
  breakdown: ScoreBreakdown;
}

function toApiPaper(c: ScoredCandidate, signals: UserSignals): ApiPaper {
  const { row, categories } = c.doc;
  const flashcard = rowToFlashcard(row);
  const firstSentence =
    row.abstract.split(/(?<=[.!?])\s+/)[0]?.slice(0, 260) ?? row.abstract.slice(0, 260);

  return {
    id: row.id,
    arxivId: row.arxiv_id,
    category: row.category,
    categories,
    publishedDate: formatDisplayDate(row.published_at),
    publishedAt: row.published_at,
    title: row.title,
    authors: row.authors,
    abstract: splitAbstract(row.abstract),
    highlights: {
      summary: flashcard?.tldr ?? firstSentence,
      math: 'Ask the Paper Assistant about equations or derivations mentioned in this abstract.',
      limitations:
        flashcard?.limitations ??
        'Check the full paper PDF/HTML for detailed limitations and failure modes.',
    },
    flashcard,
    recommendationScore: c.score,
    recommendationReason: c.reason,
    matchedCategory: c.matchedCategory,
    isExplore: c.isExplore,
    scoreBreakdown: c.breakdown,
    isStarred: signals.starredIds.has(row.id),
    isSkipped: signals.skippedIds.has(row.id),
  };
}

export function rankPapers(
  rows: PaperRow[],
  signals: UserSignals,
  options: { categoryFilter?: string; nowMs?: number; useV2?: boolean } = {},
): ApiPaper[] {
  const nowMs = options.nowMs ?? Date.now();
  const useV2 = options.useV2 !== false;
  const useDiversity = !options.categoryFilter || options.categoryFilter === 'all';
  const N = rows.length;
  if (N === 0) return [];

  const prefCats = signals.preferredCategories ?? new Set<string>();
  const prefKeywords = (signals.preferredKeywords ?? [])
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2)
    .slice(0, 48);
  const mutedKeywords = (signals.mutedKeywords ?? [])
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2)
    .slice(0, 24);
  const prefRegexes = prefKeywords.map((kw) => ({ kw, re: compileKeywordRegex(kw) }));
  const mutedRegexes = mutedKeywords.map((kw) => compileKeywordRegex(kw));
  const hasExplicitPrefs = prefCats.size > 0 || prefKeywords.length > 0;
  const hasStars = signals.starredIds.size > 0;

  // Single-pass feature extraction & corpus DF counting
  const parsedDocs = rows.map((row) => {
    const categories = parseCategories(row.categories_json, row.category);
    const authors = parseAuthors(row);
    const features = buildDocFeatures(row.title, row.abstract);
    return { row, categories, authors, features };
  });

  const df = new Map<string, number>();
  const bigramDf = new Map<string, number>();
  for (const d of parsedDocs) {
    for (const term of d.features.tf.keys()) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
    const seenBg = new Set<string>();
    for (const bg of d.features.bigrams) {
      if (!seenBg.has(bg)) {
        seenBg.add(bg);
        bigramDf.set(bg, (bigramDf.get(bg) ?? 0) + 1);
      }
    }
  }

  // Build sublinear TF-IDF vectors (+ bigrams with df >= 2 when v2 enabled)
  const docs: VecDoc[] = parsedDocs.map(({ row, categories, authors, features }) => {
    const vec = new Map<string, number>();
    let normSq = 0;

    for (const [term, count] of features.tf.entries()) {
      const idf = useV2 ? Math.log((N + 1) / ((df.get(term) ?? 0) + 1)) + 1 : 1;
      const tfw = useV2 ? 1 + Math.log(count) : Math.min(count, 4);
      const w = tfw * idf;
      vec.set(term, w);
      normSq += w * w;
    }

    if (useV2) {
      const bgCounts = new Map<string, number>();
      for (const bg of features.bigrams) {
        if ((bigramDf.get(bg) ?? 0) >= 2) {
          bgCounts.set(bg, (bgCounts.get(bg) ?? 0) + 1);
        }
      }
      for (const [bg, count] of bgCounts.entries()) {
        const idf = Math.log((N + 1) / ((bigramDf.get(bg) ?? 0) + 1)) + 1;
        const w = (1 + Math.log(count)) * idf * 1.15;
        vec.set(bg, w);
        normSq += w * w;
      }
    }

    return { row, categories, authors, vec, norm: Math.sqrt(normSq) };
  });

  // Aggregate per-paper interaction weights
  const interactionWeightByPaper = new Map<string, number>();
  if (useV2 && signals.interactions) {
    for (const sig of signals.interactions) {
      const base = sig.weightHint ?? INTERACTION_WEIGHTS[sig.action] ?? 0;
      if (base === 0) continue;
      const d = decayWeight(sig.updatedAt, base > 0 ? TAU_POS_DAYS : TAU_NEG_DAYS, nowMs);
      interactionWeightByPaper.set(
        sig.paperId,
        (interactionWeightByPaper.get(sig.paperId) ?? 0) + base * d,
      );
    }
  }

  // Build Dual Rocchio centroids + category & author affinity
  const categoryWeights = new Map<string, number>();
  const skippedCategoryCounts = new Map<string, number>();
  const authorWeights = new Map<string, number>();
  const posCentroid = new Map<string, number>();
  const negCentroid = new Map<string, number>();

  for (const doc of docs) {
    const id = doc.row.id;
    const isStarred = signals.starredIds.has(id);
    const isViewed = signals.viewedIds.has(id);
    const isSkipped = signals.skippedIds.has(id);
    const ixW = interactionWeightByPaper.get(id) ?? 0;

    let posW = 0;
    let negW = 0;

    if (isStarred) {
      posW += 1.0 * decayWeight(signals.starredUpdatedAt?.get(id), TAU_POS_DAYS, nowMs);
    } else if (!hasStars && !hasExplicitPrefs && isViewed && !isSkipped) {
      posW += 0.35;
    }

    if (ixW > 0) posW += Math.min(ixW, 1.5);
    if (ixW < 0) negW += Math.min(-ixW, 0.8);

    if (isSkipped && !isStarred) {
      const d = decayWeight(signals.skippedUpdatedAt?.get(id), TAU_NEG_DAYS, nowMs);
      negW += 0.85 * d;
      skippedCategoryCounts.set(doc.row.category, (skippedCategoryCounts.get(doc.row.category) ?? 0) + d);
    }

    if (posW > 0) {
      categoryWeights.set(doc.row.category, (categoryWeights.get(doc.row.category) ?? 0) + posW);
      for (const extra of doc.categories) {
        if (extra !== doc.row.category) {
          categoryWeights.set(extra, (categoryWeights.get(extra) ?? 0) + posW * 0.35);
        }
      }
      if (useV2) {
        for (const a of doc.authors) {
          authorWeights.set(a, (authorWeights.get(a) ?? 0) + posW);
        }
      }
      for (const [term, w] of doc.vec.entries()) {
        posCentroid.set(term, (posCentroid.get(term) ?? 0) + w * posW);
      }
    }

    if (useV2 && negW > 0) {
      for (const [term, w] of doc.vec.entries()) {
        negCentroid.set(term, (negCentroid.get(term) ?? 0) + w * negW);
      }
    }
  }

  let maxCatWeight = 0;
  for (const w of categoryWeights.values()) if (w > maxCatWeight) maxCatWeight = w;

  let posNormSq = 0;
  for (const w of posCentroid.values()) posNormSq += w * w;
  const posNorm = Math.sqrt(posNormSq);

  let negNormSq = 0;
  for (const w of negCentroid.values()) negNormSq += w * w;
  const negNorm = Math.sqrt(negNormSq);

  const hasAnySignal = hasStars || hasExplicitPrefs || posNorm > 0;

  // Score every candidate with transparent breakdown
  const candidates: ScoredCandidate[] = docs.map((doc) => {
    const { row, categories, authors, vec, norm } = doc;
    const isStarred = signals.starredIds.has(row.id);
    const isViewed = signals.viewedIds.has(row.id);
    const isSkipped = signals.skippedIds.has(row.id);

    // 1. Topic / Category affinity (explicit + implicit)
    let topicScore = 0;
    let matchedCategory: string | null = null;
    if (maxCatWeight > 0) {
      const primaryW = categoryWeights.get(row.category) ?? 0;
      const secondaryW = Math.max(0, ...categories.map((c) => (categoryWeights.get(c) ?? 0) * 0.6));
      const rawCat = Math.max(primaryW, secondaryW);
      if (rawCat > 0) {
        topicScore += (rawCat / maxCatWeight) * 28;
        matchedCategory = row.category;
      }
    }

    const prefCatMatched = prefCats.has(row.category) || categories.some((c) => prefCats.has(c));
    if (prefCatMatched) {
      topicScore += 18;
      matchedCategory = matchedCategory ?? row.category;
    }

    const lowerTitle = row.title.toLowerCase();
    const lowerAbstract = row.abstract.toLowerCase();
    const matchedPrefKeywords: string[] = [];
    if (prefRegexes.length > 0) {
      let kwBoost = 0;
      for (const { kw, re } of prefRegexes) {
        if (re.test(lowerTitle)) {
          kwBoost += 15;
          matchedPrefKeywords.push(kw);
        } else if (re.test(lowerAbstract)) {
          kwBoost += 8;
          matchedPrefKeywords.push(kw);
        }
      }
      topicScore += Math.min(kwBoost, 36);
    }

    // 2. Dual Rocchio content similarity (skip self-similarity on starred items)
    let simScore = 0;
    const topMatches: Array<{ term: string; contrib: number }> = [];
    if (posNorm > 0 && !isStarred) {
      const posCos = cosineMaps(vec, norm, posCentroid, posNorm);
      simScore += Math.min(posCos * 65, 34);
      for (const [term, w] of vec.entries()) {
        if (term.includes('_')) continue; // show unigrams in reason badge
        const pw = posCentroid.get(term);
        if (pw) topMatches.push({ term, contrib: w * pw });
      }
      topMatches.sort((a, b) => b.contrib - a.contrib);
    }

    // 3. Author affinity (v2, up to +12)
    let authorScore = 0;
    let matchedAuthor: string | null = null;
    if (useV2 && !isStarred && authorWeights.size > 0) {
      let bestAW = 0;
      for (const a of authors) {
        const aw = authorWeights.get(a) ?? 0;
        if (aw > bestAW) {
          bestAW = aw;
          matchedAuthor = a;
        }
      }
      if (bestAW > 0) authorScore = Math.min(bestAW * 8, 12);
    }

    // 4. Negative signal (skipped centroid + skipped category + muted keywords)
    let negativeScore = 0;
    const catSkipPenalty = Math.min((skippedCategoryCounts.get(row.category) ?? 0) * 4, 12);
    negativeScore -= catSkipPenalty;
    if (useV2 && negNorm > 0 && !isStarred) {
      const negCos = cosineMaps(vec, norm, negCentroid, negNorm);
      negativeScore -= Math.min(negCos * 30, 18);
    }
    if (mutedRegexes.length > 0 && !isStarred) {
      for (const re of mutedRegexes) {
        if (re.test(lowerTitle) || re.test(lowerAbstract)) {
          negativeScore -= 40;
          break;
        }
      }
    }

    // 5. Recency boost (half-life 14 days, up to +20)
    const pubMs = Date.parse(row.published_at);
    const ageDays = Number.isNaN(pubMs) ? 30 : Math.max(0, (nowMs - pubMs) / 86_400_000);
    const recencyScore = 20 * Math.pow(0.5, ageDays / 14);

    // 6. Interaction state adjustment
    let interactionScore = 0;
    if (!isStarred && !isViewed && !isSkipped) interactionScore += 5;
    else if (isViewed && !isStarred) interactionScore -= 3;
    if (isSkipped && !isStarred) interactionScore -= 25;

    const rawScore = topicScore + simScore + authorScore + recencyScore + negativeScore + interactionScore;

    // 7. Transparent reason badge
    let reason: string | null = null;
    const kw = topMatches.slice(0, 2).map((m) => m.term);
    if (isStarred) {
      reason = 'Saved in Favorites';
    } else if (matchedPrefKeywords.length > 0) {
      const pkw = matchedPrefKeywords.slice(0, 2).join(', ');
      reason = prefCatMatched ? `Topic ${row.category} · ${pkw}` : `Topic match · ${pkw}`;
    } else if (matchedAuthor && authorScore >= 6) {
      const last = matchedAuthor.split(' ').pop() ?? matchedAuthor;
      reason = `Author you read · ${last[0]?.toUpperCase() ?? ''}${last.slice(1)}`;
    } else if (kw.length > 0 && matchedCategory) {
      reason = `Matches ${matchedCategory} · ${kw.join(', ')}`;
    } else if (kw.length > 0) {
      reason = `Related terms: ${kw.join(', ')}`;
    } else if (matchedCategory) {
      reason = `Similar to your ${matchedCategory} stars`;
    } else if (prefCatMatched) {
      reason = `Followed topic · ${row.category}`;
    } else if (ageDays <= 3) {
      reason = hasAnySignal ? `Fresh in ${row.category}` : `Best of today · ${row.category}`;
    }

    const breakdown: ScoreBreakdown = {
      topic: Math.round(topicScore * 10) / 10,
      similarity: Math.round(simScore * 10) / 10,
      author: Math.round(authorScore * 10) / 10,
      recency: Math.round(recencyScore * 10) / 10,
      negative: Math.round(negativeScore * 10) / 10,
      interaction: Math.round(interactionScore * 10) / 10,
    };

    return {
      doc,
      rawScore,
      score: Math.round(rawScore * 10) / 10,
      reason,
      matchedCategory,
      isExplore: false,
      breakdown,
    };
  });

  // Normalize score cleanly to [0, 100] when v2 enabled
  if (useV2 && candidates.length > 0) {
    let minRaw = Infinity;
    let maxRaw = -Infinity;
    for (const c of candidates) {
      if (c.rawScore < minRaw) minRaw = c.rawScore;
      if (c.rawScore > maxRaw) maxRaw = c.rawScore;
    }
    const span = maxRaw - minRaw;
    for (const c of candidates) {
      c.score =
        span > 0.001
          ? Math.round(((c.rawScore - minRaw) / span) * 1000) / 10
          : 50;
    }
  }

  candidates.sort(
    (a, b) => b.score - a.score || b.doc.row.published_at.localeCompare(a.doc.row.published_at),
  );

  // MMR Diversity Pass (lambda = 0.72, top 50 when category='all')
  const ordered: ScoredCandidate[] = [];
  if (useDiversity && candidates.length > 3) {
    const pool = [...candidates];
    const mmrLimit = useV2 ? Math.min(pool.length, 50) : pool.length;
    while (ordered.length < mmrLimit && pool.length > 0) {
      const scanCap = Math.min(pool.length, useV2 ? 20 : 10);
      let bestIdx = 0;
      let bestVal = -Infinity;

      for (let i = 0; i < scanCap; i++) {
        const cand = pool[i];
        let val: number;
        if (useV2) {
          let maxSim = 0;
          const recent = ordered.slice(-8);
          for (const chosen of recent) {
            const sim = cosineMaps(cand.doc.vec, cand.doc.norm, chosen.doc.vec, chosen.doc.norm);
            const catBonus = chosen.doc.row.category === cand.doc.row.category ? 0.12 : 0;
            if (sim + catBonus > maxSim) maxSim = sim + catBonus;
          }
          val = MMR_LAMBDA * (cand.score / 100) - (1 - MMR_LAMBDA) * Math.min(1, maxSim);
        } else {
          const recentCats = ordered.slice(-3).map((item) => item.doc.row.category);
          const repeats = recentCats.filter((cat) => cat === cand.doc.row.category).length;
          val = cand.score - repeats * 6;
        }
        if (val > bestVal) {
          bestVal = val;
          bestIdx = i;
        }
      }
      ordered.push(pool.splice(bestIdx, 1)[0]);
    }
    ordered.push(...pool);
  } else {
    ordered.push(...candidates);
  }

  // Deterministic 1-in-5 Explore slot (seeded by clientId + UTC day + slot)
  if (useV2 && useDiversity && hasAnySignal && ordered.length >= 10) {
    const dateUtc = new Date(nowMs).toISOString().slice(0, 10);
    const tailStart = Math.max(8, Math.floor(ordered.length * 0.4));
    const exploreCandidates = ordered
      .slice(tailStart)
      .filter((c) => !signals.skippedIds.has(c.doc.row.id) && !signals.starredIds.has(c.doc.row.id));

    if (exploreCandidates.length > 0) {
      const seed = deterministicHash(`${signals.clientId ?? 'anon'}:${dateUtc}:slot4`);
      const pick = exploreCandidates[seed % exploreCandidates.length];
      const pickIdx = ordered.indexOf(pick);
      if (pickIdx > 4) {
        ordered.splice(pickIdx, 1);
        pick.isExplore = true;
        pick.reason = `Explore · fresh outside your core (${pick.doc.row.category})`;
        ordered.splice(4, 0, pick);
      }
    }
  }

  return ordered.map((c) => toApiPaper(c, signals));
}
