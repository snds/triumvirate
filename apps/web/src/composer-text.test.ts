import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoBullet, newLine, toMarkdown, userBlocks } from './composer-text.ts';

const at = (v: string) => ({ value: v.replace('|', ''), caret: v.indexOf('|') });
const edit = (v: string) => { const { value, caret } = at(v); return newLine(value, caret); };
const show = (e: { value: string; caret: number }) => e.value.slice(0, e.caret) + '|' + e.value.slice(e.caret);

test('Shift+Enter continues bullets and numbers', () => {
  assert.equal(show(edit('• Hand cannon|')), '• Hand cannon\n• |');
  assert.equal(show(edit('Weapons:\n1. Fatebringer|')), 'Weapons:\n1. Fatebringer\n2. |');
  assert.equal(show(edit('  - nested|')), '  - nested\n  • |');
  assert.equal(show(edit('plain|')), 'plain\n|');
});

test('Shift+Enter on an empty item ends the list', () => {
  assert.equal(show(edit('• one\n• |')), '• one\n|');
  assert.equal(show(edit('1. one\n2. |')), '1. one\n|');
});

test('inserting mid-list renumbers the items below', () => {
  assert.equal(show(edit('1. a|\n2. b\n3. c')), '1. a\n2. |\n3. b\n4. c');
});

test('dash-space at the start of a line becomes a bullet', () => {
  assert.equal(show(autoBullet('- ', 2)!), '• |');
  assert.equal(show(autoBullet('hi\n  * ', 7)!), 'hi\n  • |');
  assert.equal(autoBullet('a - ', 4), null);
  assert.equal(toMarkdown('• a\n  • b\nx • y'), '- a\n  - b\nx • y');
});

test('sent messages split into paragraphs and lists', () => {
  assert.deepEqual(userBlocks('Compare these:\n- Ace\n- Fatebringer\n\n1. PvE\n2. PvP\nthanks'), [
    { type: 'p', text: 'Compare these:' },
    { type: 'ul', items: ['Ace', 'Fatebringer'] },
    { type: 'ol', start: 1, items: ['PvE', 'PvP'] },
    { type: 'p', text: 'thanks' },
  ]);
});
