import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { bytesToBase64 } from "../convex/lib/githubCrypto";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

// Layer 9b.2: the Manifest Flow, the unified OAuth callback, `confirmFlow`, the repository cache
// and links, and the verified GitHub identity (AC5 to AC7). GitHub itself is a stubbed `fetch`.

const SITE = "https://app.example.com";
const CONVEX_SITE = "https://x.convex.site";
const RETURN = "/w/rumik/settings/github";

type Reply = { status?: number; body: unknown; headers?: Record<string, string> };
type Route = (url: URL, init: RequestInit | undefined) => Reply | undefined;

async function privateKeyPem(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return `-----BEGIN PRIVATE KEY-----\n${bytesToBase64(der)}\n-----END PRIVATE KEY-----`;
}

let pem: string;
const calls: string[] = [];
let routes: Route[] = [];

function stubGitHub(...extra: Route[]) {
  routes = extra;
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      calls.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
      for (const route of routes) {
        const reply = route(url, init);
        if (reply !== undefined) {
          return new Response(JSON.stringify(reply.body), {
            status: reply.status ?? 200,
            headers: { "content-type": "application/json", ...reply.headers },
          });
        }
      }
      return new Response("{}", { status: 404 });
    }),
  );
}

const when = (method: string, path: string, body: unknown, status = 200): Route => {
  return (url, init) =>
    (init?.method ?? "GET") === method && url.pathname === path ? { status, body } : undefined;
};

const MANIFEST_REPLY = () => ({
  id: 777,
  slug: "rumik-self-hosted",
  html_url: "https://github.com/apps/rumik-self-hosted",
  client_id: "Iv1.manifest",
  client_secret: "manifest-client-secret",
  webhook_secret: "manifest-webhook-secret",
  pem,
});

function deployment(extra: Record<string, string> = {}) {
  vi.stubEnv("SITE_URL", SITE);
  vi.stubEnv("CONVEX_SITE_URL", CONVEX_SITE);
  vi.stubEnv("BETTER_AUTH_SECRET", "test-auth-secret-0123456789abcdef");
  for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
}

function envApp() {
  vi.stubEnv("GITHUB_APP_ID", "12345");
  vi.stubEnv("GITHUB_APP_SLUG", "rumik-test");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", pem.replace(/\n/g, "\\n"));
  vi.stubEnv("GITHUB_APP_WEBHOOK_SECRET", "whsec");
  vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1.test");
  vi.stubEnv("GITHUB_APP_CLIENT_SECRET", "client-secret");
}

