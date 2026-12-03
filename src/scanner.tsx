import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { DocumentCamera } from './camera';
import type { Rect } from './capture';
import { type FlowOptions, type Photo, type ScanResult, type ScanState, SIDES, type Side, hasMrz, useDocumentScan } from './flow';
import { fail } from './lds';
import Native from './native';
import { TEXTS, type Texts } from './texts';

/** The options of `useDocumentScan`, and: `showResult` (default true): show the last screen. `accent`: colour of the main buttons. `texts`: replaces any of `TEXTS`. */
export type ScanOptions<T> = FlowOptions<T> & { showResult?: boolean; accent?: string; texts?: Partial<Texts> };

const INK = '#15171A';
const INK2 = '#4A4F57';
const INK3 = '#646A73';
const BG = '#F2F3F1';
const FILL = '#E4E6E2';
const LINE = '#DADDD8';
const OK = '#1D7A46';
const OK_DARK = '#5BD68F';
const ERR = '#B4470F';
const FEED = '#2A2D31';
const DOC = '#E3E6E1';
const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });
const STEP_TEXT = { front: 'stepFront', back: 'stepBack', page: 'stepPage', chip: 'stepChip' } as const;

type Insets = { top: number; bottom: number };
type Scan = ReturnType<typeof useDocumentScan<unknown>>;
type Request = { options: ScanOptions<unknown>; settle: (result: ScanResult<unknown> | Error) => void };

let show: ((request: Request | null) => void) | null = null;
let open = false;

/** Mount once at the root of the app: `scanDocument` shows its screens here. */
export function DocumentScannerHost() {
  const [request, setRequest] = useState<Request | null>(null);
  const count = useRef(0);
  useEffect(() => {
    show = (r) => {
      if (r) count.current++;
      setRequest(r);
    };
    return () => {
      show = null;
    };
  }, []);
  if (!request) return null;
  return (
    <Modal visible animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={() => request.settle(fail('CANCELLED', 'Cancelled'))}>
      <Scanner key={count.current} {...request} />
    </Modal>
  );
}

/**
 * Photographs the document, reads its MRZ and then its chip (passports, ID cards, residence permits), or photographs a
 * driving licence, with the library's screens. Rejects with code `CANCELLED` when the user closes it. For your own
 * screens, see `useDocumentScan`.
 */
export function scanDocument<T = undefined>(options: ScanOptions<T> = {}): Promise<ScanResult<T>> {
  return new Promise((resolve, reject) => {
    if (!show) return reject(new Error('Mount <DocumentScannerHost /> first'));
    if (open) return reject(fail('BUSY', 'A scan is already open'));
    open = true;
    const settle = (result: ScanResult<unknown> | Error) => {
      if (!open) return;
      open = false;
      show?.(null);
      result instanceof Error ? reject(result) : resolve(result as ScanResult<T>);
    };
    show({ options: options as ScanOptions<unknown>, settle });
  });
}

