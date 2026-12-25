export interface GroundingReport {
  status: 'verified' | 'caution';
  sentenceCount: number;
  validCitations: number[];
  invalidCitations: number[];
  checkedNumbers: number;
  unverifiedNumbers: string[];
  lexicalOverlap: number;
}

const ABBREV_PROTECT_RE = /\b(et al|e\.g|i\.e|vs|cf|Fig|Figs|Eq|Eqs|Sec|Tab|Ref|Dr|Prof|No|approx|ca)\./gi;
const NUM_TOKEN_RE = /(?<![a-zA-Z0-9_])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?=%|\b|x\b|×)/gi;
const CITATION_RE = /\[S(\d{1,3})\]/gi;

const COMMON_STOP = new Set([
  'about','above','after','again','also','among','been','before','being','between','both','could',
  'does','during','each','from','have','here','into','more','most','only','other','over','paper',
  'same','should','show','shows','some','such','than','that','their','them','then','there','these',
  'they','this','those','through','under','using','very','what','when','where','which','while','with',
  'within','without','would',
]);

export function splitAbstractSentences(raw: string): string[] {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];

  // Temporarily shield common abbreviations and decimal dots so splits stay accurate
  const shielded = cleaned
    .replace(ABBREV_PROTECT_RE, (m) => m.replace(/\./g, '\uE000'))
    .replace(/(\d)\.(\d)/g, '$1\uE000$2');

  const parts = shielded
    .split(/(?<=[.!?])\s+(?=[A-Z0-9($\[])/)
    .map((s) => s.replace(/\uE000/g, '.').trim())
    .filter((s) => s.length >= 4);

  return parts.length > 0 ? parts : [cleaned];
}

export function formatNumberedAbstract(sentences: string[]): string {
  return sentences.map((s, idx) => `[S${idx + 1}] ${s}`).join('\n');
}

function normalizeNumber(raw: string): string {
  const noComma = raw.replace(/,/g, '');
  const n = Number.parseFloat(noComma);
  if (!Number.isFinite(n)) return noComma;
  return String(n);
}

function extractNumbers(text: string): Array<{ raw: string; norm: string }> {
  // Ignore [S#] citation tags and version tags like v1 / arXiv IDs when checking numbers
  const stripped = text
    .replace(/\[S\d{1,3}\]/gi, ' ')
    .replace(/\b\d{4}\.\d{4,5}(?:v\d+)?\b/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ');

  const out: Array<{ raw: string; norm: string }> = [];
  const seen = new Set<string>();
  NUM_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NUM_TOKEN_RE.exec(stripped)) !== null) {
    const raw = m[1];
    const norm = normalizeNumber(raw);
    const val = Number.parseFloat(norm);
    // Skip tiny structural integers like 1, 2, 3 (common in bullets/phrasing: "two datasets", "3 steps")
    if (Number.isInteger(val) && val >= 0 && val <= 5 && !raw.includes('.')) continue;
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push({ raw, norm });
  }
  return out;
}

function extractContentWords(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, ' ')
    .split(' ')
    .filter((w) => w.length >= 4 && !COMMON_STOP.has(w) && !/^\d+$/.test(w));
  return new Set(words);
}

export function buildGroundingReport(generatedText: string, sourceAbstract: string): GroundingReport {
  const sentences = splitAbstractSentences(sourceAbstract);
  const sentenceCount = sentences.length;

  // 1. Validate [S#] citations against real sentence bounds
  const validSet = new Set<number>();
  const invalidSet = new Set<number>();
  CITATION_RE.lastIndex = 0;
  let cm: RegExpExecArray | null;
  while ((cm = CITATION_RE.exec(generatedText)) !== null) {
    const id = Number.parseInt(cm[1], 10);
    if (id >= 1 && id <= sentenceCount) validSet.add(id);
    else invalidSet.add(id);
  }

  // 2. Check numeric grounding against abstract
  const sourceNums = new Set(
    extractNumbers(sourceAbstract).map((item) => item.norm),
  );
  // Also allow raw exact digits (including 0-5 if formatted as decimal or year) from source
  const sourceRawMatches = sourceAbstract.match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? [];
  for (const r of sourceRawMatches) {
    sourceNums.add(normalizeNumber(r));
  }

  const genNums = extractNumbers(generatedText);
  const unverifiedNumbers: string[] = [];
  for (const item of genNums) {
    if (!sourceNums.has(item.norm)) {
      unverifiedNumbers.push(item.raw);
    }
  }

  // 3. Lexical content-word overlap (quick proxy for staying on-abstract)
  const genWords = extractContentWords(generatedText);
  const srcWords = extractContentWords(sourceAbstract);
  let overlapCount = 0;
  for (const w of genWords) {
    if (srcWords.has(w)) overlapCount += 1;
  }
  const lexicalOverlap = genWords.size > 0
    ? Math.round((overlapCount / genWords.size) * 100) / 100
    : 1;

  const hasIssue = unverifiedNumbers.length > 0 || invalidSet.size > 0;
  return {
    status: hasIssue ? 'caution' : 'verified',
    sentenceCount,
    validCitations: Array.from(validSet).sort((a, b) => a - b),
    invalidCitations: Array.from(invalidSet).sort((a, b) => a - b),
    checkedNumbers: genNums.length,
    unverifiedNumbers,
    lexicalOverlap,
  };
}

export function flattenFlashcardText(fc: {
  tldr: string;
  problem?: string | null;
  approach?: string | null;
  key_finding: string;
  limitations?: string | null;
}): string {
  return [fc.tldr, fc.problem, fc.approach, fc.key_finding, fc.limitations]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ');
}
