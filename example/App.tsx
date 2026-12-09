import { type AccessKey, type DocumentSession, DocumentScannerHost, type Photo, cancel, readDocument, scanDocument } from '@codingducksrl/react-native-passport-reader';
import { useState } from 'react';
import { Button, Image, Platform, ScrollView, Share, Switch, Text, TextInput, View } from 'react-native';

const mono = { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 12 };

/** `123456` is a CAN, `number YYMMDD YYMMDD` the MRZ key fields, anything else the MRZ. */
const toKey = (text: string): AccessKey => {
  const t = text.trim();
  if (/^\d{6}$/.test(t)) return { can: t };
  const [documentNumber, dateOfBirth, dateOfExpiry, ...rest] = t.split(/\s+/);
  return dateOfExpiry && !rest.length && t.length < 40 ? { documentNumber, dateOfBirth, dateOfExpiry } : t;
};

function* der(b: Uint8Array, start = 0, end = b.length) {
  for (let i = start; i < end; ) {
    const tag = b[i++];
    let length = b[i++];
    if (length > 0x80) {
      const n = length - 0x80;
      length = 0;
      for (let j = 0; j < n; j++) length = length * 256 + b[i++];
    }
    yield { tag, value: b.subarray(i, i + length) };
    i += length;
  }
}

const oid = (b: Uint8Array) => {
  const parts = [Math.floor(b[0] / 40), b[0] % 40];
  for (let i = 1, v = 0; i < b.length; i++) {
    v = v * 128 + (b[i] & 0x7f);
    if (b[i] < 0x80) {
      parts.push(v);
      v = 0;
    }
  }
  return parts.join('.');
};

const BSI = '0.4.0.127.0.7.2.2.';
const CIPHERS = ['', '3DES', 'AES-128', 'AES-192', 'AES-256'];

const label = (protocol: string) => {
  if (protocol === '2.23.136.1.1.5') return 'AA';
  const [kind, mapping, cipher] = protocol.startsWith(BSI) ? protocol.slice(BSI.length).split('.').map(Number) : [];
  if (kind === 4) return `PACE ${['', 'DH-GM', 'ECDH-GM', 'DH-IM', 'ECDH-IM', '', 'ECDH-CAM'][mapping]} ${CIPHERS[cipher] ?? ''}`.trim();
  if (kind === 3) return `CA ${['', 'DH', 'ECDH'][mapping]} ${CIPHERS[cipher] ?? ''}`.trim();
  if (kind === 1) return `CA key ${['', 'DH', 'ECDH'][mapping]}`;
  return protocol;
};

/** SecurityInfos of EF.CardAccess or DG14: each protocol with its integers (version, parameter or key id) and OIDs. */
const securityInfos = (bytes: Uint8Array) => {
  let set = der(bytes).next().value!;
  if (set.tag === 0x6e) set = der(set.value).next().value!;
  return [...der(set.value)].map(({ value }) => {
    const [protocol, ...fields] = [...der(value)];
    const values = fields.flatMap((f): (number | string)[] => (f.tag === 2 ? [f.value.reduce((n, x) => n * 256 + x, 0)] : f.tag === 6 ? [oid(f.value)] : []));
    return `${label(oid(protocol.value))} ${oid(protocol.value)} [${values.join(', ')}]`;
  });
};

type Read = Omit<DocumentSession, 'activeAuth'> & { active: { status: string } };

/** What the document supports, without personal data. */
const survey = (d: Read, bacFallback: boolean) => ({
  document: `${d.document.code} ${d.document.issuingState}`,
  platform: `${Platform.OS} ${Platform.Version}`,
  bacFallback,
  checks: d.checks,
  dataGroups: Object.fromEntries(Object.entries(d.dataGroups).map(([n, b]) => [n, b!.length])),
  sod: d.sod.length,
  cardAccess: d.cardAccess && securityInfos(d.cardAccess),
  dg14: d.dataGroups[14] && securityInfos(d.dataGroups[14]),
  faces: d.faces?.map((f) => `${f.format} ${f.image.length}`),
});

const base64 = (b: Uint8Array) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join(''));

const withActiveAuth = async (d: DocumentSession): Promise<Read> => {
  const challenge = Uint8Array.from({ length: 8 }, () => Math.random() * 256);
  return { ...d, active: await d.activeAuth(challenge).catch((e) => ({ status: `${e.code}: ${e.message}` })) };
};

export default function App() {
  const [input, setInput] = useState('');
  const [bacFallback, setBacFallback] = useState(true);
  const [reading, setReading] = useState(false);
  const [status, setStatus] = useState('');
  const [result, setResult] = useState<Read>();
  const [photos, setPhotos] = useState<Photo[]>([]);

  const read = async () => {
    setResult(undefined);
    setPhotos([]);
    setReading(true);
    setStatus(Platform.OS === 'android' ? 'Hold the document to the phone' : '');
    try {
      setResult(await readDocument(toKey(input), withActiveAuth, { raw: true, bacFallback, onStep: setStatus }));
    } catch (e: any) {
      setStatus(`${e.code ?? 'Error'}: ${e.message}`);
    }
    setReading(false);
  };

  const scan = async () => {
    setResult(undefined);
    setPhotos([]);
    try {
      const scanned = await scanDocument({ read: { raw: true, bacFallback }, use: withActiveAuth, onProgress: (p) => setStatus(`${p.step}: ${p.state}`) });
      if (scanned.chip?.raw) setInput(scanned.chip.raw.mrz.lines.join('\n'));
      setPhotos(Object.values(scanned.photos));
      setResult(scanned.result);
    } catch (e: any) {
      setStatus(`${e.code ?? 'Error'}: ${e.message}`);
    }
  };

  const report = result && JSON.stringify(survey(result, bacFallback), null, 2);
  const face = result?.faces?.find((f) => f.format === 'jpeg');

  return (
    <>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 20, paddingTop: 70, gap: 12 }}>
        <TextInput
          style={[mono, { borderWidth: 1, borderColor: '#ccc', borderRadius: 6, padding: 8, minHeight: 80 }]}
          multiline
          autoCapitalize="characters"
          autoCorrect={false}
          placeholder={'CAN (123456), MRZ, or\nNUMBER YYMMDD YYMMDD (birth, expiry)'}
          value={input}
          onChangeText={setInput}
        />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Switch value={bacFallback} onValueChange={setBacFallback} />
          <Text>BAC fallback</Text>
        </View>
        {reading ? (
          <Button title="Cancel" onPress={cancel} />
        ) : (
          <>
            <Button title="Scan document" onPress={scan} />
            <Button title="Read" onPress={read} disabled={!input.trim()} />
          </>
        )}
        <Text>{status}</Text>
        {photos.map((p) => (
          <Image key={p.uri} source={{ uri: p.uri }} style={{ width: '100%', aspectRatio: p.width / p.height }} />
        ))}
        {result && (
          <>
            {face && <Image source={{ uri: `data:image/jpeg;base64,${base64(face.image)}` }} style={{ width: 120, height: 160 }} resizeMode="contain" />}
            <Text>
              {result.holder.givenNames} {result.holder.surname}
              {'\n'}
              {result.document.number} · expires {result.document.dateOfExpiry}
            </Text>
            <Text style={mono}>{JSON.stringify({ holder: result.holder, document: result.document }, (_, v) => (v instanceof Uint8Array ? `${v.length} bytes` : v), 2)}</Text>
            <Button title="Share survey" onPress={() => Share.share({ message: report! })} />
            <Text style={mono}>{report}</Text>
          </>
        )}
      </ScrollView>
      <DocumentScannerHost />
    </>
  );
}
