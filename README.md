# ArXiv Feed — Public Portfolio Demo

A fast, keyboard-first arXiv paper reader with cached AI flashcards, grounding checks, hybrid ranking metadata, and an abstract-scoped Paper Assistant.

> **Live Demo:** _[Live demo URL will be added after deployment]_
>
> This public repository runs in **safe static demo mode** (`VITE_AI_API_URL` unset) using a frozen snapshot of **47 real arXiv papers** across 11 categories (`cs.AI`, `cs.LG`, `cs.CV`, `cs.CL`, `cs.RO`, `cs.HC`, `cs.CY`, `q-bio.NC`, `q-bio.QM`, `stat.AP`, `math.ST`). Favorites, skips, and feed preferences persist locally in `localStorage` for the single `Reader` profile, with zero external backend calls.

## Problem

Keeping up with daily arXiv submissions across AI, ML, robotics, HCI, neuroscience, and statistics is noisy:

- Reading raw abstracts one tab at a time hides what matters (problem, approach, finding, limitations).
- Uncached LLM summarization burns token quotas and risks hallucinated numbers not present in the abstract.
- Chronological feeds repeat similar papers and lack transparent ranking signals.

ArXiv Feed solves this with deterministic, zero-token ranking and caching first—reserving AI calls only for on-demand abstract-grounded tasks.

## Architecture

The full production codebase is included alongside this static demo (`src/` frontend + `worker/` Cloudflare Worker reference backend).

```mermaid
flowchart LR
  subgraph Client["Frontend (React 19 + Vite + TypeScript)"]
    UI["Paper Reader / Flashcard / Assistant"]
    LS["localStorage (Reader prefs, stars, skips, chats)"]
    SNAP["src/data/demoPapers.json (47 papers)"]
    UI <--> LS
    UI --> SNAP
  end

  subgraph Prod["Optional Production Backend (Reference in worker/)"]
    API["Cloudflare Worker API (CORS, Rate Limit, FinOps)"]
    D1["D1 Database (papers, flashcards, cache, signals)"]
    AI["Workers AI (gemma-4-26b-a4b-it + bge-small-en-v1.5)"]
    CRON["Cron Ingest (0 */6 * * * · polite 3.2s delay)"]
    API <--> D1
    API --> AI
    CRON --> D1
  end

  UI -. "Only when VITE_AI_API_URL is set" .-> API
```

### Static Demo Mode Highlights

- **Zero backend calls:** `VITE_AI_API_URL` is unset, so the app runs completely offline/static.
- **Frozen real snapshot (`src/data/demoPapers.json`):** 47 real arXiv papers with 10 pre-cached flashcards + grounding reports, 11 Hugging Face Daily Papers momentum badges (`▲ N`), `hasHtml` availability (`ar5iv` fallback), `scoreBreakdown` tooltips, and a deterministic `Explore` slot. User-specific state (`isStarred`, `isSkipped`) is stripped.
- **Deterministic Paper Assistant:** Shows a subtle `Demo mode - static snapshot` notice and answers questions deterministically from each paper's flashcard, abstract, and grounding metadata.
- **Local personalization:** Starring (`s`), skipping (`x` + undo toast), searching (`/`), and editing preferred categories/keywords all persist in `localStorage` and locally re-rank the feed.
- **KaTeX math rendering:** Inline and block LaTeX equations in abstracts render lazily via dynamic import (`trust: false`).

## Production Free Tier Metrics

Measured on the live serverless reference architecture running within Cloudflare Free Tier limits:

| Resource | Usage | Free Tier Limit | Utilization |
| --- | --- | --- | --- |
| D1 Storage (`230` papers + `196` `Int8` embeddings) | `780 KB` | `5 GB` | **`0.015%` (<1%)** |
| Embeddings footprint (`bge-small-en-v1.5`, quantized `Int8`) | `384 B / paper` (`75 KB` total) | — | **<1%** |
| Worker Reliability (7-day window) | `0` errors / `385` invocations | `100,000 req/day` | **<1%** |
| Daily AI Guardrails (per-user & shared soft caps) | Flashcard reuse + shared `qa_cache` | `10,000` Neurons/day | Soft-capped at `8,000` est. |

## Grounding Audit

Every cached flashcard is validated against its canonical arXiv abstract using zero-token numeric and lexical checks (`worker/src/grounding.ts`, `scripts/eval-flashcards.mjs`):

- **15 / 15** numeric grounding pass rate on cached flashcards (**21 / 21** numbers verified against source abstracts).
- **79%** average lexical overlap with source abstracts.
- Optional unstated fields are omitted (`null`) instead of guessed.

## Local Development

```bash
npm install
npm run typecheck
npm run build
npm run preview
```

Optional reference backend checks (no Cloudflare account required):

```bash
npm run worker:check
npm run test:worker
```

To run the flashcard grounding audit against your own deployed API instance:

```bash
ARXIV_API_URL=https://your-worker.example node scripts/eval-flashcards.mjs
```

## Keyboard Shortcuts

- `←` / `→` — Previous / next paper
- `s` — Star / unstar paper
- `x` — Skip paper (with Undo toast)
- `t` — Toggle Abstract / Flashcard tab
- `/` — Open search & queue modal
- `a` — Focus Paper Assistant

## License

[MIT](./LICENSE)
