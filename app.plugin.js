const { withEntitlementsPlist, withGradleProperties, withInfoPlist } = require('expo/config-plugins');

const AIDS = ['A0000002471001']; // ICAO 9303 eMRTD application
const SELECT_IDENTIFIERS = 'com.apple.developer.nfc.readersession.iso7816.select-identifiers';
const FORMATS = 'com.apple.developer.nfc.readersession.formats';
// Both Bouncy Castle jars JMRTD depends on (bcprov, bcutil) carry these files.
const PICK_FIRSTS = 'android.packagingOptions.pickFirsts';
const BOUNCY_CASTLE_FILES = ['/META-INF/LICENSE.md', '/META-INF/versions/9/OSGI-INF/MANIFEST.MF'];

module.exports = (
  config,
  { nfcUsageDescription = 'Il chip del documento viene letto via NFC.', cameraUsageDescription = 'La fotocamera serve per fotografare il documento.' } = {},
) => {
  config = withGradleProperties(config, (c) => {
    let item = c.modResults.find((i) => i.type === 'property' && i.key === PICK_FIRSTS);
    if (!item) c.modResults.push((item = { type: 'property', key: PICK_FIRSTS, value: '' }));
    item.value = [...new Set([...item.value.split(','), ...BOUNCY_CASTLE_FILES].map((s) => s.trim()).filter(Boolean))].join(',');
    return c;
  });
  config = withEntitlementsPlist(config, (c) => {
    c.modResults[FORMATS] = [...new Set([...(c.modResults[FORMATS] ?? []), 'TAG', 'PACE'])];
    return c;
  });
  return withInfoPlist(config, (c) => {
    c.modResults.NFCReaderUsageDescription ??= nfcUsageDescription;
    c.modResults.NSCameraUsageDescription ??= cameraUsageDescription;
    c.modResults[SELECT_IDENTIFIERS] = [...new Set([...(c.modResults[SELECT_IDENTIFIERS] ?? []), ...AIDS])];
    return c;
  });
};
