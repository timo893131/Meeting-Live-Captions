import test from 'node:test';
import assert from 'node:assert/strict';
import * as pinyin from '../public/pinyin-zh.js';
import {BOOK_NAMES, DEFAULT_TERMS, loadPinyin, phoneticCorrect} from '../public/phonetic.js';
import {alignOutline, preparePhrases} from '../public/outline-align.js';

loadPinyin(pinyin);
const outline = preparePhrases(['挪亞相信神，與神同行，討神喜悅，並享受神一切的所是', '神決意要毀滅他為著自己定旨所造的人', '享受以挪士呼求耶和華名的路']);

test('a phrase read from the outline takes its characters', () => {
  assert.equal(alignOutline('好，並享受神一切的瑣事。底下', outline), '好，並享受神一切的所是。底下');
  assert.equal(alignOutline('他毀滅他為著自己定職所造的人，因此', outline), '他毀滅他為著自己定旨所造的人，因此');
});
test('the same words without the outline around them stay', () => {
  assert.equal(alignOutline('家裡的瑣事很多', outline), '家裡的瑣事很多');
  assert.equal(alignOutline('昨天的成績', outline), '昨天的成績');
});
test('a different character at the edge of the match stays', () => {
  assert.equal(alignOutline('他就開始呼求耶和華', outline), '他就開始呼求耶和華');
});
test('no outline or no text changes nothing', () => {
  assert.equal(alignOutline('享受神一切的瑣事', null), '享受神一切的瑣事');
  assert.equal(alignOutline('享受神一切的瑣事', preparePhrases([''])), '享受神一切的瑣事');
  assert.equal(alignOutline('', outline), '');
});
test('the names books are called after are corrected like the books', () => {
  for (const name of ['但以理', '以西結', '以賽亞', '約書亞']) assert.ok(BOOK_NAMES.includes(name), name);
  assert.ok(!BOOK_NAMES.some(name => /[書記壹貳參]$/.test(name)));
  assert.equal(phoneticCorrect('挪亞但以裡和約伯，挪亞但以黎', [...DEFAULT_TERMS, ...BOOK_NAMES]).text, '挪亞但以理和約伯，挪亞但以理');
});
