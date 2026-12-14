function isEmptyParagraph(node) {
  if (!node || node.type !== 'paragraph') return false;
  if (!Array.isArray(node.content) || node.content.length === 0) return true;
  return node.content.every(
    (child) => child.type === 'text' && !child.text && (!child.marks || child.marks.length === 0),
  );
}

/**
 * Splits a Markdown string into content chunks and counts of extra blank lines
 * between them, without touching blank lines inside fenced code blocks.
 *
 * Mapping:
 * - 1 blank line (\n\n)     -> standard Markdown block separator (0 empty paragraphs)
 * - 2 blank lines (\n\n\n)  -> 1 empty paragraph
 * - k blank lines (k >= 2)  -> k - 1 empty paragraphs
 */
export function splitMarkdownBlankRuns(markdown) {
  const normalized = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const parts = [];
  let buffer = [];
  let blankCount = 0;
  let fenceChar = '';
  let fenceLen = 0;

  const flushBuffer = () => {
    if (!buffer.length) return;
    parts.push({ type: 'chunk', text: buffer.join('\n') });
    buffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!fenceChar) {
      const openMatch = /^(`{3,}|~{3,})/.exec(trimmed);
      if (openMatch) {
        if (blankCount >= 2) {
          flushBuffer();
          parts.push({ type: 'blanks', count: blankCount - 1 });
        } else if (blankCount === 1 && buffer.length) {
          buffer.push('');
        }
        blankCount = 0;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        buffer.push(line);
        continue;
      }

      if (line.trim() === '') {
        blankCount += 1;
        continue;
      }

      if (blankCount >= 2) {
        flushBuffer();
        parts.push({ type: 'blanks', count: blankCount - 1 });
      } else if (blankCount === 1 && buffer.length) {
        buffer.push('');
      }
      blankCount = 0;
      buffer.push(line);
    } else {
      buffer.push(line);
      const closeMatch = new RegExp(`^${fenceChar}{${fenceLen},}[ \\t]*$`).exec(trimmed);
      if (closeMatch) {
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }

  flushBuffer();
  if (blankCount >= 2) {
    parts.push({ type: 'blanks', count: blankCount - 1 });
  }

  return parts;
}

/**
 * Parses Markdown into a Tiptap JSON document while preserving intentional
 * multi-blank-line spacing as empty paragraph nodes.
 */
export function parseDescriptionMarkdown(markdown, parseChunk) {
  const parts = splitMarkdownBlankRuns(markdown);
  const content = [];

  for (const part of parts) {
    if (part.type === 'blanks') {
      for (let i = 0; i < part.count; i++) {
        content.push({ type: 'paragraph' });
      }
      continue;
    }
    const parsed = parseChunk(part.text);
    if (parsed?.type === 'doc' && Array.isArray(parsed.content)) {
      content.push(...parsed.content);
    }
  }

  if (!content.length) {
    content.push({ type: 'paragraph' });
  }

  return { type: 'doc', content };
}

/**
 * Serializes a Tiptap JSON document to Markdown such that each empty paragraph
 * between blocks maps cleanly to 1 extra blank line (2 blank lines total = \n\n\n),
 * matching `parseDescriptionMarkdown` losslessly.
 */
export function serializeDescriptionMarkdown(doc, serializeNodeDoc) {
  const nodes = Array.isArray(doc?.content) ? doc.content : [];
  if (!nodes.length) return '';
  if (nodes.length === 1 && isEmptyParagraph(nodes[0])) return '';

  let output = '';
  let pendingEmpty = 0;
  let hasContent = false;

  for (const node of nodes) {
    if (isEmptyParagraph(node)) {
      pendingEmpty += 1;
      continue;
    }
    const serialized = String(serializeNodeDoc({ type: 'doc', content: [node] }) || '').replace(/\r\n?/g, '\n');
    if (!hasContent) {
      if (pendingEmpty > 0) {
        output += '\n'.repeat(pendingEmpty + 1);
      }
      output += serialized;
      hasContent = true;
    } else {
      // Standard block separator is 2 newlines (\n\n = 1 blank line).
      // Each empty paragraph adds 1 extra newline (+1 blank line).
      output += '\n'.repeat(2 + pendingEmpty) + serialized;
    }
    pendingEmpty = 0;
  }

  if (!hasContent && pendingEmpty > 0) {
    return '\n'.repeat(pendingEmpty + 1);
  }
  if (pendingEmpty > 0) {
    output += '\n'.repeat(pendingEmpty + 1);
  }
  return output;
}
