import assert from 'node:assert/strict';
import { test } from 'node:test';

import { details } from '../src/details';
import { dg11, dg12 } from '../src/lds';
import { parseMrz } from '../src/mrz';
import { alignName, decode, restoreCut } from '../src/text';
import { tlv } from './tlv';

const bytes = (...b: number[]) => new Uint8Array(b);
const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));

const { mrz: uto } = parseMrz('P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10');
const mrzOf = (issuingState: string, primaryIdentifier: string, secondaryIdentifier: string) => ({ ...uto, issuingState, primaryIdentifier, secondaryIdentifier });

test('UTF-8 in any language comes back as it is', () => {
  for (const s of ['MÜLLER STRAẞE', 'FRANÇOISE BŒUF', 'NÚÑEZ', 'ȘTEFĂNESCU ŢĂRAN', 'ĐOKOVIĆ ŠĆŽČ', 'ЂОРЂЕВИЋ', 'ΠΑΠΑΔΟΠΟΥΛΟΣ']) {
    assert.equal(decode(new Uint8Array(Buffer.from(s))), s);
  }
});

test('a single-byte code page: ISO/IEC 8859-1, with Windows-1252 in 0x80–0x9F', () => {
  assert.equal(decode(latin1('MÜLLER GRÜßE')), 'MÜLLER GRÜßE');
  assert.equal(decode(latin1('NÚÑEZ PEÑA')), 'NÚÑEZ PEÑA');
  assert.equal(decode(latin1('FRANÇOISE')), 'FRANÇOISE');
  assert.equal(decode(bytes(0x42, 0x8c, 0x55, 0x46)), 'BŒUF');
  assert.equal(decode(bytes(0x8a, 0x49, 0x9e, 0xc9)), 'ŠIžÉ');
  // An overlong form isn't UTF-8
  assert.equal(decode(bytes(0xc0, 0xaf)), 'À¯');
});

test('NULs at the end are padding', () => {
  assert.equal(decode(bytes(0x52, 0x4f, 0x4d, 0x41, 0, 0)), 'ROMA');
});

test('letters cut to a control character come back, Romanian ones by the issuing state', () => {
  assert.equal(restoreCut('MODRI\fA', 'BIH'), 'MODRIČA');
  assert.equal(restoreCut('\x06IRI\x07', 'HRV'), 'ĆIRIć');
  assert.equal(restoreCut('\x10UR\x11A', 'SRB'), 'ĐURđA');
  assert.equal(restoreCut('\x18TEF\x03NESCU', 'ROU'), 'ȘTEFăNESCU');
  assert.equal(restoreCut('\x18TEF\x03NESCU', 'POL'), 'ĘTEFăNESCU');
});

test('letters cut to a sign come back in names, places and offices only', () => {
  assert.equal(restoreCut('`U}A', 'BIH', true), 'ŠUŽA');
  assert.equal(restoreCut('`U}A', 'BIH'), '`U}A');
});

test('the name is aligned with the MRZ, and letters cut to another letter come back', () => {
  // Š is cut to "`", š to "a"
  assert.deepEqual(alignName('`uanjar<<Ivan', 'SUSNJAR', 'IVAN'), { name: 'Šušnjar<<Ivan', first: 'Šušnjar', second: 'Ivan' });
  assert.equal(alignName('SZPKE<<ANNA', 'SZOKE', 'ANNA')?.name, 'SZŐKE<<ANNA');
  assert.equal(alignName('AUKASZEWSKI<<PIOTR', 'LUKASZEWSKI', 'PIOTR')?.name, 'ŁUKASZEWSKI<<PIOTR');
  assert.equal(alignName('VAIDA<<IOANA<MARIA', 'VAIDA', 'IOANA MARIA')?.name, 'VAIDA<<IOANA<MARIA');
  assert.equal(alignName('KAZLAUSKAITb.<<AUSRA', 'KAZLAUSKAITE', 'AUSRA'), null);
});

