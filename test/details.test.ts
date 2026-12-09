import assert from 'node:assert/strict';
import { test } from 'node:test';

import { details } from '../src/details';
import { parseMrz } from '../src/mrz';

const { mrz } = parseMrz('P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10');
const now = new Date(2026, 11, 3);

test('from the MRZ alone', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(details(mrz, {}, {}, now))), {
    holder: { surname: 'ERIKSSON', givenNames: 'ANNA MARIA', sex: 'F', dateOfBirth: '1974-08-12', nationality: 'UTO' },
    document: { code: 'P', number: 'L898902C3', issuingState: 'UTO', dateOfExpiry: '2012-04-15', optionalData: ['ZE184226B'] },
  });
});

test('DG11 and DG12 win, and are structured', () => {
  const { holder, document } = details(
    mrz,
    {
      fullName: 'ERIKSSON<<ANNA<MARÍA',
      otherNames: ['SVENSSON<<ANNA', 'ANNA'],
      dateOfBirth: '19740813',
      placeOfBirth: 'ZENITH<UT',
      address: 'VIA DEL PORTO 12<ZENITH<UT',
      otherTravelDocuments: 'X1<Y2',
      personalNumber: '123',
    },
    { issuingAuthority: 'COMUNE DI ZENITH', dateOfIssue: '20200101', personalizationTime: '20200101120000', otherPersons: ['ERIKSSON<<LEO'] },
    now,
  );
  assert.deepEqual([holder.surname, holder.givenNames, holder.dateOfBirth, holder.personalNumber], ['ERIKSSON', 'ANNA MARÍA', '1974-08-13', '123']);
  assert.deepEqual(holder.otherNames, [
    { surname: 'SVENSSON', givenNames: 'ANNA' },
    { surname: 'ANNA', givenNames: '' },
  ]);
  assert.deepEqual([holder.placeOfBirth, holder.address, holder.otherTravelDocuments], [['ZENITH', 'UT'], ['VIA DEL PORTO 12', 'ZENITH', 'UT'], ['X1', 'Y2']]);
  assert.deepEqual([document.issuingAuthority, document.dateOfIssue, document.personalizationTime], ['COMUNE DI ZENITH', '2020-01-01', '2020-01-01T12:00:00']);
  assert.deepEqual(document.otherPersons, [{ surname: 'ERIKSSON', givenNames: 'LEO' }]);
});

test('a DG11 name without << that the MRZ does not match leaves the MRZ name', () => {
  assert.deepEqual(Object.values(details(mrz, { fullName: 'ANNA ERIKSSON' }, {}, now).holder).slice(0, 2), ['ERIKSSON', 'ANNA MARIA']);
});

test('centuries, and unknown parts of dates', () => {
  const at = (dateOfBirth: string, dg11?: string) => details({ ...mrz, dateOfBirth }, { dateOfBirth: dg11 }, {}, now).holder.dateOfBirth;
  assert.deepEqual([at('261203'), at('270101'), at('85<<<<'), at('8503<<'), at('<<<<<<'), at('850300')], ['2026-12-03', '1927-01-01', '1985', '1985-03', undefined, '1985-03']);
  assert.equal(at('850301', '19850300'), '1985-03');
  assert.equal(details({ ...mrz, sex: '' }, {}, {}, now).holder.sex, undefined);
});
