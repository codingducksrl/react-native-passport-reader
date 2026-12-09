import { checkDigit, parseMrz } from './mrz';

/** A preview frame: the document's corners (tl, tr, br, bl as x, y pairs, 0..1 of the view) and the text lines in the guide. */
export type Frame = { quad: number[] | null; lines: string[] };

/** x, y, width, height, 0..1 of the view. */
export type Rect = [number, number, number, number];

/** ICAO 9303 MRZ formats: `td1` 3 lines of 30 (ID cards), `td2` 2 lines of 36, `td3` 2 lines of 44 (passports). */
export type MrzFormat = 'td1' | 'td2' | 'td3';

const ALL_FORMATS: MrzFormat[] = ['td1', 'td2', 'td3'];

// width, lines, raw line lengths accepted, digit positions in the second line, composite input and check digit
const FORMATS: Record<MrzFormat, { width: number; count: number; min: number; max: number; digits: number[]; composite: (l: string[]) => [string, string] }> = {
  td1: { width: 30, count: 3, min: 25, max: 36, digits: [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 29], composite: (l) => [l[0].slice(5) + l[1].slice(0, 7) + l[1].slice(8, 15) + l[1].slice(18, 29), l[1][29]] },
  td2: { width: 36, count: 2, min: 31, max: 42, digits: [9, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 26, 27, 35], composite: (l) => [l[1].slice(0, 10) + l[1].slice(13, 20) + l[1].slice(21, 35), l[1][35]] },
  td3: { width: 44, count: 2, min: 38, max: 50, digits: [9, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 26, 27, 42, 43], composite: (l) => [l[1].slice(0, 10) + l[1].slice(13, 20) + l[1].slice(21, 43), l[1][43]] },
};

function read(lines: string[], format: (typeof FORMATS)[MrzFormat]): string | null {
  // The fillers that end a line only pad it, and OCR often reads fewer of them: a line that ends in 3 of them may be
  // shorter. One that doesn't may have lost part of a name. Lines with check digits end in a digit.
  if (lines.some((l) => (l.length < format.min && !l.endsWith('<<<')) || l.length > format.max)) return null;
  const fitted = lines.map((l) => l.replace(/<+$/, '').padEnd(format.width, '<'));
  if (fitted.some((l) => l.length > format.width)) return null;
  // TD1 keeps the document number check digit on the first line
  if (format.width === 30 && fitted[0][14] === 'O') fitted[0] = fitted[0].slice(0, 14) + '0' + fitted[0].slice(15);
  const last = fitted[1].split('');
  for (const i of format.digits) if (last[i] === 'O') last[i] = '0';
  fitted[1] = last.join('');
  if (!/^[IACP]/.test(fitted[0]) || (format.width === 44) !== fitted[0].startsWith('P')) return null;
  const mrz = fitted.join('\n');
  try {
    const [input, check] = format.composite(fitted);
    return parseMrz(mrz).valid && checkDigit(input) === check ? mrz : null;
  } catch {
    return null;
  }
}

/** The MRZ among OCR lines (top to bottom) when its check digits, composite included, pass; else null. `formats`: the ones to look for. */
export function mrzFromLines(lines: string[], formats: MrzFormat[] = ALL_FORMATS): string | null {
  // OCR reads fillers as spaces, or adds spaces between groups: each line is tried both ways
  const readings = lines.map((l) => {
    const upper = l.toUpperCase().replace(/«/g, '<<').replace(/‹/g, '<');
    return [...new Set([upper.replace(/\s/g, '<'), upper.replace(/\s/g, '')])].map((r) => r.replace(/[^0-9A-Z<]/g, ''));
  });
  for (const format of formats.map((f) => FORMATS[f])) {
    for (let i = 0; i + format.count <= lines.length; i++) {
      const window = readings.slice(i, i + format.count).reduce<string[][]>((all, line) => all.flatMap((c) => line.map((r) => [...c, r])), [[]]);
      for (const candidate of window) {
        const mrz = read(candidate, format);
        if (mrz) return mrz;
      }
    }
  }
  return null;
}

const area = (q: number[]) => Math.abs(q[0] * q[3] - q[2] * q[1] + q[2] * q[5] - q[4] * q[3] + q[4] * q[7] - q[6] * q[5] + q[6] * q[1] - q[0] * q[7]) / 2;

/** The quad lies in the guide (with a 10% margin) and covers at least half of it. */
const fits = (q: number[], [x, y, w, h]: Rect) =>
  [0, 2, 4, 6].every((i) => q[i] >= x - 0.1 * w && q[i] <= x + 1.1 * w && q[i + 1] >= y - 0.1 * h && q[i + 1] <= y + 1.1 * h) && area(q) >= 0.5 * w * h;

// Frames without the MRZ after which it's forgotten: about 3 seconds, so it can't go with another document's photo. A
// passport's MRZ, small, may be read in one frame out of several: forgotten after a second, it never got its 3 reads.
const FORGET_AFTER = 18;

/**
 * Decides when to take the photo. `edges`: the document is steady in the guide for 4 frames; `text`: the same, with text
 * on it (it's in focus); `mrz`: the same valid MRZ, of one of `formats`, is read 3 times, with no other MRZ in between.
 * The MRZ is forgotten after 18 frames without it, about 3 seconds.
 */
export function tracker(need: 'edges' | 'text' | 'mrz', guide: Rect, formats: MrzFormat[] = ALL_FORMATS) {
  let steady = 0;
  let previous: number[] | null = null;
  let mrz: string | null = null;
  let reads = 0;
  let misses = 0;
  return ({ quad, lines }: Frame): { ready: boolean; mrz: string | null } => {
    if (need === 'mrz') {
      const read = mrzFromLines(lines, formats);
      if (read) reads = read === mrz ? reads + 1 : 1;
      misses = read ? 0 : misses + 1;
      mrz = read ?? (misses < FORGET_AFTER ? mrz : null);
      if (!mrz) reads = 0;
      return { ready: reads >= 3, mrz };
    }
    const ok = !!quad && fits(quad, guide) && (need === 'edges' || lines.length >= 2);
    const still = ok && !!previous && quad!.every((v, i) => Math.abs(v - previous![i]) < 0.02);
    steady = still ? steady + 1 : ok ? 1 : 0;
    previous = ok ? quad : null;
    return { ready: steady >= 4, mrz: null };
  };
}
