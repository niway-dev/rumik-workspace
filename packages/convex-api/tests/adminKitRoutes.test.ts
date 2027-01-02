import { register } from "niway-admin-kit-convex/test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import { ADMIN_KIT_BASE_PATH, CLIENT_IP_HEADER } from "../convex/lib/adminKitRoutes";
import { newTest } from "./helpers";

const ISSUER = "https://team.example.com";
const AUDIENCE = "panel-audience";
const OPERATOR = "ops@example.com";
const KIT_SECRET = "kit-secret-".padEnd(40, "x");
const OPS_SECRET = "ops-secret-".padEnd(40, "x");
const HOOK_URL = "https://hooks.example.com/approved";
const HOOK_SECRET = "hook-secret-".padEnd(40, "x");
const LEAD = { email: "lead@example.com", teamSize: "2-5", currentTools: "Linear" };
const ADMIN_ROUTES = [
  ["GET", "/waitlist/list"],
  ["GET", "/waitlist/stats"],
  ["GET", "/waitlist/config"],
  ["POST", "/waitlist/approve"],
  ["POST", "/waitlist/bulk-approve"],
  ["POST", "/waitlist/reject"],
  ["POST", "/waitlist/bulk-reject"],
  ["POST", "/waitlist/run-action"],
  ["POST", "/waitlist/retry-hook"],
] as const;

const RSA = {
  name: "RSASSA-PKCS1-v1_5",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
};
let keys: CryptoKeyPair;
let strangerKeys: CryptoKeyPair;
let jwks: unknown;

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
  strangerKeys = (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  jwks = { keys: [{ ...jwk, kid: "k1" }] };
});

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const encode = (value: unknown) =>
  base64Url(new TextEncoder().encode(JSON.stringify(value)) as Uint8Array);

/** An Access assertion; `claims` overrides one field at a time. */
async function assertion(claims: Record<string, unknown> = {}, signer = keys): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: ISSUER,
    aud: [AUDIENCE],
    sub: "person",
    email: OPERATOR,
    iat: now,
    exp: now + 600,
    ...claims,
  };
  const body = `${encode({ alg: "RS256", kid: "k1" })}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(
    RSA.name,
    signer.privateKey,
    new TextEncoder().encode(body),
  );
  return `${body}.${base64Url(new Uint8Array(signature))}`;
}

/** Every outbound call of the routes: signing keys, Turnstile and the approval webhook. */
let hookStatus = 200;
let hookCalls: { headers: Headers; body: Record<string, unknown> }[] = [];
const outbound = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === `${ISSUER}/cdn-cgi/access/certs`) return Response.json(jwks);
  if (url.startsWith("https://challenges.cloudflare.com/")) {
    const form = new URLSearchParams(String(init?.body));
    return Response.json({ success: form.get("response") === "human" });
  }
  if (url === HOOK_URL) {
    hookCalls.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
    return new Response(null, { status: hookStatus });
  }
  throw new Error(`unexpected outbound call: ${url}`);
});

beforeEach(() => {
  hookStatus = 200;
  hookCalls = [];
  vi.stubGlobal("fetch", outbound);
  vi.stubEnv("ADMIN_KIT_SECRET", KIT_SECRET);
  vi.stubEnv("ADMIN_KIT_ACCESS_ISSUER", ISSUER);
  vi.stubEnv("ADMIN_KIT_ACCESS_AUDIENCE", AUDIENCE);
  vi.stubEnv("ADMIN_KIT_OPERATOR_EMAILS", ` ${OPERATOR.toUpperCase()} , other@example.com`);
  vi.stubEnv("ADMIN_KIT_TURNSTILE_SECRET", "turnstile");
  // A refused token and a failing hook are logged on purpose.
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type T = ReturnType<typeof newTest>;
function setup(): T {
  const t = newTest();
  register(t);
  return t;
}

function call(
  t: T,
  method: string,
  path: string,
  { body, headers = {} }: { body?: unknown; headers?: Record<string, string> } = {},
) {
  return t.fetch(`${ADMIN_KIT_BASE_PATH}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
  });
}

