import { checkDigit, parseMrz } from './mrz';

/** A preview frame: the document's corners (tl, tr, br, bl as x, y pairs, 0..1 of the view) and the text lines in the guide. */
export type Frame = { quad: number[] | null; lines: string[] };

/** x, y, width, height, 0..1 of the view. */
export type Rect = [number, number, number, number];

// width, lines, raw line lengths accepted, digit positions in the second line, composite input and check digit
const FORMATS = [
  { width: 30, count: 3, min: 25, max: 36, digits: [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 29], composite: (l: string[]) => [l[0].slice(5) + l[1].slice(0, 7) + l[1].slice(8, 15) + l[1].slice(18, 29), l[1][29]] },
  { width: 36, count: 2, min: 31, max: 42, digits: [9, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 26, 27, 35], composite: (l: string[]) => [l[1].slice(0, 10) + l[1].slice(13, 20) + l[1].slice(21, 35), l[1][35]] },
  { width: 44, count: 2, min: 38, max: 50, digits: [9, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 26, 27, 42, 43], composite: (l: string[]) => [l[1].slice(0, 10) + l[1].slice(13, 20) + l[1].slice(21, 43), l[1][43]] },
];

function read(lines: string[], format: (typeof FORMATS)[number]): string | null {
  if (lines.some((l) => l.length < format.min || l.length > format.max)) return null;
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

/** The MRZ among OCR lines (top to bottom) when its check digits, composite included, pass; else null. */
export function mrzFromLines(lines: string[]): string | null {
  // OCR reads fillers as spaces, or adds spaces between groups: each line is tried both ways
  const readings = lines.map((l) => {
    const upper = l.toUpperCase().replace(/«/g, '<<').replace(/‹/g, '<');
    return [...new Set([upper.replace(/\s/g, '<'), upper.replace(/\s/g, '')])].map((r) => r.replace(/[^0-9A-Z<]/g, ''));
  });
  for (const format of FORMATS) {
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

/**
 * Decides when to take the photo. `edges`: the document is steady in the guide for 4 frames; `text`: the same, with text
 * on it (it's in focus); `mrz`: the same valid MRZ is read 3 times, with no other MRZ in between.
 */
export function tracker(need: 'edges' | 'text' | 'mrz', guide: Rect) {
  let steady = 0;
  let previous: number[] | null = null;
  let mrz: string | null = null;
  let reads = 0;
  return ({ quad, lines }: Frame): { ready: boolean; mrz: string | null } => {
    if (need === 'mrz') {
      const read = mrzFromLines(lines);
      if (read) reads = read === mrz ? reads + 1 : 1;
      mrz = read ?? mrz;
      return { ready: reads >= 3, mrz };
    }
    const ok = !!quad && fits(quad, guide) && (need === 'edges' || lines.length >= 2);
    const still = ok && !!previous && quad!.every((v, i) => Math.abs(v - previous![i]) < 0.02);
    steady = still ? steady + 1 : ok ? 1 : 0;
    previous = ok ? quad : null;
    return { ready: steady >= 4, mrz: null };
  };
}
