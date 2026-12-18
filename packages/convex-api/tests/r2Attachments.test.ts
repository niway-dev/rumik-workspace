import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { mp4, pdf, webm } from "./fileBytes";
import { newTest, seedWorkspace } from "./helpers";
import { reserve } from "./reservations";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const bytesOf = (head: number[], size = head.length) => {
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  return out;
};
const code = (c: string, extra: Record<string, unknown> = {}) => ({ data: { code: c, ...extra } });
const q = (url: string, name: string) => new URL(url).searchParams.get(name);

const sha256Of = async (bytes: Uint8Array): Promise<string> =>
  btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)),
    ),
  );

/** An in-memory R2: HEAD, ranged GET, DELETE and ListObjectsV2 of one bucket, over a stubbed `fetch`. */
function fakeR2() {
  const objects = new Map<string, { bytes: Uint8Array; sha256: string }>();
  const calls: string[] = [];
  const failDeletes = { left: 0 };
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.host !== "acct.r2.cloudflarestorage.com") throw new Error(`unexpected fetch ${url}`);
    const key = decodeURIComponent(url.pathname).replace(/^\/rumik-files\/?/, "");
    calls.push(`${req.method} ${key || "(list)"}`);
    if (url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix));
      return new Response(
        `<ListBucketResult>${keys.map((k) => `<Key>${k}</Key>`).join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`,
      );
    }
    const object = objects.get(key);
    if (req.method === "DELETE") {
      if (failDeletes.left > 0) {
        failDeletes.left -= 1;
        return new Response(null, { status: 500 });
      }
      return new Response(null, { status: object === undefined ? 404 : 204 });
    }
    if (object === undefined) return new Response(null, { status: 404 });
    if (req.method === "HEAD") {
      return new Response(null, {
        headers: {
          "content-length": String(object.bytes.length),
          "x-amz-checksum-sha256": object.sha256,
        },
      });
    }
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.get("range") ?? "");
    const body = range ? object.bytes.slice(Number(range[1]), Number(range[2]) + 1) : object.bytes;
    return new Response(body as BodyInit, { status: range ? 206 : 200 });
  };
  const original = globalThis.fetch;
  // `delete` has to read the live map, so the fake keeps its own bookkeeping honest.
  const originalHandler = handler;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalHandler(input, init);
    const method = new Request(input, init).method;
    if (method === "DELETE" && response.status === 204) {
      const key = decodeURIComponent(new URL(new Request(input, init).url).pathname).replace(
        /^\/rumik-files\/?/,
        "",
      );
      objects.delete(key);
    }
    return response;
  }) as typeof fetch;
  return {
    objects,
    calls,
    failDeletes,
    put: async (key: string, bytes: Uint8Array, sha256?: string) => {
      objects.set(key, { bytes, sha256: sha256 ?? (await sha256Of(bytes)) });
    },
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

async function setup(store: "r2" | "convex" = "r2") {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const issueId = newLogicalId();
  const target = { teamId: s.teamA, rootKind: "issue" as const, rootId: issueId };
  const r2 = fakeR2();
  if (store === "r2") vi.stubEnv("ATTACHMENT_STORE", "r2");
  const ask = async (bytes: Uint8Array, over: Record<string, unknown> = {}) =>
    await alice.mutation(api.attachments.generateUploadUrl, {
      ...w,
      ...target,
      size: bytes.length,
      contentType: "image/png",
      sha256: await sha256Of(bytes),
      ...over,
    });
  /** generateUploadUrl, then the client's PUT (the fake bucket takes the bytes), then finalize. */
  const upload = async (bytes = bytesOf(PNG, 64)) => {
    const start = await ask(bytes);
    if (start.store !== "r2") throw new Error("expected an r2 start");
    await r2.put(`files/${start.attachmentId}`, bytes);
    return start.attachmentId;
  };
  const finalize = (attachmentId: string) =>
    alice.action(api.attachments.finalize, { ...w, ...target, attachmentId });
  const rows = () => t.run((ctx) => ctx.db.query("attachments").collect());
  const create = (attachmentId: string) =>
    alice.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      teamId: s.teamA,
      title: "With a file",
      descriptionJson: JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "image", attrs: { src: `attachment:${attachmentId}` } }],
          },
        ],
      }),
    });
  const urls = () =>
    alice.query(api.attachments.resolveUrls, {
      ...w,
      rootKind: "issue",
      rootId: issueId,
      window: 1,
    });
  return { t, s, w, alice, issueId, target, r2, ask, upload, finalize, rows, create, urls };
}

