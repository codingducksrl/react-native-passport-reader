# API reference

Everything is imported from `@codingducksrl/react-native-passport-reader`. For a guide, see the [README](../README.md).

- [Config plugin](#config-plugin)
- [Scanning with the built-in screens](#scanning-with-the-built-in-screens): `scanDocument`, `DocumentScannerHost`
- [Scanning with your own screens](#scanning-with-your-own-screens): `useDocumentScan`
- [Scan result](#scan-result): `ScanResult`, `Holder`, `Document`, `toJpeg`
- [Reading the chip](#reading-the-chip): `readDocument`, `cancel`, `holdReader`
- [Camera](#camera): `DocumentCamera`, `tracker`, `mrzFromLines`, `requestCameraPermission`
- [MRZ](#mrz): `parseMrz`
- [Data as stored](#data-as-stored): `Raw`, `Mrz`, `PersonalDetails`, `DocumentDetails`
- [Texts](#texts): `TEXTS`
- [Errors](#errors)

Byte arrays are `Uint8Array` (`Bytes`).

## Config plugin

```json
["@codingducksrl/react-native-passport-reader", { "nfcUsageDescription": "…", "cameraUsageDescription": "…" }]
```

| Option                   | Default (Italian)                                     | Used for                                       |
| ------------------------ | ----------------------------------------------------- | ---------------------------------------------- |
| `nfcUsageDescription`    | `Il chip del documento viene letto via NFC.`          | iOS `NFCReaderUsageDescription`                |
| `cameraUsageDescription` | `La fotocamera serve per fotografare il documento.`   | iOS `NSCameraUsageDescription`                 |

A usage description already set in the app's config is kept.

## Scanning with the built-in screens

### `DocumentScannerHost`

A component to mount once at the root of the app. `scanDocument` shows its screens in a modal there.

### `scanDocument<T>(options?: ScanOptions<T>): Promise<ScanResult<T>>`

Runs the whole flow with the built-in screens and resolves when the user taps the last button (or when the flow ends,
with `showResult: false`). Rejects with:

- `CANCELLED` when the user closes it;
- `BUSY` when a scan is already open;
- `CHECK_FAILED` when a check in `read.require` doesn't pass;
- `WRONG_DOCUMENT` when `accept` refuses the chip's MRZ;
- the error your `use` throws.

Other problems (NFC off, document moved away, wrong MRZ…) show an error screen where the user can retry.

### `ScanOptions<T>`

`FlowOptions<T>` (see [`useDocumentScan`](#usedocumentscantoptions-flowoptionst)), and:

| Option       | Type              | Default   |                                                                       |
| ------------ | ----------------- | --------- | --------------------------------------------------------------------- |
| `showResult` | `boolean`         | `true`    | Show the summary screen. With `false`, the scan resolves right after the chip read (or the last photo, for licences and `photos`). |
| `accent`     | `string`          |           | Colour of the main buttons, with white text. By default the text colour: near black, or near white in dark mode. |
| `appearance` | `'auto' \| 'light' \| 'dark'` | `'auto'` | Light or dark screens; `auto` follows the system. The camera screen is dark in both. |
| `texts`      | `Partial<Texts>`  |           | Replaces any of the [texts](#texts).                                  |

The iOS NFC sheet shows `texts.chipIosTitle` while it waits for the document, unless `read.prompt` is set.

## Scanning with your own screens

### `useDocumentScan<T>(options?: FlowOptions<T>)`

A React hook that runs the flow of `scanDocument` without any UI. The app draws a screen for each `state.step` and calls
the actions. Unmounting the component stops a chip read in progress.

### `FlowOptions<T>`

| Option       | Type                                          |                                                                              |
| ------------ | --------------------------------------------- | ---------------------------------------------------------------------------- |
| `type`       | `DocumentType`                                | Skips the choice of document. The only way to `'photos'`.                    |
| `accept`     | `(details: Details) => boolean \| string`     | Whether the document is the one expected, e.g. from `document.code` and `document.issuingState`: `true`, or `false` or the text to show. It runs on the MRZ photo, whose review then only allows `retake`, and again on the chip's MRZ, where a refusal fails the scan with `WRONG_DOCUMENT`. |
| `read`       | `Omit<ReadOptions, 'onStep'>`                 | Options of the chip read, see [`ReadOptions`](#readoptions).                 |
| `use`        | `(session: DocumentSession) => Promise<T>`    | Runs while the chip is open, as in `readDocument`; its result is `result`.   |
| `onProgress` | `(progress: Progress) => void`                | Called at each step.                                                         |

### What the hook returns

| Field            | Type                                     |                                                                                          |
| ---------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------- |
| `state`          | `ScanState<T>`                           | Where the flow is.                                                                       |
| `type`           | `DocumentType \| undefined`              | The document chosen.                                                                     |
| `steps`          | `(Side \| 'chip')[] \| undefined`        | The steps of the chosen document, in order: `['front', 'back', 'chip']`, `['page', 'chip']`, or `['front', 'back']` for licences and `photos`. |
| `choose(type)`   |                                          | In `choose`: picks the document and opens the camera.                                    |
| `camera(guide)`  | `(guide: Rect) => DocumentCameraProps`   | In `camera`: props for `<DocumentCamera>` (with its `ref`). `guide` is where the document goes, as fractions of the camera view. The camera shoots by itself when the document fits it. |
| `shoot()`        |                                          | In `camera`: takes the photo now.                                                        |
| `confirm()`      |                                          | In `review`: keeps the photo and goes on to the next side, the chip, or `done`. Does nothing when the MRZ can't be read or `accept` refused it. |
| `retake()`       |                                          | In `review`: back to the camera for the same side.                                       |
| `noChip()`       |                                          | For ID cards and residence permits with no chip: goes to `done` with `holder` and `document` from the MRZ, no `chip`, no checks and no `use`. In the back's `review` (keeps the photo; not when the MRZ can't be read or `accept` refused it), in `chip` (stops the read) or in `error`, except `camera`. |
| `retry()`        |                                          | In `error`: opens the camera again (`camera`), goes back to the review of the MRZ photo (`denied`), or reads the chip again (the others). |
| `back()`         |                                          | In `chip`: stops the read. In `error`, except `camera`: back to the review of the MRZ photo. |

### `ScanState<T>`

| `step`      | Other fields                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------- |
| `'choose'`  |                                                                                               |
| `'camera'`  | `side: Side`, `aspect: number` (the document's width / height: 1.586 for cards, 1.42 for passport pages), `status: 'framing' \| 'mrz' \| 'shooting'` (`mrz` once the MRZ is read, on MRZ sides) |
| `'review'`  | `side: Side`, `photo: Photo`, `details?: Details \| null`: what the MRZ says on MRZ sides, `null` when it can't be read, missing on the other sides; `mismatch?: true \| string`: `accept` refused the document, with the text it gave |
| `'chip'`    | `state: ChipState`                                                                            |
| `'error'`   | `reason: ErrorReason`, `side?: Side` (camera errors), `error: Error`                           |
| `'failed'`  | `error: Error`: a check in `read.require` didn't pass, `accept` refused the chip's MRZ, or `use` threw. The scan is over. |
| `'done'`    | `result: ScanResult<T>`                                                                       |

`ErrorReason`: `camera` no camera access or the camera failed; `lost` the document moved away; `denied` the MRZ from
the photo doesn't open the chip; `nfc` NFC is off or missing; `busy` the system's NFC is busy; `timeout` iOS closed
the NFC sheet after its time limit; `unsupported` the chip isn't an electronic document's; `error` anything else, such
as malformed data.

### `Progress`

`onProgress` receives, for each photo, `{ step: Side, state }` with `state` going `'framing'` → `'mrz'` (MRZ sides,
once its check digits pass) → `'captured'` → `'confirmed'` or `'retake'`; then for the chip `{ step: 'chip', state }`
with `state` a `ChipState`, or `'skipped'` after `noChip()`.

### Types

- `DocumentType`: `'id' | 'passport' | 'licence' | 'photos'`. `id` is for ID cards and residence permits; `photos` for
  any other card, photographed front and back with nothing read.
- `Side`: `'front' | 'back' | 'page'`. ID cards, licences and `photos` have `front` and `back`; passports have `page`.
  The MRZ is on the ID card's `back` (TD1 or TD2) and on the passport's `page` (TD3): an MRZ of another format isn't
  taken.
- `Details`: `{ holder: Holder; document: Document }`.
- `ChipState`: `'waiting'` (for the document), then a [`Step`](#step).
- `Photo`: `{ uri: string; width: number; height: number }`. A JPEG file in the app's cache directory, 1600 pixels
  wide, straightened to the document's edges (or cropped to the guide when the edges aren't found), and turned the
  right way up when the document was upside down.

## Scan result

### `ScanResult<T>`

| Field      | Type                             |                                                         |
| ---------- | -------------------------------- | ------------------------------------------------------- |
| `type`     | `DocumentType`                   |                                                         |
| `photos`   | `Partial<Record<Side, Photo>>`   |                                                         |
| `holder`   | `Holder`                         | Missing for licences and `photos`. From the MRZ alone after `noChip()`. |
| `document` | `Document`                       | Missing for licences and `photos`. From the MRZ alone after `noChip()`. |
| `chip`     | `Chip`                           | The rest of the chip read. Missing for licences, `photos` and after `noChip()`. |
| `result`   | `T`                              | What `use` returned.                                    |

`holder` and `document` come from the chip: its MRZ (DG1), personal details (DG11) and document details (DG12). Where
both the MRZ and DG11 or DG12 have a field, DG11 and DG12 win.

Formats:

- Text from the chip is decoded as UTF-8, or as Windows-1252 when it isn't valid UTF-8 (some issuers write Latin-1).
  Letters some issuers cut to the low byte of their code point are put back (Bosnian Č, Š, Ž…; Romanian Ș and Ț by
  the issuing state), and in names, letters cut to another letter (š written as `a`) are put back by lining the name
  up with the MRZ's. Other text is as the document stores it.
- Dates are ISO 8601 (`'1985-03-12'`), reduced to `'1985-03'` or `'1985'` when the document leaves the day or month
  unknown (`<<` or `00`). MRZ years have two digits: dates of birth are taken in the past, dates of expiry in the 2000s.
- Countries are the codes printed on the document (`'ITA'`, `'D'`…).
- Lists of parts are the fields the chip separates with `<`: `'ROMA<RM'` is `['ROMA', 'RM']`.

### `Holder`

| Field                  | Type                    | From          |                                               |
| ---------------------- | ----------------------- | ------------- | --------------------------------------------- |
| `surname`              | `string`                | DG11, MRZ     | DG11 when its name has the `<<` separator, or lines up with the MRZ's names (either order) |
| `givenNames`           | `string`                | DG11, MRZ     | Separated by spaces                           |
| `sex`                  | `'F' \| 'M' \| 'X'`     | MRZ           | Missing when unspecified                      |
| `dateOfBirth`          | `string`                | DG11, MRZ     |                                               |
| `nationality`          | `string`                | MRZ           |                                               |
| `placeOfBirth`         | `string[]`              | DG11          |                                               |
| `address`              | `string[]`              | DG11          |                                               |
| `personalNumber`       | `string`                | DG11          | e.g. the Italian codice fiscale               |
| `otherNames`           | `Name[]`                | DG11          |                                               |
| `telephone`            | `string`                | DG11          |                                               |
| `profession`           | `string`                | DG11          |                                               |
| `title`                | `string`                | DG11          |                                               |
| `personalSummary`      | `string`                | DG11          |                                               |
| `proofOfCitizenship`   | `Bytes`                 | DG11          | An image                                      |
| `otherTravelDocuments` | `string[]`              | DG11          | Numbers of other valid travel documents       |
| `custodyInformation`   | `string`                | DG11          |                                               |

`Name`: `{ surname: string; givenNames: string }`.

### `Document`

| Field                         | Type        | From  |                                                                |
| ----------------------------- | ----------- | ----- | -------------------------------------------------------------- |
| `code`                        | `string`    | MRZ   | The document code: `P`, `I`, `ID`, `CI`, `IR`…                 |
| `number`                      | `string`    | MRZ   |                                                                |
| `issuingState`                | `string`    | MRZ   |                                                                |
| `dateOfExpiry`                | `string`    | MRZ   |                                                                |
| `optionalData`                | `string[]`  | MRZ   | One field (passports, TD2) or two (cards, TD1), as printed     |
| `issuingAuthority`            | `string`    | DG12  |                                                                |
| `dateOfIssue`                 | `string`    | DG12  |                                                                |
| `otherPersons`                | `Name[]`    | DG12  |                                                                |
| `endorsements`                | `string`    | DG12  | Endorsements and observations                                  |
| `taxOrExitRequirements`       | `string`    | DG12  |                                                                |
| `frontImage`, `rearImage`     | `Bytes`     | DG12  | Images of the document                                         |
| `personalizationTime`         | `string`    | DG12  | `'2021-03-12T10:30:00'`                                        |
| `personalizationDeviceSerial` | `string`    | DG12  |                                                                |

Fields from DG11 and DG12 are missing when the chip doesn't have them.

### `Chip`

| Field        | Type                                  |                                                                                      |
| ------------ | ------------------------------------- | ------------------------------------------------------------------------------------ |
| `faces`      | `Face[]`                              | DG2. `Face`: `{ image: Bytes; format: 'jpeg' \| 'jpeg2000' \| 'unknown' }`, the image as stored. |
| `checks`     | `Record<CheckName, Check>`            | See [checks](#checks).                                                               |
| `dataGroups` | `Partial<Record<number, Bytes>>`      | The data groups read that aren't parsed (DG1, DG2, DG11 and DG12 are); with `raw`, all of them. |
| `sod`        | `Bytes`                               | EF.SOD: the hashes of the data groups, signed by the issuer.                         |
| `cardAccess` | `Bytes`                               | EF.CardAccess: the PACE protocols the document supports, when it has any.            |
| `raw`        | `Raw`                                 | With `read.raw`: DG1, DG11 and DG12 [as stored](#data-as-stored).                    |

### `toJpeg(image: Bytes): Promise<string>`

Writes a JPEG or JPEG 2000 image, such as a face in `chip.faces`, as a JPEG file in the cache; resolves with its
`file://` URI. React Native's `<Image>` can't show JPEG 2000. Rejects with `IMAGE_UNREADABLE` for anything else.

### Checks

`CheckName`: `'passive' | 'chip' | 'active'`. `Check`: `'passed' | 'failed' | 'not supported' | 'not run'`.

- `passive`: every data group read has its hash in the SOD, and the SOD's signature verifies with the certificate it
  carries. The certificate isn't checked against the issuing country's CSCA: do that on your server with `sod`.
- `chip`: Chip Authentication (or PACE-CAM): the chip holds the private key matching the public key in DG14 (or
  EF.CardSecurity), so it's not a copy.
- `active`: Active Authentication: the chip signed your challenge with the private key matching DG15. `'not run'`
  until `activeAuth` is called.

## Reading the chip

### `readDocument<T>(key, use, options?): Promise<T>`

Waits for the document, opens its chip with `key`, reads and checks it, then calls `use` with the session. The NFC
session stays open until the promise `use` returns settles; `readDocument` resolves with its result.

```ts
const signature = await readDocument(mrz, async (session) => {
  const { signature } = await session.activeAuth(challenge);
  return signature;
});
```

### `AccessKey`

- `string`: the whole MRZ, 2 lines of 44 or 36 characters or 3 of 30, with or without line breaks;
- `{ documentNumber: string; dateOfBirth: string; dateOfExpiry: string }`: dates as `YYMMDD`;
- `{ can: string }`: the 6-digit Card Access Number. Works only with documents that have PACE.

Throws before reading when the key is malformed or the MRZ's check digits are wrong.

### `ReadOptions`

| Option        | Type                             | Default                                         |                                                                 |
| ------------- | -------------------------------- | ----------------------------------------------- | --------------------------------------------------------------- |
| `dataGroups`  | `number[]`                       | all present but DG3 and DG4                     | The data groups to read, 1 to 16. DG1 is always read. DG3 and DG4 (fingerprints, iris) need Terminal Authentication, which isn't supported. |
| `raw`         | `boolean`                        | `false`                                         | Also return DG1, DG2, DG11 and DG12 as bytes in `dataGroups`, and DG1, DG11 and DG12 as stored in `raw`. |
| `bacFallback` | `boolean`                        | `true`                                          | Use BAC when PACE fails or the document has no PACE.            |
| `require`     | `CheckName[]`                    | `[]`                                            | Reject with `CHECK_FAILED` unless these checks pass. `active` also requires `use` to call `activeAuth`. |
| `prompt`      | `string`                         | `Avvicina il documento al retro dell'iPhone`    | iOS NFC sheet, while it waits for the document.                 |
| `messages`    | `Partial<Record<Step, string>>`  | Italian                                         | iOS NFC sheet, at each step.                                    |
| `error`       | `string`                         | `Operazione non riuscita`                       | iOS NFC sheet, when the read fails.                             |
| `onStep`      | `(step: Step) => void`           |                                                 | Called at each step, e.g. to show progress on Android, which has no NFC sheet. |

### `Step`

In order: `'detected'` the document is on the phone; `'authenticating'` PACE or BAC, then Chip Authentication;
`'reading'` the data groups; `'ready'` everything is read and checked, `use` starts; `'done'` `use` resolved and the
session is over.

### `DocumentSession`

What `use` receives: `holder`, `document` and every field of [`Chip`](#chip), plus:

- `activeAuth(challenge: Bytes): Promise<{ status: Check; signature: Bytes | null }>`: Active Authentication with an
  8-byte challenge, e.g. from your server. `signature` is the chip's response. Calls run one at a time.

### `cancel()`

Stops the chip read in progress; it rejects with `CANCELLED`.

### `holdReader(): () => void`

Android: keeps NFC reader mode on until the returned function is called, also between `readDocument` calls. Android
finds a document once, until it's moved away, and a reader mode turned on while one is on the phone only takes effect
after: while held, a document put on the phone before `readDocument` starts, or left there after a failed read, is
kept and read at once. Call it while a screen asks for the document, not while the camera is open: some phones
(Samsung) set their own reader mode then, and clearing it clears yours. Holds are counted: reader mode goes off with
the last release. iOS: does nothing. The built-in screens hold it on the chip and error screens.

## Camera

### `<DocumentCamera>`

The back camera, which finds the document's edges and reads text in the guide on each frame. Takes `ViewProps` and:

| Prop            | Type                                                      |                                                                 |
| --------------- | --------------------------------------------------------- | --------------------------------------------------------------- |
| `active`        | `boolean`                                                 | The camera runs only while true. Ask for camera access first.   |
| `guide`         | `Rect`                                                    | Where the document goes.                                        |
| `aspect`        | `number`                                                  | The document's width / height, default 1.586 (ID-1 card). 1.42 for a passport page. |
| `text`          | `boolean`                                                 | Read text, on frames and photos.                                |
| `torch`         | `boolean`                                                 |                                                                 |
| `onFrame`       | `(event: { nativeEvent: Frame }) => void`                 | About 6 times a second.                                         |
| `onCameraError` | `(event: { nativeEvent: { message: string } }) => void`   |                                                                 |

Method, through a ref: `capture(): Promise<CapturedPhoto>`. A JPEG in the cache, 1600 pixels wide with the `aspect`
ratio, straightened to the document's edges, or cropped to the guide when the edges aren't found, and turned round when
its text reads far better upside down. Edges tilted more than 30° in the view aren't taken.

- `Rect`: `[x, y, width, height]`, as fractions of the view.
- `Frame`: `{ quad: number[] | null; lines: string[] }`. `quad` is the document's corners (top left, top right, bottom
  right, bottom left, as x, y pairs, fractions of the view), `null` when there's no document in the guide. `lines` is
  the text in the guide and a 10% margin around it, top to bottom (with `text`).
- `CapturedPhoto`: `{ uri: string; width: number; height: number; lines: string[] }`. `lines` is the text in the photo
  (with `text`).

### `tracker(need, guide: Rect, formats?: MrzFormat[]): (frame: Frame) => { ready: boolean; mrz: string | null }`

Decides when to take the photo, from frames. `need`:

- `'edges'`: the document is steady in the guide (covering at least half of it) for 4 frames;
- `'text'`: the same, with text on it, so it's in focus;
- `'mrz'`: the same valid MRZ is read 3 times, with no other MRZ in between.

`mrz` is the last valid MRZ read (with `'mrz'`), or `null`; it's forgotten after 18 frames without one, about 3
seconds. `formats` (default all): the MRZ formats taken, `MrzFormat` being `'td1' | 'td2' | 'td3'`.

### `mrzFromLines(lines: string[], formats?: MrzFormat[]): string | null`

The MRZ among lines of text from OCR, when its check digits (composite included) pass and its format is one of
`formats` (default all). It fixes common OCR mistakes (spaces for `<`, `O` for `0` in numbers, fewer of the fillers
that end a line, when at least 3 are left). The lines of the result are separated by `\n`.

### `requestCameraPermission(): Promise<boolean>`

Asks for camera access if needed; `true` when granted.

## MRZ

### `parseMrz(input: string): { mrz: Mrz; key: string; valid: boolean }`

Parses an MRZ (2 lines of 44 or 36 characters, or 3 of 30; whitespace is ignored). `valid`: the check digits of the
document number, date of birth and date of expiry match. `key`: the BAC key built from those fields. Throws when the
input isn't an MRZ.

## Data as stored

`Raw` (in `chip.raw`, with `read.raw`): `{ mrz: Mrz; personalDetails?: PersonalDetails; documentDetails?: DocumentDetails }`.

### `Mrz`

`documentCode`, `issuingState`, `documentNumber`, `dateOfBirth` (`YYMMDD`), `sex`, `dateOfExpiry` (`YYMMDD`),
`nationality`, `primaryIdentifier`, `secondaryIdentifier`, `optionalData: string[]`, `lines: string[]`. Text fields
have their `<` fillers turned into spaces and trimmed.

### `PersonalDetails` (DG11)

`fullName`, `otherNames: string[]`, `personalNumber`, `dateOfBirth` (`YYYYMMDD`), `placeOfBirth`, `address`,
`telephone`, `profession`, `title`, `personalSummary`, `proofOfCitizenship: Bytes`, `otherTravelDocuments`,
`custodyInformation`. Fields keep the chip's `<` separators. Text is decoded (UTF-8, else Windows-1252) but not
otherwise repaired.

### `DocumentDetails` (DG12)

`issuingAuthority`, `dateOfIssue` (`YYYYMMDD`), `otherPersons: string[]`, `endorsements`, `taxOrExitRequirements`,
`frontImage: Bytes`, `rearImage: Bytes`, `personalizationTime` (`YYYYMMDDhhmmss`), `personalizationDeviceSerial`.

## Texts

`TEXTS` has every text of the built-in screens, in Italian; `Texts` is its type. Pass any of them in
`scanDocument({ texts })`.

| Screen         | Keys                                                                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every screen   | `close`, `steps` (accessibility label of the step bar), `stepFront`, `stepBack`, `stepPage`, `stepChip`                                                                     |
| Choice         | `choose`, `chooseId`, `chooseIdHint`, `choosePassport`, `choosePassportHint`, `chooseLicence`, `chooseLicenceHint`                                                          |
| Camera         | `torch`, `hold`, `shooting`, `lookingTd1`, `lookingTd3`, `frontTitle`, `frontBody`, `backTitle`, `backBody`, `pageTitle`, `pageBody`, `licenceBackTitle`, `licenceBackBody`, `photosBackBody`, `shoot` |
| Review         | `reviewTitle`, `reviewBody`, `reviewPhotoBody`, `checkDigits`, `noMrz`, `wrongDocument` (when `accept` gives no text), `documentNumber`, `dateOfBirth`, `dateOfExpiry`, `confirm`, `retake`, `noChip` (iOS) |
| Chip           | `chipTitle`, `chipBody`, `chipHint` (Android, after 10 s), `chipIosTitle`, `chipDetected`, `chipAuthenticating`, `chipReading`, `chipChecking`, `cancel`, `noChip` (Android) |
| Summary        | `doneTitle`, `doneId`, `donePassport`, `face`, `personal`, `surname`, `givenNames`, `sex`, `placeOfBirth`, `nationality`, `address`, `personalNumber`, `document`, `number`, `issuingState`, `issuingAuthority`, `dateOfIssue`, `photos`, `finish`, `licenceDoneTitle`, `licenceDoneBody`, `photosDoneTitle`, `noChipDoneBody` |
| Errors         | `retry`, `cancel`, `noChip`, `settings`, `lostTitle`, `lostBody`, `lostHint`, `deniedTitle`, `deniedBody`, `nfcTitle`, `nfcBody`, `busyTitle`, `busyBody`, `timeoutTitle`, `timeoutBody`, `unsupportedTitle`, `unsupportedBody`, `errorTitle`, `errorBody`, `cameraTitle`, `cameraBody` |

The summary screen also uses `dateOfBirth` and `dateOfExpiry`. The iOS NFC sheet's step messages aren't screen texts:
set them with `read.messages`.

## Errors

Errors are `Error`s with a `code`; see the [table in the README](../README.md#errors). `CHECK_FAILED` errors also have
`check`: the `CheckName` that didn't pass. `WRONG_DOCUMENT` errors have the text `accept` gave as their message.