beforeEach(async () => {
  vi.useFakeTimers();
  pem ??= await privateKeyPem();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seed() {
  const t = newTest();
  const s = await seedWorkspace(t);
  return {
    t,
    s,
    olivia: t.withIdentity(s.olivia.identity),
    alice: t.withIdentity(s.alice.identity),
    carol: t.withIdentity(s.carol.identity),
    workspaceId: s.workspaceId,
  };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "OK";
  } catch (error) {
    const data = (error as { data?: { code?: string } }).data;
    return data?.code ?? String(error);
  }
};

const stateOf = (location: string | null): string => {
  let state = new URL(location ?? "").searchParams.get("github_confirm");
  if (state === null) throw new Error(`no github_confirm in ${location}`);
  return state;
};

/** GitHub echoes the `state` of the form action URL back to the manifest callback. */
const manifestState = (started: { formActionUrl: string }): string =>
  new URL(started.formActionUrl).searchParams.get("state")!;

const tableRows = (t: TestConvex, table: "githubOAuthStates" | "githubAppConfig") =>
  t.run((ctx) => ctx.db.query(table).collect());

async function manifestFlow(h: Awaited<ReturnType<typeof seed>>): Promise<string> {
  deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
  stubGitHub(when("POST", "/app-manifests/code-1/conversions", MANIFEST_REPLY(), 201));
  const started = await h.olivia.mutation(api.github.startManifestSetup, {
    workspaceId: h.workspaceId,
    returnPath: RETURN,
  });
  const state = manifestState(started);
  const response = await h.t.fetch(
    `/integrations/github/manifest/callback?code=code-1&state=${state}`,
  );
  expect(response.status).toBe(302);
  return stateOf(response.headers.get("location"));
}

// ---- AC5: the operator-gated Manifest Flow -------------------------------------------------------

describe("AC5: Manifest Flow", () => {
  it("is refused unless the deployment flag is on", async () => {
    const h = await seed();
    deployment();
    const args = { workspaceId: h.workspaceId, returnPath: RETURN };
    expect(await codeOf(h.olivia.mutation(api.github.startManifestSetup, args))).toBe("FORBIDDEN");
    vi.stubEnv("GITHUB_APP_MANIFEST_SETUP_ENABLED", "yes");
    expect(await codeOf(h.olivia.mutation(api.github.startManifestSetup, args))).toBe("FORBIDDEN");
    expect(await tableRows(h.t, "githubOAuthStates")).toEqual([]);
  });

  it("is owner only, and an admin or a member is refused", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    const args = { workspaceId: h.workspaceId, returnPath: RETURN };
    expect(await codeOf(h.alice.mutation(api.github.startManifestSetup, args))).toBe("FORBIDDEN");
    expect(await codeOf(h.carol.mutation(api.github.startManifestSetup, args))).toBe("FORBIDDEN");
    expect(await codeOf(h.olivia.mutation(api.github.startManifestSetup, args))).toBe("OK");
  });

  it("honors INSTANCE_OPERATOR_EMAILS when it is set", async () => {
    const h = await seed();
    deployment({
      GITHUB_APP_MANIFEST_SETUP_ENABLED: "true",
      INSTANCE_OPERATOR_EMAILS: "ops@example.com, Someone@Example.com",
    });
    const args = { workspaceId: h.workspaceId, returnPath: RETURN };
    expect(await codeOf(h.olivia.mutation(api.github.startManifestSetup, args))).toBe("FORBIDDEN");
    vi.stubEnv("INSTANCE_OPERATOR_EMAILS", "OLIVIA@example.com");
    expect(await codeOf(h.olivia.mutation(api.github.startManifestSetup, args))).toBe("OK");
  });

  it("is refused when an App is already configured, by the environment or stored", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    const args = { workspaceId: h.workspaceId, returnPath: RETURN };
    vi.stubEnv("GITHUB_APP_ID", "12345");
    expect(await codeOf(h.olivia.mutation(api.github.startManifestSetup, args))).toBe("CONFLICT");
    vi.unstubAllEnvs();

    const state = await manifestFlow(h);
    await h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state });
    expect(await codeOf(h.olivia.mutation(api.github.startManifestSetup, args))).toBe("CONFLICT");
  });

  it("validates the return path and the organization", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    for (const returnPath of ["https://evil.example/w/x", "//evil.example", "/w//x", "/other"]) {
      expect(
        await codeOf(
          h.olivia.mutation(api.github.startManifestSetup, {
            workspaceId: h.workspaceId,
            returnPath,
          }),
        ),
      ).toBe("VALIDATION");
    }
    expect(
      await codeOf(
        h.olivia.mutation(api.github.startManifestSetup, {
          workspaceId: h.workspaceId,
          returnPath: RETURN,
          orgLogin: "../evil",
        }),
      ),
    ).toBe("VALIDATION");
  });

  it("stores only the hash of the state, never the token", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    const started = await h.olivia.mutation(api.github.startManifestSetup, {
      workspaceId: h.workspaceId,
      returnPath: RETURN,
      orgLogin: "acme",
    });
    expect(started.formActionUrl.split("?")[0]).toBe(
      "https://github.com/organizations/acme/settings/apps/new",
    );
    const token = manifestState(started);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = await tableRows(h.t, "githubOAuthStates");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(rows[0]).toMatchObject({
      kind: "manifest",
      userId: h.s.olivia.identity.tokenIdentifier,
    });
  });

  it("the callback parks encrypted secrets and writes nothing to githubAppConfig", async () => {
    const h = await seed();
    const state = await manifestFlow(h);
    expect(calls).toEqual(["POST https://api.github.com/app-manifests/code-1/conversions"]);
    expect(await tableRows(h.t, "githubAppConfig")).toEqual([]);

    const [row] = await tableRows(h.t, "githubOAuthStates");
    const parked = JSON.stringify(row?.pendingResult);
    expect(parked).toContain("v1:");
    for (const secret of ["manifest-client-secret", "manifest-webhook-secret", "BEGIN PRIVATE"]) {
      expect(parked).not.toContain(secret);
    }
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("the callback refuses an unknown or malformed state without spending the code", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    stubGitHub(when("POST", "/app-manifests/code-1/conversions", MANIFEST_REPLY(), 201));
    const unknown = "A".repeat(43);
    for (const query of [`code=code-1&state=${unknown}`, "code=code-1&state=short", "state=x"]) {
      const response = await h.t.fetch(`/integrations/github/manifest/callback?${query}`);
      expect(response.status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("the callback redirects with an error when no encryption key exists, before the code is spent", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    const started = await h.olivia.mutation(api.github.startManifestSetup, {
      workspaceId: h.workspaceId,
      returnPath: RETURN,
    });
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    stubGitHub(when("POST", "/app-manifests/code-1/conversions", MANIFEST_REPLY(), 201));
    const response = await h.t.fetch(
      `/integrations/github/manifest/callback?code=code-1&state=${manifestState(started)}`,
    );
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("github_error")).toBe(
      "encryption_unavailable",
    );
    expect(calls).toEqual([]);
  });

  it("a failed conversion redirects with a closed error code", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    const started = await h.olivia.mutation(api.github.startManifestSetup, {
      workspaceId: h.workspaceId,
      returnPath: RETURN,
    });
    stubGitHub(when("POST", "/app-manifests/code-1/conversions", { message: "no" }, 404));
    const response = await h.t.fetch(
      `/integrations/github/manifest/callback?code=code-1&state=${manifestState(started)}`,
    );
    expect(new URL(response.headers.get("location")!).searchParams.get("github_error")).toBe(
      "manifest_conversion_failed",
    );
  });

  it("confirmFlow stores the encrypted config, consumes the state, and the App then resolves", async () => {
    const h = await seed();
    const state = await manifestFlow(h);
    expect(
      await h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state }),
    ).toEqual({ kind: "manifest", slug: "rumik-self-hosted" });

    const [config] = await tableRows(h.t, "githubAppConfig");
    expect(config).toMatchObject({ appId: "777", slug: "rumik-self-hosted" });
    for (const field of [
      config!.encryptedPem,
      config!.encryptedWebhookSecret,
      config!.encryptedClientSecret,
    ]) {
      expect(field).toMatch(/^v1:/);
    }
    expect(JSON.stringify(config)).not.toContain("manifest-client-secret");

    const [row] = await tableRows(h.t, "githubOAuthStates");
    expect(row?.consumedAt).toBeDefined();
    expect(row?.pendingResult).toBeUndefined();

    expect(
      await codeOf(
        h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state }),
      ),
    ).toBe("NOT_FOUND");
    const status = await h.olivia.query(api.github.getSetupStatus, { workspaceId: h.workspaceId });
    expect(status).toMatchObject({
      configured: true,
      source: "manifest",
      appSlug: "rumik-self-hosted",
    });
    expect(JSON.stringify(status)).not.toContain("v1:");
  });

  it("the stored config can be cleared only through an internal function", async () => {
    const h = await seed();
    const state = await manifestFlow(h);
    await h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state });
    expect(Object.keys(api.github)).not.toContain("clearStoredAppConfig");
    expect(await h.t.mutation(internal.githubInternal.clearStoredAppConfig, {})).toEqual({
      cleared: true,
    });
    expect(await tableRows(h.t, "githubAppConfig")).toEqual([]);
  });

  it("an expired state confirms nothing", async () => {
    const h = await seed();
    const state = await manifestFlow(h);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    expect(
      await codeOf(
        h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state }),
      ),
    ).toBe("NOT_FOUND");
    expect(await tableRows(h.t, "githubAppConfig")).toEqual([]);
  });
});

