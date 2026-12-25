// Zero-token live audit of cached flashcards against their canonical D1 abstracts.
// Usage: node scripts/eval-flashcards.mjs

const BASE = process.env.ARXIV_API_URL?.replace(/\/+$/, '');
if (!BASE) {
  console.error('Set ARXIV_API_URL to your deployed API base URL (e.g. ARXIV_API_URL=https://api.example.com node scripts/eval-flashcards.mjs).');
  process.exit(1);
}

const NUM_RE = /(?<![a-zA-Z0-9_])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?=%|\b|x\b|×)/gi;
const STOP = new Set([
  'about','above','after','again','also','among','been','before','being','between','both','could',
  'does','during','each','from','have','here','into','more','most','only','other','over','paper',
  'same','should','show','shows','some','such','than','that','their','them','then','there','these',
  'they','this','those','through','under','using','very','what','when','where','which','while','with',
  'within','without','would',
]);

const normNum = (s) => {
  const n = Number.parseFloat(s.replace(/,/g, ''));
  return Number.isFinite(n) ? String(n) : s;
};

function checkNumbers(fcText, absText) {
  const srcSet = new Set((absText.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) || []).map(normNum));
  const seen = new Set();
  const missing = [];
  let checked = 0;
  NUM_RE.lastIndex = 0;
  let m;
  while ((m = NUM_RE.exec(fcText)) !== null) {
    const norm = normNum(m[1]);
    const val = Number.parseFloat(norm);
    if (Number.isInteger(val) && val >= 0 && val <= 5 && !m[1].includes('.')) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    checked += 1;
    if (!srcSet.has(norm)) missing.push(m[1]);
  }
  return { checked, missing };
}

function overlapRatio(fcText, absText) {
  const tok = (t) => new Set(t.toLowerCase().replace(/[^a-z0-9-]+/g, ' ').split(' ').filter((w) => w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)));
  const a = tok(fcText);
  const b = tok(absText);
  if (a.size === 0) return 1;
  let hits = 0;
  for (const w of a) if (b.has(w)) hits += 1;
  return hits / a.size;
}

const res = await fetch(`${BASE}/api/papers?limit=100`);
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const data = await res.json();
const withFc = (data.papers || []).filter((p) => p.flashcard);

console.log(`Cached flashcards found: ${withFc.length} / ${(data.papers || []).length} loaded papers`);
let flagged = 0;
let sumOverlap = 0;
let totalNums = 0;
let totalMissing = 0;

for (const p of withFc) {
  const fc = p.flashcard;
  const fcText = [fc.tldr, fc.problem, fc.approach, fc.key_finding, fc.limitations].filter(Boolean).join(' ');
  const absText = (p.abstract || []).join(' ');
  const { checked, missing } = checkNumbers(fcText, absText);
  const ov = overlapRatio(fcText, absText);
  sumOverlap += ov;
  totalNums += checked;
  totalMissing += missing.length;
  if (missing.length > 0) flagged += 1;
  const tag = missing.length > 0 ? `CAUTION (missing: ${missing.join(', ')})` : 'OK';
  console.log(`- ${p.id} [${p.category}] overlap=${Math.round(ov * 100)}% nums=${checked - missing.length}/${checked} | ${tag} | "${p.title.slice(0, 48)}"`);
}

if (withFc.length > 0) {
  console.log('\n=== SUMMARY ===');
  console.log(`Numeric pass rate: ${withFc.length - flagged}/${withFc.length} flashcards (${totalNums - totalMissing}/${totalNums} numbers grounded)`);
  console.log(`Avg lexical overlap with abstract: ${Math.round((sumOverlap / withFc.length) * 100)}%`);
}