function Scanner({ options, settle }: Request) {
  const t = { ...TEXTS, ...options.texts };
  const accent = options.accent ?? INK;
  const [insets, setInsets] = useState<Insets>({ top: 0, bottom: 0 });
  useEffect(() => void Native.insets().then(setInsets), []);
  const scan = useDocumentScan({ ...options, read: { prompt: t.chipIosTitle, ...options.read } });
  const { type, state } = scan;
  useEffect(() => {
    if (state.step === 'failed') settle(state.error);
    if (state.step === 'done' && options.showResult === false) settle(state.result);
  }, [state]);

  const close = () => settle(fail('CANCELLED', 'Cancelled'));
  const labels = scan.steps?.map((step) => t[STEP_TEXT[step]]);
  const bar = (current: number, dark = false, err = false) => <TopBar t={t} labels={labels!} current={current} dark={dark} err={err} onClose={close} />;
  const at = (side?: Side) => (side ? SIDES[type!].indexOf(side) : labels!.length - 1);

  switch (state.step) {
    case 'choose':
      return (
        <Page insets={insets}>
          <View style={{ alignItems: 'flex-end' }}>
            <Round label={t.close} onPress={close}>
              <Cross color={INK} />
            </Round>
          </View>
          <Text style={[s.h1, { marginTop: 24 }]}>{t.choose}</Text>
          <View style={s.list}>
            {(
              [
                ['id', t.chooseId, t.chooseIdHint],
                ['passport', t.choosePassport, t.choosePassportHint],
                ['licence', t.chooseLicence, t.chooseLicenceHint],
              ] as const
            ).map(([d, label, hint], i) => (
              <Pressable key={d} accessibilityRole="button" style={[s.choice, i > 0 && { borderTopWidth: 1, borderTopColor: '#E1E3DF' }]} onPress={() => scan.choose(d)}>
                <View style={{ flex: 1 }}>
                  <Text style={s.choiceTitle}>{label}</Text>
                  <Text style={s.choiceHint}>{hint}</Text>
                </View>
                <View style={s.chevron} />
              </Pressable>
            ))}
          </View>
        </Page>
      );

    case 'camera':
      return <Camera key={state.side} t={t} scan={scan} state={state} insets={insets} bar={bar(at(state.side), true)} />;

    case 'review': {
      const { side, photo, details } = state;
      return (
        <Page insets={insets}>
          {bar(at(side))}
          <Text style={[s.h1, { marginTop: 24 }]}>{t.reviewTitle}</Text>
          <Text style={s.body}>{details === undefined ? t.reviewPhotoBody : t.reviewBody}</Text>
          <View style={s.feed}>
            <Image source={{ uri: photo.uri }} style={{ width: '100%', aspectRatio: photo.width / photo.height, borderRadius: 10 }} />
          </View>
          {details !== undefined && (
            <>
              <Text style={[s.status, { color: details ? OK : ERR }]}>{details ? t.checkDigits : t.noMrz}</Text>
              {details && (
                <View style={{ marginTop: 4 }}>
                  <Row term={t.documentNumber} value={details.document.number} />
                  <Row term={t.dateOfBirth} value={day(details.holder.dateOfBirth)} />
                  <Row term={t.dateOfExpiry} value={day(details.document.dateOfExpiry)} last />
                </View>
              )}
            </>
          )}
          <View style={{ flex: 1, minHeight: 24 }} />
          <View style={{ gap: 10 }}>
            {details !== null && <Button label={t.confirm} color={accent} onPress={scan.confirm} />}
            <Button label={t.retake} onPress={scan.retake} />
            {Platform.OS === 'ios' && type === 'id' && side === 'back' && details && <Button label={t.noChip} onPress={scan.noChip} />}
          </View>
        </Page>
      );
    }

    case 'chip':
      return Platform.OS === 'ios' ? (
        <Page insets={insets}>
          {bar(at())}
          <View style={{ alignItems: 'center', marginTop: 24 }}>
            <IphoneTop />
          </View>
          <Text style={[s.h1, s.h1Small, { marginTop: 24 }]}>{t.chipIosTitle}</Text>
        </Page>
      ) : (
        <Page insets={insets}>
          {bar(at())}
          <View style={{ alignItems: 'center', marginTop: 24 }}>
            <PhoneBack />
          </View>
          <Text style={[s.h1, s.h1Small, { marginTop: 24 }]}>{t.chipTitle}</Text>
          <Text style={s.body}>{t.chipBody}</Text>
          <View style={{ marginTop: 20 }}>
            {[t.chipDetected, t.chipAuthenticating, t.chipReading, t.chipChecking].map((label, i) => {
              const now = { waiting: 0, detected: 1, authenticating: 1, reading: 2, ready: 3, done: 4 }[state.state];
              return <ChipRow key={label} label={label} state={i < now ? 'done' : i === now ? 'now' : 'next'} />;
            })}
          </View>
          <View style={{ flex: 1, minHeight: 24 }} />
          <View style={{ gap: 10 }}>
            {type === 'id' && <Button label={t.noChip} onPress={scan.noChip} />}
            <Button label={t.cancel} onPress={scan.back} />
          </View>
        </Page>
      );

    case 'error': {
      const { reason, side } = state;
      const [title, ...body] =
        reason === 'lost'
          ? [t.lostTitle, t.lostBody, t.lostHint]
          : reason === 'denied'
            ? [t.deniedTitle, t.deniedBody]
            : reason === 'nfc'
              ? [t.nfcTitle, t.nfcBody]
              : reason === 'camera'
                ? [t.cameraTitle, t.cameraBody]
                : [t.errorTitle, t.errorBody];
      return (
        <Page insets={insets}>
          {bar(at(side), false, true)}
          <Text style={[s.h1, { marginTop: 40 }]}>{title}</Text>
          {body.map((p, i) => (
            <Text key={i} style={[s.body, { marginTop: i ? 12 : 10 }]}>
              {p}
            </Text>
          ))}
          <View style={{ flex: 1, minHeight: 24 }} />
          <View style={{ gap: 10 }}>
            <Button label={t.retry} color={accent} onPress={scan.retry} />
            {type === 'id' && (reason === 'lost' || reason === 'error' || reason === 'nfc') &&<Button label={t.noChip} onPress={scan.noChip} />}
            {reason === 'camera' ? <Button label={t.settings} onPress={() => Linking.openSettings()} /> : <Button label={t.cancel} onPress={scan.back} />}
          </View>
        </Page>
      );
    }

    case 'failed':
      return null;

    case 'done': {
      if (options.showResult === false) return null;
      const { photos, holder, document, chip } = state.result;
      const thumbs = SIDES[type!].map((side) => ({ photo: photos[side]!, caption: t[STEP_TEXT[side]] }));
      const finish = <Button label={t.finish} color={accent} onPress={() => settle(state.result)} />;
      if (!holder || !document) {
        return (
          <Page insets={insets} top={56}>
            <Text style={s.h1}>{t.licenceDoneTitle}</Text>
            <Text style={s.body}>{t.licenceDoneBody}</Text>
            <Thumbs t={t} items={thumbs} />
            <View style={{ flex: 1, minHeight: 24 }} />
            {finish}
          </Page>
        );
      }
      return (
        <Page insets={insets} top={56}>
          <Text style={s.h1}>{t.doneTitle}</Text>
          {!chip && <Text style={s.body}>{t.noChipDoneBody}</Text>}
          <View style={{ marginTop: 20, flexDirection: 'row', gap: 16, alignItems: 'flex-start' }}>
            {chip && <Face image={chip.faces?.[0]?.image} />}
            <View style={{ flex: 1 }}>
              <Text style={s.name}>{titleCase(`${holder.givenNames} ${holder.surname}`.trim())}</Text>
              <Text style={[s.meta, { marginTop: 4 }]}>{type === 'passport' ? t.donePassport : t.doneId}</Text>
              <Text style={[s.meta, { marginTop: 2, fontFamily: MONO }]}>{document.number}</Text>
              {chip && <Text style={{ marginTop: 8, fontSize: 13, color: INK3 }}>{t.face}</Text>}
            </View>
          </View>
          <Rows
            title={t.personal}
            first
            rows={[
              [t.surname, holder.surname],
              [t.givenNames, holder.givenNames],
              [t.sex, holder.sex],
              [t.dateOfBirth, day(holder.dateOfBirth)],
              [t.placeOfBirth, place(holder.placeOfBirth)],
              [t.nationality, holder.nationality],
              [t.address, place(holder.address)],
              [t.personalNumber, holder.personalNumber],
            ]}
          />
          <Rows
            title={t.document}
            rows={[
              [t.number, document.number],
              [t.issuingState, document.issuingState],
              [t.issuingAuthority, document.issuingAuthority],
              [t.dateOfIssue, day(document.dateOfIssue)],
              [t.dateOfExpiry, day(document.dateOfExpiry)],
            ]}
          />
          <Thumbs t={t} items={thumbs} />
          <View style={{ flex: 1, minHeight: 24 }} />
          {finish}
        </Page>
      );
    }
  }
}

