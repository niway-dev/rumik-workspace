import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { mp4, pdf } from "./fileBytes";
import { newTest, seedWorkspace } from "./helpers";
import { reserve } from "./reservations";

const MiB = 1024 * 1024;

/** A file whose byte `i` (past the header) is `i % 251`, so a slice says where it came from. */
const patterned = (make: (size: number) => Uint8Array, size: number): Uint8Array => {
  const out = make(size);
  for (let i = 64; i < size; i += 1) out[i] = i % 251;
  return out;
};

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const target = { teamId: s.teamA, rootKind: "issue" as const, rootId: newLogicalId() };
  /** Stores `bytes`, finalizes them, and returns the signed path of the attachment. */
  const serve = async (bytes: Uint8Array, fileName?: string): Promise<string> => {
    const storageId = await t.run(
      async (ctx) => await ctx.storage.store(new Blob([bytes as BlobPart])),
    );
    const { attachmentId } = await alice.action(api.attachments.finalize, {
      ...w,
      ...target,
      storageId,
      attachmentId: await reserve(t, alice, { ...w, ...target }, storageId),
      ...(fileName === undefined ? {} : { fileName }),
    });
    const { urls } = await alice.query(api.attachments.resolveUrls, {
      ...w,
      rootKind: "issue",
      rootId: target.rootId,
      window: 1,
    });
    const url = new URL(urls[attachmentId]!, "http://localhost");
    return `${url.pathname}${url.search}`;
  };
  const get = (path: string, range?: string) =>
    t.fetch(path, range === undefined ? {} : { headers: { Range: range } });
  return { t, s, w, alice, target, serve, get };
}

const env = () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-attachments");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
};

const bytesOf = async (response: Response) => new Uint8Array(await response.arrayBuffer());

/** `toEqual` on megabytes of typed array takes seconds; this compares them in one pass. */
const sameBytes = (actual: Uint8Array, expected: Uint8Array): boolean =>
  actual.length === expected.length && Buffer.compare(actual, expected) === 0;

