import type { Bytes } from './lds';

declare const TextDecoder: new () => { decode(bytes: Bytes): string };

// Windows-1252's 0x80–0x9F, where ISO/IEC 8859-1 has control characters: Œ, œ, Š, š, Ž, ž, Ÿ among them
const CP1252 = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';

/** Whether `b` is well-formed UTF-8: no overlong forms, surrogates or code points past U+10FFFF. */
function isUtf8(b: Bytes) {
  for (let i = 0; i < b.length; i++) {
    const x = b[i];
    if (x < 0x80) continue;
    const [more, low, high] =
      x >= 0xc2 && x <= 0xdf ? [1, 0x80, 0xbf]
      : x === 0xe0 ? [2, 0xa0, 0xbf]
      : x === 0xed ? [2, 0x80, 0x9f]
      : x >= 0xe1 && x <= 0xef ? [2, 0x80, 0xbf]
      : x === 0xf0 ? [3, 0x90, 0xbf]
      : x >= 0xf1 && x <= 0xf3 ? [3, 0x80, 0xbf]
      : x === 0xf4 ? [3, 0x80, 0x8f]
      : [0, 0, 0];
    if (!more || i + more >= b.length || b[i + 1] < low || b[i + 1] > high) return false;
    for (let k = 2; k <= more; k++) if ((b[i + k] & 0xc0) !== 0x80) return false;
    i += more;
  }
  return true;
}

/**
 * Text from a data group. DG11 and DG12 are UTF-8, but some issuers write a single-byte code page, ISO/IEC 8859-1 or
 * Windows-1252, whose letters aren't valid UTF-8: such text is read as Windows-1252. NULs at the end are padding.
 */
export function decode(b: Bytes): string {
  const text = isUtf8(b) ? new TextDecoder().decode(b) : Array.from(b, (x) => (x >= 0x80 && x < 0xa0 ? CP1252[x - 0x80] : String.fromCharCode(x))).join('');
  return text.replace(/\0+$/, '');
}

// The states that write Romanian, whose Ș, ș, Ț and ț (U+0218–U+021B) are cut to the same bytes as Ę, ę, Ě and ě
const ROMANIAN = ['ROU', 'MDA'];

// Letters cut to a printable byte that no name, place or office is written with
const CUT_TO_SIGN: Partial<Record<string, string>> = { '^': 'Ş', _: 'ş', '`': 'Š', '{': 'Ż', '|': 'ż', '}': 'Ž', '~': 'ž' };

/**
 * Puts back the letters an issuer cut to the low byte of their code point. Some (Bosnia and Herzegovina's, for one) write
 * a letter past Latin-1 that way: Č (U+010C) comes as a form feed, Š (U+0160) as "`". A control character never belongs
 * in a document's text, so each is the letter it was cut from: one of Latin Extended-A's first (Ā, Ą, Ć, Č, Đ, Ď, Ě, Ę,
 * Ğ and their lowercase), or Romanian's Ș and Ț on a document of a state that writes it. `signs`: for names, places and
 * offices, also the letters cut to a sign (Š, Ž, Ż, Ş). A letter cut to another letter (š to "a") stays: see `alignName`.
 */
