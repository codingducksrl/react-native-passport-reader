import assert from 'node:assert/strict';
import { test } from 'node:test';

import { dg1, dg11, dg12, dg2 } from '../src/lds';
import { tlv } from './tlv';

const TD3 = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<L898902C36UTO7408122F1204159ZE184226B<<<<<10';

test('DG1', () => {
  const mrz = dg1(tlv(0x61, tlv(0x5f1f, TD3)));
  assert.equal(mrz.documentNumber, 'L898902C3');
  assert.equal(mrz.lines.length, 2);
});

/** ISO/IEC 19794-5 record with one face: header, facial information, `points` feature points, image information, image. */
const facRecord = (image: Uint8Array, type: number, points = 0) => {
  const info = Buffer.alloc(20 + 8 * points + 12);
  info.writeUInt32BE(info.length + image.length, 0);
  info.writeUInt16BE(points, 4);
  info[20 + 8 * points + 1] = type;
  const header = Buffer.alloc(14);
  header.write('FAC\x00010\x00', 0, 'latin1');
  header.writeUInt32BE(14 + info.length + image.length, 8);
  header.writeUInt16BE(1, 12);
  return new Uint8Array(Buffer.concat([header, info, image]));
};

const dg2Of = (...blocks: [number, Uint8Array][]) =>
  tlv(0x75, tlv(0x7f61, tlv(0x02, new Uint8Array([blocks.length])), ...blocks.map(([tag, block]) => tlv(0x7f60, tlv(0xa1, tlv(0x80, new Uint8Array([1, 1]))), tlv(tag, block)))));

test('DG2: images as stored, with their format', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const jp2 = new Uint8Array(300).fill(7);
  const faces = dg2(dg2Of([0x5f2e, facRecord(jpeg, 0, 2)], [0x5f2e, facRecord(jp2, 1)], [0x7f2e, new Uint8Array([1, 2, 3, 4])]));
  assert.deepEqual(faces, [
    { image: jpeg, format: 'jpeg' },
    { image: jp2, format: 'jpeg2000' },
    { image: new Uint8Array([1, 2, 3, 4]), format: 'unknown' },
  ]);
  assert.throws(() => dg2(dg2Of([0x5f2e, facRecord(jpeg, 0).slice(0, 40)])), { code: 'CARD_ERROR' });
});

test('DG11', () => {
  const details = dg11(
    tlv(
      0x6b,
      tlv(0x5c, new Uint8Array([0x5f, 0x0e, 0x5f, 0x2b, 0x5f, 0x11, 0xa0, 0x5f, 0x16])),
      tlv(0x5f0e, 'ROSSI<<NICOLÒ'),
      tlv(0xa0, tlv(0x02, new Uint8Array([2])), tlv(0x5f0f, 'A'), tlv(0x5f0f, 'B')),
      tlv(0x5f2b, new Uint8Array([0x19, 0x74, 0x08, 0x12])),
      tlv(0x5f11, 'ROMA<RM'),
      tlv(0x5f16, new Uint8Array([9, 9])),
    ),
  );
  assert.deepEqual(details, {
    fullName: 'ROSSI<<NICOLÒ',
    otherNames: ['A', 'B'],
    dateOfBirth: '19740812',
    placeOfBirth: 'ROMA<RM',
    proofOfCitizenship: new Uint8Array([9, 9]),
  });
});

test('DG12', () => {
  const details = dg12(
    tlv(0x6c, tlv(0x5c, new Uint8Array([0x5f, 0x19])), tlv(0x5f19, 'COMUNE DI ROMA'), tlv(0x5f26, '20200101'), tlv(0x5f55, '20200101120000'), tlv(0x5f1d, new Uint8Array([1]))),
  );
  assert.deepEqual(details, {
    issuingAuthority: 'COMUNE DI ROMA',
    dateOfIssue: '20200101',
    personalizationTime: '20200101120000',
    frontImage: new Uint8Array([1]),
  });
});

test('truncated data groups are card errors', () => {
  assert.throws(() => dg1(tlv(0x61, tlv(0x5f1f, TD3)).slice(0, 20)), { code: 'CARD_ERROR' });
  assert.throws(() => dg1(tlv(0x61, tlv(0x5f02, 'x'))), { code: 'CARD_ERROR' });
});