const env = () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-attachments");
    vi.stubEnv("R2_ACCOUNT_ID", "acct");
    vi.stubEnv("R2_ACCESS_KEY_ID", "AKID");
    vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
    vi.stubEnv("R2_BUCKET", "rumik-files");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
};

describe("AC2: an R2 upload ticket", () => {
  env();

  it("writes the pending row first and signs the declared size, type and digest for 5 minutes", async () => {
    const x = await setup();
    const bytes = bytesOf(PNG, 64);
    const start = await x.ask(bytes);
    if (start.store !== "r2") throw new Error("expected an r2 start");
    const [row] = await x.rows();
    expect(row).toMatchObject({
      id: start.attachmentId,
      store: "r2",
      key: `files/${start.attachmentId}`,
      state: "pending",
      size: 64,
      contentType: "image/png",
      sha256: await sha256Of(bytes),
    });
    expect(row?.storageId).toBeUndefined();
    expect(new URL(start.url).pathname).toBe(`/rumik-files/files/${start.attachmentId}`);
    expect(q(start.url, "X-Amz-Expires")).toBe("300");
    expect(q(start.url, "X-Amz-SignedHeaders")).toContain("x-amz-checksum-sha256");
    expect(q(start.url, "X-Amz-SignedHeaders")).toContain("if-none-match");
    expect(q(start.url, "X-Amz-SignedHeaders")).toContain("content-length");
    expect(start.headers).toMatchObject({ "content-type": "image/png", "if-none-match": "*" });
    expect(x.r2.calls).toEqual([]); // no byte, and no call to R2, passes through Convex
  });

  it("requires a SHA-256 and refuses an over-limit size, without a row", async () => {
    const x = await setup();
    await expect(x.ask(bytesOf(PNG, 64), { sha256: undefined })).rejects.toMatchObject(
      code("VALIDATION", { field: "sha256" }),
    );
    await expect(x.ask(bytesOf(PNG, 64), { sha256: "nope" })).rejects.toMatchObject(
      code("VALIDATION", { field: "sha256" }),
    );
    await expect(x.ask(bytesOf(PNG, 64), { size: 10 * 1024 * 1024 + 1 })).rejects.toMatchObject(
      code("VALIDATION", { reason: "tooLarge" }),
    );
    expect(await x.rows()).toHaveLength(0);
  });
});

describe("AC3: finalize on R2", () => {
  env();

  it("verifies size, checksum and type, then keeps the row pending until a body names it", async () => {
    const x = await setup();
    const id = await x.upload();
    expect(await x.finalize(id)).toMatchObject({
      attachmentId: id,
      contentType: "image/png",
      size: 64,
    });
    expect((await x.rows())[0]).toMatchObject({
      state: "pending",
      finalizedAt: expect.any(Number),
    });
    await x.create(id);
    expect((await x.rows())[0]).toMatchObject({ state: "attached" });
    expect(x.r2.calls).toEqual([`HEAD files/${id}`, `GET files/${id}`]);
  });

  it("refuses a second finalize", async () => {
    const x = await setup();
    const id = await x.upload();
    await x.finalize(id);
    await expect(x.finalize(id)).rejects.toMatchObject(code("VALIDATION", { reason: "duplicate" }));
    expect(await x.rows()).toHaveLength(1);
  });

  it.each([
    [
      "a size mismatch",
      async (x: Awaited<ReturnType<typeof setup>>) => {
        const id = (await x.ask(bytesOf(PNG, 64))) as { attachmentId: string };
        await x.r2.put(`files/${id.attachmentId}`, bytesOf(PNG, 80));
        return id.attachmentId;
      },
      "mismatch",
    ],
    [
      "a checksum mismatch",
      async (x: Awaited<ReturnType<typeof setup>>) => {
        const id = (await x.ask(bytesOf(PNG, 64))) as { attachmentId: string };
        await x.r2.put(`files/${id.attachmentId}`, bytesOf(PNG, 64), "A".repeat(43) + "=");
        return id.attachmentId;
      },
      "mismatch",
    ],
    [
      "bytes of an unaccepted type",
      async (x: Awaited<ReturnType<typeof setup>>) => {
        const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
        const id = (await x.ask(html)) as { attachmentId: string };
        await x.r2.put(`files/${id.attachmentId}`, html);
        return id.attachmentId;
      },
      "type",
    ],
    [
      "a file that was never uploaded",
      async (x: Awaited<ReturnType<typeof setup>>) => {
        return ((await x.ask(bytesOf(PNG, 64))) as { attachmentId: string }).attachmentId;
      },
      "missing",
    ],
  ])("refuses %s, and deletes the row and the object", async (_name, arrange, reason) => {
    const x = await setup();
    const id = await arrange(x);
    await expect(x.finalize(id)).rejects.toMatchObject(code("VALIDATION", { reason }));
    expect(await x.rows()).toHaveLength(0);
    expect(x.r2.objects.has(`files/${id}`)).toBe(false);
  });

  it("never serves or claims a row that was not finalized", async () => {
    const x = await setup();
    const id = await x.upload();
    expect((await x.urls()).urls).toEqual({});
    await expect(x.create(id)).rejects.toMatchObject(code("VALIDATION"));
  });
});

