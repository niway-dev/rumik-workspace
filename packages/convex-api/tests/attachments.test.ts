import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { signAttachment } from "../convex/lib/attachmentFiles";
import type { Id } from "../convex/_generated/dataModel";
import { newTest, seedWorkspace } from "./helpers";
import { reserve } from "./reservations";

/** What the sized `generateUploadUrl` asks of the client: the declared size and type. */
const DECL = { size: 64, contentType: "image/png" as const };

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const GIF = [...new TextEncoder().encode("GIF89a")];
const WEBP = [...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBP")];

const bytesOf = (head: number[], size = head.length) => {
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  return out;
};

const code = (c: string, extra: Record<string, unknown> = {}) => ({
  data: { code: c, ...extra },
});

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  const issueId = newLogicalId();
  const target = { teamId: s.teamA, rootKind: "issue" as const, rootId: issueId };
  const store = (bytes: Uint8Array) =>
    t.run(async (ctx) => await ctx.storage.store(new Blob([bytes as BlobPart])));
  /**
   * The client's two calls around a stored file: `generateUploadUrl` reserves the file's own size
   * (at most the image limit), then `finalize` names the file and the reservation. `attachmentId`
   * overrides the reservation, for a call that skips it.
   */
  const finalize = async (
    who: typeof alice,
    storageId: Id<"_storage">,
    over: Partial<typeof target> & { declared?: number; attachmentId?: string } = {},
  ) => {
    const { declared, attachmentId, ...root } = over;
    return who.action(api.attachments.finalize, {
      ...w,
      ...target,
      ...root,
      storageId,
      attachmentId:
        attachmentId ??
        (await reserve(
          t,
          who,
          { ...w, ...target, ...root },
          storageId,
          declared === undefined ? {} : { size: declared },
        )),
    });
  };
  const upload = async (who = alice, bytes = bytesOf(PNG, 64), over: Partial<typeof target> = {}) =>
    await finalize(who, await store(bytes), over);
  const rows = () => t.run((ctx) => ctx.db.query("attachments").collect());
  const files = () => t.run((ctx) => ctx.db.system.query("_storage").collect());
  const create = (descriptionJson: string, id = issueId) =>
    alice.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: id,
      teamId: s.teamA,
      title: "With images",
      descriptionJson,
    });
  return { t, s, w, alice, bob, issueId, target, store, finalize, upload, rows, files, create };
}

const image = (src: string) => ({ type: "image", attrs: { src } });
const docOf = (...srcs: string[]) =>
  JSON.stringify({
    type: "doc",
    content: srcs.map((src) => ({ type: "paragraph", content: [image(src)] })),
  });

const env = () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-attachments");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
};