test('ICAO transliterations: Ä, Ö, Ü as AE, OE, UE or A, O, U; ß as SS; Đ as D or DJ', () => {
  assert.ok(alignName('MÜLLER<<JÖRG', 'MUELLER', 'JOERG'));
  assert.ok(alignName('MÜLLER<<JÖRG', 'MULLER', 'JORG'));
  assert.ok(alignName('GROß<<ANNA', 'GROSS', 'ANNA'));
  assert.ok(alignName('ĐOKOVIĆ<<NOVAK', 'DJOKOVIC', 'NOVAK'));
  assert.ok(alignName("O'BRIEN<<SEÁN", 'OBRIEN', 'SEAN'));
  assert.ok(alignName('NÚÑEZ-PEÑA<<JOSÉ', 'NUNEZ PENA', 'JOSE'));
  assert.equal(alignName('ЂОРЂЕВИЋ<<НОВАК', 'DJORDJEVIC', 'NOVAK'), null);
});

test('a cut MRZ: the rest of the name stays as DG11 has it', () => {
  assert.equal(alignName('ERIKSSON<<ANNA<MARÍA<SOFÍA', 'ERIKSSON', 'ANNA MARIA')?.name, 'ERIKSSON<<ANNA<MARÍA<SOFÍA');
});

test('details: a Bosnian document cutting its letters', () => {
  const { holder, document } = details(mrzOf('BIH', 'SUSNJAR', 'IVAN'), { fullName: '`U`NJAR<<IVAN', placeOfBirth: 'MODRI\fA<BIH', address: 'UL. \x0eUL\x07I\x07A 5<MODRI\fA' }, { issuingAuthority: 'MUP MODRI\fA' });
  assert.deepEqual([holder.surname, holder.givenNames], ['ŠUŠNJAR', 'IVAN']);
  const mixed = details(mrzOf('BIH', 'SUSNJAR', 'IVAN'), { fullName: '`uanjar<<Ivan' }).holder;
  assert.deepEqual([mixed.surname, mixed.givenNames], ['Šušnjar', 'Ivan']);
  assert.deepEqual(holder.placeOfBirth, ['MODRIČA', 'BIH']);
  assert.deepEqual(holder.address, ['UL. ĎULćIćA 5', 'MODRIČA']);
  assert.equal(document.issuingAuthority, 'MUP MODRIČA');
});

test('details: a Romanian document cutting its letters', () => {
  const { holder } = details(mrzOf('ROU', 'STEFANESCU', 'ANDREI'), { fullName: '\x18TEF\x02NESCU<<ANDREI', placeOfBirth: 'BRA\x18OV' });
  assert.deepEqual([holder.surname, holder.givenNames, holder.placeOfBirth], ['ȘTEFĂNESCU', 'ANDREI', ['BRAȘOV']]);
});

test('details: a name without "<<", in either order', () => {
  const deu = mrzOf('D', 'MUELLER', 'HANS PETER');
  for (const fullName of ['MÜLLER, HANS PETER', 'MÜLLER HANS PETER', 'HANS PETER MÜLLER']) {
    const { holder } = details(deu, { fullName });
    assert.deepEqual([holder.surname, holder.givenNames], ['MÜLLER', 'HANS PETER'], fullName);
  }
});

test('details: another script', () => {
  const srb = mrzOf('SRB', 'DJORDJEVIC', 'NOVAK');
  assert.deepEqual(Object.values(details(srb, { fullName: 'ЂОРЂЕВИЋ<<НОВАК' }).holder).slice(0, 2), ['ЂОРЂЕВИЋ', 'НОВАК']);
  // Without '<<' it can't be split: the MRZ's
  assert.deepEqual(Object.values(details(srb, { fullName: 'НОВАК ЂОРЂЕВИЋ' }).holder).slice(0, 2), ['DJORDJEVIC', 'NOVAK']);
});

test('DG11 and DG12 in Latin-1', () => {
  const personal = dg11(tlv(0x6b, tlv(0x5c, bytes(0x5f, 0x0e)), tlv(0x5f0e, latin1('MÜLLER<<JÖRG')), tlv(0x5f11, latin1('MÜNCHEN<BY'))));
  const more = dg12(tlv(0x6c, tlv(0x5c, bytes(0x5f, 0x19)), tlv(0x5f19, latin1('STADT MÜNCHEN'))));
  const { holder, document } = details(mrzOf('D', 'MUELLER', 'JOERG'), personal, more);
  assert.deepEqual([holder.surname, holder.givenNames, holder.placeOfBirth, document.issuingAuthority], ['MÜLLER', 'JÖRG', ['MÜNCHEN', 'BY'], 'STADT MÜNCHEN']);
});