function Camera({ t, scan, state, insets, bar }: { t: Texts; scan: Scan; state: Extract<ScanState<unknown>, { step: 'camera' }>; insets: Insets; bar: ReactNode }) {
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [torch, setTorch] = useState(false);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setManual(true), 5000);
    return () => clearTimeout(timer);
  }, []);
  const { side, aspect, status } = state;
  const type = scan.type!;

  const width = size ? size.width - 48 : 0;
  const box = size && { x: 24, y: size.height * 0.423 - width / aspect / 2, width, height: width / aspect };
  const guide: Rect | undefined = box && size && [box.x / size.width, box.y / size.height, box.width / size.width, box.height / size.height];

  const read = status !== 'framing';
  const text = read ? t.shooting : hasMrz(type, side) ? (type === 'id' ? t.lookingTd1 : t.lookingTd3) : t.hold;
  const [title, body] =
    side === 'page' ? [t.pageTitle, t.pageBody] : side === 'front' ? [t.frontTitle, t.frontBody] : type === 'licence' ? [t.licenceBackTitle, t.licenceBackBody] : [t.backTitle, t.backBody];
  const corner = read ? OK_DARK : '#FFFFFF';

  return (
    <View style={{ flex: 1, backgroundColor: FEED }} onLayout={(e) => setSize(e.nativeEvent.layout)}>
      {guide && <DocumentCamera {...scan.camera(guide)} style={StyleSheet.absoluteFill} torch={torch} />}
      {box && (
        <>
          <View pointerEvents="none" style={{ position: 'absolute', left: box.x - 900, top: box.y - 900, width: box.width + 1800, height: box.height + 1800, borderWidth: 900, borderRadius: 916, borderColor: 'rgba(12, 13, 14, 0.62)' }} />
          {(['top', 'bottom'] as const).flatMap((v) =>
            (['left', 'right'] as const).map((h) => (
              <View
                key={v + h}
                pointerEvents="none"
                style={{
                  position: 'absolute',
                  width: 30,
                  height: 30,
                  [v]: (v === 'top' ? box.y : size!.height - box.y - box.height) - 3,
                  [h]: box.x - 3,
                  borderColor: corner,
                  [`border${cap(v)}Width`]: 3,
                  [`border${cap(h)}Width`]: 3,
                  [`border${cap(v)}${cap(h)}Radius`]: 16,
                }}
              />
            )),
          )}
          <Text accessibilityRole="text" accessibilityLiveRegion="polite" style={[s.cameraStatus, { top: box.y - 40, color: corner }]}>
            {text}
          </Text>
          <View style={{ position: 'absolute', left: 32, right: 32, top: box.y + box.height + 40 }}>
            <Text style={s.cameraTitle}>{title}</Text>
            <Text style={s.cameraBody}>{body}</Text>
          </View>
        </>
      )}
      <View style={{ position: 'absolute', left: 16, right: 16, top: 16 + insets.top, flexDirection: 'row', alignItems: 'flex-start', gap: 16 }}>
        <View style={{ flex: 1 }}>{bar}</View>
        <Round label={t.torch} selected={torch} dark={!torch} light={torch} onPress={() => setTorch(!torch)}>
          <Torch color={torch ? INK : '#FFFFFF'} />
        </Round>
      </View>
      {manual && (
        <Pressable accessibilityRole="button" onPress={scan.shoot} style={[s.button, s.outline, { position: 'absolute', left: 24, right: 24, bottom: 32 + insets.bottom }]}>
          <Text style={[s.buttonText, { color: '#FFFFFF' }]}>{t.shoot}</Text>
        </Pressable>
      )}
    </View>
  );
}