describe("AC10: uploading", () => {
  env();

  it("stores each accepted image type, detected from its bytes", async () => {
    const x = await setup();
    for (const [head, type] of [
      [PNG, "image/png"],
      [JPEG, "image/jpeg"],
      [GIF, "image/gif"],
      [WEBP, "image/webp"],
    ] as const) {
      expect(await x.upload(x.alice, bytesOf([...head], 64))).toMatchObject({ contentType: type });
    }
    expect(await x.rows()).toHaveLength(4);
  });

  it("records a pending attachment of the uploader", async () => {
    const x = await setup();
    const result = await x.upload();
    expect(result).toMatchObject({ contentType: "image/png", size: 64 });
    const rows = await x.rows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: result.attachmentId,
      state: "pending",
      rootId: x.issueId,
      workspaceId: x.s.workspaceId,
      uploadedBy: { kind: "member", id: x.s.alice.memberId },
    });
  });

  it("refuses a file that is not an image by its bytes and deletes it", async () => {
    const x = await setup();
    const storageId = await x.store(new TextEncoder().encode("<svg onload=alert(1)></svg>"));
    await expect(x.finalize(x.alice, storageId)).rejects.toMatchObject(
      code("VALIDATION", { reason: "type" }),
    );
    expect(await x.rows()).toHaveLength(0);
    expect(await x.files()).toHaveLength(0);
  });

  it("refuses an image over 10 MiB and deletes it", async () => {
    const x = await setup();
    // `generateUploadUrl` only reserves up to the image limit, so a larger file is one the
    // reservation did not pay for.
    const storageId = await x.store(bytesOf(PNG, 10 * 1024 * 1024 + 1));
    await expect(x.finalize(x.alice, storageId)).rejects.toMatchObject(
      code("VALIDATION", { reason: "mismatch" }),
    );
    expect(await x.rows()).toHaveLength(0);
    expect(await x.files()).toHaveLength(0);
  });

  it("takes an image of exactly 10 MiB", async () => {
    const x = await setup();
    expect(await x.upload(x.alice, bytesOf(PNG, 10 * 1024 * 1024))).toMatchObject({
      size: 10 * 1024 * 1024,
    });
  });

  it("refuses the same file twice and keeps it for the first row", async () => {
    const x = await setup();
    const storageId = await x.store(bytesOf(PNG, 32));
    await x.finalize(x.alice, storageId);
    await expect(x.finalize(x.alice, storageId)).rejects.toMatchObject(
      code("VALIDATION", { reason: "duplicate" }),
    );
    expect(await x.rows()).toHaveLength(1);
    expect(await x.files()).toHaveLength(1);
  });

  it("refuses a file that was never uploaded", async () => {
    const x = await setup();
    const storageId = await x.store(bytesOf(PNG, 32));
    await x.t.run((ctx) => ctx.storage.delete(storageId));
    await expect(x.finalize(x.alice, storageId)).rejects.toMatchObject(
      code("VALIDATION", { reason: "missing" }),
    );
  });

  it("holds at most 25 attached images per issue", async () => {
    const x = await setup();
    const srcs: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      const up = await x.upload(x.alice, bytesOf([...PNG, i], 16));
      srcs.push(`attachment:${up.attachmentId}`);
    }
    await x.create(docOf(...srcs));
    // The 26th file is refused when its reservation is asked for, before any byte is sent.
    await expect(
      x.alice.mutation(api.attachments.generateUploadUrl, { ...DECL, ...x.w, ...x.target }),
    ).rejects.toMatchObject(code("VALIDATION", { reason: "full" }));
    expect(await x.rows()).toHaveLength(25);
    expect(await x.files()).toHaveLength(25);
  });

  it("limits generateUploadUrl per member", async () => {
    const x = await setup();
    // One root per call: every call writes a reservation row, and a root holds at most 25.
    const ask = (who: typeof x.alice) =>
      who.mutation(api.attachments.generateUploadUrl, {
        ...DECL,
        ...x.w,
        ...x.target,
        rootId: newLogicalId(),
      });
    for (let i = 0; i < 30; i += 1) expect(typeof (await ask(x.alice)).uploadUrl).toBe("string");
    await expect(ask(x.alice)).rejects.toMatchObject(code("RATE_LIMITED"));
    // Another member has a bucket of their own.
    expect(typeof (await ask(x.bob)).uploadUrl).toBe("string");
  });

  it("refuses a member without write access to the team (before the rate limit)", async () => {
    const x = await setup();
    // Alice is a plain member: the issue-less target names team B, which she is not part of.
    await expect(
      x.alice.mutation(api.attachments.generateUploadUrl, {
        ...DECL,
        ...x.w,
        ...x.target,
        teamId: x.s.teamB,
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("refuses to upload against another team's existing issue", async () => {
    const x = await setup();
    const issueId = newLogicalId();
    const olivia = x.t.withIdentity(x.s.olivia.identity);
    await olivia.mutation(api.issues.createIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId,
      teamId: x.s.teamB,
      title: "Team B only",
    });
    await expect(
      x.alice.mutation(api.attachments.generateUploadUrl, {
        ...DECL,
        ...x.w,
        teamId: x.s.teamA,
        rootKind: "issue",
        rootId: issueId,
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("refuses an upload against a doc that does not exist (a doc is created first)", async () => {
    const x = await setup();
    await expect(
      x.alice.mutation(api.attachments.generateUploadUrl, {
        ...DECL,
        ...x.w,
        rootKind: "doc",
        rootId: newLogicalId(),
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("refuses an issue upload that names no team", async () => {
    const x = await setup();
    await expect(
      x.alice.mutation(api.attachments.generateUploadUrl, {
        ...DECL,
        ...x.w,
        rootKind: "issue",
        rootId: newLogicalId(),
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
  });
});

describe("AC11: claiming on create and on save", () => {
  env();

  const save = (
    x: Awaited<ReturnType<typeof setup>>,
    who: typeof x.alice,
    content: unknown,
    baseRev: number,
  ) =>
    who.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: x.issueId,
      baseRev,
      content,
    });
  const doc = (...srcs: string[]) => JSON.parse(docOf(...srcs));
  const stateOf = async (x: Awaited<ReturnType<typeof setup>>, id: string) =>
    (await x.rows()).find((row) => row.id === id)?.state;

  it("createIssue attaches the images its description names", async () => {
    const x = await setup();
    const a = await x.upload(x.alice, bytesOf([...PNG, 1], 16));
    const b = await x.upload(x.alice, bytesOf([...PNG, 2], 16));
    await x.create(docOf(`attachment:${a.attachmentId}`));
    expect(await stateOf(x, a.attachmentId)).toBe("attached");
    expect(await stateOf(x, b.attachmentId)).toBe("pending");
  });

  it("refuses an unknown attachment id and rolls the whole create back", async () => {
    const x = await setup();
    await expect(x.create(docOf(`attachment:${newLogicalId()}`))).rejects.toMatchObject(
      code("VALIDATION"),
    );
    expect(await x.t.run((ctx) => ctx.db.query("issues").collect())).toHaveLength(0);
  });

  it("refuses another member's pending upload and gives the same answer as for a missing one", async () => {
    const x = await setup();
    const bobs = await x.upload(x.bob);
    const missing = newLogicalId();
    const errorOf = async (id: string) => {
      try {
        await x.create(docOf(`attachment:${id}`));
      } catch (error) {
        return (error as { data: unknown }).data;
      }
      throw new Error("expected a refusal");
    };
    expect(await errorOf(bobs.attachmentId)).toEqual(await errorOf(missing));
    expect(await stateOf(x, bobs.attachmentId)).toBe("pending");
  });

  it("refuses an attachment of another issue", async () => {
    const x = await setup();
    const up = await x.upload(x.alice, bytesOf(PNG, 16), { rootId: newLogicalId() });
    await expect(x.create(docOf(`attachment:${up.attachmentId}`))).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });

  it("refuses a data: image and any other scheme, and takes http(s) links", async () => {
    const x = await setup();
    for (const src of ["data:image/png;base64,AAAA", "javascript:alert(1)", "ftp://x/y.png", ""]) {
      await expect(x.create(docOf(src))).rejects.toMatchObject(code("VALIDATION"));
    }
    await x.create(docOf("https://example.com/a.png", "http://example.com/b.png"));
    expect(await x.t.run((ctx) => ctx.db.query("issues").collect())).toHaveLength(1);
  });

  it("saveBody claims new images and orphans the ones the body dropped", async () => {
    const x = await setup();
    const a = await x.upload(x.alice, bytesOf([...PNG, 1], 16));
    const b = await x.upload(x.alice, bytesOf([...PNG, 2], 16));
    await x.create(docOf(`attachment:${a.attachmentId}`));
    await save(x, x.alice, doc(`attachment:${b.attachmentId}`), 1);
    expect(await stateOf(x, a.attachmentId)).toBe("orphaned");
    expect(await stateOf(x, b.attachmentId)).toBe("attached");
    // Pasting the first one back attaches it again (undo).
    await save(x, x.alice, doc(`attachment:${a.attachmentId}`, `attachment:${b.attachmentId}`), 2);
    expect(await stateOf(x, a.attachmentId)).toBe("attached");
    expect(await stateOf(x, b.attachmentId)).toBe("attached");
  });

  it("a refused save changes nothing", async () => {
    const x = await setup();
    const a = await x.upload(x.alice, bytesOf([...PNG, 1], 16));
    await x.create(docOf(`attachment:${a.attachmentId}`));
    await expect(save(x, x.alice, doc(`attachment:${newLogicalId()}`), 1)).rejects.toMatchObject(
      code("VALIDATION"),
    );
    expect(await stateOf(x, a.attachmentId)).toBe("attached");
  });

  it("refuses a save that would push the issue past 25 images", async () => {
    const x = await setup();
    const first = await x.upload(x.alice, bytesOf([...PNG, 0], 16));
    await x.create(docOf(`attachment:${first.attachmentId}`));
    const srcs = [`attachment:${first.attachmentId}`];
    for (let i = 1; i < 26; i += 1) {
      // Rows are inserted directly: the upload cap is checked at finalize, the claim cap here.
      const id = newLogicalId();
      await x.t.run(async (ctx) => {
        const storageId = await ctx.storage.store(new Blob([bytesOf([...PNG, i], 16) as BlobPart]));
        await ctx.db.insert("attachments", {
          id,
          workspaceId: x.s.workspaceId,
          rootKind: "issue",
          rootId: x.issueId,
          storageId,
          contentType: "image/png",
          size: 16,
          sha256: `h${i}`,
          uploadedBy: { kind: "member", id: x.s.alice.memberId },
          state: "pending",
          createdAt: Date.now(),
        });
      });
      srcs.push(`attachment:${id}`);
    }
    await expect(save(x, x.alice, doc(...srcs), 1)).rejects.toMatchObject(code("VALIDATION"));
  });

  it("refuses an attachment id that is not a row of this doc, and takes plain web images", async () => {
    const x = await setup();
    const docId = newLogicalId();
    await x.alice.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `team:${x.s.teamA}`,
      title: "A doc",
    });
    await expect(
      x.alice.mutation(api.bodies.saveBody, {
        ...x.w,
        operationId: newLogicalId(),
        rootKind: "doc",
        rootId: docId,
        baseRev: 0,
        content: doc(`attachment:${newLogicalId()}`),
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
    // Plain web images in a doc body stay allowed.
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.w,
      operationId: newLogicalId(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: doc("https://example.com/a.png"),
    });
  });
});

const HOUR = 3_600_000;
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const DAY = 24 * HOUR;

type X = Awaited<ReturnType<typeof setup>>;

/** Uploads one image and attaches it to the issue by creating it. */
async function attachedImage(x: X, seed = 1) {
  const up = await x.upload(x.alice, bytesOf([...PNG, seed], 16));
  await x.create(docOf(`attachment:${up.attachmentId}`));
  return up.attachmentId;
}

const resolve = (x: X, who: typeof x.alice, window = 1) =>
  who.query(api.attachments.resolveUrls, { ...x.w, rootKind: "issue", rootId: x.issueId, window });

/** The path and query of a signed URL, which `t.fetch` takes. */
const pathOf = (url: string) => {
  const parsed = new URL(url, "http://localhost");
  return `${parsed.pathname}${parsed.search}`;
};

describe("AC12: resolving and serving", () => {
  env();

  it("gives a reader who can read the issue a signed URL for an attached image", async () => {
    const x = await setup();
    const id = await attachedImage(x);
    const { urls } = await resolve(x, x.alice);
    expect(Object.keys(urls)).toEqual([id]);
    expect(urls[id]).toMatch(new RegExp(`/files/v1/${id}\\?exp=\\d+&sig=[A-Za-z0-9_-]+$`));
    expect(urls[id]).not.toContain("/api/storage/");
    // Bob is on team A as well.
    expect(Object.keys((await resolve(x, x.bob)).urls)).toEqual([id]);
  });

  it("gives nothing to a member who cannot read the issue", async () => {
    const x = await setup();
    // An issue of team B, which Alice is not part of, holding an attached image.
    const olivia = x.t.withIdentity(x.s.olivia.identity);
    const otherIssue = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: otherIssue,
      teamId: x.s.teamB,
      title: "Team B",
    });
    await x.t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob([bytesOf(PNG, 16) as BlobPart]));
      await ctx.db.insert("attachments", {
        id: newLogicalId(),
        workspaceId: x.s.workspaceId,
        rootKind: "issue",
        rootId: otherIssue,
        storageId,
        contentType: "image/png",
        size: 16,
        sha256: "h",
        uploadedBy: { kind: "member", id: x.s.olivia.memberId },
        state: "attached",
        createdAt: Date.now(),
      });
    });
    const ask = (who: typeof x.alice) =>
      who.query(api.attachments.resolveUrls, {
        ...x.w,
        rootKind: "issue",
        rootId: otherIssue,
        window: 1,
      });
    expect((await ask(x.alice)).urls).toEqual({});
    expect(Object.keys((await ask(x.bob)).urls)).toHaveLength(1); // Bob is on team B
  });

  it("shows a pending image only to its uploader", async () => {
    const x = await setup();
    const up = await x.upload(x.alice);
    expect(Object.keys((await resolve(x, x.alice)).urls)).toEqual([up.attachmentId]);
    expect((await resolve(x, x.bob)).urls).toEqual({});
  });

  it("bounds exp to 2 hours whatever window the caller passes", async () => {
    const x = await setup();
    await attachedImage(x);
    const now = Date.now();
    for (const window of [0, 1, Math.floor(now / HOUR), Number.MAX_SAFE_INTEGER]) {
      const { expiresAt } = await resolve(x, x.alice, window);
      expect(expiresAt).toBeGreaterThan(now);
      expect(expiresAt).toBeLessThanOrEqual(now + 2 * HOUR);
      expect(expiresAt % HOUR).toBe(0);
    }
    await expect(resolve(x, x.alice, 1.5)).rejects.toMatchObject(code("VALIDATION"));
  });

  it("serves the bytes for a valid signature", async () => {
    const x = await setup();
    const id = await attachedImage(x);
    const { urls } = await resolve(x, x.alice);
    const response = await x.t.fetch(pathOf(urls[id]!));
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytesOf([...PNG, 1], 16));
  });

  it("refuses an expired URL, an altered one, a deleted row and a missing signature", async () => {
    const x = await setup();
    const id = await attachedImage(x);
    const path = pathOf((await resolve(x, x.alice)).urls[id]!);
    const params = new URL(path, "http://localhost").searchParams;
    const exp = Number(params.get("exp"));
    const sig = params.get("sig")!;
    const base = `/files/v1/${id}`;

    expect((await x.t.fetch(`${base}?exp=${exp}`)).status).toBe(404); // no signature
    expect((await x.t.fetch(`${base}?sig=${sig}`)).status).toBe(404); // no exp
    expect((await x.t.fetch(`${base}?exp=${exp + HOUR}&sig=${sig}`)).status).toBe(404); // altered exp
    const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect((await x.t.fetch(`${base}?exp=${exp}&sig=${flipped}`)).status).toBe(404);
    // Other spellings of the same tag or the same exp are not the URL this server wrote.
    const lastIndex = BASE64URL.indexOf(sig.at(-1)!);
    const sibling = BASE64URL[lastIndex ^ 1]!; // same top four bits, other unused trailing bits
    expect((await x.t.fetch(`${base}?exp=${exp}&sig=${sig.slice(0, -1)}${sibling}`)).status).toBe(
      404,
    );
    expect((await x.t.fetch(`${base}?exp=0${exp}&sig=${sig}`)).status).toBe(404);
    expect((await x.t.fetch(`${base}?exp=${exp}.0&sig=${sig}`)).status).toBe(404);
    expect((await x.t.fetch(`/files/v1/%ZZ?exp=${exp}&sig=${sig}`)).status).toBe(404);
    expect((await x.t.fetch(`/files/v1/${newLogicalId()}?exp=${exp}&sig=${sig}`)).status).toBe(404);
    expect((await x.t.fetch(`/files/v1/not-an-id?exp=${exp}&sig=${sig}`)).status).toBe(404);
    // A correctly signed URL further than 2 hours ahead is not one this server issues.
    const far = Date.now() + 3 * HOUR;
    const farSig = await signAttachment("test-secret-for-attachments", id, far);
    expect((await x.t.fetch(`${base}?exp=${far}&sig=${farSig}`)).status).toBe(404);

    expect((await x.t.fetch(path)).status).toBe(200);
    vi.setSystemTime(exp + 1);
    expect((await x.t.fetch(path)).status).toBe(404); // expired
    vi.useRealTimers();
    await x.t.run(async (ctx) => {
      const row = await ctx.db.query("attachments").first();
      await ctx.db.delete(row!._id);
    });
    expect((await x.t.fetch(path)).status).toBe(404); // deleted row
  });

  it("refuses a URL signed with another secret", async () => {
    const x = await setup();
    const id = await attachedImage(x);
    const path = pathOf((await resolve(x, x.alice)).urls[id]!);
    vi.stubEnv("BETTER_AUTH_SECRET", "another-secret");
    expect((await x.t.fetch(path)).status).toBe(404);
  });
});

describe("AC13: response headers", () => {
  env();

  it("answers with the stored type, nosniff and a sandbox CSP, cached until exp", async () => {
    const x = await setup();
    const up = await x.upload(x.alice, bytesOf(JPEG, 16));
    await x.create(docOf(`attachment:${up.attachmentId}`));
    const { urls, expiresAt } = await resolve(x, x.alice);
    const response = await x.t.fetch(pathOf(urls[up.attachmentId]!));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
    const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("cache-control") ?? "")![1]);
    expect(maxAge).toBeLessThanOrEqual(Math.ceil((expiresAt - Date.now()) / 1000));
    expect(response.headers.get("cache-control")).toContain("private");
  });
});

describe("AC14: garbage collection", () => {
  env();

  const collect = (x: X) => x.t.mutation(internal.attachments.collectGarbage, {});
  const insertRow = (
    x: X,
    state: "pending" | "attached" | "orphaned",
    age: number,
    storageId: Id<"_storage">,
  ) =>
    x.t.run(async (ctx) => {
      const at = Date.now() - age;
      await ctx.db.insert("attachments", {
        id: newLogicalId(),
        workspaceId: x.s.workspaceId,
        rootKind: "issue",
        rootId: x.issueId,
        storageId,
        contentType: "image/png",
        size: 16,
        sha256: `h${String(storageId)}`,
        uploadedBy: { kind: "member", id: x.s.alice.memberId },
        state,
        createdAt: at,
        ...(state === "orphaned" ? { orphanedAt: at } : {}),
      });
    });

  it("deletes stale pending and orphaned rows with their files, and keeps the rest", async () => {
    const x = await setup();
    const stalePending = await x.store(bytesOf([...PNG, 1], 16));
    const freshPending = await x.store(bytesOf([...PNG, 2], 16));
    const staleOrphan = await x.store(bytesOf([...PNG, 3], 16));
    const freshOrphan = await x.store(bytesOf([...PNG, 4], 16));
    const oldAttached = await x.store(bytesOf([...PNG, 5], 16));
    await insertRow(x, "pending", 25 * HOUR, stalePending);
    await insertRow(x, "pending", 23 * HOUR, freshPending);
    await insertRow(x, "orphaned", 31 * DAY, staleOrphan);
    await insertRow(x, "orphaned", 29 * DAY, freshOrphan);
    await insertRow(x, "attached", 90 * DAY, oldAttached);

    expect(await collect(x)).toMatchObject({ pending: 1, orphaned: 1, files: 0, more: false });
    expect((await x.rows()).map((row) => row.storageId).sort()).toEqual(
      [freshPending, freshOrphan, oldAttached].sort(),
    );
    expect((await x.files()).map((file) => file._id).sort()).toEqual(
      [freshPending, freshOrphan, oldAttached].sort(),
    );
  });

  it("keeps the file when another row still holds it", async () => {
    const x = await setup();
    const shared = await x.store(bytesOf([...PNG, 1], 16));
    await insertRow(x, "pending", 25 * HOUR, shared);
    await insertRow(x, "attached", 1 * HOUR, shared);
    await collect(x);
    expect(await x.rows()).toHaveLength(1);
    expect(await x.files()).toHaveLength(1);
  });

  it("keeps a row and its file inside the windows", async () => {
    const x = await setup();
    const pending = await x.store(bytesOf([...PNG, 1], 16));
    const orphan = await x.store(bytesOf([...PNG, 2], 16));
    const attached = await x.store(bytesOf([...PNG, 3], 16));
    await insertRow(x, "pending", 23 * HOUR, pending);
    await insertRow(x, "orphaned", 29 * DAY, orphan);
    await insertRow(x, "attached", 400 * DAY, attached);
    const result = await collect(x);
    expect(result).toMatchObject({ pending: 0, orphaned: 0, files: 0, more: false });
    expect(await x.rows()).toHaveLength(3);
    expect(await x.files()).toHaveLength(3);
  });

  it("deletes a stale file that no row references, and spares a young one", async () => {
    const x = await setup();
    const stale = await x.store(bytesOf([...PNG, 1], 16));
    const held = await x.store(bytesOf([...PNG, 2], 16));
    await insertRow(x, "attached", 1 * HOUR, held);
    vi.setSystemTime(Date.now() + 25 * HOUR);
    const fresh = await x.store(bytesOf([...PNG, 3], 16)); // created at the shifted clock
    const result = await collect(x);
    expect(result.files).toBe(1); // `stale` was 25 h old and unheld
    const left = (await x.files()).map((file) => file._id).sort();
    expect(left).toEqual([held, fresh].sort());
    expect(left).not.toContain(stale);
  });
});

describe("AC11: publishChangeset claims too", () => {
  env();

  async function draft(x: X, descriptionJson: string, targetId = x.issueId) {
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.createChangeset, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId,
      name: "A draft",
    });
    await x.alice.mutation(api.changesets.appendChangesetOp, {
      ...x.w,
      operationId: newLogicalId(),
      changesetId,
      op: {
        opType: "create",
        targetKind: "issue",
        targetId,
        targetScopeKey: `team:${x.s.teamA}`,
        patch: { issueId: targetId, teamId: x.s.teamA, title: "Drafted" },
      } as never,
    });
    // `appendChangesetOp` refuses an `attachment:` image (AC17), so the stored op is written
    // directly: publish checks the claim again, and that is what this section covers.
    await x.t.run(async (ctx) => {
      const op = await ctx.db
        .query("changesetOps")
        .withIndex("by_changeset_seq", (q) => q.eq("changesetId", changesetId))
        .first();
      await ctx.db.patch(op!._id, {
        patch: { issueId: targetId, teamId: x.s.teamA, title: "Drafted", descriptionJson },
      });
    });
    return () =>
      x.alice.mutation(api.changesets.publishChangeset, {
        ...x.w,
        operationId: newLogicalId(),
        changesetId,
      });
  }

  it("attaches the images a published draft names", async () => {
    const x = await setup();
    const up = await x.upload();
    const publish = await draft(x, docOf(`attachment:${up.attachmentId}`));
    await publish();
    expect((await x.rows())[0]).toMatchObject({ state: "attached" });
  });

  it("refuses a draft naming an image of another issue and publishes nothing", async () => {
    const x = await setup();
    const up = await x.upload(x.alice, bytesOf(PNG, 16), { rootId: newLogicalId() });
    const publish = await draft(x, docOf(`attachment:${up.attachmentId}`));
    await expect(publish()).rejects.toMatchObject(code("VALIDATION"));
    expect(await x.t.run((ctx) => ctx.db.query("issues").collect())).toHaveLength(0);
    expect((await x.rows())[0]).toMatchObject({ state: "pending" });
  });
});

describe("review fixes", () => {
  env();

  it("replaces an image on a full issue and re-attaches an orphan at the cap", async () => {
    const x = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 25; i += 1) {
      ids.push((await x.upload(x.alice, bytesOf([...PNG, i], 16))).attachmentId);
    }
    await x.create(docOf(...ids.map((id) => `attachment:${id}`)));
    // Drop the first image, then bring it back in place of the second: 25 images each time.
    const save = (srcs: string[], baseRev: number) =>
      x.alice.mutation(api.bodies.saveBody, {
        ...x.w,
        operationId: newLogicalId(),
        rootKind: "issue",
        rootId: x.issueId,
        baseRev,
        content: JSON.parse(docOf(...srcs.map((id) => `attachment:${id}`))),
      });
    await save(ids.slice(1), 1);
    await save([ids[0]!, ...ids.slice(2)], 2);
    const states = Object.fromEntries((await x.rows()).map((row) => [row.id, row.state]));
    expect(states[ids[0]!]).toBe("attached");
    expect(states[ids[1]!]).toBe("orphaned");
  });

  it("refuses a body that names more than 25 images", async () => {
    const x = await setup();
    const srcs = Array.from({ length: 26 }, () => `attachment:${newLogicalId()}`);
    await expect(x.create(docOf(...srcs))).rejects.toMatchObject(code("VALIDATION"));
  });

  it("reads a body with a very large flat content array without a RangeError", async () => {
    const x = await setup();
    const content = {
      type: "doc",
      content: [{ type: "paragraph", content: Array.from({ length: 200_000 }, () => 0) }],
    };
    await expect(x.create(JSON.stringify(content))).resolves.toBeDefined();
  });

  it("answers an upload against an issue of another team the same as against a missing one", async () => {
    const x = await setup();
    const olivia = x.t.withIdentity(x.s.olivia.identity);
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId,
      teamId: x.s.teamB,
      title: "Team B",
    });
    const ask = async (rootId: string) => {
      try {
        await x.alice.mutation(api.attachments.generateUploadUrl, {
          ...DECL,
          ...x.w,
          teamId: x.s.teamB,
          rootKind: "issue",
          rootId,
        });
      } catch (error) {
        return (error as { data: unknown }).data;
      }
      throw new Error("expected a refusal");
    };
    expect(await ask(issueId)).toEqual(await ask(newLogicalId()));
  });
});

