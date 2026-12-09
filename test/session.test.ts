import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cancel, holdReader, readDocument } from '../src/read';
import type { NativeRead } from '../src/native';
import { chip } from './expo';
import { tlv } from './tlv';

const MRZ = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10';
const DG1 = tlv(0x61, tlv(0x5f1f, MRZ.replace('\n', '')));
const DG14 = new Uint8Array([0x6e, 0]);
const challenge = new Uint8Array(8);

const fakeChip = (read: Partial<NativeRead> = {}) => {
  chip.closed = [];
  chip.connect = async () => ({ dataGroups: { 1: DG1, 14: DG14 }, sod: new Uint8Array([0x77]), cardAccess: null, checks: { passive: 'passed', chip: 'passed' }, ...read });
  chip.activeAuth = async () => ({ status: 'passed', signature: new Uint8Array([1]) });
};

test('parsed data groups, the others raw, all raw with `raw`', async () => {
  fakeChip();
  const document = await readDocument(MRZ, async (d) => d);
  assert.equal(document.document.number, 'L898902C3');
  assert.equal(document.raw, undefined);
  assert.deepEqual(document.dataGroups, { 14: DG14 });
  assert.deepEqual(document.sod, new Uint8Array([0x77]));
  assert.deepEqual(document.checks, { passive: 'passed', chip: 'passed', active: 'not run' });
  const raw = await readDocument(MRZ, async (d) => d, { raw: true });
  assert.deepEqual(raw.dataGroups, { 1: DG1, 14: DG14 });
  assert.equal(raw.raw?.mrz.dateOfBirth, '740812');
  assert.deepEqual(chip.closed.map(([, error]) => error), [null, null]);
});

test('the key and the options reach the native side', async () => {
  fakeChip();
  const calls: unknown[][] = [];
  const connect = chip.connect;
  chip.connect = async (...args) => (calls.push(args.slice(1, 4)), connect(...args));
  await readDocument({ can: '123456' }, async () => {}, { dataGroups: [2], bacFallback: false });
  await readDocument(MRZ, async () => {});
  assert.deepEqual(calls, [
    [{ can: '123456' }, [1, 2], false],
    [{ mrz: 'L898902C3674081221204159' }, null, true],
  ]);
  await assert.rejects(readDocument(MRZ, async () => {}, { dataGroups: [17] }), /1 to 16/);
  assert.equal(calls.length, 2);
});

test('required checks reject before `use`', async () => {
  for (const check of ['passive', 'chip'] as const) {
    fakeChip({ checks: { passive: 'passed', chip: 'passed', [check]: 'not supported' } });
    let ran = false;
    await assert.rejects(readDocument(MRZ, async () => void (ran = true), { require: [check], error: 'Errore' }), { code: 'CHECK_FAILED', check });
    assert.equal(ran, false);
    assert.deepEqual(chip.closed.map(([, error]) => error), ['Errore']);
  }
  fakeChip({ checks: { passive: 'failed', chip: 'not supported' } });
  const document = await readDocument(MRZ, async (d) => d);
  assert.deepEqual(document.checks, { passive: 'failed', chip: 'not supported', active: 'not run' });
});

test('Active Authentication: status, one call at a time, required', async () => {
  fakeChip();
  let busy = false;
  const statuses = ['failed', 'passed'] as const;
  chip.activeAuth = async (_id, input) => {
    assert.equal(busy, false);
    busy = true;
    await new Promise((resolve) => setTimeout(resolve, 5));
    busy = false;
    return { status: statuses[input[0]], signature: input };
  };
  const results = await readDocument(MRZ, async ({ activeAuth, checks }) => {
    const both = await Promise.all([activeAuth(new Uint8Array(8)), activeAuth(new Uint8Array(8).fill(1))]);
    return [...both.map((r) => r.status), checks.active];
  });
  assert.deepEqual(results, ['failed', 'passed', 'passed']);

  await assert.rejects(readDocument(MRZ, async () => {}, { require: ['active'] }), { code: 'CHECK_FAILED', check: 'active' });
  await assert.rejects(readDocument(MRZ, async ({ activeAuth }) => activeAuth(new Uint8Array(8)), { require: ['active'] }), { code: 'CHECK_FAILED' });
  assert.equal(await readDocument(MRZ, async ({ activeAuth }) => (await activeAuth(new Uint8Array(8).fill(1))).status, { require: ['active'] }), 'passed');
  await assert.rejects(readDocument(MRZ, async ({ activeAuth }) => activeAuth(new Uint8Array(7))), /8 bytes/);
});

test('the challenge is copied when activeAuth is called', async () => {
  fakeChip();
  chip.activeAuth = async (_id, input) => ({ status: 'passed', signature: input });
  const signature = await readDocument(MRZ, async ({ activeAuth }) => {
    const c = new Uint8Array(8).fill(3);
    const result = activeAuth(c);
    c.fill(0);
    return (await result).signature;
  });
  assert.deepEqual(signature, new Uint8Array(8).fill(3));
});

test('steps arrive in order, native ones included', async () => {
  fakeChip();
  const connect = chip.connect;
  chip.connect = async (id, ...args) => {
    chip.emit(id, 'detected');
    chip.emit(id + 1, 'reading'); // another session's
    chip.emit(id, 'reading');
    chip.emit(id, 'authenticating'); // late
    return connect(id, ...args);
  };
  const steps: string[] = [];
  await readDocument(MRZ, async () => {}, { onStep: (step) => steps.push(step) });
  assert.deepEqual(steps, ['detected', 'reading', 'ready', 'done']);
  assert.equal(chip.listeners.size, 0);
});

test('sheet texts: defaults, overrides, done or error on close', async () => {
  fakeChip();
  const sent: object[] = [];
  const connect = chip.connect;
  chip.connect = async (id, key, dataGroups, bacFallback, messages) => (sent.push(messages), connect(id, key, dataGroups, bacFallback, messages));
  await readDocument(MRZ, async () => {}, { prompt: 'Avvicina', messages: { reading: 'Leggo…', done: 'Letto' } });
  assert.deepEqual(sent[0], {
    prompt: 'Avvicina',
    detected: 'Documento rilevato, non allontanarlo',
    authenticating: 'Accesso al chip…',
    reading: 'Leggo…',
    ready: 'Dati letti',
  });
  assert.deepEqual(chip.closed.map(([, error, done]) => [error, done]), [[null, 'Letto']]);
  chip.closed = [];
  await assert.rejects(readDocument(MRZ, async () => Promise.reject(new Error('boom'))));
  assert.deepEqual(chip.closed.map(([, error, done]) => [error, done]), [['Operazione non riuscita', null]]);
});

test('cancel closes the latest session', async () => {
  fakeChip();
  let id = 0;
  chip.connect = async (connectId) => {
    id = connectId;
    throw Object.assign(new Error('Cancelled'), { code: 'CANCELLED' });
  };
  await assert.rejects(readDocument(MRZ, async () => {}), { code: 'CANCELLED' });
  cancel();
  assert.deepEqual(chip.closed.at(-1), [id, null, null]);
});

test('holdReader: on with the first hold, off when the last is released, once each', () => {
  chip.held = [];
  const first = holdReader();
  const second = holdReader();
  first();
  first();
  assert.deepEqual(chip.held, [true]);
  second();
  assert.deepEqual(chip.held, [true, false]);
});