export function restoreCut(text: string, issuingState: string, signs = false): string {
  const romanian = ROMANIAN.includes(issuingState);
  const restored = text.replace(/[\0-\x1f]/g, (c) => {
    const byte = c.charCodeAt(0);
    return String.fromCharCode((romanian && byte >= 0x18 && byte <= 0x1b ? 0x200 : 0x100) + byte);
  });
  return signs ? restored.replace(/[\^_`{|}~]/g, (c) => CUT_TO_SIGN[c] ?? c) : restored;
}

// ICAO 9303-3 transliterations of the letters with no decomposition, or more than one form, upper case
const MRZ_FORMS: Partial<Record<string, string[]>> = {
  Ä: ['AE', 'A'],
  Å: ['AA', 'A'],
  Æ: ['AE'],
  Ð: ['D'],
  Đ: ['D', 'DJ'],
  Ħ: ['H'],
  Ĳ: ['IJ'],
  Ŀ: ['L'],
  Ł: ['L'],
  Ñ: ['N', 'NXX'],
  Ŋ: ['N'],
  Ö: ['OE', 'O'],
  Ø: ['OE', 'O'],
  Œ: ['OE'],
  Þ: ['TH'],
  Ŧ: ['T'],
  Ü: ['UE', 'U'],
};

const canNormalize = typeof ''.normalize === 'function';

/** How the MRZ may write the letter `c`: its transliterations, or none for a script other than Latin. */
function mrzForms(c: string): string[] {
  const upper = c.toUpperCase(); // ß is SS
  const forms = MRZ_FORMS[upper];
  if (forms) return forms;
  const plain = canNormalize ? upper.normalize('NFD').replace(/[̀-ͯ]/g, '') : upper;
  return /^[A-Z]+$/.test(plain) ? [plain] : [];
}

const SEPARATOR = /[\s<,\-‐‑–]/; // the MRZ writes a filler for each
const SILENT = /['’.]/; // the MRZ leaves them out, or writes a filler

/** The letters `c` may have been cut from: any printable byte, and Ę, ę, Ě, ě, which are also Ș, ș, Ț, ț cut. */
function cutFrom(c: string): string[] {
  const code = c.charCodeAt(0);
  if (c.length !== 1) return [];
  if (code >= 0x20 && code < 0x7f) return [String.fromCharCode(0x100 + code)];
  if (code >= 0x118 && code <= 0x11b) return [String.fromCharCode(code + 0x100)];
  return [];
}

/**
 * Aligns DG11's full name with the MRZ's `first` and `second` identifiers, letter by letter through their ICAO
 * transliterations (MÜLLER is MUELLER or MULLER). A character that doesn't match is put back when the letter cut to its
 * byte does: š (U+0161) cut to "a" where the MRZ has S, Ł to "A" where it has L, ő to "Q" where it has O. Text past the
 * end of the MRZ, which may cut long names, is kept as it is. `name`: the full name with those letters put back; `first`
 * and `second`: its parts on either side of the separator that matches the MRZ's, the whole name in `first` when the MRZ
 * has one identifier. Null when they don't align: another script, another order, or other names.
 */
export function alignName(fullName: string, first: string, second: string): { name: string; first: string; second: string } | null {
  const n = Array.from(fullName);
  const mrz = [first, second]
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('|');
  if (!mrz) return null;
  // For each state (letters of the name, characters of the MRZ): the fewest letters put back, and how it was reached
  type Path = { cost: number; from: number; letter?: string; split?: boolean };
  const width = mrz.length + 1;
  const best: (Path | undefined)[] = new Array((n.length + 1) * width);
  best[0] = { cost: 0, from: -1 };
  const reach = (i: number, j: number, path: Path) => {
    const at = i * width + j;
    if (!best[at] || path.cost < best[at]!.cost) best[at] = path;
  };
  for (let i = 0; i < n.length; i++) {
    for (let j = 0; j <= mrz.length; j++) {
      const here = best[i * width + j];
      if (!here) continue;
      const from = i * width + j;
      const c = n[i];
      const next = mrz[j];
      if (j === mrz.length) {
        reach(i + 1, j, { cost: here.cost, from });
        continue;
      }
      if (SEPARATOR.test(c)) {
        if (next === ' ' || next === '|') reach(i + 1, j + 1, { cost: here.cost, from, split: next === '|' });
        if (i === 0 || SEPARATOR.test(n[i - 1])) reach(i + 1, j, { cost: here.cost, from });
      } else if (SILENT.test(c)) {
        reach(i + 1, j, { cost: here.cost, from });
        if (next === ' ') reach(i + 1, j + 1, { cost: here.cost, from });
      } else {
        for (const form of mrzForms(c)) if (mrz.startsWith(form, j)) reach(i + 1, j + form.length, { cost: here.cost, from });
      }
      for (const letter of cutFrom(c)) {
        for (const form of mrzForms(letter)) if (mrz.startsWith(form, j)) reach(i + 1, j + form.length, { cost: here.cost + 1, from, letter });
      }
    }
  }
  let at = n.length * width + mrz.length;
  if (!best[at]) return null;
  let split = second.trim() ? -1 : n.length;
  for (let i = n.length; i > 0; i--) {
    const path = best[at]!;
    if (path.letter) n[i - 1] = path.letter;
    if (path.split) split = i - 1;
    at = path.from;
  }
  if (split < 0) return null;
  const part = (chars: string[]) => chars.join('').replace(/^[\s<,]+|[\s<,]+$/g, '');
  return { name: n.join(''), first: part(n.slice(0, split)), second: part(n.slice(split + 1)) };
}
