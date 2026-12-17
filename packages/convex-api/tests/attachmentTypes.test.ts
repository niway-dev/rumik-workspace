import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_TYPES,
  CONVEX_VIDEO_MAX_BYTES,
  SNIFF_BYTES,
  cleanFileName,
  contentDisposition,
  detectFileType,
  maxBytesFor,
  maxUploadBytes,
} from "../convex/lib/attachmentFiles";

const MiB = 1024 * 1024;
const ascii = (text: string) => [...new TextEncoder().encode(text)];
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];

/** An ISO-BMFF `ftyp` box followed by `tail` bytes of "file". */
const ftyp = (major: string, compatible: string[] = [], tail = 32): Uint8Array => {
  const body = [...ascii("ftyp"), ...ascii(major), ...u32(0), ...compatible.flatMap(ascii)];
  return Uint8Array.from([...u32(body.length + 4), ...body, ...new Array<number>(tail).fill(0)]);
};

/** An element: its id bytes, a one-byte size, and the payload. */
const el = (id: number[], payload: number[]): number[] => [
  ...id,
  0x80 | payload.length,
  ...payload,
];

/** An EBML header with the given DocType, then a Segment start. */
const ebml = (docType: string, extra: number[] = []): Uint8Array => {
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

describe("AC7: the type comes from the bytes", () => {
  it("accepts MP4 by an allowed major or compatible brand", () => {
    expect(detectFileType(ftyp("isom", ["isom", "iso2", "avc1", "mp41"]))).toBe("video/mp4");
    expect(detectFileType(ftyp("mp42"))).toBe("video/mp4");
    expect(detectFileType(ftyp("M4V "))).toBe("video/mp4");
    // An unknown major brand is fine when a compatible brand is allowed.
    expect(detectFileType(ftyp("XXXX", ["mp42"]))).toBe("video/mp4");
  });

  it("accepts QuickTime (MOV) by the `qt  ` brand", () => {
    expect(detectFileType(ftyp("qt  ", ["qt  "]))).toBe("video/quicktime");
  });

  it("refuses the ISO-BMFF files that are not video: AVIF, HEIF, an unknown brand", () => {
    expect(detectFileType(ftyp("avif", ["avif", "mif1", "miaf"]))).toBeNull();
    expect(detectFileType(ftyp("avis", ["avis", "msf1"]))).toBeNull();
    expect(detectFileType(ftyp("heic", ["mif1", "heic"]))).toBeNull();
    // An image brand wins over an allowed compatible brand.
    expect(detectFileType(ftyp("avif", ["isom"]))).toBeNull();
    expect(detectFileType(ftyp("XXXX", ["YYYY"]))).toBeNull();
    // M4A is audio only.
    expect(detectFileType(ftyp("M4A ", ["M4A "]))).toBeNull();
  });

  it("refuses a truncated or unbounded `ftyp` box", () => {
    expect(detectFileType(ftyp("isom", [], 0).slice(0, 14))).toBeNull(); // the box ends early
    const lies = ftyp("isom", ["mp42"]);
    lies.set(u32(SNIFF_BYTES + 4), 0); // a box larger than the bounded read
    expect(detectFileType(lies)).toBeNull();
    const small = ftyp("isom");
    small.set(u32(12), 0); // too small to hold a major brand and a version
    expect(detectFileType(small)).toBeNull();
    const odd = ftyp("isom", ["mp42"]);
    odd.set(u32(21), 0); // brands come in fours
    expect(detectFileType(odd)).toBeNull();
    const wide = ftyp("isom");
    wide.set(u32(1), 0); // a 64-bit box size is not a short ftyp
    expect(detectFileType(wide)).toBeNull();
  });

  it("accepts WebM and refuses Matroska, by the EBML DocType", () => {
    expect(detectFileType(ebml("webm"))).toBe("video/webm");
    expect(detectFileType(ebml("matroska"))).toBeNull();
    expect(detectFileType(ebml("webmx"))).toBeNull();
    expect(detectFileType(ebml(""))).toBeNull();
  });

  it("reads the DocType wherever the header puts it, and refuses a header without one", () => {
    const noDocType = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x83, 0x42, 0x86, 0x81, 0x01]);
    expect(detectFileType(noDocType)).toBeNull();
    // A truncated EBML header: the declared size runs past the bytes.
    expect(detectFileType(ebml("webm").slice(0, 12))).toBeNull();
    // A header whose declared size is larger than the bounded read.
    const huge = ebml("webm");
    huge[4] = 0x40; // a two-byte size
    huge[5] = 0xff;
    expect(detectFileType(huge)).toBeNull();
  });

  it("accepts a PDF by `%PDF-` at byte 0 only", () => {
    expect(detectFileType(Uint8Array.from(ascii("%PDF-1.7\n%âãÏÓ")))).toBe("application/pdf");
    expect(detectFileType(Uint8Array.from(ascii(" %PDF-1.7")))).toBeNull();
    expect(detectFileType(Uint8Array.from(ascii("%PDF")))).toBeNull();
  });

  it("still names the four image types and nothing else", () => {
    expect(detectFileType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      "image/png",
    );
    expect(detectFileType(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(detectFileType(Uint8Array.from(ascii("GIF89a")))).toBe("image/gif");
    expect(detectFileType(Uint8Array.from([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")]))).toBe(
      "image/webp",
    );
  });

  it("refuses SVG, HTML, zip, an empty file and an .mp4 name on other bytes", () => {
    for (const text of [
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
      "<!doctype html><script>alert(1)</script>",
      "PK\u0003\u0004 a zip",
      "this is not a video, whatever its name says",
    ]) {
      expect(detectFileType(Uint8Array.from(ascii(text)))).toBeNull();
    }
    expect(detectFileType(new Uint8Array(0))).toBeNull();
  });

  it("lists exactly the eight accepted types", () => {
    expect([...ATTACHMENT_TYPES].sort()).toEqual([
      "application/pdf",
      "image/gif",
      "image/jpeg",
      "image/png",
      "image/webp",
      "video/mp4",
      "video/quicktime",
      "video/webm",
    ]);
  });
});

describe("AC8: limits are by weight and by type", () => {
  it("allows 10 MiB for images, 100 MiB for video and 20 MiB for a PDF on R2", () => {
    expect(maxBytesFor("image/png", "r2")).toBe(10 * MiB);
    expect(maxBytesFor("video/mp4", "r2")).toBe(100 * MiB);
    expect(maxBytesFor("video/webm", "r2")).toBe(100 * MiB);
    expect(maxBytesFor("video/quicktime", "r2")).toBe(100 * MiB);
    expect(maxBytesFor("application/pdf", "r2")).toBe(20 * MiB);
  });

  it("caps video at 20 MiB on the Convex store (the decision 8 fallback), other types unchanged", () => {
    expect(CONVEX_VIDEO_MAX_BYTES).toBe(20 * MiB);
    expect(maxBytesFor("video/mp4", "convex")).toBe(20 * MiB);
    expect(maxBytesFor("image/webp", "convex")).toBe(10 * MiB);
    expect(maxBytesFor("application/pdf", "convex")).toBe(20 * MiB);
  });

  it("knows the largest file a store can take, before the bytes name a type", () => {
    expect(maxUploadBytes("convex")).toBe(20 * MiB);
    expect(maxUploadBytes("r2")).toBe(100 * MiB);
  });
});

describe("the original file name", () => {
  it("keeps a plain name, and drops paths, control characters and an overlong name", () => {
    expect(cleanFileName("demo.mp4")).toBe("demo.mp4");
    expect(cleanFileName("C:\\fakepath\\demo.mp4")).toBe("demo.mp4");
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("a\r\nb\u0000c.pdf")).toBe("abc.pdf");
    expect(cleanFileName("  spaced name.pdf  ")).toBe("spaced name.pdf");
    expect(cleanFileName("")).toBeUndefined();
    expect(cleanFileName("///")).toBeUndefined();
    expect(cleanFileName(undefined)).toBeUndefined();
    const long = cleanFileName(`${"a".repeat(400)}.pdf`)!;
    expect(long.length).toBeLessThanOrEqual(200);
    expect(long.endsWith(".pdf")).toBe(true);
  });

  it("writes an inline Content-Disposition with an ASCII name and the UTF-8 original", () => {
    expect(contentDisposition("demo.mp4")).toBe(
      `inline; filename="demo.mp4"; filename*=UTF-8''demo.mp4`,
    );
    expect(contentDisposition('say "hi"; x=1.pdf')).toBe(
      `inline; filename="say _hi__ x=1.pdf"; filename*=UTF-8''say%20%22hi%22%3B%20x%3D1.pdf`,
    );
    expect(contentDisposition("Reunión ñandú.pdf")).toBe(
      `inline; filename="Reuni_n _and_.pdf"; filename*=UTF-8''Reuni%C3%B3n%20%C3%B1and%C3%BA.pdf`,
    );
  });

  it("is plain `inline` when the row has no name", () => {
    expect(contentDisposition(undefined)).toBe("inline");
  });
});
