import test from 'node:test';
import assert from 'node:assert/strict';
import * as pinyin from '../public/pinyin-zh.js';
import {DEFAULT_TERMS, NEAR_SKIP, loadPinyin} from '../public/phonetic.js';
import {addLearned, correctCaptionText, learnFromEdit, learnedOptions} from '../public/learn.js';
import {parseGlossary} from '../glossary.js';
loadPinyin(pinyin);
const common = new Set(pinyin.COMMON.split('|'));
const learn = (before, after) => learnFromEdit(before, after, {terms: DEFAULT_TERMS, common});
const pairs = list => list.map(p => `${p.from}=${p.to}`);

test('a corrected name is learned as a whole word', () => {
  assert.deepEqual(pairs(learn('在羅雅的時代', '在挪亞的時代')), ['羅雅=挪亞']);
  assert.deepEqual(pairs(learn('在諾亞的時代', '在挪亞的時代')), ['諾亞=挪亞'], 'one wrong character is widened to the name');
  assert.deepEqual(pairs(learn('羅雅和樂博', '挪亞和約伯')), ['羅雅=挪亞', '樂博=約伯']);
  assert.deepEqual(pairs(learn('他讀以服索書', '他讀以弗所書')), ['以服索書=以弗所書'], 'two changes in one name are one pair');
  assert.deepEqual(pairs(learn('他讀以弗書', '他讀以弗所書')), ['以弗書=以弗所書'], 'a dropped character inside a name');
});
test('fillers, punctuation and rewritten sentences teach nothing', () => {
  assert.deepEqual(learn('我們啊來看聖經', '我們來看聖經'), []);
  assert.deepEqual(learn('我們來看聖經', '我們來看聖經。'), []);
  assert.deepEqual(learn('今天天氣很好大家一起出門', '神的經綸乃是把祂自己分賜到人裡面'), []);
  assert.deepEqual(learn('一樣', '一樣'), []);
  assert.deepEqual(learn('', '挪亞'), []);
});
test('everyday words and correct terms are marked risky', () => {
  const [pair] = learn('願意把神介紹到裡面', '願意把神接受到裡面');
  assert.equal(pair.to, '接受'); assert.equal(pair.risky, true);
  assert.equal(learn('這是保羅說的', '這是挪亞說的')[0].risky, true);
  assert.equal(learn('在羅雅的時代', '在挪亞的時代')[0].risky, false);
});
test('learned pairs join the glossary box: newest wins, undo removes, chains are followed, own lines stay', () => {
  assert.equal(addLearned('王弟兄\nA=B', [{from: '羅雅', to: '挪亞'}]), '王弟兄\nA=B\n羅雅=挪亞');
  assert.equal(addLearned('羅雅=羅亞', [{from: '羅雅', to: '挪亞'}]), '羅雅=挪亞');
  assert.equal(addLearned('羅雅=挪亞', [{from: '挪亞', to: '羅雅'}]), '');
  assert.equal(addLearned('羅雅=諾亞', [{from: '諾亞', to: '挪亞'}]), '羅雅=挪亞\n諾亞=挪亞');
});
test('a learned pair also corrects what the same-sound step produced, and its word gains near sounds', () => {
  const correction = value => {
    const glossary = parseGlossary(value), learned = learnedOptions(glossary, {known: DEFAULT_TERMS, common, nearSkip: NEAR_SKIP});
    return {glossary, terms: [...DEFAULT_TERMS, ...learned.terms], options: {nearTerms: new Set(learned.nearTerms)}};
  };
  assert.equal(correctCaptionText('羅雅造方舟', correction('羅雅=挪亞')).text, '挪亞造方舟');
  assert.equal(correctCaptionText('讀以服所書', correction('以弗所書=歌羅西書')).text, '讀歌羅西書');
  assert.deepEqual(learnedOptions([['介紹', '接受'], ['羅雅', '挪亞'], ['孟哲', '孟喆'], ['夜蘇', '耶穌']], {known: DEFAULT_TERMS, common, nearSkip: NEAR_SKIP}),
    {terms: ['孟喆'], nearTerms: ['挪亞']});
});
test('other translations\' spellings become the Recovery Version\'s; the host can undo it', () => {
  assert.equal(correctCaptionText('諾亞方舟', {glossary: [], terms: DEFAULT_TERMS}).text, '挪亞方舟');
  assert.equal(correctCaptionText('諾亞方舟', {glossary: [], terms: DEFAULT_TERMS, phonetic: false}).text, '諾亞方舟');
  assert.equal(correctCaptionText('諾亞方舟', {glossary: [['挪亞', '諾亞']], terms: DEFAULT_TERMS}).text, '諾亞方舟');
});
