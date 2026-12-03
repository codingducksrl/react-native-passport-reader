import { useEffect, useRef, useState } from 'react';
import type { NativeSyntheticEvent } from 'react-native';

import type { DocumentCamera } from './camera';
import { type Frame, type Rect, mrzFromLines, tracker } from './capture';
import { type Document, type Holder, details } from './details';
import { fail } from './lds';
import { parseMrz } from './mrz';
import Native from './native';
import { type Chip, type DocumentSession, type ReadOptions, type Step, cancel, readDocument } from './read';

export type DocumentType = 'id' | 'passport' | 'licence';
export type Side = 'front' | 'back' | 'page';
export type Photo = { uri: string; width: number; height: number };
export type ChipState = 'waiting' | Step;

/**
 * Each photo: `framing`, `mrz` (MRZ sides, once its check digits pass), `captured`, then `confirmed` or `retake`. The chip:
 * its steps, or `skipped` when the document has none.
 */
export type Progress = { step: Side; state: 'framing' | 'mrz' | 'captured' | 'confirmed' | 'retake' } | { step: 'chip'; state: ChipState | 'skipped' };

/**
 * `holder`, `document`: read from the chip, or from the MRZ when the document has none (not for licences). `chip`: the chip
 * read. `result`: what `use` returned.
 */
export type ScanResult<T> = { type: DocumentType; photos: Partial<Record<Side, Photo>>; holder?: Holder; document?: Document; chip?: Chip; result?: T };

/**
 * `type`: skips the choice of document. `read`: options of `readDocument`. `use`: runs while the chip is open, as in
 * `readDocument`; its result is `result`.
 */
export type FlowOptions<T> = {
  type?: DocumentType;
  read?: Omit<ReadOptions, 'onStep'>;
  use?: (document: DocumentSession) => Promise<T>;
  onProgress?: (progress: Progress) => void;
};

/**
 * - `camera`: `aspect` is the document's width / height; `status` is `mrz` once its MRZ is read (MRZ sides), `shooting`
 *   while the photo is taken.
 * - `review`: on MRZ sides, `details` is what the MRZ says, or null when it can't be read (then only `retake`).
 * - `error`: `retry` opens the camera again (`camera`), goes to the review of the MRZ photo (`denied`) or reads the chip
 *   again; `back` goes to the review of the MRZ photo (not for `camera`).
 * - `failed`: a check in `read.require` didn't pass, or `use` threw; the scan is over.
 */
export type ScanState<T> =
  | { step: 'choose' }
  | { step: 'camera'; side: Side; aspect: number; status: 'framing' | 'mrz' | 'shooting' }
  | { step: 'review'; side: Side; photo: Photo; details?: { holder: Holder; document: Document } | null }
  | { step: 'chip'; state: ChipState }
  | { step: 'error'; reason: 'camera' | 'lost' | 'denied' | 'nfc' | 'error'; side?: Side; error: Error }
  | { step: 'failed'; error: Error }
  | { step: 'done'; result: ScanResult<T> };

export const SIDES: Record<DocumentType, Side[]> = { id: ['front', 'back'], passport: ['page'], licence: ['front', 'back'] };
export const hasMrz = (type: DocumentType, side: Side) => side === 'page' || (type === 'id' && side === 'back');

type Review = { state: ScanState<never>; mrz: string | null };

/**
 * The scanning flow without its screens: the app draws them from `state` and moves on with the actions. In the camera
 * step it shows `<DocumentCamera {...scan.camera(guide)} />`, which shoots by itself; `shoot` takes the photo now. Aborts
 * the chip read when unmounted.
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
  const reading = useRef(false);
  const data = useRef<{ photos: Partial<Record<Side, Photo>>; mrz?: string; review?: Review; holder?: Holder; document?: Document; chip?: Chip; result?: T }>({ photos: {} }).current;

  useEffect(() => {
    alive.current = true;
    if (first) enter(first);
    return () => {
      alive.current = false;
      if (reading.current) cancel();
    };
  }, []);

  const progress = (p: Progress) => alive.current && latest.current.onProgress?.(p);
  const go = (next: ScanState<T>) => {
    entry.current++;
    setState(next);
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
    const need = hasMrz(type!, side) ? 'mrz' : type === 'licence' && side === 'back' ? 'edges' : 'text';
    const current = shot.current;
    if (current.guide !== guide.join()) Object.assign(current, { guide: guide.join(), track: tracker(need, guide) });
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
      const mrz = hasMrz(type!, side) ? (current.mrz ?? mrzFromLines(photo.lines)) : undefined;
      const review: ScanState<never> = {
        step: 'review',
        side,
        photo: { uri: photo.uri, width: photo.width, height: photo.height },
        details: mrz === undefined ? undefined : mrz ? details(parseMrz(mrz).mrz) : null,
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
    reading.current = true;
    try {
      await readDocument(
        data.mrz!,
        async (session) => {
          try {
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
      const reason = { TAG_LOST: 'lost', CARD_ERROR: 'lost', ACCESS_DENIED: 'denied', NFC_UNAVAILABLE: 'nfc' } as const;
      go({ step: 'error', reason: reason[error.code as keyof typeof reason] ?? 'error', error });
    } finally {
      reading.current = false;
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
    steps: type && [...SIDES[type], ...(type === 'licence' ? [] : ['chip' as const])],
    state,
    camera: cameraProps,
    shoot,
    choose(next: DocumentType) {
      if (state.step !== 'choose') return;
      setType(next);
      enter(SIDES[next][0]);
    },
    /** Keeps the photo and goes on: the next side, the chip, or done. */
    confirm() {
      if (state.step !== 'review' || state.details === null) return;
      keep(state);
      const sides = SIDES[type!];
      const next = sides[sides.indexOf(state.side) + 1];
      if (next) enter(next);
      else if (type === 'licence') go({ step: 'done', result: result() });
      else readChip();
    },
    /** ID cards and residence permits with no chip: done, with the MRZ's data. From the back's review, the chip, or a chip error. */
    noChip() {
      if (type !== 'id') return;
      if (state.step === 'review' && state.side === 'back' && state.details) keep(state);
      else if (state.step !== 'chip' && !(state.step === 'error' && state.reason !== 'camera')) return;
      if (reading.current) cancel();
      Object.assign(data, details(parseMrz(data.mrz!).mrz));
      progress({ step: 'chip', state: 'skipped' });
      go({ step: 'done', result: result() });
    },
    retake() {
      if (state.step !== 'review') return;
      progress({ step: state.side, state: 'retake' });
      enter(state.side);
    },
    retry() {
      if (state.step !== 'error') return;
      if (state.reason === 'camera') enter(state.side!);
      else if (state.reason === 'denied') go(data.review!.state);
      else readChip();
    },
    /** Stops the chip read, or leaves a chip error, back to the review of the MRZ photo. */
    back() {
      if (state.step === 'chip') cancel();
      else if (state.step === 'error' && state.reason !== 'camera') go(data.review!.state);
    },
  };
}

const cameraState = (side: Side): ScanState<never> => ({ step: 'camera', side, aspect: side === 'page' ? 1.42 : 1.586, status: 'framing' });
