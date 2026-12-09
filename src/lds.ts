import { type Mrz, parseMrz } from './mrz';
import { decode as text } from './text';

export type Bytes = Uint8Array;

declare const TextDecoder: new () => { decode(bytes: Bytes): string };

export const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

export type Face = { image: Bytes; format: 'jpeg' | 'jpeg2000' | 'unknown' };

/** DG11 (ICAO 9303-10 4.7.11). Dates are YYYYMMDD. */
export type PersonalDetails = Partial<{
  fullName: string;
  otherNames: string[];
  personalNumber: string;
  dateOfBirth: string;
  placeOfBirth: string;
  address: string;
  telephone: string;
  profession: string;
  title: string;
  personalSummary: string;
  proofOfCitizenship: Bytes;
  otherTravelDocuments: string;
  custodyInformation: string;
}>;

/** DG12 (ICAO 9303-10 4.7.12). Dates are YYYYMMDD, `personalizationTime` YYYYMMDDhhmmss. */
export type DocumentDetails = Partial<{
  issuingAuthority: string;
  dateOfIssue: string;
  otherPersons: string[];
  endorsements: string;
  taxOrExitRequirements: string;
  frontImage: Bytes;
  rearImage: Bytes;
  personalizationTime: string;
  personalizationDeviceSerial: string;
}>;

type Tlv = { tag: number; value: Bytes; end: number };

const tlv = (b: Bytes, i = 0): Tlv => {
  let tag = b[i++];
  if ((tag & 0x1f) === 0x1f) do tag = tag * 256 + b[i]; while (b[i++] & 0x80);
  let length = b[i++];
  if (length & 0x80) {
    const n = length & 0x7f;
    length = 0;
    for (let k = 0; k < n; k++) length = length * 256 + b[i++];
  }
  if (!(i + length <= b.length)) throw fail('CARD_ERROR', 'Malformed data group');
  return { tag, value: b.subarray(i, i + length), end: i + length };
};

const list = (b: Bytes) => {
  const out: Tlv[] = [];
  for (let i = 0; i < b.length; i = out[out.length - 1].end) out.push(tlv(b, i));
  return out;
};

/** The value of a data group: inside its outer tag. */
const content = (dg: Bytes) => list(tlv(dg).value);

const utf8 = (b: Bytes) => new TextDecoder().decode(b);

// Some documents encode dates as BCD rather than ASCII digits
const date = (b: Bytes) => (/^\d+$/.test(utf8(b)) ? utf8(b) : Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''));

function fields<T>(dg: Bytes, texts: Record<number, keyof T>, dates: Record<number, keyof T>, binary: Record<number, keyof T>, others: [keyof T, number]): T {
  const out: Record<string, unknown> = {};
  for (const { tag, value } of content(dg)) {
    if (tag in texts) out[texts[tag] as string] = text(value);
    else if (tag in dates) out[dates[tag] as string] = date(value);
    else if (tag in binary) out[binary[tag] as string] = value;
    else if (tag === 0xa0) out[others[0] as string] = list(value).filter((t) => t.tag === others[1]).map((t) => text(t.value));
  }
  return out as T;
}

export const dg1 = (dg: Bytes): Mrz => {
  const mrz = content(dg).find((t) => t.tag === 0x5f1f);
  if (!mrz) throw fail('CARD_ERROR', 'DG1 has no MRZ');
  return parseMrz(utf8(mrz.value)).mrz;
};

export const dg11 = (dg: Bytes) =>
  fields<PersonalDetails>(
    dg,
    {
      0x5f0e: 'fullName',
      0x5f10: 'personalNumber',
      0x5f11: 'placeOfBirth',
      0x5f42: 'address',
      0x5f12: 'telephone',
      0x5f13: 'profession',
      0x5f14: 'title',
      0x5f15: 'personalSummary',
      0x5f17: 'otherTravelDocuments',
      0x5f18: 'custodyInformation',
    },
    { 0x5f2b: 'dateOfBirth' },
    { 0x5f16: 'proofOfCitizenship' },
    ['otherNames', 0x5f0f],
  );

export const dg12 = (dg: Bytes) =>
  fields<DocumentDetails>(
    dg,
    { 0x5f19: 'issuingAuthority', 0x5f1b: 'endorsements', 0x5f1c: 'taxOrExitRequirements', 0x5f56: 'personalizationDeviceSerial' },
    { 0x5f26: 'dateOfIssue', 0x5f55: 'personalizationTime' },
    { 0x5f1d: 'frontImage', 0x5f1e: 'rearImage' },
    ['otherPersons', 0x5f1a],
  );

const u16 = (b: Bytes, i: number) => b[i] * 0x100 + b[i + 1];
const u32 = (b: Bytes, i: number) => u16(b, i) * 0x10000 + u16(b, i + 2);

/** ISO/IEC 19794-5 facial records; any other biometric data block is returned whole, as `unknown`. */
const faces = (block: Bytes): Face[] => {
  if (utf8(block.subarray(0, 4)) !== 'FAC\0') return [{ image: block, format: 'unknown' }];
  const out: Face[] = [];
  for (let n = u16(block, 12), i = 14; n > 0; n--) {
    const length = u32(block, i);
    const info = i + 20 + 8 * u16(block, i + 4); // facial information, then 8-byte feature points
    if (!(info + 12 <= i + length && i + length <= block.length)) throw fail('CARD_ERROR', 'Malformed DG2');
    out.push({ image: block.subarray(info + 12, i + length), format: (['jpeg', 'jpeg2000'] as const)[block[info + 1]] ?? 'unknown' });
    i += length;
  }
  return out;
};

export const dg2 = (dg: Bytes): Face[] =>
  content(dg)
    .filter((t) => t.tag === 0x7f61)
    .flatMap((group) => list(group.value).filter((t) => t.tag === 0x7f60))
    .flatMap((instance) => list(instance.value).filter((t) => t.tag === 0x5f2e || t.tag === 0x7f2e))
    .flatMap((block) => faces(block.value));