// ---- AC6: the install callback and confirmation --------------------------------------------------

const ownerInstall = async (h: Awaited<ReturnType<typeof seed>>, who = h.olivia) => {
  const { installUrl } = await who.mutation(api.github.startInstallation, {
    workspaceId: h.workspaceId,
    returnPath: RETURN,
  });
  return new URL(installUrl).searchParams.get("state")!;
};

const installRoutes = (
  installationId = 1001,
  login = "acme",
  accountType: "Organization" | "User" = "Organization",
  membership: { state: string; role: string } | null = { state: "active", role: "admin" },
  /** The id of the installation's account and of the authorizing user (`GET /user`). */
  ids: { account?: unknown; user?: unknown } = { account: 7001, user: 7001 },
) =>
  [
    when("POST", "/login/oauth/access_token", { access_token: "ghu_user_token_secret" }),
    when("GET", "/user/installations", { installations: [{ id: installationId }] }),
    when("GET", `/app/installations/${installationId}`, {
      id: installationId,
      account: { login, type: accountType, id: ids.account },
    }),
    ...(accountType === "User" ? [when("GET", "/user", { id: ids.user, login })] : []),
    ...(accountType === "Organization"
      ? [
          membership === null
            ? when("GET", `/user/memberships/orgs/${login}`, { message: "Forbidden" }, 403)
            : when("GET", `/user/memberships/orgs/${login}`, membership),
        ]
      : []),
    when("POST", `/app/installations/${installationId}/access_tokens`, {
      token: "ghs_inst",
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
    }),
    when("GET", "/installation/repositories", {
      repositories: [
        { id: 42, full_name: "acme/api", default_branch: "main", private: true },
        { id: 43, full_name: "acme/web", default_branch: "develop", private: false },
      ],
    }),
  ];

const rawCallback = (
  t: TestConvex,
  state: string,
  extra = "installation_id=1001&setup_action=install",
) => t.fetch(`/integrations/github/oauth/callback?code=oauth-code&state=${state}&${extra}`);

/** Runs the callback and returns the confirmation token the browser is redirected with. */
async function callback(t: TestConvex, state: string, extra?: string): Promise<string> {
  const response = await rawCallback(t, state, extra);
  expect(response.status).toBe(302);
  return stateOf(response.headers.get("location"));
}

