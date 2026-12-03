/** BER-TLV with a 1-3 byte tag and a short or long length. */
export const tlv = (tag: number, ...values: (Uint8Array | string)[]) => {
  const value = Buffer.concat(values.map((v) => (typeof v === 'string' ? Buffer.from(v) : Buffer.from(v))));
  const tagBytes = tag > 0xffff ? [tag >> 16, (tag >> 8) & 0xff, tag & 0xff] : tag > 0xff ? [tag >> 8, tag & 0xff] : [tag];
  const n = value.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return new Uint8Array(Buffer.concat([Buffer.from([...tagBytes, ...length]), value]));
};
