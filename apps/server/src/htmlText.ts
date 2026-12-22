const NAMED_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function codePointToString(value: number): string {
  return Number.isFinite(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : ' ';
}

/**
 * Decode common HTML character references in a single pass. Doing this once
 * prevents strings such as `&amp;lt;` from being decoded twice.
 */
export function decodeHtmlEntities(text: string): string {
  return String(text || '').replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, entity: string) => {
    if (entity.startsWith('#')) {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      return codePointToString(parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10));
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/**
 * Convert simple HTML fragments (e.g. Microsoft Graph event descriptions or
 * RSS summaries) into plain text. A character scanner removes tags without
 * relying on potentially incomplete multi-character regular expressions.
 */
export function htmlToPlainText(html: string): string {
  const input = String(html || '');
  let out = '';
  let skipTag: string | null = null;
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '<') {
      const close = input.indexOf('>', i + 1);
      if (close === -1) {
        i += 1;
        continue;
      }
      const rawTag = input.slice(i + 1, close).trim();
      const closing = rawTag.startsWith('/');
      const selfClosing = rawTag.endsWith('/');
      let tagBody = closing ? rawTag.slice(1) : rawTag;
      tagBody = tagBody.trimStart();
      let name = '';
      for (const tagChar of tagBody) {
        const lower = tagChar.toLowerCase();
        if ((lower >= 'a' && lower <= 'z') || (lower >= '0' && lower <= '9')) name += lower;
        else break;
      }
      if (skipTag) {
        if (closing && name === skipTag) skipTag = null;
      } else if (!closing && (name === 'script' || name === 'style')) {
        if (!selfClosing) skipTag = name;
      } else if (name === 'br') {
        out += '\n';
      } else if (closing && (name === 'p' || name === 'div' || name === 'li' || name === 'tr')) {
        out += '\n';
      } else if (!closing && name === 'li') {
        out += '- ';
      }
      i = close + 1;
      continue;
    }
    if (!skipTag) out += ch;
    i += 1;
  }
  return decodeHtmlEntities(out).replace(/\r\n/g, '\n');
}