describe("AC6: install callback and confirmFlow", () => {
  it("startInstallation is owner only and needs a configured App", async () => {
    const h = await seed();
    deployment();
    const args = { workspaceId: h.workspaceId, returnPath: RETURN };
    expect(await codeOf(h.olivia.mutation(api.github.startInstallation, args))).toBe("VALIDATION");
    envApp();
    expect(await codeOf(h.alice.mutation(api.github.startInstallation, args))).toBe("FORBIDDEN");
    expect(await codeOf(h.carol.mutation(api.github.startInstallation, args))).toBe("FORBIDDEN");
    const { installUrl } = await h.olivia.mutation(api.github.startInstallation, args);
    expect(
      installUrl.startsWith("https://github.com/apps/rumik-test/installations/new?state="),
    ).toBe(true);
  });

  it("verifies the installation with the user's token, parks it and never stores the token", async () => {
    const h = await seed();
    deployment();
    envApp();
    let state = await ownerInstall(h);
    stubGitHub(...installRoutes());
    const response = await rawCallback(h.t, state);
    expect(response.status).toBe(302);
    expect(stateOf(response.headers.get("location"))).not.toBe(state);
    expect(calls).toContain("GET https://api.github.com/user/installations");

    const dump = JSON.stringify(await tableRows(h.t, "githubOAuthStates"));
    expect(dump).not.toContain("ghu_user_token_secret");
    expect(await h.t.run((ctx) => ctx.db.query("githubInstallations").collect())).toEqual([]);
  });

  it("refuses an installation the user cannot reach (a forged installation_id)", async () => {
    const h = await seed();
    deployment();
    envApp();
    let state = await ownerInstall(h);
    stubGitHub(...installRoutes(1001));
    const response = await rawCallback(h.t, state, "installation_id=2002&setup_action=install");
    expect(new URL(response.headers.get("location")!).searchParams.get("github_error")).toBe(
      "installation_not_accessible",
    );
    expect(
      await codeOf(
        h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("requires an active org admin for an Organization installation, and allows a personal User installation", async () => {
    const h = await seed();
    deployment();
    envApp();

    for (const membership of [
      { state: "active", role: "member" },
      { state: "pending", role: "admin" },
      null,
    ]) {
      const state = await ownerInstall(h);
      stubGitHub(...installRoutes(1001, "acme", "Organization", membership));
      const response = await rawCallback(h.t, state);
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get("location")!).searchParams.get("github_error")).toBe(
        "org_admin_required",
      );
    }

    const userState = await ownerInstall(h);
    stubGitHub(...installRoutes(1002, "octocat", "User"));
    const confirmed = await callback(h.t, userState, "installation_id=1002&setup_action=install");
    expect(calls.some((call) => call.includes("/user/memberships/orgs/"))).toBe(false);
    expect(
      await h.olivia.mutation(api.github.confirmFlow, {
        workspaceId: h.workspaceId,
        state: confirmed,
      }),
    ).toEqual({ kind: "install", installationId: "1002", accountLogin: "octocat" });
  });

  it("binds a personal User installation only for the GitHub user who owns it", async () => {
    const h = await seed();
    deployment();
    envApp();

    for (const [ids, error] of [
      // A collaborator on the account's repositories reaches the installation too.
      [{ account: 7001, user: 8002 }, "installation_not_accessible"],
      [{ user: 7001 }, "installation_unavailable"],
      [{ account: 0, user: 0 }, "installation_unavailable"],
      [{ account: -7, user: -7 }, "installation_unavailable"],
      [{ account: "7001", user: "7001" }, "installation_unavailable"],
      [{ account: 2 ** 53, user: 2 ** 53 }, "installation_unavailable"],
      [{ account: 7001 }, "github_unavailable"],
      [{ account: 7001, user: 0 }, "github_unavailable"],
      [{ account: 7001, user: "7001" }, "github_unavailable"],
      [{ account: 7001, user: 2 ** 53 }, "github_unavailable"],
    ] as const) {
      const state = await ownerInstall(h);
      stubGitHub(...installRoutes(1002, "octocat", "User", null, ids));
      const response = await rawCallback(h.t, state, "installation_id=1002&setup_action=install");
      expect(new URL(response.headers.get("location")!).searchParams.get("github_error")).toBe(
        error,
      );
    }
  });

  it("refuses an unsupported setup_action and a malformed installation id", async () => {
    const h = await seed();
    deployment();
    envApp();
    stubGitHub(...installRoutes());
    let state = await ownerInstall(h);
    const bad = await rawCallback(h.t, state, "installation_id=1001&setup_action=request");
    expect(new URL(bad.headers.get("location")!).searchParams.get("github_error")).toBe(
      "setup_action_unsupported",
    );
    const malformed = await rawCallback(h.t, state, "installation_id=../x&setup_action=install");
    expect(new URL(malformed.headers.get("location")!).searchParams.get("github_error")).toBe(
      "installation_unavailable",
    );
  });

  it("confirmFlow binds the installation, schedules the repository sync and fills the cache", async () => {
    const h = await seed();
    deployment();
    envApp();
    let state = await ownerInstall(h);
    stubGitHub(...installRoutes());
    state = await callback(h.t, state);
    expect(
      await h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state }),
    ).toEqual({ kind: "install", installationId: "1001", accountLogin: "acme" });

    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    const status = await h.olivia.query(api.github.getSetupStatus, { workspaceId: h.workspaceId });
    expect(status.installation).toMatchObject({ accountLogin: "acme", status: "active" });
    const cached = await h.t.run((ctx) => ctx.db.query("installationRepos").collect());
    expect(cached.map((r) => r.repoFullName).sort()).toEqual(["acme/api", "acme/web"]);
  });

  it("connecting gives every team the default rules, and so does creating a team afterwards", async () => {
    const h = await seed();
    deployment();
    envApp();
    const w = { workspaceId: h.workspaceId };
    // Each rule with the name of the status it sets: a rule seeded blind would be `no_action`.
    const rulesOf = async (teamId: string) => {
      const statuses = await h.olivia.query(api.statuses.listStatuses, { ...w, teamId });
      const rules = await h.olivia.query(api.github.listRules, { ...w, teamId });
      return rules.map(({ trigger, action }) => [
        trigger,
        action.kind === "set_status"
          ? statuses.find((status) => status.id === action.statusId)?.name
          : null,
      ]);
    };
    const before = await h.olivia.mutation(api.teams.createTeam, { ...w, name: "Pre", key: "PRE" });
    expect(await rulesOf(before.teamId)).toEqual([]);

    stubGitHub(...installRoutes());
    const connect = async () => {
      const state = await callback(h.t, await ownerInstall(h));
      await h.olivia.mutation(api.github.confirmFlow, { ...w, state });
      await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    await connect();
    const defaults = [
      ["all_draft", null],
      ["any_open", "In Progress"],
      ["any_in_review", "In Review"],
      ["all_closing_merged", "Done"],
      ["all_closed_unmerged", null],
    ];
    for (const teamId of [h.s.teamA, h.s.teamB, before.teamId]) {
      expect(await rulesOf(teamId)).toEqual(defaults);
    }
    const after = await h.olivia.mutation(api.teams.createTeam, { ...w, name: "Post", key: "PST" });
    expect(await rulesOf(after.teamId)).toEqual(defaults);

    // Connecting again neither doubles the rules nor brings back archived ones.
    for (const rule of await h.olivia.query(api.github.listRules, { ...w, teamId: h.s.teamB })) {
      await h.olivia.mutation(api.github.archiveRule, { ...w, ruleId: rule.id });
    }
    await connect();
    expect(await rulesOf(h.s.teamA)).toEqual(defaults);
    expect(await rulesOf(h.s.teamB)).toEqual([]);
  });

  it("blocks cross-user theft: another member's session cannot finish the owner's state", async () => {
    const h = await seed();
    deployment();
    envApp();
    let state = await ownerInstall(h);
    stubGitHub(...installRoutes());
    state = await callback(h.t, state);

    for (const intruder of [h.alice, h.carol]) {
      expect(
        await codeOf(
          intruder.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state }),
        ),
      ).toBe("FORBIDDEN");
    }
    expect(await h.t.run((ctx) => ctx.db.query("githubInstallations").collect())).toEqual([]);
    // The state was not burned by the failed attempts: its rightful user still completes it.
    expect(
      await codeOf(
        h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state }),
      ),
    ).toBe("OK");
  });

  it("a state does not confirm in another workspace", async () => {
    const h = await seed();
    deployment();
    envApp();
    let state = await ownerInstall(h);
    stubGitHub(...installRoutes());
    state = await callback(h.t, state);
    const other = await h.olivia.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Olivia",
      firstTeam: { name: "Team", key: "TM" },
    });
    expect(
      await codeOf(
        h.olivia.mutation(api.github.confirmFlow, { workspaceId: other.workspaceId, state }),
      ),
    ).toBe("FORBIDDEN");
  });

  it("an installation binds to one workspace among the non-removed ones, and a removed one frees it", async () => {
    const h = await seed();
    deployment();
    envApp();
    stubGitHub(...installRoutes());
    let first = await ownerInstall(h);
    first = await callback(h.t, first);
    await h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state: first });

    const stranger = identityFor("zed@example.com");
    const zed = h.t.withIdentity(stranger);
    const second = await zed.mutation(api.workspaces.createWorkspace, {
      name: "Zed",
      slug: "zed",
      issuePrefix: "ZED",
      timezone: "UTC",
      displayName: "Zed",
      firstTeam: { name: "Team", key: "TM" },
    });
    let zedState = new URL(
      (
        await zed.mutation(api.github.startInstallation, {
          workspaceId: second.workspaceId,
          returnPath: "/w/zed/settings/github",
        })
      ).installUrl,
    ).searchParams.get("state")!;
    zedState = await callback(h.t, zedState);
    expect(
      await codeOf(
        zed.mutation(api.github.confirmFlow, { workspaceId: second.workspaceId, state: zedState }),
      ),
    ).toBe("CONFLICT");

    await h.olivia.mutation(api.github.disconnectInstallation, { workspaceId: h.workspaceId });
    let retry = new URL(
      (
        await zed.mutation(api.github.startInstallation, {
          workspaceId: second.workspaceId,
          returnPath: "/w/zed/settings/github",
        })
      ).installUrl,
    ).searchParams.get("state")!;
    retry = await callback(h.t, retry);
    expect(
      await codeOf(
        zed.mutation(api.github.confirmFlow, { workspaceId: second.workspaceId, state: retry }),
      ),
    ).toBe("OK");
  });

  it("a workspace holds several accounts: each keeps its repositories, status and disconnect", async () => {
    const h = await seed();
    deployment();
    envApp();
    const w = { workspaceId: h.workspaceId };
    const connect = async (id: number) => {
      const state = await callback(
        h.t,
        await ownerInstall(h),
        `installation_id=${id}&setup_action=install`,
      );
      await h.olivia.mutation(api.github.confirmFlow, { ...w, state });
      await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    stubGitHub(...installRoutes(1001));
    await connect(1001);
    const other = installRoutes(2002, "octocat", "User").filter((_, i, all) => i < all.length - 1);
    const otherRepos = when("GET", "/installation/repositories", {
      repositories: [{ id: 77, full_name: "octocat/notes", default_branch: "main", private: true }],
    });
    stubGitHub(...other, otherRepos);
    await connect(2002);

    const status = await h.olivia.query(api.github.getSetupStatus, w);
    expect(status.installations.map((i) => i.accountLogin)).toEqual(["acme", "octocat"]);
    expect(status.installation?.accountLogin).toBe("acme");
    const names = async () =>
      (await h.carol.query(api.github.listAvailableRepos, w)).map((r) => r.repoFullName);
    expect(await names()).toEqual(["acme/api", "acme/web", "octocat/notes"]);

    for (const repoExternalId of ["42", "77"]) {
      await h.carol.mutation(api.github.linkRepo, { ...w, teamId: h.s.teamA, repoExternalId });
    }

    await connect(2002);
    expect((await h.olivia.query(api.github.getSetupStatus, w)).installations).toHaveLength(2);

    expect(await codeOf(h.olivia.mutation(api.github.disconnectInstallation, w))).toBe(
      "VALIDATION",
    );
    expect(
      await codeOf(
        h.olivia.mutation(api.github.disconnectInstallation, { ...w, installationId: "9999" }),
      ),
    ).toBe("NOT_FOUND");
    await h.olivia.mutation(api.github.disconnectInstallation, { ...w, installationId: "1001" });
    expect(await names()).toEqual(["octocat/notes"]);
    const links = await h.carol.query(api.github.listRepoLinks, { ...w, teamId: h.s.teamA });
    expect(links.map((l) => l.repoFullName)).toEqual(["octocat/notes"]);
  });

  it("Rumik Cloud refuses the Manifest Flow even with the flag on", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true", RUMIK_INSTANCE_MODE: "cloud" });
    const w = { workspaceId: h.workspaceId };
    expect(await h.olivia.query(api.github.getSetupStatus, w)).toMatchObject({
      instanceMode: "cloud",
      manifestSetupAllowed: false,
    });
    expect(
      await codeOf(h.olivia.mutation(api.github.startManifestSetup, { ...w, returnPath: RETURN })),
    ).toBe("FORBIDDEN");
  });

  it("disconnectInstallation is owner only, drops the cache and archives the links", async () => {
    const h = await seed();
    deployment();
    envApp();
    stubGitHub(...installRoutes());
    let state = await ownerInstall(h);
    state = await callback(h.t, state);
    await h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state });
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    await h.olivia.mutation(api.github.linkRepo, {
      workspaceId: h.workspaceId,
      teamId: h.s.teamA,
      repoExternalId: "42",
    });

    expect(
      await codeOf(
        h.carol.mutation(api.github.disconnectInstallation, { workspaceId: h.workspaceId }),
      ),
    ).toBe("FORBIDDEN");
    await h.olivia.mutation(api.github.disconnectInstallation, { workspaceId: h.workspaceId });
    expect(await h.t.run((ctx) => ctx.db.query("installationRepos").collect())).toEqual([]);
    const links = await h.t.run((ctx) => ctx.db.query("repoLinks").collect());
    expect(links.every((link) => link.archivedAt !== undefined)).toBe(true);
    const status = await h.olivia.query(api.github.getSetupStatus, { workspaceId: h.workspaceId });
    expect(status.installation).toBeNull();
  });

  it("the callback answers 400 for an unusable state and 'not_configured' without an App", async () => {
    const h = await seed();
    deployment();
    stubGitHub(...installRoutes());
    expect((await rawCallback(h.t, "B".repeat(43))).status).toBe(400);
    envApp();
    let state = await ownerInstall(h);
    vi.unstubAllEnvs();
    deployment();
    const response = await rawCallback(h.t, state);
    expect(new URL(response.headers.get("location")!).searchParams.get("github_error")).toBe(
      "not_configured",
    );
  });

  it("a state of one kind is not accepted by the other callback", async () => {
    const h = await seed();
    deployment({ GITHUB_APP_MANIFEST_SETUP_ENABLED: "true" });
    const started = await h.olivia.mutation(api.github.startManifestSetup, {
      workspaceId: h.workspaceId,
      returnPath: RETURN,
    });
    stubGitHub(...installRoutes());
    expect((await rawCallback(h.t, manifestState(started))).status).toBe(400);
  });
});

