import type { Bytes, DocumentDetails, PersonalDetails } from './lds';
import type { Mrz } from './mrz';
import { alignName, restoreCut } from './text';

export type Name = { surname: string; givenNames: string };

/**
 * The holder, from the MRZ and DG11; DG11 wins where both have a field. Dates are ISO 8601, reduced ('1985-03', '1985')
 * when the month or day is unknown. Places of birth, addresses and travel documents are lists of their parts.
 */
export type Holder = Name & {
  sex?: 'F' | 'M' | 'X';
  dateOfBirth?: string;
  nationality: string;
  placeOfBirth?: string[];
  address?: string[];
  personalNumber?: string;
  otherNames?: Name[];
  telephone?: string;
  profession?: string;
  title?: string;
  personalSummary?: string;
  proofOfCitizenship?: Bytes;
  otherTravelDocuments?: string[];
  custodyInformation?: string;
};

/**
 * The document, from the MRZ and DG12. `code`: the MRZ document code (P, I, ID, IR…). `optionalData`: the MRZ's, one
 * field (TD2, TD3) or two (TD1). Dates as in `Holder`; `personalizationTime` is YYYY-MM-DDThh:mm:ss.
 */
export type Document = {
  code: string;
  number: string;
  issuingState: string;
  dateOfExpiry?: string;
  optionalData: string[];
  issuingAuthority?: string;
  dateOfIssue?: string;
  otherPersons?: Name[];
  endorsements?: string;
  taxOrExitRequirements?: string;
  frontImage?: Bytes;
  rearImage?: Bytes;
  personalizationTime?: string;
  personalizationDeviceSerial?: string;
};

/**
 * `now`: for the century of MRZ dates; dates of birth are in the past, dates of expiry in this century. DG11's and DG12's
 * text is given back as the issuer meant it: letters an issuer cut to a byte are put back (see `restoreCut`), and the
 * holder's name, checked against the MRZ, is DG11's in national characters even when DG11 doesn't separate its parts
 * with '<<'.
 */
export function details(mrz: Mrz, personal: PersonalDetails = {}, more: DocumentDetails = {}, now = new Date()): { holder: Holder; document: Document } {
  const state = mrz.issuingState;
  const fix = <T extends object>(record: T): T => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, typeof v === 'string' ? restoreCut(v, state) : v])) as T;
  const fixed = (text?: string) => text && restoreCut(text, state, true);
  const { fullName, otherNames, dateOfBirth, placeOfBirth, address, otherTravelDocuments, ...holder } = personal;
  const { dateOfIssue, otherPersons, personalizationTime: time, issuingAuthority, ...document } = more;
  const mrzDate = (yymmdd: string, birth: boolean) => iso((birth && +yymmdd.slice(0, 2) > now.getFullYear() % 100 ? '19' : '20') + yymmdd);
  return {
    holder: {
      ...holderName(fixed(fullName), mrz),
      sex: (['F', 'M', 'X'] as const).find((s) => s === mrz.sex),
      dateOfBirth: iso(dateOfBirth) ?? mrzDate(mrz.dateOfBirth, true),
      nationality: mrz.nationality,
      placeOfBirth: parts(fixed(placeOfBirth)),
      address: parts(fixed(address)),
      otherNames: otherNames?.map((other) => name(fixed(other)!)),
      otherTravelDocuments: parts(fixed(otherTravelDocuments)),
      ...fix(holder),
    },
    document: {
      code: mrz.documentCode,
      number: mrz.documentNumber,
      issuingState: mrz.issuingState,
      dateOfExpiry: mrzDate(mrz.dateOfExpiry, false),
      optionalData: mrz.optionalData,
      issuingAuthority: fixed(issuingAuthority),
      dateOfIssue: iso(dateOfIssue),
      otherPersons: otherPersons?.map((other) => name(fixed(other)!)),
      personalizationTime: time && /^\d{14}$/.test(time) ? `${iso(time)}T${time.slice(8, 10)}:${time.slice(10, 12)}:${time.slice(12)}` : undefined,
      ...fix(document),
    },
  };
}

/**
 * DG11's name when it matches the MRZ's, with the letters the MRZ shows were cut put back; split as the MRZ splits it
 * when DG11 has no '<<' (MÜLLER HANS, or HANS MÜLLER). DG11's as it is with '<<' when it doesn't match (another script).
 * The MRZ's otherwise.
 */
function holderName(fullName: string | undefined, mrz: Mrz): Name {
  const fromMrz = { surname: mrz.primaryIdentifier, givenNames: mrz.secondaryIdentifier };
  if (!fullName) return fromMrz;
  const aligned = alignName(fullName, mrz.primaryIdentifier, mrz.secondaryIdentifier);
  if (fullName.includes('<<')) return name(aligned?.name ?? fullName);
  if (aligned) return { surname: words(aligned.first), givenNames: words(aligned.second) };
  const reversed = mrz.secondaryIdentifier ? alignName(fullName, mrz.secondaryIdentifier, mrz.primaryIdentifier) : null;
  if (reversed) return { surname: words(reversed.second), givenNames: words(reversed.first) };
  return fromMrz;
}

/** YYYYMMDD as ISO 8601; an unknown month or day ('<<' or 00) and what follows it are left out. */
function iso(yyyymmdd = '') {
  const all = [yyyymmdd.slice(0, 4), yyyymmdd.slice(4, 6), yyyymmdd.slice(6, 8)];
  const unknown = all.findIndex((p) => !/^\d+$/.test(p) || !+p);
  return all.slice(0, unknown < 0 ? 3 : unknown).join('-') || undefined;
}

// A comma may separate the parts of a name written without '<<'
const words = (field: string) => field.replace(/</g, ' ').replace(/^[\s,]+|[\s,]+$/g, '').replace(/\s+/g, ' ');

/** SURNAME<<GIVEN<NAMES */
function name(field: string): Name {
  const [surname, ...given] = field.split('<<');
  return { surname: words(surname), givenNames: words(given.join('<')) };
}

const parts = (field?: string) => field?.split('<').map((p) => p.trim()).filter(Boolean);
