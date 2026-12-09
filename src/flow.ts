import { useEffect, useRef, useState } from 'react';
import type { NativeSyntheticEvent } from 'react-native';

import type { DocumentCamera } from './camera';
import { type Frame, type MrzFormat, type Rect, mrzFromLines, tracker } from './capture';
import { type Document, type Holder, details } from './details';
import { fail } from './lds';
import { parseMrz } from './mrz';
import Native from './native';
import { type Chip, type DocumentSession, type ReadOptions, type Step, cancel, holdReader, readDocument } from './read';

/**
 * `id`: ID cards and residence permits; `passport`; `licence`: driving licences, photographed front and back; `photos`:
 * any other card photographed front and back, with no MRZ or chip read.
 */
export type DocumentType = 'id' | 'passport' | 'licence' | 'photos';
export type Side = 'front' | 'back' | 'page';
export type Photo = { uri: string; width: number; height: number };
export type ChipState = 'waiting' | Step;

/** What the MRZ, or the chip, says about the holder and the document. */
export type Details = { holder: Holder; document: Document };

/**
 * Each photo: `framing`, `mrz` (MRZ sides, once its check digits pass; back to `framing` if it's lost), `captured`, then
 * `confirmed` or `retake`. The chip: its steps, or `skipped` when the document has none.
 */
export type Progress = { step: Side; state: 'framing' | 'mrz' | 'captured' | 'confirmed' | 'retake' } | { step: 'chip'; state: ChipState | 'skipped' };

/**
 * `type`: the type chosen. `holder`, `document`: read from the chip, or from the MRZ when the document has none (not for
 * licences and photos). `chip`: the chip read. `result`: what `use` returned.
 */
export type ScanResult<T> = { type: DocumentType; photos: Partial<Record<Side, Photo>>; holder?: Holder; document?: Document; chip?: Chip; result?: T };

/**
 * `type`: skips the choice of document. `accept`: whether the document is the one expected, e.g. from `document.code`
 * and `document.issuingState`: `true`, or else `false` or the text to show. It runs on the MRZ photo, whose review then
 * only allows a retake, and again on the chip's MRZ, where a refusal fails the scan with `WRONG_DOCUMENT`. `read`:
 * options of `readDocument`. `use`: runs while the chip is open, as in `readDocument`; its result is `result`.
 */
export type FlowOptions<T> = {
  type?: DocumentType;
  accept?: (details: Details) => boolean | string;
  read?: Omit<ReadOptions, 'onStep'>;
  use?: (document: DocumentSession) => Promise<T>;
  onProgress?: (progress: Progress) => void;
};

/**
 * `camera` no camera access or the camera failed; `lost` the document moved away; `denied` the MRZ doesn't open the chip;
 * `nfc` NFC is off or missing; `busy` the system's NFC is busy; `timeout` iOS closed the NFC sheet after its time limit;
 * `unsupported` the chip isn't an electronic document's; `error` anything else.
 */
export type ErrorReason = 'camera' | 'lost' | 'denied' | 'nfc' | 'busy' | 'timeout' | 'unsupported' | 'error';

/**
 * - `camera`: `aspect` is the document's width / height; `status` is `mrz` once its MRZ is read (MRZ sides), `shooting`
 *   while the photo is taken.
 * - `review`: on MRZ sides, `details` is what the MRZ says, or null when it can't be read (then only `retake`).
 *   `mismatch`: `accept` refused the document, `true` or the text it gave (then only `retake`).
 * - `error`: `retry` opens the camera again (`camera`), goes to the review of the MRZ photo (`denied`) or reads the chip
 *   again; `back` goes to the review of the MRZ photo (not for `camera`).
 * - `failed`: a check in `read.require` didn't pass, `accept` refused the chip's MRZ, or `use` threw; the scan is over.
 */
export type ScanState<T> =
  | { step: 'choose' }
  | { step: 'camera'; side: Side; aspect: number; status: 'framing' | 'mrz' | 'shooting' }
  | { step: 'review'; side: Side; photo: Photo; details?: Details | null; mismatch?: true | string }
  | { step: 'chip'; state: ChipState }
  | { step: 'error'; reason: ErrorReason; side?: Side; error: Error }
  | { step: 'failed'; error: Error }
  | { step: 'done'; result: ScanResult<T> };

export const SIDES: Record<DocumentType, Side[]> = { id: ['front', 'back'], passport: ['page'], licence: ['front', 'back'], photos: ['front', 'back'] };
export const hasMrz = (type: DocumentType, side: Side) => side === 'page' || (type === 'id' && side === 'back');
export const hasChip = (type: DocumentType) => type === 'id' || type === 'passport';

// A passport's MRZ isn't an ID card's, and the other way round: the wrong one is never read
const MRZ_FORMATS: Record<DocumentType, MrzFormat[]> = { id: ['td1', 'td2'], passport: ['td3'], licence: [], photos: [] };

