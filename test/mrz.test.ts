import assert from 'node:assert/strict';
import { test } from 'node:test';

import { accessKey, checkDigit, parseMrz } from '../src/mrz';

// ICAO 9303 specimens (parts 4, 5 and 6)
const TD3 = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10';
const TD1 = 'I<UTOD231458907<<<<<<<<<<<<<<<\n7408122F1204159UTO<<<<<<<<<<<6\nERIKSSON<<ANNA<MARIA<<<<<<<<<<';
const TD2 = 'I<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<\nD231458907UTO7408122F1204159<<<<<<<6';

test('check digits', () => {
  assert.equal(checkDigit('L898902C3'), '6');
  assert.equal(checkDigit('740812'), '2');
  assert.equal(checkDigit('120415'), '9');
  assert.equal(checkDigit('D23145890'), '7');
});

test('TD3', () => {
  const { mrz, key, valid } = parseMrz(TD3);
  assert.equal(valid, true);
  assert.equal(key, 'L898902C3674081221204159');
  assert.deepEqual(mrz, {
    documentCode: 'P',
    issuingState: 'UTO',
    documentNumber: 'L898902C3',
    dateOfBirth: '740812',
    sex: 'F',
    dateOfExpiry: '120415',
    nationality: 'UTO',
    primaryIdentifier: 'ERIKSSON',
    secondaryIdentifier: 'ANNA MARIA',
    optionalData: ['ZE184226B'],
    lines: TD3.split('\n'),
  });
});

test('TD1 and TD2 give the same key as the three fields', () => {
  const fields = { documentNumber: 'D23145890', dateOfBirth: '740812', dateOfExpiry: '120415' };
  for (const text of [TD1, TD2]) {
    const { mrz, key, valid } = parseMrz(text);
    assert.equal(valid, true);
    assert.equal(mrz.documentNumber, 'D23145890');
    assert.equal(mrz.secondaryIdentifier, 'ANNA MARIA');
    assert.equal(key, 'D23145890774081221204159');
    assert.deepEqual(accessKey(text), accessKey(fields));
  }
  assert.deepEqual(parseMrz(TD1).mrz.optionalData, ['', '']);
});

test('a document number longer than 9 characters continues in the optional data', () => {
  const number = 'D23145890734';
  const l1 = `I<UTO${number.slice(0, 9)}<${number.slice(9)}${checkDigit(number)}`.padEnd(30, '<');
  const { mrz, key, valid } = parseMrz(`${l1}\n7408122F1204159UTO<<<<<<<<<<<6\nERIKSSON<<ANNA<MARIA<<<<<<<<<<`);
  assert.equal(valid, true);
  assert.equal(mrz.documentNumber, number);
  assert.equal(key, `${number}${checkDigit(number)}74081221204159`);
});

test('short document numbers are padded with fillers', () => {
  assert.deepEqual(accessKey({ documentNumber: 'ab12', dateOfBirth: '740812', dateOfExpiry: '120415' }), {
    mrz: `AB12<<<<<${checkDigit('AB12')}74081221204159`,
  });
});

test('input is checked before the card is touched', () => {
  assert.throws(() => accessKey(TD3.replace('C36', 'C35')), /check digit/);
  assert.throws(() => accessKey('P<UTO'), /2 lines/);
  assert.throws(() => accessKey({ can: '12345' }), /6 digits/);
  assert.throws(() => accessKey({ documentNumber: 'L898902C3', dateOfBirth: '1974-08-12', dateOfExpiry: '120415' }), /YYMMDD/);
  assert.deepEqual(accessKey({ can: '123456' }), { can: '123456' });
});
