'use client';

import { Fragment, useMemo, useState } from 'react';
import Prism from 'prismjs';
import 'prismjs/components/prism-markdown';
import styles from './MarkdownCodeEditor.module.css';

const MARKDOWN_GRAMMAR = {
  'tubelock-embed': {
    pattern: /^:::(?:album|image)[ \t]+[\w-]+/m,
    inside: {
      keyword: /^:::(?:album|image)/,
      'attr-value': /[\w-]+$/,
    },
  },
  ...Prism.languages.markdown,
};

function splitPrismTokensToLines(tokens) {
  const lines = [[]];

  function walk(node, classes) {
    if (typeof node === 'string') {
      const parts = node.split('\n');
      for (let index = 0; index < parts.length; index++) {
        if (index > 0) lines.push([]);
        const part = parts[index];
        if (part) {
          lines[lines.length - 1].push(
            classes.length ? { text: part, className: classes.join(' ') } : { text: part },
          );
        }
      }
      return;
    }

    if (Array.isArray(node)) {
      for (const child of node) walk(child, classes);
      return;
    }

    const nextClasses = [...classes, 'token', node.type];
    if (node.type === 'url' && classes.includes('url')) nextClasses.push('url-href');
    if (node.alias) {
      if (Array.isArray(node.alias)) nextClasses.push(...node.alias);
      else nextClasses.push(node.alias);
    }
    walk(node.content, nextClasses);
  }

  walk(tokens, []);
  return lines;
}

function getLineNumberFromOffset(text, offset) {
  if (!text || offset <= 0) return 1;
  let line = 1;
  const limit = Math.min(offset, text.length);
  for (let index = 0; index < limit; index++) {
    if (text.charCodeAt(index) === 10) line += 1;
  }
  return line;
}

export default function MarkdownCodeEditor({
  ref,
  value,
  onChange,
  ariaLabel = 'คำอธิบาย Markdown',
  placeholder = 'พิมพ์ Markdown ที่นี่…',
}) {
  const [activeLine, setActiveLine] = useState(null);

  const lines = useMemo(() => {
    const tokens = Prism.tokenize(value || '', MARKDOWN_GRAMMAR);
    return splitPrismTokensToLines(tokens);
  }, [value]);

  const gutterWidth = `${Math.max(3.25, String(lines.length).length * 0.6 + 1.75)}rem`;

  function syncActiveLine(event) {
    const target = event.currentTarget;
    setActiveLine(getLineNumberFromOffset(target.value, target.selectionStart ?? 0));
  }

  return (
    <div className={styles.scroller} data-rich-markdown="">
      <div className={styles.surface} style={{ '--md-gutter': gutterWidth }}>
        {lines.map((lineTokens, lineIndex) => {
          const lineNumber = lineIndex + 1;
          const isActive = activeLine === lineNumber;
          return (
            <Fragment key={lineNumber}>
              <span className={styles.lineNumber} data-active={isActive || undefined} aria-hidden="true">
                {lineNumber}
              </span>
              <span className={styles.codeLine} data-active={isActive || undefined} aria-hidden="true">
                {lineTokens.length
                  ? lineTokens.map((segment, segmentIndex) => (
                    segment.className
                      ? <span key={segmentIndex} className={segment.className}>{segment.text}</span>
                      : <Fragment key={segmentIndex}>{segment.text}</Fragment>
                  ))
                  : '\u200b'}
              </span>
            </Fragment>
          );
        })}
        <textarea
          ref={ref}
          className={styles.textarea}
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={value}
          onChange={event => {
            onChange(event.target.value);
            syncActiveLine(event);
          }}
          onFocus={syncActiveLine}
          onClick={syncActiveLine}
          onKeyUp={syncActiveLine}
          onSelect={syncActiveLine}
          onBlur={() => setActiveLine(null)}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
        />
      </div>
    </div>
  );
}