const join = (t: T, body: unknown = LEAD, headers: Record<string, string> = {}) =>
  call(t, "POST", "/waitlist/join", {
    body,
    headers: { "x-captcha-response": "human", ...headers },
  });

async function asOperator(t: T, method: string, path: string, body?: unknown) {
  const response = await call(t, method, path, {
    body,
    headers: { "cf-access-jwt-assertion": await assertion() },
  });
  return { status: response.status, body: await response.json() };
}

async function onlyEntry(t: T) {
  const { body } = await asOperator(t, "GET", "/waitlist/list");
  expect(body.entries).toHaveLength(1);
  return body.entries[0];
}

const allowlist = async (t: T) =>
  (await t.query(internal.signupAllowlist.getAllowlistStatus, { emails: [LEAD.email] })).entries[0];

describe("admin kit routes: switched off and authorization", () => {
  it("answers 404 on every route while the secret is unset or under 32 characters", async () => {
    const t = setup();
    for (const value of ["", "x".repeat(31)]) {
      vi.stubEnv("ADMIN_KIT_SECRET", value);
      for (const [method, path] of [
        ...ADMIN_ROUTES,
        ["POST", "/waitlist/join"],
        ["GET", "/waitlist/status"],
        ["GET", "/waitlist/fields"],
      ] as const) {
        expect((await call(t, method, path)).status, path).toBe(404);
      }
    }
  });

  it("answers 401 on every admin route to a caller with no valid assertion", async () => {
    const t = setup();
    for (const [method, path] of ADMIN_ROUTES) {
      expect((await call(t, method, path)).status, path).toBe(401);
    }
    const past = Math.floor(Date.now() / 1000) - 3600;
    const bad = {
      expired: await assertion({ exp: past }),
      "no expiry": await assertion({ exp: undefined }),
      "other issuer": await assertion({ iss: "https://evil.example.com" }),
      "other audience": await assertion({ aud: ["another-app"] }),
      "other signer": await assertion({}, strangerKeys),
      "not a token": "abc",
    };
    for (const [name, token] of Object.entries(bad)) {
      const response = await call(t, "GET", "/waitlist/list", {
        headers: { "cf-access-jwt-assertion": token },
      });
      expect(response.status, name).toBe(401);
    }
    const spoofed = await call(t, "GET", "/waitlist/list", {
      headers: {
        "cf-access-authenticated-user-email": OPERATOR,
        authorization: `Bearer ${OPS_SECRET}`,
      },
    });
    expect(spoofed.status).toBe(401);
  });

  it("answers 403 on every admin route to a signed-in person who is not an operator", async () => {
    const t = setup();
    const token = await assertion({ email: "someone@example.com" });
    for (const [method, path] of ADMIN_ROUTES) {
      const response = await call(t, method, path, {
        headers: { "cf-access-jwt-assertion": token },
      });
      expect(response.status, path).toBe(403);
    }
  });

  it("knows no operator while an Access setting is missing", async () => {
    const t = setup();
    for (const name of ["ADMIN_KIT_ACCESS_ISSUER", "ADMIN_KIT_ACCESS_AUDIENCE"]) {
      vi.stubEnv(name, "");
      expect((await asOperator(t, "GET", "/waitlist/list")).status, name).toBe(401);
      vi.stubEnv(name, name.endsWith("ISSUER") ? ISSUER : AUDIENCE);
    }
    vi.stubEnv("ADMIN_KIT_OPERATOR_EMAILS", "");
    expect((await asOperator(t, "GET", "/waitlist/list")).status).toBe(403);
  });

  it("limits failed authorizations per address and sends no CORS header", async () => {
    const t = setup();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      const response = await call(t, "GET", "/waitlist/list", {
        headers: { "x-forwarded-for": "203.0.113.9", origin: "https://evil.example.com" },
      });
      statuses.push(response.status);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(statuses.slice(0, 30).every((status) => status === 401)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});

describe("admin kit routes: public join", () => {
  it("stores the form's fields and refuses the ones only the server writes", async () => {
    const t = setup();
    const forged = { ...LEAD, approvalNotifiedAt: "2020-01-01T00:00:00.000Z" };
    expect((await join(t, forged)).status).toBe(400);
    expect((await join(t, { ...LEAD, useCase: "Docs" })).status).toBe(200);
    const entry = await onlyEntry(t);
    expect(entry).toMatchObject({ ...LEAD, useCase: "Docs", status: "pending" });
    expect(entry.approvalNotifiedAt ?? null).toBeNull();
    expect(await allowlist(t)).toBeUndefined();
  });

  it("refuses a join with no captcha, a failed one, or no captcha secret configured", async () => {
    const t = setup();
    expect((await call(t, "POST", "/waitlist/join", { body: LEAD })).status).toBe(400);
    expect((await join(t, LEAD, { "x-captcha-response": "bot" })).status).toBe(403);
    vi.stubEnv("ADMIN_KIT_TURNSTILE_SECRET", "");
    expect((await join(t)).status).toBe(403);
    expect((await asOperator(t, "GET", "/waitlist/list")).body.total).toBe(0);
  });

  it("limits joins per visitor, and believes the forwarded address only with the operator bearer", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = setup();
    const from = async (ip: string, bearer: string) =>
      (
        await join(t, LEAD, {
          "x-forwarded-for": "198.51.100.1",
          [CLIENT_IP_HEADER]: ip,
          authorization: `Bearer ${bearer}`,
        })
      ).status;
    for (let i = 0; i < 5; i++) expect(await from("203.0.113.1", OPS_SECRET)).toBe(200);
    expect(await from("203.0.113.1", OPS_SECRET)).toBe(429);
    expect(await from("203.0.113.2", OPS_SECRET)).toBe(200);
    // Without the bearer every made-up address is the caller's own one.
    for (let i = 0; i < 5; i++) expect(await from(`203.0.113.${10 + i}`, "wrong")).toBe(200);
    expect(await from("203.0.113.99", "wrong")).toBe(429);
  });

  it("refuses a body over the limit", async () => {
    const t = setup();
    expect((await join(t, { ...LEAD, useCase: "x".repeat(70_000) })).status).toBe(413);
  });
});

describe("admin kit routes: operator decisions", () => {
  it("approving grants sign-up and calls no webhook when none is configured", async () => {
    const t = setup();
    await join(t);
    const { id } = await onlyEntry(t);
    expect((await asOperator(t, "POST", "/waitlist/approve", { id })).status).toBe(200);
    expect(await onlyEntry(t)).toMatchObject({ status: "approved", lastHookStatus: "ok" });
    expect(await allowlist(t)).toMatchObject({ status: "approved", batchLabel: "waitlist" });
    expect(hookCalls).toEqual([]);
  });

  it("notifies once, records a failed webhook and lets the operator retry it", async () => {
    vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_URL", HOOK_URL);
    vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_SECRET", HOOK_SECRET);
    const t = setup();
    await join(t);
    const { id } = await onlyEntry(t);
    hookStatus = 500;
    await asOperator(t, "POST", "/waitlist/approve", { id });
    const failed = await onlyEntry(t);
    expect(failed).toMatchObject({ status: "approved", lastHookStatus: "failed" });
    expect(failed.lastHookError).toContain("500");
    expect(JSON.stringify(failed)).not.toContain(HOOK_SECRET);
    expect(await allowlist(t)).toMatchObject({ status: "approved" });

    hookStatus = 200;
    await asOperator(t, "POST", "/waitlist/retry-hook", { ids: [id] });
    const sent = await onlyEntry(t);
    expect(sent.lastHookStatus).toBe("ok");
    expect(sent.approvalNotifiedAt).toBeTruthy();
    expect(hookCalls).toHaveLength(2);
    expect(hookCalls[1]!.headers.get("authorization")).toBe(`Bearer ${HOOK_SECRET}`);
    expect(hookCalls[1]!.body).toMatchObject({
      type: "waitlist.approved",
      entryId: id,
      email: LEAD.email,
    });
    expect(hookCalls[1]!.body.id).toBe(hookCalls[0]!.body.id);

    expect((await asOperator(t, "POST", "/waitlist/approve", { id })).status).toBe(409);
    await asOperator(t, "POST", "/waitlist/retry-hook", { ids: [id] });
    expect(hookCalls).toHaveLength(2);
  });

  it("counts a redirect of the webhook as a failure", async () => {
    vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_URL", HOOK_URL);
    vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_SECRET", HOOK_SECRET);
    const t = setup();
    await join(t);
    const { id } = await onlyEntry(t);
    hookStatus = 302;
    await asOperator(t, "POST", "/waitlist/approve", { id });
    expect((await onlyEntry(t)).lastHookStatus).toBe("failed");
    expect(hookCalls).toHaveLength(1);
  });

  it("does not reopen sign-up on a retry after a revocation made outside the panel", async () => {
    vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_URL", HOOK_URL);
    vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_SECRET", HOOK_SECRET);
    const t = setup();
    await join(t);
    const { id } = await onlyEntry(t);
    hookStatus = 500;
    await asOperator(t, "POST", "/waitlist/approve", { id });
    await t.mutation(internal.signupAllowlist.revokeEmail, { email: LEAD.email });

    hookStatus = 200;
    await asOperator(t, "POST", "/waitlist/retry-hook", { ids: [id] });
    expect(await allowlist(t)).toMatchObject({ status: "revoked" });
    expect(hookCalls).toHaveLength(1);
    expect((await onlyEntry(t)).lastHookStatus).toBe("failed");
  });

  it("a new approval does admit a person revoked before it", async () => {
    const t = setup();
    await t.mutation(internal.signupAllowlist.approveEmails, { emails: [LEAD.email] });
    await t.mutation(internal.signupAllowlist.revokeEmail, { email: LEAD.email });
    await join(t);
    const { id } = await onlyEntry(t);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await asOperator(t, "POST", "/waitlist/approve", { id });
    expect(await allowlist(t)).toMatchObject({ status: "approved" });
  });

  it("fails visibly, without calling, when the webhook is not https or has no secret", async () => {
    for (const [url, secret] of [
      ["http://hooks.example.com/approved", HOOK_SECRET],
      [HOOK_URL, ""],
      [HOOK_URL, "x".repeat(31)],
    ] as const) {
      vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_URL", url);
      vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_SECRET", secret);
      const t = setup();
      await join(t);
      const { id } = await onlyEntry(t);
      await asOperator(t, "POST", "/waitlist/approve", { id });
      expect((await onlyEntry(t)).lastHookStatus).toBe("failed");
    }
    expect(hookCalls).toEqual([]);
  });

  it("revoking closes sign-up, and retrying the failed approval does not reopen it", async () => {
    vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_URL", HOOK_URL);
    vi.stubEnv("ADMIN_KIT_APPROVAL_WEBHOOK_SECRET", HOOK_SECRET);
    const t = setup();
    await join(t);
    const { id } = await onlyEntry(t);
    const revoke = () =>
      asOperator(t, "POST", "/waitlist/run-action", { actionId: "revoke-access", ids: [id] });
    await revoke();
    expect((await onlyEntry(t)).accessRevokedAt ?? null).toBeNull();

    hookStatus = 500;
    await asOperator(t, "POST", "/waitlist/approve", { id });
    expect((await revoke()).status).toBe(200);
    expect(await allowlist(t)).toMatchObject({ status: "revoked" });

    hookStatus = 200;
    await asOperator(t, "POST", "/waitlist/retry-hook", { ids: [id] });
    expect(await allowlist(t)).toMatchObject({ status: "revoked" });
    expect(hookCalls).toHaveLength(1);
    expect((await onlyEntry(t)).lastHookStatus).toBe("failed");
  });
});