const REASONS: Partial<Record<string, ErrorReason>> = { TAG_LOST: 'lost', ACCESS_DENIED: 'denied', NFC_UNAVAILABLE: 'nfc', BUSY: 'busy', TIMEOUT: 'timeout', NOT_AN_EMRTD: 'unsupported' };

type Review = { state: ScanState<never>; mrz: string | null };

/**
 * The scanning flow without its screens: the app draws them from `state` and moves on with the actions. In the camera
 * step it shows `<DocumentCamera {...scan.camera(guide)} />`, which shoots by itself; `shoot` takes the photo now. Each
 * action runs once per state, so a double tap doesn't run it twice. Aborts the chip read when unmounted.
 */
export function useDocumentScan<T = undefined>(options: FlowOptions<T> = {}) {
  const latest = useRef(options);
  latest.current = options;
  const first = options.type && SIDES[options.type][0];
  const [type, setType] = useState(options.type);
  const [state, setState] = useState<ScanState<T>>(first ? cameraState(first) : { step: 'choose' });
  const [granted, setGranted] = useState(false);
  const camera = useRef<DocumentCamera>(null);
  const entry = useRef(0); // which step async results belong to
  const shot = useRef<{ busy: boolean; mrz: string | null; guide?: string; track?: ReturnType<typeof tracker> }>({ busy: false, mrz: null });
  const alive = useRef(true);
  const reading = useRef(0); // the entry of the chip read in progress, or 0
  const handled = useRef<ScanState<T> | null>(null); // the last state an action ran in
  const data = useRef<{ photos: Partial<Record<Side, Photo>>; mrz?: string; review?: Review; holder?: Holder; document?: Document; chip?: Chip; result?: T }>({ photos: {} }).current;

  useEffect(() => {
    alive.current = true;
    if (first) enter(first);
    return () => {
      alive.current = false;
      if (reading.current) cancel();
    };
  }, []);

  // Android: a document left on the phone after a failed read is read at once on retry. Only once the camera is closed:
  // some phones (Samsung) set their own reader mode while it's open, and clearing it clears any app's too
  const chipStep = state.step === 'chip' || (state.step === 'error' && state.reason !== 'camera');
  useEffect(() => (chipStep ? holdReader() : undefined), [chipStep]);

  const progress = (p: Progress) => alive.current && latest.current.onProgress?.(p);
  const go = (next: ScanState<T>) => {
    entry.current++;
    setState({ ...next }); // a new object each time, even when going back to a review: see `once`
  };
  /** Whether an action may run in this state: once, so that a second tap before the next render does nothing. */
  const once = () => {
    if (handled.current === state) return false;
    handled.current = state;
    return true;
  };
  /** Undefined when `accept` takes the document; else `true`, or the text it gave. */
  const refusal = (read: Details) => {
    const verdict = latest.current.accept?.(read) ?? true;
    return verdict === true ? undefined : verdict || true;
  };
  const setStatus = (status: 'framing' | 'mrz' | 'shooting') => setState((s) => (s.step === 'camera' ? { ...s, status } : s));
  const result = (): ScanResult<T> => ({ type: type!, photos: data.photos, holder: data.holder, document: data.document, chip: data.chip, result: data.result });

  function enter(side: Side) {
    go(cameraState(side));
    const id = entry.current;
    shot.current = { busy: false, mrz: null };
    progress({ step: side, state: 'framing' });
    Native.requestCameraPermission().then((ok) => {
      if (entry.current !== id) return;
      if (ok) setGranted(true);
      else go({ step: 'error', reason: 'camera', side, error: fail('CAMERA_DENIED', 'Camera permission not granted') });
    });
  }

  /** Props for `<DocumentCamera>` in the camera step. `guide`: where the document goes, 0..1 of the camera view. */
  function cameraProps(guide: Rect) {
    if (state.step !== 'camera') throw new Error('Not in the camera step');
    const { side, aspect } = state;
    const need = hasMrz(type!, side) ? 'mrz' : !hasChip(type!) && side === 'back' ? 'edges' : 'text';
    const current = shot.current;
    if (current.guide !== guide.join()) Object.assign(current, { guide: guide.join(), track: tracker(need, guide, MRZ_FORMATS[type!]) });
    return {
      ref: camera,
      active: granted,
      text: need !== 'edges',
      aspect,
      guide,
      onFrame: (e: NativeSyntheticEvent<Frame>) => {
        if (current.busy || shot.current !== current) return;
        const { ready, mrz } = current.track!(e.nativeEvent);
        if (mrz && !current.mrz) {
          setStatus('mrz');
          progress({ step: side, state: 'mrz' });
        } else if (!mrz && current.mrz) {
          setStatus('framing');
          progress({ step: side, state: 'framing' });
        }
        current.mrz = mrz;
        if (ready) shoot();
      },
      onCameraError: (e: NativeSyntheticEvent<{ message: string }>) => go({ step: 'error', reason: 'camera', side, error: fail('CAMERA_ERROR', e.nativeEvent.message) }),
    };
  }

  async function shoot() {
    const current = shot.current;
    if (state.step !== 'camera' || current.busy || !camera.current) return;
    const { side } = state;
    const id = entry.current;
    current.busy = true;
    setStatus('shooting');
    try {
      const photo = await camera.current.capture();
      if (entry.current !== id) return;
      progress({ step: side, state: 'captured' });
      // The photo's own MRZ first: the one seen in the preview may be another document's, framed just before
      const mrz = hasMrz(type!, side) ? (mrzFromLines(photo.lines, MRZ_FORMATS[type!]) ?? current.mrz) : undefined;
      const read = mrz === undefined ? undefined : mrz ? details(parseMrz(mrz).mrz) : null;
      const review: ScanState<never> = {
        step: 'review',
        side,
        photo: { uri: photo.uri, width: photo.width, height: photo.height },
        details: read,
        mismatch: read ? refusal(read) : undefined,
      };
      if (mrz !== undefined) data.review = { state: review, mrz };
      go(review);
    } catch {
      current.busy = false;
      setStatus(current.mrz ? 'mrz' : 'framing');
    }
  }

  async function readChip() {
    go({ step: 'chip', state: 'waiting' });
    const id = entry.current;
    progress({ step: 'chip', state: 'waiting' });
    const { read, use } = latest.current;
    let failure: unknown;
    reading.current = id;
    try {
      await readDocument(
        data.mrz!,
        async (session) => {
          try {
            // The chip's MRZ is signed: the document is checked again on it
            const mismatch = refusal({ holder: session.holder, document: session.document });
            if (mismatch !== undefined) throw fail('WRONG_DOCUMENT', mismatch === true ? 'Not the document expected' : mismatch);
            data.result = await use?.(session);
          } catch (e) {
            failure = e;
            throw e;
          }
          const { activeAuth, holder, document, ...chip } = session;
          Object.assign(data, { holder, document, chip });
        },
        {
          ...read,
          onStep: (step) => {
            if (entry.current !== id) return;
            if (alive.current) setState((s) => (s.step === 'chip' ? { step: 'chip', state: step } : s));
            progress({ step: 'chip', state: step });
          },
        },
      );
      if (alive.current && entry.current === id) go({ step: 'done', result: result() });
    } catch (e) {
      if (!alive.current || entry.current !== id) return;
      const error = e as Error & { code?: string };
      if (e === failure || error.code === 'CHECK_FAILED') return go({ step: 'failed', error });
      if (error.code === 'CANCELLED') return go(data.review!.state);
      go({ step: 'error', reason: REASONS[error.code ?? ''] ?? 'error', error });
    } finally {
      if (reading.current === id) reading.current = 0;
    }
  }

  function keep({ side, photo, details }: Extract<ScanState<T>, { step: 'review' }>) {
    data.photos[side] = photo;
    if (details) data.mrz = data.review!.mrz!;
    progress({ step: side, state: 'confirmed' });
  }

  return {
    type,
    /** The steps of the chosen document, in order. */
    steps: type && [...SIDES[type], ...(hasChip(type) ? ['chip' as const] : [])],
    state,
    camera: cameraProps,
    shoot,
    choose(next: DocumentType) {
      if (state.step !== 'choose' || !once()) return;
      setType(next);
      enter(SIDES[next][0]);
    },
    /** Keeps the photo and goes on: the next side, the chip, or done. */
    confirm() {
      if (state.step !== 'review' || state.details === null || state.mismatch || !once()) return;
      keep(state);
      const sides = SIDES[type!];
      const next = sides[sides.indexOf(state.side) + 1];
      if (next) enter(next);
      else if (!hasChip(type!)) go({ step: 'done', result: result() });
      else readChip();
    },
    /** ID cards and residence permits with no chip: done, with the MRZ's data. From the back's review, the chip, or a chip error. */
    noChip() {
      if (type !== 'id') return;
      const fromReview = state.step === 'review' && state.side === 'back' && !!state.details && !state.mismatch;
      if (!fromReview && state.step !== 'chip' && !(state.step === 'error' && state.reason !== 'camera')) return;
      if (!once()) return;
      if (state.step === 'review') keep(state);
      if (reading.current) cancel();
      Object.assign(data, details(parseMrz(data.mrz!).mrz));
      progress({ step: 'chip', state: 'skipped' });
      go({ step: 'done', result: result() });
    },
    retake() {
      if (state.step !== 'review' || !once()) return;
      progress({ step: state.side, state: 'retake' });
      enter(state.side);
    },
    retry() {
      if (state.step !== 'error' || !once()) return;
      if (state.reason === 'camera') enter(state.side!);
      else if (state.reason === 'denied') go(data.review!.state);
      else readChip();
    },
    /** Stops the chip read, or leaves a chip error, back to the review of the MRZ photo. */
    back() {
      if (state.step === 'chip') {
        if (once()) cancel();
      } else if (state.step === 'error' && state.reason !== 'camera' && once()) {
        go(data.review!.state);
      }
    },
  };
}

const cameraState = (side: Side): ScanState<never> => ({ step: 'camera', side, aspect: side === 'page' ? 1.42 : 1.586, status: 'framing' });
