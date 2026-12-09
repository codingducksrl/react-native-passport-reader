import type { Check, NativeRead, NativeStep } from '../src/native';

type StepListener = (event: { id: number; step: NativeStep }) => void;

/** Stands in for the document; tests set `connect` and `activeAuth`, inspect `closed`, and send native steps with `emit`. */
export const chip = {
  connect: async (_id: number, _key: object, _dataGroups: number[] | null, _bacFallback: boolean, _messages: object): Promise<NativeRead> => ({
    dataGroups: {},
    sod: new Uint8Array([0x77]),
    cardAccess: null,
    checks: { passive: 'passed', chip: 'passed' },
  }),
  activeAuth: async (_id: number, _challenge: Uint8Array): Promise<{ status: Check; signature: Uint8Array | null }> => ({ status: 'passed', signature: new Uint8Array(1) }),
  closed: [] as [number, string | null, string | null][],
  held: [] as boolean[],
  listeners: new Set<StepListener>(),
  emit: (id: number, step: NativeStep) => chip.listeners.forEach((listener) => listener({ id, step })),
};

export const requireNativeModule = () => ({
  connect: (...args: Parameters<typeof chip.connect>) => chip.connect(...args),
  activeAuth: (id: number, challenge: Uint8Array) => chip.activeAuth(id, challenge),
  close: (id: number, error: string | null, done: string | null) => void chip.closed.push([id, error, done]),
  hold: (on: boolean) => void chip.held.push(on),
  addListener: (_event: 'onStep', listener: StepListener) => {
    chip.listeners.add(listener);
    return { remove: () => chip.listeners.delete(listener) };
  },
});
