import { type Document, type Holder, details } from './details';
import { type Bytes, type DocumentDetails, type Face, type PersonalDetails, dg1, dg11, dg12, dg2, fail } from './lds';
import { type AccessKey, type Mrz, accessKey } from './mrz';
import Native, { type Check } from './native';

/**
 * Progress of a session, in order: `detected` the document is on the phone; `authenticating` PACE or BAC, then Chip
 * Authentication; `reading` data groups; `ready` everything is read and checked, `use` starts; `done` `use` resolved and
 * the session is over.
 */
export type Step = 'detected' | 'authenticating' | 'reading' | 'ready' | 'done';

const STEPS: Step[] = ['detected', 'authenticating', 'reading', 'ready', 'done'];

const MESSAGES: Record<Step, string> = {
  detected: 'Documento rilevato, non allontanarlo',
  authenticating: 'Accesso al chip…',
  reading: 'Lettura dei dati…',
  ready: 'Dati letti',
  done: 'Operazione completata',
};

export type CheckName = 'passive' | 'chip' | 'active';

/**
 * `dataGroups`: the ones to read (default: all present but DG3 and DG4, which need Terminal Authentication); DG1 is always
 * read. `raw`: also return the parsed data groups as bytes, and DG1, DG11 and DG12 as stored. `bacFallback` (default true): use BAC when PACE fails or the document has no
 * PACE. `require`: reject unless these checks pass; `active` also requires `use` to call `activeAuth`. `prompt`, `error`,
 * `messages`: texts of the iOS NFC sheet while it waits for the document, when the session fails, and at each step.
 * `onStep`: called at each step, e.g. to show progress on Android, which has no NFC sheet.
 */
export type ReadOptions = {
  dataGroups?: number[];
  raw?: boolean;
  bacFallback?: boolean;
  require?: CheckName[];
  prompt?: string;
  error?: string;
  messages?: Partial<Record<Step, string>>;
  onStep?: (step: Step) => void;
};

/** DG1, DG11 and DG12 as stored: MRZ dates are YYMMDD, the others YYYYMMDD; fields keep their '<' separators. */
export type Raw = { mrz: Mrz; personalDetails?: PersonalDetails; documentDetails?: DocumentDetails };

/** What was read besides `holder` and `document`. `faces`: DG2. `dataGroups`: the other data groups read; with `raw`, all. */
export type Chip = {
  faces?: Face[];
  dataGroups: Partial<Record<number, Bytes>>;
  sod: Bytes;
  /** EF.CardAccess: the PACE protocols the document supports, when it has any. */
  cardAccess?: Bytes;
  checks: Record<CheckName, Check>;
  raw?: Raw;
};

/** A document that is read and checked, for as long as `use` runs. */
export type DocumentSession = { holder: Holder; document: Document } & Chip & {
  /** Active Authentication with an 8-byte challenge, e.g. from your server. Calls run one at a time. */
  activeAuth(challenge: Bytes): Promise<{ status: Check; signature: Bytes | null }>;
};

const PARSERS: Record<number, [string, (dg: Bytes) => unknown]> = {
  1: ['mrz', dg1],
  2: ['faces', dg2],
  11: ['personalDetails', dg11],
  12: ['documentDetails', dg12],
};

const failed = (check: CheckName) => Object.assign(fail('CHECK_FAILED', `${check} authentication did not pass`), { check });

let session = 0; // id of the latest NFC session

/**
 * Waits for the document, opens it with `key`, reads and checks it, then runs `use`, which can call `activeAuth` while
 * the NFC session is open. The session ends when `use` settles.
 */
export async function readDocument<T>(key: AccessKey, use: (document: DocumentSession) => Promise<T>, options: ReadOptions = {}): Promise<T> {
  const nativeKey = accessKey(key);
  if (options.dataGroups?.some((n) => !Number.isInteger(n) || n < 1 || n > 16)) throw new Error('Data groups are 1 to 16');
  const dataGroups = options.dataGroups && [...new Set([1, ...options.dataGroups])];
  const { prompt = "Avvicina il documento al retro dell'iPhone", error = 'Operazione non riuscita', raw = false, bacFallback = true, require = [], onStep } = options;
  const message = (s: Step) => options.messages?.[s] ?? MESSAGES[s];
  const id = ++session;
  let done = false;
  let reached = -1; // native events can arrive late: steps only move forward
  const step = (s: Step) => {
    if (STEPS.indexOf(s) <= reached) return;
    reached = STEPS.indexOf(s);
    onStep?.(s);
  };
  const subscription = onStep && Native.addListener('onStep', (event) => event.id === id && step(event.step));
  try {
    const sheet = { prompt, detected: message('detected'), authenticating: message('authenticating'), reading: message('reading'), ready: message('ready') };
    const read = await Native.connect(id, nativeKey, dataGroups ?? null, bacFallback, sheet);
    const checks: Record<CheckName, Check> = { ...read.checks, active: 'not run' };
    for (const check of ['passive', 'chip'] as const) if (require.includes(check) && checks[check] !== 'passed') throw failed(check);
    const chip: Chip = { dataGroups: {}, sod: read.sod, cardAccess: read.cardAccess ?? undefined, checks };
    const parsed: Partial<Raw> & { faces?: Face[] } = {};
    for (const [n, bytes] of Object.entries(read.dataGroups)) {
      const parser = PARSERS[Number(n)];
      if (parser) Object.assign(parsed, { [parser[0]]: parser[1](bytes) });
      if (!parser || raw) chip.dataGroups[Number(n)] = bytes;
    }
    const { mrz, personalDetails, documentDetails, faces } = parsed;
    if (!mrz) throw fail('CARD_ERROR', 'DG1 was not read');
    if (faces) chip.faces = faces;
    if (raw) chip.raw = { mrz, personalDetails, documentDetails };
    step('ready');
    let last: Promise<unknown> = Promise.resolve();
    const activeAuth = (challenge: Bytes) => {
      if (challenge.length !== 8) return Promise.reject(new Error('The challenge has 8 bytes'));
      const input = challenge.slice();
      const result = last.then(async () => {
        const r = await Native.activeAuth(id, input);
        checks.active = r.status;
        if (require.includes('active') && r.status !== 'passed') throw failed('active');
        return r;
      });
      last = result.catch(() => {});
      return result;
    };
    const result = await use({ ...details(mrz, personalDetails, documentDetails), ...chip, activeAuth });
    if (require.includes('active') && checks.active !== 'passed') throw failed('active');
    done = true;
    return result;
  } finally {
    subscription?.remove();
    Native.close(id, done ? null : error, done ? message('done') : null);
    if (done) step('done');
  }
}

/** Aborts the session in progress. */
export const cancel = () => Native.close(session, null, null);

let holders = 0;

/**
 * Android: keeps NFC reader mode on until the returned function is called, also between `readDocument` calls. A
 * document that is already on the phone when `readDocument` starts, or that stays there after a failed read, is then
 * read at once; otherwise Android keeps it and the read waits until it's moved away and back. iOS: does nothing.
 */
export function holdReader(): () => void {
  if (holders++ === 0) Native.hold(true);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--holders === 0) Native.hold(false);
  };
}
