// Plain-text list editing for the chat composer, plus the light parsing that renders a sent
// message's lists. Pure functions, so they're tested without a DOM.

/** The bullet the composer shows. Typing "- " or "* " at the start of a line turns into this. */
export const BULLET = '•';

const BULLET_LINE = /^(\s*)([-*•]) (.*)$/;
const NUMBER_LINE = /^(\s*)(\d{1,3})([.)]) (.*)$/;

export interface Edit { value: string; caret: number }

const lineStart = (value: string, at: number) => value.lastIndexOf('\n', at - 1) + 1;
const lineEnd = (value: string, at: number) => { const n = value.indexOf('\n', at); return n < 0 ? value.length : n; };

/**
 * A new line from Shift+Enter. Inside a list item, the new line starts the next item ("• " or the
 * next number). On an empty item, it ends the list instead, like a word processor.
 */
export function newLine(value: string, selStart: number, selEnd = selStart): Edit {
  const start = lineStart(value, selStart);
  const before = value.slice(start, selStart);
  const after = value.slice(selEnd);
  const bullet = BULLET_LINE.exec(before);
  const numbered = NUMBER_LINE.exec(before);
  const restOfLine = value.slice(selEnd, lineEnd(value, selEnd));
  // An empty item (just the marker, nothing after the caret): drop the marker and end the list.
  if ((bullet && !bullet[3]!.trim() || numbered && !numbered[4]!.trim()) && !restOfLine.trim()) {
    const indent = (bullet ?? numbered)![1]!;
    return { value: value.slice(0, start) + indent + after, caret: start + indent.length };
  }
  let marker = '';
  if (bullet) marker = `${bullet[1]}${BULLET} `;
  else if (numbered) marker = `${numbered[1]}${Number(numbered[2]) + 1}${numbered[3]} `;
  const insert = `\n${marker}`;
  const next = value.slice(0, selStart) + insert + after;
  return { value: marker && numbered ? renumber(next, selStart + insert.length) : next, caret: selStart + insert.length };
}

/** After inserting an item mid-list, the numbers below it move up by one so the list stays in order. */
function renumber(value: string, from: number): string {
  const lines = value.split('\n');
  let offset = 0;
  let row = 0;
  for (; row < lines.length; row++) {
    if (offset + lines[row]!.length >= from) break;
    offset += lines[row]!.length + 1;
  }
  const first = NUMBER_LINE.exec(lines[row] ?? '');
  if (!first) return value;
  let n = Number(first[2]);
  for (let r = row + 1; r < lines.length; r++) {
    const m = NUMBER_LINE.exec(lines[r]!);
    if (!m || m[1] !== first[1]) break;
    n += 1;
    lines[r] = `${m[1]}${n}${m[3]} ${m[4]}`;
  }
  return lines.join('\n');
}

/**
 * Live formatting while typing: "- " or "* " at the start of a line becomes "• ". Returns the
 * edit to apply, or null when nothing changes. `caret` is where the caret sits after typing.
 */
export function autoBullet(value: string, caret: number): Edit | null {
  const start = lineStart(value, caret);
  const m = /^(\s*)[-*] $/.exec(value.slice(start, caret));
  if (!m) return null;
  const at = start + m[1]!.length;
  return { value: value.slice(0, at) + BULLET + value.slice(at + 1), caret };
}

/** What's sent to the model: the composer's bullets as Markdown dashes. */
export const toMarkdown = (text: string) => text.replace(/^(\s*)• /gm, '$1- ');

export type Block =
  | { type: 'p'; text: string }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; start: number; items: string[] };

/** A sent message split into paragraphs and lists, for the user's chat bubble. */
export function userBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) blocks.push({ type: 'p', text: para.join('\n') }); para = []; };
  for (const line of text.split('\n')) {
    const b = BULLET_LINE.exec(line);
    const n = NUMBER_LINE.exec(line);
    if (b || n) flush();
    const last = blocks.at(-1);
    if (b) {
      if (last?.type === 'ul') last.items.push(b[3]!);
      else blocks.push({ type: 'ul', items: [b[3]!] });
    } else if (n) {
      if (last?.type === 'ol') last.items.push(n[4]!);
      else blocks.push({ type: 'ol', start: Number(n[2]), items: [n[4]!] });
    } else if (!line.trim()) {
      flush();
    } else {
      para.push(line);
    }
  }
  flush();
  return blocks;
}
