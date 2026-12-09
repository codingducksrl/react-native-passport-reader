import { requireNativeModule } from 'expo';

/** `not run`: Active Authentication only, until `activeAuth` is called. */
export type Check = 'passed' | 'failed' | 'not supported' | 'not run';

/** Steps only the native side sees. */
export type NativeStep = 'detected' | 'authenticating' | 'reading';

/** iOS NFC sheet texts: `prompt` while waiting for the document, then one per step. */
export type NativeMessages = { prompt: string; detected: string; authenticating: string; reading: string; ready: string };

export type NativeRead = {
  /** Raw data groups by number. */
  dataGroups: Record<string, Uint8Array>;
  sod: Uint8Array;
  /** EF.CardAccess, when the document has one (PACE documents). */
  cardAccess: Uint8Array | null;
  checks: { passive: Check; chip: Check };
};

type PassportReaderModule = {
  /**
   * Waits for the document, runs PACE (or BAC, with `bacFallback` when PACE fails or isn't supported), Chip Authentication
   * and Passive Authentication, and reads `dataGroups` (null: all present in EF.COM but DG3 and DG4). NFC session `id` stays
   * open for `activeAuth`.
   */
  connect(id: number, key: { mrz: string } | { can: string }, dataGroups: number[] | null, bacFallback: boolean, messages: NativeMessages): Promise<NativeRead>;
  /** Active Authentication in session `id` with an 8-byte challenge; `signature` is the chip's response. */
  activeAuth(id: number, challenge: Uint8Array): Promise<{ status: Check; signature: Uint8Array | null }>;
  /** Ends every session up to `id`. iOS shows `error` in the NFC sheet, or else `done` next to its checkmark. */
  close(id: number, error: string | null, done: string | null): void;
  /**
   * Android: while on, NFC reader mode stays on between sessions, and a document found with no session waiting is kept
   * for the next one. iOS: does nothing.
   */
  hold(on: boolean): void;
  addListener(event: 'onStep', listener: (event: { id: number; step: NativeStep }) => void): { remove(): void };
  /** Asks for camera access when not asked yet; true when granted. */
  requestCameraPermission(): Promise<boolean>;
  /** Writes a JPEG or JPEG 2000 image as a JPEG file in the cache; its file:// URI. */
  toJpeg(image: Uint8Array): Promise<string>;
  /** Safe area of the screen, in points or dp. */
  insets(): Promise<{ top: number; bottom: number }>;
};

export default requireNativeModule<PassportReaderModule>('PassportReader');