// ---- AC7: repositories and verified identities ---------------------------------------------------

async function installed() {
  const h = await seed();
  deployment();
  envApp();
  stubGitHub(...installRoutes());
  let state = await ownerInstall(h);
  state = await callback(h.t, state);
  await h.olivia.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state });
  await h.t.finishAllScheduledFunctions(vi.runAllTimers);
  return h;
}

describe("AC7: repository cache and links", () => {
  it("listAvailableRepos is a cache read for an owner, admin or lead, not for a plain member", async () => {
    const h = await installed();
    calls.length = 0;
    const list = await h.carol.query(api.github.listAvailableRepos, { workspaceId: h.workspaceId });
    expect(list.map((r) => r.repoFullName)).toEqual(["acme/api", "acme/web"]);
    expect(list[0]).toMatchObject({ repoExternalId: "42", isPrivate: true, defaultBranch: "main" });
    expect(calls).toEqual([]);
    expect(
      await codeOf(h.alice.query(api.github.listAvailableRepos, { workspaceId: h.workspaceId })),
    ).toBe("FORBIDDEN");
  });

  it("linkRepo accepts only a repository of the workspace's installation cache", async () => {
    const h = await installed();
    const args = { workspaceId: h.workspaceId, teamId: h.s.teamA };
    expect(
      await codeOf(h.carol.mutation(api.github.linkRepo, { ...args, repoExternalId: "999" })),
    ).toBe("VALIDATION");
    const linked = await h.carol.mutation(api.github.linkRepo, { ...args, repoExternalId: "42" });
    expect(typeof linked.repoLinkId).toBe("string");

    expect(
      await codeOf(h.carol.mutation(api.github.linkRepo, { ...args, repoExternalId: "42" })),
    ).toBe("CONFLICT");
    // One repository may serve another team.
    expect(
      await codeOf(
        h.carol.mutation(api.github.linkRepo, {
          workspaceId: h.workspaceId,
          teamId: h.s.teamB,
          repoExternalId: "42",
        }),
      ),
    ).toBe("OK");
  });

  it("a plain member cannot link or unlink, and another workspace's repo id is unknown", async () => {
    const h = await installed();
    expect(
      await codeOf(
        h.alice.mutation(api.github.linkRepo, {
          workspaceId: h.workspaceId,
          teamId: h.s.teamA,
          repoExternalId: "42",
        }),
      ),
    ).toBe("FORBIDDEN");

    const zed = h.t.withIdentity(identityFor("zed@example.com"));
    const other = await zed.mutation(api.workspaces.createWorkspace, {
      name: "Zed",
      slug: "zed",
      issuePrefix: "ZED",
      timezone: "UTC",
      displayName: "Zed",
      firstTeam: { name: "Team", key: "TM" },
    });
    const zedTeam = (await h.t.run((ctx) => ctx.db.query("teams").collect())).find(
      (team) => team.workspaceId === other.workspaceId,
    )!;
    expect(
      await codeOf(
        zed.mutation(api.github.linkRepo, {
          workspaceId: other.workspaceId,
          teamId: zedTeam.id,
          repoExternalId: "42",
        }),
      ),
    ).toBe("NOT_FOUND");
  });

  it("lists and unlinks the team's links", async () => {
    const h = await installed();
    const { repoLinkId } = await h.carol.mutation(api.github.linkRepo, {
      workspaceId: h.workspaceId,
      teamId: h.s.teamA,
      repoExternalId: "43",
    });
    const links = await h.carol.query(api.github.listRepoLinks, {
      workspaceId: h.workspaceId,
      teamId: h.s.teamA,
    });
    expect(links).toMatchObject([
      { id: repoLinkId, repoFullName: "acme/web", defaultBranch: "develop" },
    ]);

    expect(
      await codeOf(
        h.alice.mutation(api.github.unlinkRepo, { workspaceId: h.workspaceId, repoLinkId }),
      ),
    ).toBe("FORBIDDEN");
    await h.carol.mutation(api.github.unlinkRepo, { workspaceId: h.workspaceId, repoLinkId });
    expect(
      await h.carol.query(api.github.listRepoLinks, {
        workspaceId: h.workspaceId,
        teamId: h.s.teamA,
      }),
    ).toEqual([]);
  });

  it("re-reads the installation state when a workspace deletion is cancelled", async () => {
    const h = await installed();
    const [workspace] = await h.t.run((ctx) => ctx.db.query("workspaces").collect());
    const args = { slug: workspace!.slug, confirmSlug: workspace!.slug };
    await h.t.action(internal.workspaceDeletion.requestWorkspaceDeletion, args);
    const [before] = await h.t.run((ctx) => ctx.db.query("githubInstallations").collect());
    stubGitHub((url, init) =>
      url.pathname === `/app/installations/${before!.installationId}` &&
      (init?.method ?? "GET") === "GET"
        ? { body: { suspended_at: "2027-01-01T00:00:00Z" } }
        : undefined,
    );

    await h.t.action(internal.workspaceDeletion.cancelWorkspaceDeletion, args);
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);

    const [after] = await h.t.run((ctx) => ctx.db.query("githubInstallations").collect());
    expect(after!.status).toBe("suspended");
  });

  it("refreshInstallationRepos re-reads GitHub in the background", async () => {
    const h = await installed();
    stubGitHub(
      ...installRoutes().slice(0, 4),
      when("GET", "/installation/repositories", {
        repositories: [{ id: 44, full_name: "acme/new", default_branch: "main", private: false }],
      }),
    );
    await h.carol.mutation(api.github.refreshInstallationRepos, { workspaceId: h.workspaceId });
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    const list = await h.carol.query(api.github.listAvailableRepos, { workspaceId: h.workspaceId });
    expect(list.map((r) => r.repoFullName)).toEqual(["acme/new"]);
  });
});

