# Security

## Reporting a vulnerability

Email **info@codingduck.it** with what you found and how to reproduce it. Please don't open a public issue for a
vulnerability.

## How the library handles personal data

- The library's own code sends nothing over the network. Photos, MRZ and chip data stay on the phone, in memory and in
  the files below, unless your app sends them somewhere.
- Photos are JPEG files in the app's cache directory. Delete them when you no longer need them.
- On Android, text recognition uses Google ML Kit. It runs on the phone, but ML Kit may send Google diagnostics and
  usage metrics: see [ML Kit's data disclosure](https://developers.google.com/ml-kit/android-data-disclosure).

## What the checks prove

`chip.checks` reports Passive, Chip and Active Authentication; see the [README](README.md#checking-that-a-document-is-genuine).

The library does **not** check the SOD's signing certificate against the issuing country's CSCA certificate. A
`passive: 'passed'` means the data matches the SOD and the SOD's signature matches the certificate inside it, which a
forger could have made. Before trusting a document, send `chip.sod` (and the data groups, read with `read.raw`) to your
server and verify the certificate chain there against the CSCA master list. Verify Active Authentication signatures on
your server too, with challenges your server generated.
