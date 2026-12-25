import { Fragment, useEffect, useState } from 'react';
import type { ReactNode } from 'react';

type KatexApi = {
  renderToString: (tex: string, options: { displayMode: boolean; throwOnError: boolean; trust: boolean }) => string;
};

let katexPromise: Promise<KatexApi> | null = null;
let loadedKatex: KatexApi | null = null;

function loadKatex(): Promise<KatexApi> {
  if (loadedKatex) return Promise.resolve(loadedKatex);
  if (!katexPromise) {
    katexPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ]).then(([mod]) => {
      const api = (mod.default ?? mod) as KatexApi;
      loadedKatex = api;
      return api;
    });
  }
  return katexPromise;
}

const MATH_TOKEN_RE = /(\$\$[\s\S]+?\$\$|\$(?!\s)([^$\n]+?)(?<!\s)\$)/g;

export function hasLatexMath(text: string): boolean {
  MATH_TOKEN_RE.lastIndex = 0;
  return MATH_TOKEN_RE.test(text);
}

export function MathText({ text }: { text: string }) {
  const needsKatex = hasLatexMath(text);
  const [katex, setKatex] = useState<KatexApi | null>(() => (needsKatex ? loadedKatex : null));

  useEffect(() => {
    if (!needsKatex || katex) return;
    let active = true;
    void loadKatex()
      .then((api) => {
        if (active) setKatex(api);
      })
      .catch(() => {
        // Keep plain text fallback if chunk fails to load
      });
    return () => {
      active = false;
    };
  }, [needsKatex, katex]);

  if (!needsKatex || !katex) return <>{text}</>;

  MATH_TOKEN_RE.lastIndex = 0;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = MATH_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<Fragment key={key++}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    const isDisplay = token.startsWith('$$') && token.endsWith('$$');
    const expr = isDisplay ? token.slice(2, -2).trim() : token.slice(1, -1).trim();
    try {
      const html = katex.renderToString(expr, {
        displayMode: isDisplay,
        throwOnError: false,
        trust: false,
      });
      parts.push(
        isDisplay ? (
          <span
            key={key++}
            className="katex-block"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <span key={key++} dangerouslySetInnerHTML={{ __html: html }} />
        ),
      );
    } catch {
      parts.push(<Fragment key={key++}>{token}</Fragment>);
    }
    lastIndex = MATH_TOKEN_RE.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(<Fragment key={key++}>{text.slice(lastIndex)}</Fragment>);
  }

  return <>{parts}</>;
}