describe("AC7: verified GitHub identity", () => {
  const link = async (
    h: Awaited<ReturnType<typeof seed>>,
    who: ReturnType<TestConvex["withIdentity"]>,
    user: { id: number; login: string },
  ) => {
    stubGitHub(
      when("POST", "/login/oauth/access_token", { access_token: "ghu_identity_token_secret" }),
      when("GET", "/user", user),
    );
    const { authorizeUrl } = await who.mutation(api.github.startUserOAuth, {
      workspaceId: h.workspaceId,
      returnPath: RETURN,
    });
    let state = new URL(authorizeUrl).searchParams.get("state")!;
    const response = await h.t.fetch(
      `/integrations/github/oauth/callback?code=oauth-code&state=${state}`,
    );
    expect(response.status).toBe(302);
    return stateOf(response.headers.get("location"));
  };

  it("startUserOAuth builds the authorize URL from the configured client", async () => {
    const h = await seed();
    deployment();
    envApp();
    const { authorizeUrl } = await h.alice.mutation(api.github.startUserOAuth, {
      workspaceId: h.workspaceId,
      returnPath: RETURN,
    });
    const url = new URL(authorizeUrl);
    expect(`${url.origin}${url.pathname}`).toBe("https://github.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("Iv1.test");
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${CONVEX_SITE}/integrations/github/oauth/callback`,
    );
  });

  it("upserts the verified account for the member, appends an operation, and stores no token", async () => {
    const h = await seed();
    deployment();
    envApp();
    const state = await link(h, h.alice, { id: 9001, login: "alice-gh" });
    expect(
      await h.alice.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state }),
    ).toEqual({ kind: "user_oauth", login: "alice-gh" });

    const rows = await h.t.run((ctx) => ctx.db.query("externalIdentities").collect());
    expect(rows).toMatchObject([
      {
        memberId: h.s.alice.memberId,
        provider: "github",
        externalUserId: "9001",
        login: "alice-gh",
      },
    ]);
    const operations = await h.t.run((ctx) => ctx.db.query("operations").collect());
    expect(operations.some((op) => op.rootKind === "externalIdentity")).toBe(true);
    const everything = JSON.stringify([
      rows,
      operations,
      await tableRows(h.t, "githubOAuthStates"),
    ]);
    expect(everything).not.toContain("ghu_identity_token_secret");
  });

  it("a second link of the same account refreshes the login, a different account replaces it", async () => {
    const h = await seed();
    deployment();
    envApp();
    await h.alice.mutation(api.github.confirmFlow, {
      workspaceId: h.workspaceId,
      state: await link(h, h.alice, { id: 9001, login: "alice-gh" }),
    });
    await h.alice.mutation(api.github.confirmFlow, {
      workspaceId: h.workspaceId,
      state: await link(h, h.alice, { id: 9001, login: "alice-renamed" }),
    });
    await h.alice.mutation(api.github.confirmFlow, {
      workspaceId: h.workspaceId,
      state: await link(h, h.alice, { id: 9002, login: "alice-two" }),
    });
    const rows = await h.t.run((ctx) => ctx.db.query("externalIdentities").collect());
    const live = rows.filter((row) => row.archivedAt === undefined);
    expect(live).toMatchObject([{ externalUserId: "9002", login: "alice-two" }]);
    expect(rows).toHaveLength(2);
  });

  it("refuses a GitHub account that another active member of the workspace already linked", async () => {
    const h = await seed();
    deployment();
    envApp();
    await h.alice.mutation(api.github.confirmFlow, {
      workspaceId: h.workspaceId,
      state: await link(h, h.alice, { id: 9001, login: "alice-gh" }),
    });
    const stolen = await link(h, h.carol, { id: 9001, login: "alice-gh" });
    expect(
      await codeOf(
        h.carol.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state: stolen }),
      ),
    ).toBe("CONFLICT");
  });

  it("another member cannot finish a state that is not theirs", async () => {
    const h = await seed();
    deployment();
    envApp();
    const state = await link(h, h.alice, { id: 9001, login: "alice-gh" });
    expect(
      await codeOf(h.carol.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state })),
    ).toBe("FORBIDDEN");
    expect(await h.t.run((ctx) => ctx.db.query("externalIdentities").collect())).toEqual([]);
  });

  it("disconnect archives only the caller's own identity", async () => {
    const h = await seed();
    deployment();
    envApp();
    await h.alice.mutation(api.github.confirmFlow, {
      workspaceId: h.workspaceId,
      state: await link(h, h.alice, { id: 9001, login: "alice-gh" }),
    });
    await h.carol.mutation(api.github.confirmFlow, {
      workspaceId: h.workspaceId,
      state: await link(h, h.carol, { id: 9003, login: "carol-gh" }),
    });
    expect(
      await h.alice.mutation(api.github.disconnectExternalIdentity, {
        workspaceId: h.workspaceId,
      }),
    ).toEqual({ disconnected: true });
    const rows = await h.t.run((ctx) => ctx.db.query("externalIdentities").collect());
    const byLogin = Object.fromEntries(
      rows.map((row) => [row.login, row.archivedAt !== undefined]),
    );
    expect(byLogin).toEqual({ "alice-gh": true, "carol-gh": false });
    expect(
      await h.alice.mutation(api.github.disconnectExternalIdentity, {
        workspaceId: h.workspaceId,
      }),
    ).toEqual({ disconnected: false });
  });
});

// ---- review findings: regressions ----------------------------------------------------------------

describe("confirmation token (a state alone never commits)", () => {
  it("the starter of a flow cannot confirm what someone else completed with their GitHub code", async () => {
    const h = await seed();
    deployment();
    envApp();
    // The attacker (Alice) starts the flow and hands the GitHub URL, with its state, to a victim.
    stubGitHub(
      when("POST", "/login/oauth/access_token", { access_token: "ghu_victim" }),
      when("GET", "/user", { id: 5150, login: "victim-gh" }),
    );
    const { authorizeUrl } = await h.alice.mutation(api.github.startUserOAuth, {
      workspaceId: h.workspaceId,
      returnPath: RETURN,
    });
    const attackerState = new URL(authorizeUrl).searchParams.get("state")!;
    // The victim's browser completes the callback with the victim's GitHub code.
    const confirmToken = await callback(h.t, attackerState, "");
    expect(confirmToken).not.toBe(attackerState);

    expect(
      await codeOf(
        h.alice.mutation(api.github.confirmFlow, {
          workspaceId: h.workspaceId,
          state: attackerState,
        }),
      ),
    ).toBe("NOT_FOUND");
    // The state is dead after the callback: it cannot be completed twice either.
    expect((await rawCallback(h.t, attackerState, "")).status).toBe(400);
    // The token reached only the victim's browser, and a session that is not the minting one is refused.
    expect(
      await codeOf(
        h.carol.mutation(api.github.confirmFlow, {
          workspaceId: h.workspaceId,
          state: confirmToken,
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(await h.t.run((ctx) => ctx.db.query("externalIdentities").collect())).toEqual([]);
  });
});

describe("callback edge cases", () => {
  it("a cancelled authorization or a request without a code goes back to the page with a reason", async () => {
    const h = await seed();
    deployment();
    envApp();
    stubGitHub(...installRoutes());
    const state = await ownerInstall(h);
    const denied = await h.t.fetch(
      `/integrations/github/oauth/callback?error=access_denied&state=${state}`,
    );
    expect(new URL(denied.headers.get("location")!).searchParams.get("github_error")).toBe(
      "oauth_exchange_failed",
    );
    const requested = await h.t.fetch(
      `/integrations/github/oauth/callback?setup_action=request&state=${state}`,
    );
    expect(new URL(requested.headers.get("location")!).searchParams.get("github_error")).toBe(
      "setup_action_unsupported",
    );
    expect(calls).toEqual([]);
  });

  it("bad install parameters are refused before the one-time code is spent", async () => {
    const h = await seed();
    deployment();
    envApp();
    stubGitHub(...installRoutes());
    const state = await ownerInstall(h);
    await rawCallback(h.t, state, "installation_id=1001&setup_action=request");
    await rawCallback(h.t, state, "installation_id=abc&setup_action=install");
    expect(calls).toEqual([]);
  });

  it("a suspended installation is not bound", async () => {
    const h = await seed();
    deployment();
    envApp();
    stubGitHub(
      when("GET", "/app/installations/1001", {
        id: 1001,
        account: { login: "acme", type: "Organization" },
        suspended_at: "2026-12-01T00:00:00Z",
      }),
      ...installRoutes(),
    );
    const state = await ownerInstall(h);
    const response = await rawCallback(h.t, state);
    expect(new URL(response.headers.get("location")!).searchParams.get("github_error")).toBe(
      "installation_unavailable",
    );
  });
});

describe("identity of a removed member", () => {
  it("a removed member's row is archived when another member claims the same GitHub account", async () => {
    const h = await seed();
    deployment();
    envApp();
    const linkAs = async (who: typeof h.alice, user: { id: number; login: string }) => {
      stubGitHub(
        when("POST", "/login/oauth/access_token", { access_token: "ghu_x" }),
        when("GET", "/user", user),
      );
      const { authorizeUrl } = await who.mutation(api.github.startUserOAuth, {
        workspaceId: h.workspaceId,
        returnPath: RETURN,
      });
      const token = await callback(h.t, new URL(authorizeUrl).searchParams.get("state")!, "");
      await who.mutation(api.github.confirmFlow, { workspaceId: h.workspaceId, state: token });
    };
    await linkAs(h.alice, { id: 9001, login: "gh-shared" });
    await h.olivia.mutation(api.members.removeMember, {
      workspaceId: h.workspaceId,
      memberId: h.s.alice.memberId,
    });
    await linkAs(h.carol, { id: 9001, login: "gh-shared" });
    const rows = await h.t.run((ctx) => ctx.db.query("externalIdentities").collect());
    const live = rows.filter((row) => row.archivedAt === undefined);
    expect(live).toHaveLength(1);
    expect(live[0]?.memberId).toBe(h.s.carol.memberId);
  });
});