describe("AC9: the Convex file route answers Range", () => {
  env();
  const SIZE = 3 * MiB;

  it("answers a valid range with 206, Content-Range and exactly those bytes", async () => {
    const x = await setup();
    const bytes = patterned(mp4, SIZE);
    const path = await x.serve(bytes);
    const response = await x.get(path, "bytes=1000-1999");
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes 1000-1999/${SIZE}`);
    expect(response.headers.get("content-length")).toBe("1000");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(sameBytes(await bytesOf(response), bytes.slice(1000, 2000))).toBe(true);
  });

  it("keeps the safety headers on a 206", async () => {
    const x = await setup();
    const path = await x.serve(patterned(mp4, SIZE));
    const response = await x.get(path, "bytes=0-9");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
    expect(response.headers.get("cache-control")).toMatch(/^private, max-age=\d+$/);
  });

  it("answers an open-ended range through the end of the file", async () => {
    const x = await setup();
    const bytes = patterned(mp4, SIZE);
    const path = await x.serve(bytes);
    const response = await x.get(path, `bytes=${SIZE - 100}-`);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes ${SIZE - 100}-${SIZE - 1}/${SIZE}`);
    expect(sameBytes(await bytesOf(response), bytes.slice(SIZE - 100))).toBe(true);
  });

  it("answers a suffix range with the last bytes", async () => {
    const x = await setup();
    const bytes = patterned(mp4, SIZE);
    const path = await x.serve(bytes);
    const response = await x.get(path, "bytes=-500");
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes ${SIZE - 500}-${SIZE - 1}/${SIZE}`);
    expect(sameBytes(await bytesOf(response), bytes.slice(SIZE - 500))).toBe(true);
    // A suffix longer than the file is the whole file.
    const whole = await x.get(path, `bytes=-${SIZE * 2}`);
    expect(whole.status).toBe(206);
    expect(whole.headers.get("content-range")).toBe(`bytes 0-${SIZE - 1}/${SIZE}`);
  });

  it("clamps an end past the last byte", async () => {
    const x = await setup();
    const path = await x.serve(patterned(mp4, SIZE));
    const response = await x.get(path, `bytes=${SIZE - 10}-${SIZE * 3}`);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`);
  });

  it("answers a range past the end with 416 and the size", async () => {
    const x = await setup();
    const path = await x.serve(patterned(mp4, SIZE));
    for (const range of [`bytes=${SIZE}-`, `bytes=${SIZE + 5}-${SIZE + 9}`, "bytes=-0"]) {
      const response = await x.get(path, range);
      expect(response.status).toBe(416);
      expect(response.headers.get("content-range")).toBe(`bytes */${SIZE}`);
    }
  });

  it("answers the first of several ranges", async () => {
    const x = await setup();
    const bytes = patterned(mp4, SIZE);
    const path = await x.serve(bytes);
    const response = await x.get(path, "bytes=0-9, 100-199");
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes 0-9/${SIZE}`);
    expect(sameBytes(await bytesOf(response), bytes.slice(0, 10))).toBe(true);
  });

  it("never sends more than 8 MiB in one 206", async () => {
    const x = await setup();
    const size = 12 * MiB;
    const bytes = patterned(mp4, size);
    const path = await x.serve(bytes);
    const open = await x.get(path, "bytes=0-");
    expect(open.status).toBe(206);
    expect(open.headers.get("content-range")).toBe(`bytes 0-${8 * MiB - 1}/${size}`);
    expect((await bytesOf(open)).length).toBe(8 * MiB);
    // A suffix longer than 8 MiB is the last 8 MiB, so a seek to the end plays.
    const tail = await x.get(path, `bytes=-${10 * MiB}`);
    expect(tail.status).toBe(206);
    expect(tail.headers.get("content-range")).toBe(`bytes ${size - 8 * MiB}-${size - 1}/${size}`);
    expect(sameBytes(await bytesOf(tail), bytes.slice(size - 8 * MiB))).toBe(true);
    const spanning = await x.get(path, `bytes=${MiB}-${11 * MiB}`);
    expect(spanning.headers.get("content-range")).toBe(`bytes ${MiB}-${9 * MiB - 1}/${size}`);
  });

  it("ignores a Range header it cannot read and sends the whole file", async () => {
    const x = await setup();
    const path = await x.serve(patterned(mp4, SIZE));
    for (const range of ["bytes=abc", "items=0-5", "bytes=5-2", "bytes=", "bytes=-", "garbage"]) {
      const response = await x.get(path, range);
      expect(response.status).toBe(200);
      expect((await bytesOf(response)).length).toBe(SIZE);
    }
  });

  it("answers a request with no Range with the whole file as 200 when it fits one response", async () => {
    const x = await setup();
    const bytes = patterned(pdf, 9 * MiB);
    const path = await x.serve(bytes);
    const response = await x.get(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-range")).toBeNull();
    expect(sameBytes(await bytesOf(response), bytes)).toBe(true);
  });

  it("answers a file too big for one response with its first 8 MiB as a 206, never a truncated 200", async () => {
    const x = await setup();
    const path = await x.serve(patterned(mp4, 4 * MiB));
    // Grow the stored file past what one response may carry (the Convex cap keeps real rows below it).
    await x.t.run(async (ctx) => {
      const [row] = await ctx.db.query("attachments").collect();
      const big = await ctx.storage.store(new Blob([patterned(mp4, 21 * MiB) as BlobPart]));
      if (row) await ctx.db.patch(row._id, { storageId: big });
    });
    const response = await x.get(path);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes 0-${8 * MiB - 1}/${21 * MiB}`);
  });

  it("refuses an altered signature the same way with or without Range", async () => {
    const x = await setup();
    const path = await x.serve(patterned(mp4, SIZE));
    // Swap the first signature character for a different one (a fixed "A" matches 1 time in 64).
    const bad = path.replace(/sig=(.)/, (_, c: string) => `sig=${c === "A" ? "B" : "A"}`);
    expect((await x.get(bad, "bytes=0-9")).status).toBe(404);
    expect((await x.get(bad)).status).toBe(404);
  });
});

describe("the original file name in Content-Disposition", () => {
  env();

  it("names the file on a 200 and on a 206", async () => {
    const x = await setup();
    const path = await x.serve(patterned(pdf, 1000), "Q3 plan.pdf");
    const expected = `inline; filename="Q3 plan.pdf"; filename*=UTF-8''Q3%20plan.pdf`;
    expect((await x.get(path)).headers.get("content-disposition")).toBe(expected);
    expect((await x.get(path, "bytes=0-9")).headers.get("content-disposition")).toBe(expected);
  });

  it("keeps a hostile name out of the header", async () => {
    const x = await setup();
    const path = await x.serve(patterned(pdf, 1000), 'a"\r\nSet-Cookie: x=1.pdf');
    const header = (await x.get(path)).headers.get("content-disposition")!;
    expect(header).not.toMatch(/[\r\n]/);
    expect(header.startsWith('inline; filename="a_Set-Cookie: x=1.pdf"')).toBe(true);
  });

  it("is plain inline for a row with no name (a row written before names)", async () => {
    const x = await setup();
    const path = await x.serve(patterned(pdf, 1000));
    expect((await x.get(path)).headers.get("content-disposition")).toBe("inline");
  });
});
