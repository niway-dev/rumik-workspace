/** Bytes of the accepted file types, for the tests that need a real header. */

export const ascii = (text: string) => [...new TextEncoder().encode(text)];
export const u32 = (n: number) => [
  (n >>> 24) & 0xff,
  (n >>> 16) & 0xff,
  (n >>> 8) & 0xff,
  n & 0xff,
];

/** An ISO-BMFF `ftyp` box followed by `tail` bytes of "file". */
export const ftyp = (major: string, compatible: string[] = [], tail = 32): Uint8Array => {
  const body = [...ascii("ftyp"), ...ascii(major), ...u32(0), ...compatible.flatMap(ascii)];
  return Uint8Array.from([
    ...u32(body.length + 4),
    ...body,
    ...Array.from({ length: tail }, () => 0),
  ]);
};

/** An element: its id bytes, a one-byte size, and the payload. */
const el = (id: number[], payload: number[]): number[] => [
  ...id,
  0x80 | payload.length,
  ...payload,
];

/** An EBML header with the given DocType, then a Segment start. */
export const ebml = (docType: string, extra: number[] = []): Uint8Array => {
  const header = [
    ...el([0x42, 0x86], [1]), // EBMLVersion
    ...el([0x42, 0xf7], [1]), // EBMLReadVersion
    ...el([0x42, 0x82], ascii(docType)), // DocType
    ...el([0x42, 0x87], [4]), // DocTypeVersion
    ...extra,
  ];
  return Uint8Array.from([
    0x1a,
    0x45,
    0xdf,
    0xa3,
    0x80 | header.length,
    ...header,
    0x18,
    0x53,
    0x80,
    0x67,
    0x01,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
};

/** A PDF header, then padding up to `size` bytes. */
export const pdf = (size = 64): Uint8Array => {
  const out = new Uint8Array(Math.max(size, 8));
  out.set(ascii("%PDF-1.7\n"));
  return out;
};

/** `head` then zeros, `size` bytes in all. */
export const padded = (head: ArrayLike<number>, size = head.length): Uint8Array => {
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  return out;
};

/** `ftyp` header, then zeros, `size` bytes in all. */
export const mp4 = (
  size = 64,
  major = "isom",
  compatible: string[] = ["isom", "mp42"],
): Uint8Array => padded(ftyp(major, compatible, 0), size);

/** WebM header, then zeros, `size` bytes in all. */
export const webm = (size = 64): Uint8Array => padded(ebml("webm"), size);