describe("a row of R2 with no key", () => {
  env();

  it("is skipped by resolveUrls instead of failing every image of the root", async () => {
    const x = await setup();
    const good = await x.upload();
    await x.finalize(good);
    const bad = await x.upload();
    await x.finalize(bad);
    await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("attachments")
        .withIndex("by_logical_id", (q) => q.eq("id", bad))
        .first();
      if (row) await ctx.db.patch(row._id, { key: undefined });
    });
    const { urls } = await x.urls();
    expect(Object.keys(urls)).toEqual([good]);
  });
});

describe("AC4: the hour-signed GET", () => {
  env();

  it("is the same URL within an hour, new after the boundary, and ends with the next hour", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-17T10:05:00Z"), toFake: ["Date"] });
    const x = await setup();
    const id = await x.upload();
    await x.finalize(id);
    const first = (await x.urls()).urls[id] as string;
    vi.setSystemTime(Date.parse("2026-12-17T10:55:00Z"));
    const second = (await x.urls()).urls[id] as string;
    vi.setSystemTime(Date.parse("2026-12-17T11:05:00Z"));
    const third = (await x.urls()).urls[id] as string;
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(q(first, "X-Amz-Date")).toBe("20261217T100000Z");
    expect(q(first, "X-Amz-Expires")).toBe("7200"); // until 12:00, the end of the next hour
    expect(new URL(first).host).toBe("acct.r2.cloudflarestorage.com");
  });
});

describe("AC5 and AC19: rows outlive the setting", () => {
  env();

  const legacyRow = async (x: Awaited<ReturnType<typeof setup>>) => {
    const storageId = await x.t.run(
      async (ctx) => await ctx.storage.store(new Blob([bytesOf(PNG, 32)])),
    );
    return await x.t.run(async (ctx) => {
      const id = newLogicalId();
      await ctx.db.insert("attachments", {
        id,
        workspaceId: x.s.workspaceId,
        rootKind: "issue",
        rootId: x.issueId,
        storageId, // a row from before the port: no `store`
        contentType: "image/png",
        size: 32,
        sha256: "legacy",
        uploadedBy: { kind: "member", id: x.s.alice.memberId },
        state: "pending",
        createdAt: Date.now(),
      });
      return id;
    });
  };

  it("serves a legacy row through the signed route while ATTACHMENT_STORE is r2, and claims it", async () => {
    const x = await setup("r2");
    const id = await legacyRow(x);
    expect((await x.urls()).urls[id]).toContain("/files/v1/");
    await x.create(id);
    expect((await x.rows())[0]).toMatchObject({ state: "attached" });
  });

  it("serves an R2 row after the store is set back to convex, and a Convex row while it is r2", async () => {
    const x = await setup("r2");
    const id = await x.upload();
    await x.finalize(id);
    vi.stubEnv("ATTACHMENT_STORE", "convex");
    expect((await x.urls()).urls[id]).toContain("r2.cloudflarestorage.com");
    vi.stubEnv("ATTACHMENT_STORE", "r2");
    const legacy = await legacyRow(x);
    const urls = (await x.urls()).urls;
    expect(urls[legacy]).toContain("/files/v1/");
    expect(urls[id]).toContain("r2.cloudflarestorage.com");
  });

  it("garbage-collects an expired legacy row with its file", async () => {
    const x = await setup("convex");
    const id = await legacyRow(x);
    await x.t.run(async (ctx) => {
      const row = await ctx.db.query("attachments").first();
      if (row) await ctx.db.patch(row._id, { createdAt: Date.now() - 25 * 3_600_000 });
    });
    await x.t.mutation(internal.attachments.collectGarbage, {});
    expect(await x.rows()).toHaveLength(0);
    expect(await x.t.run((ctx) => ctx.db.system.query("_storage").collect())).toHaveLength(0);
    expect(id).toBeTruthy();
  });
});

