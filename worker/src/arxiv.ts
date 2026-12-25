import type { ParsedArxivPaper } from './types';

const ARXIV_QUERY_STREAMS = [
  // Stream 1: Core AI / ML / Robotics / Theory
  'https://export.arxiv.org/api/query?search_query=cat:cs.AI+OR+cat:cs.LG+OR+cat:cs.CL+OR+cat:cs.CV+OR+cat:cs.RO+OR+cat:math.ST&sortBy=submittedDate&sortOrder=descending&max_results=16',
  // Stream 2: Neuroscience, Cognitive Science, HCI, Society & Stats
  'https://export.arxiv.org/api/query?search_query=cat:q-bio.NC+OR+cat:q-bio.QM+OR+cat:cs.HC+OR+cat:cs.CY+OR+cat:stat.AP&sortBy=submittedDate&sortOrder=descending&max_results=16',
  // Stream 3: Neurodiversity & Cognitive Psychology x AI
  'https://export.arxiv.org/api/query?search_query=(all:neurodiversity+OR+all:neurodivergent+OR+all:autism+OR+all:ADHD+OR+all:dyslexia+OR+all:%22cognitive+psychology%22+OR+all:%22cognitive+neuroscience%22+OR+all:%22cognitive+load%22+OR+all:%22theory+of+mind%22+OR+all:%22mental+health%22)&sortBy=submittedDate&sortOrder=descending&max_results=14',
] as const;

const POLITE_DELAY_MS = 3_200;
const MAX_PAPERS_PER_RUN = 46;

const USER_AGENT = 'arxiv-feed-worker/1.0 (https://arxiv-feed-demo.example)';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function collapseWhitespace(raw: string): string {
  return decodeXmlEntities(raw).replace(/\s+/g, ' ').trim();
}

function extractTagText(block: string, tag: string): string | null {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = regex.exec(block);
  return match ? match[1] : null;
}

function parseArxivId(rawUrl: string): { id: string; arxivId: string; version: number } | null {
  const cleaned = rawUrl.trim();
  const absMatch = /arxiv\.org\/abs\/([^?\s#]+)/i.exec(cleaned);
  const fullId = absMatch ? absMatch[1] : cleaned;
  if (!fullId) return null;

  const versionMatch = /^(.*?)v(\d+)$/i.exec(fullId);
  if (versionMatch) {
    return {
      id: versionMatch[1],
      arxivId: `${versionMatch[1]}v${versionMatch[2]}`,
      version: Number.parseInt(versionMatch[2], 10) || 1,
    };
  }

  return {
    id: fullId,
    arxivId: `${fullId}v1`,
    version: 1,
  };
}

function extractCategories(entryXml: string): { primary: string; all: string[] } {
  const primaryMatch = /<arxiv:primary_category[^>]*term="([^"]+)"/i.exec(entryXml);
  const allMatches = Array.from(entryXml.matchAll(/<category[^>]*term="([^"]+)"/gi)).map((m) =>
    decodeXmlEntities(m[1]).trim(),
  );

  const unique = Array.from(new Set(allMatches.filter(Boolean)));
  const primary = primaryMatch ? decodeXmlEntities(primaryMatch[1]).trim() : (unique[0] ?? 'cs.AI');

  if (!unique.includes(primary)) {
    unique.unshift(primary);
  }
  return { primary, all: unique };
}

function extractAuthors(entryXml: string): { display: string; list: string[] } {
  const authorBlocks = Array.from(entryXml.matchAll(/<author>([\s\S]*?)<\/author>/gi));
  const names = authorBlocks
    .map((m) => {
      const nameRaw = extractTagText(m[1], 'name');
      return nameRaw ? collapseWhitespace(nameRaw) : '';
    })
    .filter(Boolean);

  if (names.length === 0) return { display: 'Unknown authors', list: [] };
  if (names.length <= 6) return { display: names.join(', '), list: names };
  return { display: `${names.slice(0, 6).join(', ')} et al.`, list: names.slice(0, 25) };
}

export function parseArxivAtomXml(xml: string): ParsedArxivPaper[] {
  const entries = Array.from(xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi));
  const papers: ParsedArxivPaper[] = [];

  for (const match of entries) {
    const entryXml = match[1];
    const idRaw = extractTagText(entryXml, 'id');
    const titleRaw = extractTagText(entryXml, 'title');
    const summaryRaw = extractTagText(entryXml, 'summary');
    const publishedRaw = extractTagText(entryXml, 'published');
    const updatedRaw = extractTagText(entryXml, 'updated');

    if (!idRaw || !titleRaw || !summaryRaw) continue;
    const parsedId = parseArxivId(idRaw);
    if (!parsedId) continue;

    const title = collapseWhitespace(titleRaw);
    const abstract = collapseWhitespace(summaryRaw);
    if (!title || !abstract) continue;

    const { primary, all } = extractCategories(entryXml);
    const publishedAt = publishedRaw ? publishedRaw.trim() : new Date().toISOString();
    const updatedAt = updatedRaw ? updatedRaw.trim() : publishedAt;

    const authorInfo = extractAuthors(entryXml);
    papers.push({
      id: parsedId.id,
      arxivId: parsedId.arxivId,
      version: parsedId.version,
      category: primary,
      categories: all,
      title,
      authors: authorInfo.display,
      authorsJson: authorInfo.list,
      abstract,
      publishedAt,
      updatedAt,
    });
  }

  return papers;
}

export async function fetchLatestArxivPapers(
  customUrl?: string,
): Promise<ParsedArxivPaper[]> {
  const urls = customUrl ? [customUrl] : ARXIV_QUERY_STREAMS;
  const byId = new Map<string, ParsedArxivPaper>();

  for (let i = 0; i < urls.length; i++) {
    if (i > 0) await sleep(POLITE_DELAY_MS);
    try {
      const response = await fetch(urls[i], {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/atom+xml, application/xml, text/xml',
        },
      });
      if (!response.ok) {
        console.log(
          JSON.stringify({ event: 'arxiv_stream_error', stream: i, status: response.status }),
        );
        continue;
      }
      const xml = await response.text();
      for (const paper of parseArxivAtomXml(xml)) {
        if (!byId.has(paper.id)) {
          byId.set(paper.id, paper);
          if (byId.size >= MAX_PAPERS_PER_RUN) break;
        }
      }
      if (byId.size >= MAX_PAPERS_PER_RUN) break;
    } catch (err) {
      console.log(
        JSON.stringify({
          event: 'arxiv_stream_exception',
          stream: i,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  return Array.from(byId.values());
}
