import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { ascii, ebml, ftyp, mp4, padded, pdf, webm } from "./fileBytes";
import { newTest, seedWorkspace } from "./helpers";
import { reserve, type Declared } from "./reservations";

const MiB = 1024 * 1024;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const code = (c: string, extra: Record<string, unknown> = {}) => ({ data: { code: c, ...extra } });

/** The Convex store (the default): a file is stored, then `finalize` names it. */
async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const target = { teamId: s.teamA, rootKind: "issue" as const, rootId: newLogicalId() };
  const store = (bytes: Uint8Array) =>
    t.run(async (ctx) => await ctx.storage.store(new Blob([bytes as BlobPart])));
  /** `declare` is what `generateUploadUrl` was told; `finalize` gets the rest of `over`. */
  const finalize = async (
    storageId: Id<"_storage">,
    { declare, ...over }: { declare?: Declared } & Record<string, unknown> = {},
  ) =>
    alice.action(api.attachments.finalize, {
      ...w,
      ...target,
      storageId,
      attachmentId: await reserve(t, alice, { ...w, ...target }, storageId, declare),
      ...over,
    });
  const upload = async (
    bytes: Uint8Array,
    over: { declare?: Declared } & Record<string, unknown> = {},
  ) => await finalize(await store(bytes), over);
  const ask = (contentType: string, size: number, over: Record<string, unknown> = {}) =>
    alice.mutation(api.attachments.generateUploadUrl, {
      ...w,
      ...target,
      contentType: contentType as "video/mp4",
      size,
      ...over,
    });
  const rows = () => t.run((ctx) => ctx.db.query("attachments").collect());
  const files = () => t.run((ctx) => ctx.db.system.query("_storage").collect());
  return { t, s, w, alice, target, store, finalize, upload, ask, rows, files };
}

const env = () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-attachments");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
};

describe("AC7: finalize takes video and PDF by their bytes", () => {
  env();

  it("stores MP4, MOV, WebM and PDF with the type the bytes name", async () => {
    const x = await setup();
    expect(await x.upload(mp4(), { fileName: "a.mp4" })).toMatchObject({
      contentType: "video/mp4",
    });
    expect(await x.upload(padded(ftyp("qt  ", ["qt  "], 0), 64))).toMatchObject({
      contentType: "video/quicktime",
    });
    expect(await x.upload(webm())).toMatchObject({ contentType: "video/webm" });
    expect(await x.upload(pdf())).toMatchObject({ contentType: "application/pdf", size: 64 });
    expect(await x.rows()).toHaveLength(4);
  });

  it("refuses and deletes SVG, HTML, zip, AVIF, HEIF, Matroska, a truncated box and an .mp4 name on other bytes", async () => {
    const x = await setup();
    const refused: Uint8Array[] = [
      Uint8Array.from(ascii('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')),
      Uint8Array.from(ascii("<!doctype html><script>alert(1)</script>")),
      Uint8Array.from(ascii("PK\u0003\u0004zip")),
      padded(ftyp("avif", ["avif", "mif1", "miaf"], 0), 64),
      padded(ftyp("heic", ["mif1", "heic"], 0), 64),
      padded(ebml("matroska"), 64),
      ftyp("isom", ["mp42"], 0).slice(0, 18), // the box ends before its brands do
    ];
    for (const bytes of refused) {
      await expect(x.upload(bytes, { fileName: "demo.mp4" })).rejects.toMatchObject(
        code("VALIDATION", { reason: "type" }),
      );
    }
    expect(await x.rows()).toHaveLength(0);
    expect(await x.files()).toHaveLength(0);
  });
});

describe("AC8: per-type limits hold at generateUploadUrl", () => {
  env();

  it("on Convex: an image up to 10 MiB, a PDF up to 20 MiB, video up to the 20 MiB fallback", async () => {
    const x = await setup();
    for (const [type, limit] of [
      ["image/png", 10 * MiB],
      ["application/pdf", 20 * MiB],
      ["video/mp4", 20 * MiB],
      ["video/quicktime", 20 * MiB],
      ["video/webm", 20 * MiB],
    ] as const) {
      expect(await x.ask(type, limit)).toMatchObject({ store: "convex" });
      await expect(x.ask(type, limit + 1)).rejects.toMatchObject(
        code("VALIDATION", { reason: "tooLarge", field: "size" }),
      );
    }
  });

  it("names the limit of the declared type in the message", async () => {
    const x = await setup();
    await expect(x.ask("video/mp4", 21 * MiB)).rejects.toMatchObject({
      data: { message: "A video is at most 20 MB" },
    });
    await expect(x.ask("application/pdf", 21 * MiB)).rejects.toMatchObject({
      data: { message: "A PDF is at most 20 MB" },
    });
    await expect(x.ask("image/png", 11 * MiB)).rejects.toMatchObject({
      data: { message: "An image is at most 10 MB" },
    });
  });

  it("refuses a type outside the accepted set", async () => {
    const x = await setup();
    await expect(x.ask("image/svg+xml", 10)).rejects.toThrow();
    await expect(x.ask("application/zip", 10)).rejects.toThrow();
    await expect(x.ask("video/x-matroska", 10)).rejects.toThrow();
  });
});

describe("AC8: per-type limits hold again at finalize", () => {
  env();

  it("refuses and deletes a PDF over 20 MiB and a video over the Convex cap", async () => {
    const x = await setup();
    // The reservation can only be as large as the type allows, so a file over the limit is one
    // the reservation did not pay for.
    await expect(x.upload(pdf(20 * MiB + 1))).rejects.toMatchObject(
      code("VALIDATION", { reason: "mismatch" }),
    );
    await expect(x.upload(mp4(20 * MiB + 1))).rejects.toMatchObject(
      code("VALIDATION", { reason: "mismatch" }),
    );
    expect(await x.rows()).toHaveLength(0);
    expect(await x.files()).toHaveLength(0);
  });

  it("takes a PDF and a video of exactly their limits", async () => {
    const x = await setup();
    expect(await x.upload(pdf(20 * MiB))).toMatchObject({ size: 20 * MiB });
    expect(await x.upload(mp4(20 * MiB))).toMatchObject({ size: 20 * MiB });
  });

  it("applies the limit of the type the bytes name, not the biggest limit", async () => {
    const x = await setup();
    // 15 MiB is under the 20 MiB a Convex PDF may weigh, and the client declared a PDF, but the
    // bytes are a PNG.
    await expect(
      x.upload(padded(PNG, 15 * MiB), {
        declare: { contentType: "application/pdf", size: 15 * MiB },
      }),
    ).rejects.toMatchObject(code("VALIDATION", { reason: "tooLarge" }));
    expect(await x.rows()).toHaveLength(0);
    expect(await x.files()).toHaveLength(0);
  });
});

describe("the original file name", () => {
  env();

  it("is stored cleaned on the row finalize writes", async () => {
    const x = await setup();
    await x.upload(pdf(), { fileName: "C:\\fakepath\\Q3 plan.pdf" });
    await x.upload(pdf(65));
    const names = (await x.rows()).map((row) => row.fileName);
    expect(names).toContain("Q3 plan.pdf");
    expect(names.filter((name) => name === undefined)).toHaveLength(1);
  });
});