describe("AC20: a missing R2 variable", () => {
  env();

  it("fails uploads with a configuration error and leaves Convex rows readable", async () => {
    const x = await setup("convex");
    // A Convex row, then the deployment switches to R2 and loses a variable.
    const storageId = await x.t.run(
      async (ctx) => await ctx.storage.store(new Blob([bytesOf(PNG, 32)])),
    );
    const start = await x.alice.action(api.attachments.finalize, {
      ...x.w,
      ...x.target,
      storageId,
      attachmentId: await reserve(x.t, x.alice, { ...x.w, ...x.target }, storageId),
    });
    vi.stubEnv("ATTACHMENT_STORE", "r2");
    vi.stubEnv("R2_BUCKET", "");
    await expect(x.ask(bytesOf(PNG, 64))).rejects.toMatchObject(code("INTERNAL", { field: "R2" }));
    expect((await x.urls()).urls[start.attachmentId]).toContain("/files/v1/");
    expect(await x.rows()).toHaveLength(1);
  });
});

describe("AC6: garbage collection of R2 objects", () => {
  env();

  const age = (x: Awaited<ReturnType<typeof setup>>, hours: number) =>
    x.t.run(async (ctx) => {
      for (const row of await ctx.db.query("attachments").collect()) {
        await ctx.db.patch(row._id, { createdAt: Date.now() - hours * 3_600_000 });
      }
    });

  it("deletes an expired pending R2 row and its object, and keeps a fresh one", async () => {
    const x = await setup();
    const stale = await x.upload();
    await age(x, 25);
    const fresh = await x.upload();
    const result = await x.t.mutation(internal.attachments.collectGarbage, {});
    expect(result).toMatchObject({ pending: 1, r2Objects: 1 });
    expect((await x.rows()).map((r) => r.id)).toEqual([fresh]);
    await x.t.action(internal.attachments.deleteR2Objects, { keys: [`files/${stale}`] });
    expect([...x.r2.objects.keys()]).toEqual([`files/${fresh}`]);
  });

  it("retries a failed delete: the next sweep removes the key that holds no row", async () => {
    const x = await setup();
    const stale = await x.upload();
    const kept = await x.upload();
    await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("attachments")
        .withIndex("by_logical_id", (q) => q.eq("id", stale))
        .first();
      if (row) await ctx.db.patch(row._id, { createdAt: Date.now() - 25 * 3_600_000 });
    });
    // R2 fails the delete that collection schedules (and its 2 retries); the row is already gone.
    x.r2.failDeletes.left = 3;
    await x.t.mutation(internal.attachments.collectGarbage, {});
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(x.r2.failDeletes.left).toBe(0);
    expect(await x.rows()).toHaveLength(1);
    expect(x.r2.objects.has(`files/${stale}`)).toBe(true);
    expect(await x.t.action(internal.attachments.sweepR2Objects, {})).toEqual({ deleted: 1 });
    expect([...x.r2.objects.keys()]).toEqual([`files/${kept}`]);
  });

  it("sweeps only keys shaped files/<id>: another tenant's object is left alone", async () => {
    const x = await setup();
    const kept = await x.upload();
    await x.r2.put("files/not-an-id?x=1", new Uint8Array([1]));
    await x.r2.put("files/nested/other", new Uint8Array([1]));
    expect(await x.t.action(internal.attachments.sweepR2Objects, {})).toEqual({ deleted: 0 });
    expect(x.r2.objects.has("files/not-an-id?x=1")).toBe(true);
    expect(x.r2.objects.has("files/nested/other")).toBe(true);
    expect(x.r2.objects.has(`files/${kept}`)).toBe(true);
  });

  it("does nothing when R2 is not configured", async () => {
    const x = await setup("convex");
    vi.stubEnv("R2_BUCKET", "");
    expect(await x.t.action(internal.attachments.sweepR2Objects, {})).toEqual({ deleted: 0 });
    expect(x.r2.calls).toEqual([]);
  });
});

