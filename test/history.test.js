import test from 'node:test';
import assert from 'node:assert/strict';
import {historyPage} from '../history.js';

const lines = (count, text = '字幕') => Array.from({length: count}, (_, i) => ({id: 'e' + i, text: text + i}));

test('pages from newest to oldest cover every caption once', () => {
  const history = lines(450);
  let page = historyPage(history), all = page.entries;
  assert.equal(all.length, 200); assert.equal(page.more, true); assert.equal(all.at(-1).id, 'e449');
  while (page.more) { page = historyPage(history, all[0].id); all = [...page.entries, ...all]; }
  assert.deepEqual(all, history);
  assert.deepEqual(historyPage([]), {entries: [], more: false});
  assert.deepEqual(historyPage(history, 'missing'), {entries: [], more: false});
  assert.deepEqual(historyPage(history, 'e0'), {entries: [], more: false});
});

test('long captions make shorter pages, never an empty one', () => {
  const history = lines(20, '長'.repeat(8000));
  let page = historyPage(history), count = page.entries.length;
  assert.ok(count >= 1 && count < 10);
  while (page.more) { page = historyPage(history, page.entries[0].id); assert.ok(page.entries.length); count += page.entries.length; }
  assert.equal(count, 20);
});
