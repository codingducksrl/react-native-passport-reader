# @codingducksrl/react-native-passport-reader

Read passports, identity cards and residence permits in React Native: photograph the document, read its MRZ with the
camera, open its chip over NFC, check that it's genuine and get the holder's data. Italian driving licences are
photographed too.

- **Ready-made screens**: `scanDocument()` runs the whole flow: choice of document, photos with automatic capture, MRZ
  check, chip reading, summary. Texts are in Italian and every one can be replaced.
- **Your own screens**: `useDocumentScan()` runs the same flow without any UI, so you draw every screen.
- **Just the chip, or just the camera**: `readDocument()` reads a chip from an MRZ or CAN you already have;
  `<DocumentCamera>` straightens photos of documents and reads their text.
- **Chip checks**: PACE or BAC, Chip Authentication, Passive Authentication, and Active Authentication with your own
  challenge.

Works with documents that follow ICAO 9303 (eMRTDs), such as the Italian CIE.

## Requirements

- Expo SDK 58 or later, in a [development build](https://docs.expo.dev/develop/development-builds/introduction/): the
  library has native code, so it doesn't run in Expo Go.
- iOS 16.4 or later; Android. The phone needs NFC to read chips.
- A real phone: simulators and emulators have no NFC, and no camera.

## Installation

```sh
npx expo install @codingducksrl/react-native-passport-reader
```

Add the config plugin to `app.json`, with the texts iOS shows when it asks for NFC and camera access:

```json
{
  "expo": {
    "plugins": [
      [
        "@codingducksrl/react-native-passport-reader",
        {
          "nfcUsageDescription": "The document's chip is read over NFC.",
          "cameraUsageDescription": "The camera is used to photograph the document."
        }
      ]
    ]
  }
}
```

Both texts are optional; they default to Italian. Then rebuild the app (`npx expo prebuild`, or `npx expo run:ios` /
`npx expo run:android`, or an EAS build).

The plugin sets up:

- **iOS**: the NFC reader entitlement (`TAG` and `PACE` formats), the eMRTD application identifier
  (`A0000002471001`) and the two usage descriptions. Your App ID needs the NFC Tag Reading capability.
- **Android**: packaging options for the Bouncy Castle libraries the chip reader uses. The `NFC` and `CAMERA`
  permissions come with the library.

## Scanning a document

Mount `DocumentScannerHost` once at the root of the app, then call `scanDocument()` from anywhere:

```tsx
import { DocumentScannerHost, scanDocument } from '@codingducksrl/react-native-passport-reader';

export default function App() {
  return (
    <>
      <Home />
      <DocumentScannerHost />
    </>
  );
}

async function scan() {
  try {
    const { type, photos, holder, document, chip } = await scanDocument();
    // type: 'id' | 'passport' | 'licence' | 'photos'
    // photos.front, photos.back (ID cards, licences, photos) or photos.page (passports)
  } catch (e) {
    if (e.code !== 'CANCELLED') throw e;
  }
}
```

The screens open in a modal:

1. **Choice of document**: ID card or residence permit, passport, or driving licence. Pass `type` to skip it.
2. **Photos**: the front and back of a card, or the passport's data page. Each photo is taken automatically once the
   document is steady and in focus (on MRZ sides, once the MRZ reads correctly three times). After 5 seconds the user
   can also shoot by hand.
3. **Review**: the user checks the photo. On MRZ sides the screen shows the document number, date of birth and expiry
   read from it, and lets the user go on only when the check digits are right (and `accept`, if you pass it, takes the
   document).
4. **Chip**: the user holds the document to the phone. On iOS this is the system NFC sheet; on Android the screen shows
   each step, and after 10 seconds without a document suggests moving it away and back. For ID cards and residence
   permits with no chip, the user taps "Il documento non ha il chip" (on iOS, on the back's review) and goes on to the
   summary.
5. **Summary**: the holder's data, the face from the chip and the photos. Pass `showResult: false` to skip it, for
   example when your app shows its own.

Driving licences have no chip: their flow is the two photos and the summary. So is `type: 'photos'`, for any other
card to photograph without reading anything (it isn't in the choice: pass it as `type`).

"Annulla" on the chip screen, and on an error screen, goes back to the review of the MRZ photo, where the user can
retake it or go on to the chip again. The X at the top, on the screens with no "Annulla", closes the scan.

### The result

```ts
{
  type: 'id',
  photos: {
    front: { uri: 'file:///…/front.jpg', width: 1600, height: 1009 },
    back: { uri: 'file:///…/back.jpg', width: 1600, height: 1009 },
  },
  holder: {
    surname: 'ROSSI',
    givenNames: 'MARIO LUCA',
    sex: 'M',
    dateOfBirth: '1985-03-12',
    nationality: 'ITA',
    placeOfBirth: ['ZENITH', 'UT'],
    address: ['VIA DEL PORTO 12', 'ZENITH', 'UT'],
    personalNumber: 'RSSMRL85C12Z999X',
  },
  document: {
    code: 'CI',
    number: 'CA00000AA',
    issuingState: 'ITA',
    dateOfExpiry: '2031-03-12',
    issuingAuthority: 'COMUNE DI ZENITH',
    dateOfIssue: '2021-03-12',
    optionalData: ['', ''],
  },
  chip: {
    faces: [{ image: Uint8Array, format: 'jpeg2000' }],
    checks: { passive: 'passed', chip: 'passed', active: 'not supported' },
    dataGroups: { 14: Uint8Array },
    sod: Uint8Array,
  },
}
```

- `photos` are JPEGs in the app's cache directory, straightened to the document's edges and turned the right way up
  when the document was upside down. Move or delete them when you're done.
- `holder` and `document` combine the MRZ with the chip's personal details (DG11) and document details (DG12). Where
  both have a field, the chip's DG11 and DG12 win: they can have accents and aren't shortened (see
  [Special characters](#special-characters)). Dates are ISO 8601, shortened to `'1985-03'` or `'1985'` when the document leaves the day or month unknown.
  Countries are the codes printed on the document (`'ITA'`, `'D'`…). Places and addresses are lists of their parts, as
  the chip stores them.
- `chip.faces` are the photos stored on the chip, as stored: often JPEG 2000, which React Native's `<Image>` can't show.
  `toJpeg(face.image)` writes one as a JPEG file and returns its URI.
- `holder`, `document` and `chip` are missing for driving licences and `type: 'photos'`. For documents with no chip, `holder` and
  `document` come from the MRZ alone and `chip` is missing.

See the [API reference](docs/API.md) for every field.

### Special characters

The MRZ only has the letters A to Z: names there are transliterated (Ä is `AE` or `A`, ß `SS`, Đ `D` or `DJ`, Ș `S`).
A document with no chip, or read with `noChip()`, can only give those.

The chip's DG11 and DG12 are meant to be UTF-8, and the library returns German, French, Spanish, Romanian, Polish,
Hungarian, Balkan, Greek or Cyrillic letters as they are. It also repairs what some issuers write instead:

- text in Latin-1 or Windows-1252 (not valid UTF-8) is decoded as such;
- letters past Latin-1 cut to the low byte of their code point (Bosnia and Herzegovina writes Č as a control
  character) are put back, Romanian Ș and Ț by the issuing state;
- in names, letters cut to another letter (š written as `a`) are put back by lining the name up with the MRZ's; the
  same alignment splits a DG11 name written without `<<` into surname and given names.

A single-byte encoding other than Latin-1 or Windows-1252 (such as ISO 8859-2) can't be told apart from them, and a
place or address with a letter cut to another letter can't be repaired, having no MRZ to line up with.

### Options

```ts
await scanDocument({
  type: 'passport', // skips the choice of document
  accept: ({ document }) => document.issuingState === 'ITA' || 'Serve un passaporto italiano', // true, false or the text to show
  read: { require: ['passive', 'chip'] }, // options of the chip read, see readDocument
  use: async (session) => {}, // runs while the chip is open; its result is `result`
  onProgress: (progress) => {}, // { step: 'front' | 'back' | 'page' | 'chip', state }
  showResult: false, // skips the summary screen
  accent: '#0B57D0', // colour of the main buttons
  appearance: 'dark', // 'auto' (the system's, default), 'light' or 'dark'
  texts: { finish: 'Done' }, // replaces any built-in text
});
```

### Texts

The screens are in Italian. Pass `texts` to replace any of them; the exported `TEXTS` has every key with its default:

```ts
import { scanDocument } from '@codingducksrl/react-native-passport-reader';

await scanDocument({
  texts: {
    choose: 'Which document do you want to use?',
    chooseId: 'ID card or residence permit',
    // …
  },
});
```

## Checking that a document is genuine

`chip.checks` says what the chip proved:

| Check     | What it means                                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `passive` | The data read has the hashes the issuer signed (in the SOD), and the signature verifies with the certificate the SOD carries.                           |
| `chip`    | The chip holds the private key matching the public key the issuer signed (Chip Authentication, or PACE-CAM): it's not a copy of another chip's data.   |
| `active`  | The chip signed a challenge with the key in DG15 (Active Authentication). Runs only when you call `activeAuth`.                                         |

Each is `'passed'`, `'failed'`, `'not supported'` (the document doesn't have it) or `'not run'`.

The library doesn't check the SOD's certificate against the issuing country's CSCA certificate. To trust the data,
send `chip.sod` to your server and verify it there against the CSCA master list. Read with `read: { raw: true }` to
get every data group's bytes as well.

To reject documents that fail a check, pass `require`. The scan then fails with `CHECK_FAILED`:

```ts
await scanDocument({ read: { require: ['passive', 'chip'] } });
```

The user can still say an ID card or residence permit has no chip: then the scan resolves with no `chip`, no checks run
and `use` isn't called. Reject such results if your app needs the chip.

For Active Authentication, get a random 8-byte challenge from your server and sign it while the chip is open:

```ts
const { result } = await scanDocument({
  read: { require: ['active'] },
  use: async (session) => {
    const challenge = await fetchChallenge(); // Uint8Array(8), from your server
    const { signature } = await session.activeAuth(challenge);
    return signature; // verify it on your server with the public key in chip.dataGroups[15]
  },
});
```

## Your own screens

`useDocumentScan` runs the same flow as `scanDocument`, with no UI. Draw a screen for each `state.step` and move on with
the actions:

```tsx
import { DocumentCamera, type Rect, useDocumentScan } from '@codingducksrl/react-native-passport-reader';
import { Button, StyleSheet, View, useWindowDimensions } from 'react-native';

function Scanner({ onDone }) {
  const scan = useDocumentScan({ read: { require: ['passive', 'chip'] } });
  const view = useWindowDimensions(); // the camera fills the screen here
  const { state } = scan;

  switch (state.step) {
    case 'choose':
      return <Choose onPick={scan.choose} />; // 'id' | 'passport' | 'licence'

    case 'camera': {
      // Where the document goes, as fractions of the camera view: x, y, width, height.
      const height = (0.9 * view.width) / state.aspect / view.height;
      const guide: Rect = [0.05, 0.4 - height / 2, 0.9, height];
      return (
        <View style={{ flex: 1 }}>
          <DocumentCamera {...scan.camera(guide)} style={StyleSheet.absoluteFill} />
          <Frame guide={guide} found={state.status !== 'framing'} />
          <Button title="Shoot" onPress={scan.shoot} />
        </View>
      );
    }

    case 'review':
      // state.details: what the MRZ says (MRZ sides), or null when it can't be read
      return <Review photo={state.photo} details={state.details} onConfirm={scan.confirm} onRetake={scan.retake} />;

    case 'chip':
      return <HoldToPhone state={state.state} onCancel={scan.back} />;

    case 'error':
      return <Problem reason={state.reason} onRetry={scan.retry} onBack={scan.back} />;

    case 'failed':
      return <Rejected error={state.error} />;

    case 'done':
      return <Summary result={state.result} onFinish={() => onDone(state.result)} />;
  }
}
```

- `camera(guide)` gives the props for `<DocumentCamera>`. The camera shoots by itself when the document fits the guide;
  `shoot()` takes the photo now.
- `state.status` in the camera step: `'framing'`, `'mrz'` once the MRZ is read, `'shooting'` while the photo is taken.
- `scan.steps` lists the steps of the chosen document, for a progress bar.
- `error` steps can be retried: `reason` is `'camera'`, `'lost'` (the document moved away), `'denied'` (the MRZ doesn't
  open the chip), `'nfc'` (NFC is off or missing) or `'error'`. `failed` is final.
- Unmounting the component stops a chip read in progress.

## Reading only the chip

When you already have the MRZ, its key fields or the CAN, read the chip with `readDocument`:

```ts
import { readDocument } from '@codingducksrl/react-native-passport-reader';

const document = await readDocument(
  { documentNumber: 'CA00000AA', dateOfBirth: '850312', dateOfExpiry: '310312' },
  async (session) => session, // runs while the chip is open
  { require: ['passive', 'chip'], onStep: (step) => console.log(step) },
);
// document.holder, document.document, document.faces, document.checks, …
```

The key can be:

- the whole MRZ, as printed (lines separated by newlines or not);
- `{ documentNumber, dateOfBirth, dateOfExpiry }`, dates as `YYMMDD`;
- `{ can }`, the 6-digit Card Access Number printed on some documents (PACE only).

On iOS the system NFC sheet shows `prompt` and a message for each step; pass `prompt`, `messages` and `error` to change
them. Android has no sheet: use `onStep` to show progress. `cancel()` stops the read in progress.

On Android, a document already on the phone when the read starts is only found once it's moved away and back. While a
screen asks for the document, call `holdReader()` and the release function it returns when the screen goes: reader
mode stays on in between, and a document put on the phone early, or left there after a failed read, is read at once.
Not while the camera is open: some phones (Samsung) set their own reader mode then, and clearing it clears yours. The
built-in screens hold it on the chip and error screens.

## Using only the camera

`<DocumentCamera>` shows the back camera, finds the document's edges and reads text in the guide on each frame.
`capture()` takes a photo straightened to the document's edges:

```tsx
import { DocumentCamera, type Rect, mrzFromLines, requestCameraPermission, tracker } from '@codingducksrl/react-native-passport-reader';
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet } from 'react-native';

const guide: Rect = [0.05, 0.3, 0.9, 0.36]; // x, y, width, height, as fractions of the view

function Camera({ onPhoto }) {
  const camera = useRef<DocumentCamera>(null);
  const shooting = useRef(false);
  const track = useMemo(() => tracker('mrz', guide), []); // 'edges' | 'text' | 'mrz'
  const [granted, setGranted] = useState(false);
  useEffect(() => void requestCameraPermission().then(setGranted), []);

  return (
    <DocumentCamera
      ref={camera}
      active={granted}
      text
      aspect={1.586} // ID-1 card; 1.42 for a passport page
      guide={guide}
      onFrame={async (e) => {
        const { ready, mrz } = track(e.nativeEvent);
        if (!ready || shooting.current) return;
        shooting.current = true;
        const photo = await camera.current!.capture(); // { uri, width, height, lines }
        onPhoto(photo, mrz ?? mrzFromLines(photo.lines));
      }}
      style={StyleSheet.absoluteFill}
    />
  );
}
```

`tracker` decides when to shoot: `'edges'` once the document is steady in the guide, `'text'` once it also has text on
it (it's in focus), `'mrz'` once the same valid MRZ is read three times. `mrzFromLines` finds a valid MRZ among lines of
text.

## Errors

Errors have a `code`:

| Code                                       | When                                                                                   |
| ------------------------------------------ | -------------------------------------------------------------------------------------- |
| `CANCELLED`                                | The user closed the scan or the NFC sheet, or you called `cancel()`.                   |
| `BUSY`                                     | A scan is already open, or the system's NFC is busy.                                   |
| `CHECK_FAILED`                             | A check in `require` didn't pass. The error has `check`: `'passive'`, `'chip'` or `'active'`. |
| `ACCESS_DENIED`                            | The MRZ or CAN doesn't open the chip.                                                  |
| `TAG_LOST`                                 | The document moved away from the phone during the read.                                |
| `TIMEOUT`                                  | iOS closed the NFC sheet after its time limit.                                         |
| `NFC_UNAVAILABLE`                          | The phone has no NFC, or it's turned off.                                              |
| `NOT_AN_EMRTD`                             | The card isn't an electronic travel document.                                          |
| `CARD_ERROR`                               | The chip's data is malformed.                                                          |
| `WRONG_DOCUMENT`                           | `accept` refused the chip's MRZ. The message is the text `accept` gave, if any.        |
| `IMAGE_UNREADABLE`                         | `toJpeg` got neither a JPEG nor a JPEG 2000 image.                                     |
| `CAMERA_DENIED`, `CAMERA_ERROR`            | No camera access, or the camera failed (`useDocumentScan` error states).               |
| `CAPTURE_FAILED`                           | The photo couldn't be taken or saved.                                                  |

With the built-in screens, the user can retry most of these on an error screen. `scanDocument` only rejects with
`CANCELLED`, `BUSY`, `CHECK_FAILED`, `WRONG_DOCUMENT`, or an error thrown by your `use` (and a plain error when `DocumentScannerHost`
isn't mounted).

## Data and privacy

The library's own code sends nothing over the network: photos and chip data stay on the phone unless your app sends
them. Photos are written to the app's cache directory. On Android, Google ML Kit, which reads the text, runs on the
phone but may send Google diagnostics and usage metrics; see
[ML Kit's data disclosure](https://developers.google.com/ml-kit/android-data-disclosure). See also
[SECURITY.md](SECURITY.md).

## License

MIT, see [LICENSE](LICENSE). `ios/NFCPassportReader` is derived from
[NFCPassportReader](https://github.com/AndyQ/NFCPassportReader) (MIT), whose licence is in that folder.

The library depends on JMRTD (LGPL) and Bouncy Castle on Android, Google ML Kit text recognition and OpenCV on Android,
and OpenSSL on iOS. Check their licences for your app.