function TopBar({ t, labels, current, dark, err, onClose }: { t: Texts; labels: string[]; current: number; dark: boolean; err: boolean; onClose: () => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 16 }}>
      <Round label={t.close} dark={dark} onPress={onClose}>
        <Cross color={dark ? '#FFFFFF' : INK} />
      </Round>
      <View accessibilityLabel={t.steps} style={{ flex: 1, flexDirection: 'row', gap: 6, paddingTop: 12, paddingRight: 4 }}>
        {labels.map((label, i) => {
          const [bar, color] =
            i < current
              ? dark ? ['#FFFFFF', 'rgba(255, 255, 255, 0.78)'] : [INK, INK2]
              : i === current
                ? err ? [ERR, ERR] : dark ? ['#FFFFFF', '#FFFFFF'] : [INK, INK]
                : dark ? ['rgba(255, 255, 255, 0.24)', 'rgba(255, 255, 255, 0.62)'] : ['#D3D6D1', INK3];
          return (
            <View key={label} style={{ flex: 1, gap: 7 }} accessibilityState={{ selected: i === current }}>
              <View style={{ height: 3, borderRadius: 2, backgroundColor: bar }} />
              <Text numberOfLines={1} style={{ fontSize: 13, color, fontWeight: i === current ? '600' : '400' }}>
                {label}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function Page({ insets, top = 16, children }: { insets: { top: number; bottom: number }; top?: number; children: ReactNode }) {
  return (
    <ScrollView style={{ flex: 1, backgroundColor: BG }} contentContainerStyle={{ flexGrow: 1, paddingTop: top + insets.top, paddingBottom: 32 + insets.bottom, paddingHorizontal: 20 }}>
      {children}
    </ScrollView>
  );
}

function Round({ label, dark, light, selected, onPress, children }: { label: string; dark?: boolean; light?: boolean; selected?: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? undefined : { selected }}
      onPress={onPress}
      style={[s.round, { backgroundColor: light ? '#FFFFFF' : dark ? 'rgba(255, 255, 255, 0.12)' : FILL }]}
    >
      {children}
    </Pressable>
  );
}

function Button({ label, color, onPress }: { label: string; color?: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.button, { backgroundColor: color ?? FILL, opacity: pressed ? 0.85 : 1 }]}>
      <Text style={[s.buttonText, { color: color ? '#FFFFFF' : INK }]}>{label}</Text>
    </Pressable>
  );
}

function Row({ term, value, last }: { term: string; value: string; last?: boolean }) {
  return (
    <View style={[s.row, !last && { borderBottomWidth: 1, borderBottomColor: LINE }]}>
      <Text style={{ fontSize: 16, color: INK2 }}>{term}</Text>
      <Text style={{ flexShrink: 1, textAlign: 'right', fontSize: 16, fontWeight: '600', color: INK }}>{value}</Text>
    </View>
  );
}

/** A titled list of the rows that have a value. */
function Rows({ title, rows, first }: { title: string; rows: [string, string | undefined][]; first?: boolean }) {
  const shown = rows.filter((r): r is [string, string] => !!r[1]);
  if (!shown.length) return null;
  return (
    <>
      <Text style={[s.h2, { marginTop: first ? 28 : 24 }]}>{title}</Text>
      <View style={{ marginTop: 4 }}>
        {shown.map(([term, value], i) => (
          <Row key={term} term={term} value={value} last={i === shown.length - 1} />
        ))}
      </View>
    </>
  );
}

function Thumbs({ t, items }: { t: Texts; items: { photo: Photo; caption: string }[] }) {
  return (
    <>
      <Text style={[s.h2, { marginTop: 24 }]}>{t.photos}</Text>
      <View style={{ marginTop: 10, flexDirection: 'row', gap: 12 }}>
        {items.map(({ photo, caption }) => (
          <View key={caption} style={{ flex: 1, maxWidth: '50%' }}>
            <Image source={{ uri: photo.uri }} style={{ width: '100%', aspectRatio: photo.width / photo.height, borderRadius: 5 }} />
            <Text style={{ marginTop: 6, fontSize: 13, color: INK3 }}>{caption}</Text>
          </View>
        ))}
      </View>
    </>
  );
}

function Face({ image }: { image?: Uint8Array }) {
  const [uri, setUri] = useState<string>();
  useEffect(() => {
    if (image) Native.toJpeg(image).then(setUri, () => {});
  }, [image]);
  return <View style={{ width: 72, height: 92, borderRadius: 6, overflow: 'hidden', backgroundColor: '#D2D6D0' }}>{uri && <Image source={{ uri }} style={{ width: 72, height: 92 }} resizeMode="cover" />}</View>;
}

function ChipRow({ label, state }: { label: string; state: 'done' | 'now' | 'next' }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 40 }}>
      <View style={{ width: 22, height: 22, alignItems: 'center', justifyContent: 'center' }}>
        {state === 'done' ? (
          <View style={{ width: 7, height: 13, marginTop: -3, borderRightWidth: 2.6, borderBottomWidth: 2.6, borderColor: OK, transform: [{ rotate: '45deg' }] }} />
        ) : state === 'now' ? (
          <ActivityIndicator size="small" color={INK} />
        ) : (
          <View style={{ width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: '#BFC3BD' }} />
        )}
      </View>
      <Text style={{ fontSize: 16, color: state === 'done' ? INK2 : state === 'now' ? INK : INK3, fontWeight: state === 'now' ? '600' : '400' }}>{label}</Text>
    </View>
  );
}