describe("AC7 and AC8: video and PDF on R2", () => {
  env();
  const MiB = 1024 * 1024;

  it("takes video up to 100 MiB and a PDF up to 20 MiB, and refuses one byte more", async () => {
    const x = await setup();
    const sha256 = "A".repeat(43) + "=";
    for (const [contentType, limit] of [
      ["video/mp4", 100 * MiB],
      ["video/quicktime", 100 * MiB],
      ["video/webm", 100 * MiB],
      ["application/pdf", 20 * MiB],
      ["image/webp", 10 * MiB],
    ] as const) {
      const start = await x.ask(new Uint8Array(1), { contentType, size: limit, sha256 });
      expect(start).toMatchObject({ store: "r2" });
      await expect(
        x.ask(new Uint8Array(1), { contentType, size: limit + 1, sha256 }),
      ).rejects.toMatchObject(code("VALIDATION", { reason: "tooLarge" }));
    }
    await expect(
      x.ask(new Uint8Array(1), { contentType: "video/mp4", size: 100 * MiB + 1, sha256 }),
    ).rejects.toMatchObject({ data: { message: "A video is at most 100 MB" } });
  });

  it("finalizes each accepted type by its bytes and keeps the cleaned file name", async () => {
    const x = await setup();
    for (const [contentType, bytes, fileName] of [
      ["video/mp4", mp4(), "demo.mp4"],
      ["video/webm", webm(), "../clip.webm"],
      ["application/pdf", pdf(), "Q3 plan.pdf"],
    ] as const) {
      const start = await x.ask(bytes, { contentType, fileName });
      if (start.store !== "r2") throw new Error("expected an r2 start");
      await x.r2.put(`files/${start.attachmentId}`, bytes);
      expect(await x.finalize(start.attachmentId)).toMatchObject({ contentType });
    }
    const names = (await x.rows()).map((row) => row.fileName).sort();
    expect(names).toEqual(["Q3 plan.pdf", "clip.webm", "demo.mp4"]);
  });

  it("refuses bytes whose type differs from the declared one (an mp4 name on a PDF)", async () => {
    const x = await setup();
    const bytes = pdf();
    const start = await x.ask(bytes, { contentType: "video/mp4", fileName: "demo.mp4" });
    if (start.store !== "r2") throw new Error("expected an r2 start");
    await x.r2.put(`files/${start.attachmentId}`, bytes);
    await expect(x.finalize(start.attachmentId)).rejects.toMatchObject(
      code("VALIDATION", { reason: "type" }),
    );
    expect(await x.rows()).toHaveLength(0);
    expect(x.r2.objects.has(`files/${start.attachmentId}`)).toBe(false);
  });

  it("checks the limit of the type again at finalize", async () => {
    const x = await setup();
    const bytes = pdf(64);
    const start = await x.ask(bytes, { contentType: "application/pdf" });
    if (start.store !== "r2") throw new Error("expected an r2 start");
    await x.r2.put(`files/${start.attachmentId}`, bytes);
    // A row that outgrew its limit after the ticket (a bug elsewhere, or a changed limit).
    await x.t.run(async (ctx) => {
      const [row] = await ctx.db.query("attachments").collect();
      if (row) await ctx.db.patch(row._id, { size: 20 * MiB + 1 });
    });
    const objects = x.r2.objects.get(`files/${start.attachmentId}`)!;
    objects.bytes = pdf(20 * MiB + 1);
    await expect(x.finalize(start.attachmentId)).rejects.toMatchObject(
      code("VALIDATION", { reason: "tooLarge" }),
    );
    expect(await x.rows()).toHaveLength(0);
  });

  it("signs the original name into the read URL of a finalized file", async () => {
    const x = await setup();
    const bytes = pdf();
    const start = await x.ask(bytes, { contentType: "application/pdf", fileName: "Q3 plan.pdf" });
    if (start.store !== "r2") throw new Error("expected an r2 start");
    await x.r2.put(`files/${start.attachmentId}`, bytes);
    await x.finalize(start.attachmentId);
    const { urls } = await x.urls();
    expect(q(urls[start.attachmentId]!, "response-content-disposition")).toBe(
      `inline; filename="Q3 plan.pdf"; filename*=UTF-8''Q3%20plan.pdf`,
    );
  });
});
