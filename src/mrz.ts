/** DG1 / printed MRZ fields. Dates are YYMMDD as in the MRZ; text fields have the `<` fillers removed. */
export type Mrz = {
  documentCode: string;
  issuingState: string;
  documentNumber: string;
  dateOfBirth: string;
  sex: string;
  dateOfExpiry: string;
  nationality: string;
  primaryIdentifier: string;
  secondaryIdentifier: string;
  /** One field (TD2, TD3) or two (TD1). */
  optionalData: string[];
  lines: string[];
};

/** The full MRZ (2 lines of 44 or 36 characters, or 3 of 30), its key fields, or the CAN. */
export type AccessKey = string | { documentNumber: string; dateOfBirth: string; dateOfExpiry: string } | { can: string };

const VALUES = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export const checkDigit = (field: string) =>
  String([...field].reduce((sum, c, i) => sum + Math.max(VALUES.indexOf(c), 0) * [7, 3, 1][i % 3], 0) % 10);

const text = (field: string) => field.replace(/</g, ' ').trim();

/** BAC / PACE MRZ password (ICAO 9303-11 4.3.2): document number, date of birth, date of expiry, each with its check digit. */
const mrzKey = (documentNumber: string, dateOfBirth: string, dateOfExpiry: string) =>
  [documentNumber.padEnd(9, '<'), dateOfBirth, dateOfExpiry].map((f) => f + checkDigit(f)).join('');

/** ICAO 9303 parts 4-6. `valid`: the check digits of the three key fields match. */
export function parseMrz(input: string): { mrz: Mrz; key: string; valid: boolean } {
  const s = input.replace(/\s/g, '');
  const width = ({ 90: 30, 72: 36, 88: 44 } as Record<number, number>)[s.length];
  if (!width || !/^[0-9A-Z<]+$/.test(s)) throw new Error('The MRZ has 2 lines of 44 or 36 characters, or 3 of 30');
  const lines = s.match(new RegExp(`.{${width}}`, 'g'))!;
  const [l0, l1] = lines;
  const td1 = width === 30;
  const line = td1 ? l1 : l1.slice(13);
  let [number, numberCheck] = td1 ? [l0.slice(5, 14), l0[14]] : [l1.slice(0, 9), l1[9]];
  const optional = td1 ? [l0.slice(15), l1.slice(18, 29)] : [l1.slice(28, width === 44 ? 42 : 35)];
  // TD1 and TD2: a document number longer than 9 characters continues in the optional data, followed by its check digit
  if (numberCheck === '<' && width !== 44) {
    const rest = optional[0].split('<')[0];
    number += rest.slice(0, -1);
    numberCheck = rest.slice(-1);
    optional[0] = optional[0].slice(rest.length + 1);
  }
  const [dateOfBirth, birthCheck, sex, dateOfExpiry, expiryCheck] = [line.slice(0, 6), line[6], line[7], line.slice(8, 14), line[14]];
  const name = td1 ? lines[2] : l0.slice(5);
  const primary = name.split('<<')[0];
  number = number.replace(/<+$/, '');
  return {
    mrz: {
      documentCode: text(l0.slice(0, 2)),
      issuingState: text(l0.slice(2, 5)),
      documentNumber: number,
      dateOfBirth,
      sex: text(sex),
      dateOfExpiry,
      nationality: text(td1 ? l1.slice(15, 18) : l1.slice(10, 13)),
      primaryIdentifier: text(primary),
      secondaryIdentifier: text(name.slice(primary.length + 2)),
      optionalData: optional.map(text),
      lines,
    },
    key: mrzKey(number, dateOfBirth, dateOfExpiry),
    valid: [
      [number.padEnd(9, '<'), numberCheck],
      [dateOfBirth, birthCheck],
      [dateOfExpiry, expiryCheck],
    ].every(([field, check]) => checkDigit(field) === check),
  };
}

/** What the native side gets: the MRZ password, or the CAN. Throws a plain Error before the card is touched. */
export function accessKey(key: AccessKey): { mrz: string } | { can: string } {
  if (typeof key === 'string') {
    const { key: mrz, valid } = parseMrz(key);
    if (!valid) throw new Error('Wrong MRZ check digit');
    return { mrz };
  }
  if ('can' in key) {
    if (!/^\d{6}$/.test(key.can)) throw new Error('The CAN has 6 digits');
    return { can: key.can };
  }
  const documentNumber = key.documentNumber.toUpperCase();
  if (!/^[0-9A-Z<]+$/.test(documentNumber)) throw new Error('Invalid document number');
  if (![key.dateOfBirth, key.dateOfExpiry].every((d) => /^\d{6}$/.test(d))) throw new Error('Dates are YYMMDD');
  return { mrz: mrzKey(documentNumber, key.dateOfBirth, key.dateOfExpiry) };
}