describe("AC17: a draft refuses an image", () => {
  env();

  const append = (x: Awaited<ReturnType<typeof setup>>, descriptionJson: string) =>
    (async () => {
      const changesetId = newLogicalId();
      await x.alice.mutation(api.changesets.createChangeset, {
        ...x.w,
        operationId: newLogicalId(),
        changesetId,
        name: "A draft",
      });
      return await x.alice.mutation(api.changesets.appendChangesetOp, {
        ...x.w,
        operationId: newLogicalId(),
        changesetId,
        op: {
          opType: "create",
          targetKind: "issue",
          targetId: x.issueId,
          targetScopeKey: `team:${x.s.teamA}`,
          patch: { issueId: x.issueId, teamId: x.s.teamA, title: "Drafted", descriptionJson },
        } as never,
      });
    })();

  it("rejects a create op whose description names an attachment", async () => {
    const x = await setup();
    const up = await x.upload();
    await expect(append(x, docOf(`attachment:${up.attachmentId}`))).rejects.toMatchObject(
      code("VALIDATION", { field: "patch.descriptionJson" }),
    );
  });

  it("rejects an attachment node even for an id that does not exist", async () => {
    const x = await setup();
    await expect(append(x, docOf("attachment:nope"))).rejects.toMatchObject(code("VALIDATION"));
  });

  it("still takes a text description and a remote image link", async () => {
    const x = await setup();
    await expect(append(x, docOf("https://example.com/a.png"))).resolves.toBeDefined();
  });
});

describe("AC18: an image follows its issue to another team", () => {
  env();

  it("shows the image to readers of the new team and to nobody who lost access", async () => {
    const x = await setup();
    const id = await attachedImage(x);
    const olivia = x.t.withIdentity(x.s.olivia.identity);
    await olivia.mutation(api.issues.moveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: x.issueId,
      toTeamId: x.s.teamB,
    });
    // Alice is on team A only: she lost the issue and gets no URL.
    expect((await resolve(x, x.alice)).urls).toEqual({});
    // Bob and Olivia are on team B: the same attachment resolves for them without any rewrite.
    expect(Object.keys((await resolve(x, x.bob)).urls)).toEqual([id]);
    expect(Object.keys((await resolve(x, olivia as typeof x.alice)).urls)).toEqual([id]);
    expect((await x.rows())[0]).toMatchObject({ id, state: "attached", rootId: x.issueId });
  });
});