const Cross = ({ color }: { color: string }) => (
  <View style={{ width: 18, height: 18 }}>
    {['45deg', '-45deg'].map((rotate) => (
      <View key={rotate} style={{ position: 'absolute', left: 0, top: 7.9, width: 18, height: 2.2, borderRadius: 1.1, backgroundColor: color, transform: [{ rotate }] }} />
    ))}
  </View>
);

const Torch = ({ color }: { color: string }) => (
  <View style={{ width: 20, height: 20, alignItems: 'center' }}>
    <View style={{ width: 12, height: 6, marginTop: 1, borderWidth: 1.9, borderColor: color, borderTopLeftRadius: 1.5, borderTopRightRadius: 1.5 }} />
    <View style={{ width: 7, height: 11, marginTop: -1, borderWidth: 1.9, borderColor: color, borderBottomLeftRadius: 1.5, borderBottomRightRadius: 1.5, alignItems: 'center' }}>
      <View style={{ width: 1.9, height: 3, marginTop: 1.5, backgroundColor: color }} />
    </View>
  </View>
);

const PhoneBack = () => (
  <View style={{ width: 220, height: 200 }}>
    <View style={{ position: 'absolute', left: 55, top: 2, width: 110, height: 196, borderRadius: 22, borderWidth: 2.5, borderColor: INK, backgroundColor: '#FFFFFF' }} />
    <View style={{ position: 'absolute', left: 69, top: 16, width: 30, height: 42, borderRadius: 9, borderWidth: 2, borderColor: INK }} />
    <View style={{ position: 'absolute', left: 32, top: 74, width: 156, height: 98, borderRadius: 8, borderWidth: 2.5, borderColor: INK, backgroundColor: DOC }} />
  </View>
);

