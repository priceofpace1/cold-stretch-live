// The palette is chosen by measurement. These checks fail the build if a colour change breaks legibility.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');
const root = /:root\s*\{([^}]*)\}/.exec(css)[1];
const token = Object.fromEntries([...root.matchAll(/--([a-z-]+):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => [m[1], m[2]]));

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = (hex) => { const [r, g, b] = channels(hex).map(linear); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// Machado, Oliveira and Fernandes (2009), full dichromacy.
const VISION = {
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const lab = ([r, g, b]) => {
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b, Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
};
const seen = (hex, m) => { const c = channels(hex).map(linear); return m ? m.map((row) => Math.max(0, Math.min(1, row[0] * c[0] + row[1] * c[1] + row[2] * c[2]))) : c; };
const distance = (a, b, m) => Math.hypot(...lab(seen(a, m)).map((v, i) => v - lab(seen(b, m))[i]));

test('the stylesheet defines every colour the checks rely on', () => {
  for (const k of ['ground', 'panel', 'raise', 'pick', 'ink', 'sub', 'faint', 'book', 'fair', 'on-fair', 'neg', 'rule-strong']) assert.match(token[k] || '', /^#/, k);
});

test('every text colour clears WCAG AA (4.5 to 1) on every surface it sits on', () => {
  for (const text of ['ink', 'sub', 'faint', 'book', 'fair', 'neg']) {
    for (const surface of ['ground', 'panel', 'raise', 'pick']) {
      const ratio = contrast(token[text], token[surface]);
      assert.ok(ratio >= 4.5, `${text} on ${surface} is ${ratio.toFixed(2)} to 1`);
    }
  }
  assert.ok(contrast(token['on-fair'], token.fair) >= 7, 'the words on an emerald button');
  assert.ok(contrast(token.ground, token.book) >= 7, 'the figure on the market’s tag');
});

test('body text clears AAA (7 to 1) and supporting text comes close', () => {
  for (const surface of ['ground', 'panel']) { assert.ok(contrast(token.ink, token[surface]) >= 12); assert.ok(contrast(token.sub, token[surface]) >= 6.5, `sub on ${surface} is ${contrast(token.sub, token[surface]).toFixed(2)}`); }
});

test('the two lines and the marks clear 3 to 1 against what they are drawn on', () => {
  for (const mark of ['book', 'fair', 'neg']) for (const surface of ['ground', 'panel']) assert.ok(contrast(token[mark], token[surface]) >= 3, mark);
});

test('market and model stay apart under every form of colour blindness, and so do model and a loss', () => {
  // They also differ in kind (one steps, one does not) and each carries its figure at the edge, so colour is never the only sign.
  for (const [name, m] of [['full colour vision', null], ...Object.entries(VISION)]) {
    assert.ok(distance(token.book, token.fair, m) >= 18, `market and model, ${name}: ${distance(token.book, token.fair, m).toFixed(0)}`);
    // a loss is always written out beside its colour, so this pair needs less
    assert.ok(distance(token.fair, token.neg, m) >= 14, `model and a loss, ${name}: ${distance(token.fair, token.neg, m).toFixed(0)}`);
  }
});
