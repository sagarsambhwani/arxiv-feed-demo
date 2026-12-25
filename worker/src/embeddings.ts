import type { Env } from './types';

export const DEFAULT_EMBED_MODEL = '@cf/baai/bge-small-en-v1.5';
export const DEFAULT_EMBED_BATCH_LIMIT = 15;
export const EMBED_NEURONS_HEADROOM_GATE = 6_000;

export function quantizeToInt8(vec: number[]): Int8Array {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq) || 1;
  const out = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    const scaled = Math.round((vec[i] / norm) * 127);
    out[i] = Math.max(-127, Math.min(127, scaled));
  }
  return out;
}

export function int8Cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

export function normalizeBlobToInt8(raw: unknown): Int8Array | null {
  if (!raw) return null;
  if (raw instanceof Int8Array) return raw;
  if (raw instanceof Uint8Array) return new Int8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw instanceof ArrayBuffer) return new Int8Array(raw);
  if (Array.isArray(raw)) return Int8Array.from(raw);
  return null;
}

export async function embedPendingPapers(
  env: Env,
  options?: { limit?: number },
): Promise<{ embedded: number; skippedReason?: string }> {
  if (env.ENABLE_EMBEDDINGS === 'false') {
    return { embedded: 0, skippedReason: 'disabled' };
  }

  const dateUtc = new Date().toISOString().slice(0, 10);
  const usageRow = await env.DB.prepare(
    `SELECT COALESCE(SUM(est_neurons), 0) AS n FROM ai_usage_daily WHERE date_utc = ? AND source = 'live'`,
  )
    .bind(dateUtc)
    .first<{ n: number | null }>()
    .catch(() => null);
  if (Number(usageRow?.n ?? 0) >= EMBED_NEURONS_HEADROOM_GATE) {
    return { embedded: 0, skippedReason: 'headroom_gate' };
  }

  const rawLimit = Number.parseInt(env.EMBED_BATCH_LIMIT ?? '', 10);
  const batchLimit = options?.limit ?? (Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 20) : DEFAULT_EMBED_BATCH_LIMIT);
  const model = env.EMBED_MODEL || DEFAULT_EMBED_MODEL;

  const missing = await env.DB.prepare(`
    SELECT p.id, p.version, p.title, p.abstract
    FROM papers p
    LEFT JOIN paper_embeddings e ON e.paper_id = p.id AND e.version = p.version
    WHERE e.paper_id IS NULL
    ORDER BY p.published_at DESC
    LIMIT ?
  `)
    .bind(batchLimit)
    .all<{ id: string; version: number; title: string; abstract: string }>();

  const rows = missing.results ?? [];
  if (rows.length === 0) return { embedded: 0 };

  const texts = rows.map((r) => `${r.title}\n\n${r.abstract.slice(0, 1_500)}`);
  const aiRes = (await env.AI.run(model, { text: texts })) as { data?: number[][] };
  const vectors = aiRes?.data;
  if (!Array.isArray(vectors) || vectors.length !== rows.length) {
    throw new Error(`Unexpected embeddings response shape (expected ${rows.length} vectors)`);
  }

  const nowIso = new Date().toISOString();
  const stmt = env.DB.prepare(`
    INSERT INTO paper_embeddings (paper_id, version, model, vec_int8, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(paper_id, version) DO UPDATE SET
      model = excluded.model,
      vec_int8 = excluded.vec_int8,
      created_at = excluded.created_at
  `);

  const batch = rows.map((r, i) => {
    const q = quantizeToInt8(vectors[i]);
    return stmt.bind(r.id, r.version, model, new Uint8Array(q.buffer), nowIso);
  });

  await env.DB.batch(batch);
  console.log(JSON.stringify({ event: 'embeddings_batch', model, count: rows.length }));
  return { embedded: rows.length };
}
