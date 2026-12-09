import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Rect, mrzFromLines, tracker } from '../src/capture';

// ICAO 9303 specimens (parts 4, 5 and 6)
const TD1 = ['I<UTOD231458907<<<<<<<<<<<<<<<', '7408122F1204159UTO<<<<<<<<<<<6', 'ERIKSSON<<ANNA<MARIA<<<<<<<<<<'];
const TD2 = ['I<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<', 'D231458907UTO7408122F1204159<<<<<<<6'];
const TD3 = ['P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', 'L898902C36UTO7408122F1204159ZE184226B<<<<<10'];

test('finds the MRZ below other text', () => {
  assert.equal(mrzFromLines(['REPUBBLICA ITALIANA', ...TD1]), TD1.join('\n'));
  assert.equal(mrzFromLines(['PASSPORT', ...TD3, 'x']), TD3.join('\n'));
  assert.equal(mrzFromLines(TD2), TD2.join('\n'));
});

test('cleans OCR noise', () => {
  const noisy = ['i<uto d23145890 7<<<<<<<<<<<<', '74O8122F12O4159UTO<<<<<<<<<<<6', 'ERIKSSON«ANNA‹MARIA<<<<<<<'];
  assert.equal(mrzFromLines(noisy), TD1.join('\n'));
  assert.equal(mrzFromLines(['P<UTOERIKSSON  ANNA MARIA                   ', 'L898902C3 6UTO74O8122F1204159ZE184226B<<<<<1O']), TD3.join('\n'));
});

test('takes a line that ends in fewer fillers, not one that lost them all', () => {
  assert.equal(mrzFromLines(['P<UTOERIKSSON<<ANNA<MARIA<<<', TD3[1]]), TD3.join('\n'));
  assert.equal(mrzFromLines(['I<UTOD231458907<<<', TD1[1], 'ERIKSSON<<ANNA<MARIA<<<']), TD1.join('\n'));
  assert.equal(mrzFromLines(['P<UTOERIKSSON<<ANNA<MARIA', TD3[1]]), null);
});

test('rejects wrong check digits, composite included', () => {
  assert.equal(mrzFromLines([TD1[0].replace('7<<', '71<'), TD1[1], TD1[2]]), null);
  assert.equal(mrzFromLines([TD3[0], TD3[1].replace('ZE184226B', 'ZE184226C')]), null);
  assert.equal(mrzFromLines(['ERIKSSON', 'ANNA MARIA']), null);
});

const guide: Rect = [0.1, 0.3, 0.8, 0.25];
const quad = [0.11, 0.31, 0.89, 0.31, 0.89, 0.54, 0.11, 0.54];

test('edges: 4 steady frames in the guide', () => {
  const next = tracker('edges', guide);
  assert.deepEqual([1, 2, 3].map(() => next({ quad, lines: [] }).ready), [false, false, false]);
  assert.equal(next({ quad: quad.map((v) => v + 0.05), lines: [] }).ready, false);
  assert.deepEqual([1, 2, 3, 4].map(() => next({ quad, lines: [] }).ready), [false, false, false, true]);
});

test('edges: too small or out of the guide does not count', () => {
  const next = tracker('edges', guide);
  const small = [0.4, 0.4, 0.5, 0.4, 0.5, 0.45, 0.4, 0.45];
  const out = quad.map((v, i) => (i % 2 ? v + 0.2 : v));
  for (let i = 0; i < 5; i++) assert.equal(next({ quad: i % 2 ? small : out, lines: [] }).ready, false);
  assert.equal(next({ quad: null, lines: [] }).ready, false);
});

test('text: needs lines too', () => {
  const next = tracker('text', guide);
  for (let i = 0; i < 5; i++) assert.equal(next({ quad, lines: ['one'] }).ready, false);
  assert.deepEqual([1, 2, 3, 4].map(() => next({ quad, lines: ['one', 'two'] }).ready), [false, false, false, true]);
});

test('mrz: the same MRZ 3 times', () => {
  const next = tracker('mrz', guide);
  assert.deepEqual(next({ quad: null, lines: TD1 }), { ready: false, mrz: TD1.join('\n') });
  assert.equal(next({ quad: null, lines: [] }).ready, false);
  assert.equal(next({ quad: null, lines: TD1 }).ready, false);
  assert.equal(next({ quad: null, lines: TD3 }).ready, false);
  assert.equal(next({ quad: null, lines: TD1 }).ready, false);
  assert.equal(next({ quad: null, lines: TD1 }).ready, false);
  assert.deepEqual(next({ quad: null, lines: TD1 }), { ready: true, mrz: TD1.join('\n') });
});

test('only the formats asked for: a passport is TD3, an ID card TD1 or TD2', () => {
  assert.equal(mrzFromLines(TD1, ['td3']), null);
  assert.equal(mrzFromLines(TD2, ['td3']), null);
  assert.equal(mrzFromLines(TD3, ['td1', 'td2']), null);
  assert.equal(mrzFromLines(TD3, ['td3']), TD3.join('\n'));
  assert.equal(mrzFromLines(TD2, ['td1', 'td2']), TD2.join('\n'));
  const passport = tracker('mrz', guide, ['td3']);
  for (let i = 0; i < 5; i++) assert.deepEqual(passport({ quad: null, lines: TD1 }), { ready: false, mrz: null });
});

test('mrz: read now and then, as a passport often is', () => {
  const passport = tracker('mrz', guide, ['td3']);
  const frames = Array.from({ length: 30 }, (_, i) => (i % 8 === 0 ? TD3 : [TD3[0].slice(0, 20)]));
  assert.equal(frames.findIndex((lines) => passport({ quad: null, lines }).ready), 16);
});

test('mrz: forgotten after 18 frames without it', () => {
  const next = tracker('mrz', guide);
  next({ quad: null, lines: TD1 });
  next({ quad: null, lines: TD1 });
  for (let i = 0; i < 17; i++) assert.equal(next({ quad: null, lines: [] }).mrz, TD1.join('\n'));
  assert.deepEqual(next({ quad: null, lines: [] }), { ready: false, mrz: null });
  // Counting starts again
  assert.equal(next({ quad: null, lines: TD1 }).ready, false);
  assert.equal(next({ quad: null, lines: TD1 }).ready, false);
  assert.equal(next({ quad: null, lines: TD1 }).ready, true);
});