const IphoneTop = () => (
  <View style={{ width: 220, height: 180, overflow: 'hidden' }}>
    <View style={{ position: 'absolute', left: 55, top: 16, width: 110, height: 180, borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: 2.5, borderColor: INK, backgroundColor: '#FFFFFF' }} />
    <View style={{ position: 'absolute', left: 32, top: 4, width: 156, height: 98, borderRadius: 8, borderWidth: 2.5, borderColor: INK, backgroundColor: DOC }} />
  </View>
);

const cap = (w: string) => w[0].toUpperCase() + w.slice(1);

const titleCase = (name: string) => name.toLowerCase().replace(/(^|[\s'-])(\S)/g, (_, a: string, b: string) => a + b.toUpperCase());

/** An ISO 8601 date, full or reduced, as DD/MM/YYYY. */
const day = (iso?: string) => iso?.split('-').reverse().join('/') ?? '';

/** ['ROMA', 'RM'] is ROMA (RM); ['VIA ROMA 1', 'ROMA', 'RM'] is VIA ROMA 1, ROMA (RM). */
const place = (parts?: string[]) => (parts && parts.length > 1 ? `${parts.slice(0, -1).join(', ')} (${parts[parts.length - 1]})` : parts?.[0]);

const s = StyleSheet.create({
  h1: { fontSize: 28, fontWeight: '700', lineHeight: 32, letterSpacing: -0.28, color: INK },
  h1Small: { fontSize: 24, lineHeight: 28 },
  h2: { fontSize: 15, fontWeight: '600', color: INK2 },
  body: { marginTop: 8, fontSize: 16, lineHeight: 23, color: INK2 },
  status: { marginTop: 18, fontSize: 15, fontWeight: '600' },
  name: { fontSize: 19, fontWeight: '600', lineHeight: 24, color: INK },
  meta: { fontSize: 15, color: INK2 },
  list: { marginTop: 28, backgroundColor: '#FFFFFF', borderRadius: 12, overflow: 'hidden' },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 },
  choiceTitle: { fontSize: 17, fontWeight: '600', lineHeight: 22, color: INK },
  choiceHint: { marginTop: 3, fontSize: 15, lineHeight: 20, color: INK2 },
  chevron: { width: 9, height: 9, marginRight: 6, borderTopWidth: 2, borderRightWidth: 2, borderColor: '#8A8F96', transform: [{ rotate: '45deg' }] },
  feed: { marginTop: 20, borderRadius: 12, backgroundColor: FEED, padding: 14 },
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 11 },
  round: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  button: { height: 52, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 17, fontWeight: '600' },
  outline: { borderWidth: 1.5, borderColor: 'rgba(255, 255, 255, 0.55)' },
  cameraStatus: { position: 'absolute', left: 24, right: 24, textAlign: 'center', fontSize: 15, fontWeight: '600' },
  cameraTitle: { textAlign: 'center', fontSize: 24, fontWeight: '700', lineHeight: 29, letterSpacing: -0.24, color: '#F2F3F1' },
  cameraBody: { marginTop: 10, textAlign: 'center', fontSize: 16, lineHeight: 23, color: '#C3C7CD' },
});
