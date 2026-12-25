import { Fragment } from 'react';
import type { ReactNode } from 'react';
import { MathText } from './MathText';

function renderInline(text: string): ReactNode[] {
  // Tokenize **bold**, *italic*, `code`, safe https:// links, and lazy KaTeX math without unsafe HTML
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\n]+\*|https?:\/\/[^\s)]+)/g;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(<MathText key={key++} text={text.slice(lastIndex, match.index)} />);
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code key={key++} className="md-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('http://') || token.startsWith('https://')) {
      parts.push(
        <a
          key={key++}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className="md-link"
        >
          {token}
        </a>,
      );
    } else {
      parts.push(token);
    }
    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    parts.push(<MathText key={key++} text={text.slice(lastIndex)} />);
  }
  return parts;
}

export function MarkdownText({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];
  let orderedItems: string[] = [];
  let key = 0;

  const flushLists = () => {
    if (listItems.length > 0) {
      blocks.push(
        <ul key={key++} className="md-list">
          {listItems.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      listItems = [];
    }
    if (orderedItems.length > 0) {
      blocks.push(
        <ol key={key++} className="md-list">
          {orderedItems.map((item, i) => (
            <li key={i}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
      orderedItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushLists();
      continue;
    }

    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      if (orderedItems.length > 0) flushLists();
      listItems.push(bulletMatch[1]);
      continue;
    }

    const orderedMatch = /^\d+\.\s+(.+)$/.exec(line);
    if (orderedMatch) {
      if (listItems.length > 0) flushLists();
      orderedItems.push(orderedMatch[1]);
      continue;
    }

    flushLists();
    blocks.push(
      <p key={key++} className="md-paragraph">
        {renderInline(line)}
      </p>,
    );
  }
  flushLists();

  if (blocks.length === 0) return null;
  return (
    <div className="md-content">
      {blocks.map((block, i) => (
        <Fragment key={i}>{block}</Fragment>
      ))}
    </div>
  );
}
