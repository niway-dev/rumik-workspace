import { newLogicalId } from "@rumik/domain/scope";
import { getFunctionName } from "convex/server";
import { httpRouter } from "convex/server";
import { describe, expect, it } from "vitest";
import { authComponent, createAuth } from "../convex/auth";
import http from "../convex/http";
import { AGENT_ROUTES, type AgentRouteDef } from "../convex/lib/agentRoutes";
import { DESKTOP_AUTH_ROUTES } from "../convex/lib/desktopRoutes";
import { FILE_ROUTES, type FileRouteDef } from "../convex/lib/fileRoutes";
import { FUNCTION_CLASSES } from "../convex/lib/functionClasses";
import { GITHUB_ROUTES } from "../convex/lib/githubRoutes";
import { AUTH_RATE_LIMITED_ROUTES } from "../convex/lib/authRateLimit";
import { ADMIN_KIT_BASE_PATH } from "../convex/lib/adminKitRoutes";
import { OPS_ROUTES } from "../convex/lib/opsRoutes";
import { PUBLIC_META_ROUTES } from "../convex/lib/wellKnownRoutes";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace } from "./helpers";

const ENTRY_POINT_EXTENSION = /\.(?:js|mjs|cjs|ts|tsx|mts|cts|jsx)$/;
const moduleOf = (globKey: string) =>
  globKey.replace(/^\.\.\/convex\//, "").replace(ENTRY_POINT_EXTENSION, "");

// ---- AC6: the agent transport never reads the platform's auth context -------------------------

const FORBIDDEN_IN_TRANSPORT = [
  /\bctx\.auth\b/,
  /\bgetUserIdentity\b/,
  /\brequireVerifiedIdentity\b/,
];

/** Source without comments, so a comment may state the rule it follows. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** The forbidden references in `source` (comments excluded), as the matched text. */
export function authReferences(source: string): string[] {
  const code = stripComments(source);
  return FORBIDDEN_IN_TRANSPORT.flatMap((pattern) => code.match(pattern) ?? []);
}

const TRANSPORT_FILES = [
  "http.ts",
  "agentApi.ts",
  "agentAuth.ts",
  "lib/agentTransport.ts",
  "lib/agentRoutes.ts",
  "lib/agentGuard.ts",
  "lib/githubRoutes.ts",
  "lib/fileRoutes.ts",
  "lib/desktopRoutes.ts",
  "lib/wellKnownRoutes.ts",
  "lib/opsRoutes.ts",
  "lib/authRateLimit.ts",
  "authRateLimit.ts",
  "opsApi.ts",
];

describe("AC6: no auth context in the agent transport", () => {
  const sources = import.meta.glob("../convex/**/*.ts", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;

  it("reads every transport file", () => {
    for (const file of TRANSPORT_FILES) {
      expect(sources[`../convex/${file}`], file).toBeTypeOf("string");
    }
  });

  it("references none of ctx.auth, getUserIdentity or requireVerifiedIdentity", () => {
    for (const file of TRANSPORT_FILES) {
      expect(authReferences(sources[`../convex/${file}`]!), file).toEqual([]);
    }
  });

  it("the scanner sees a real reference and ignores a comment", () => {
    expect(authReferences("const id = await ctx.auth.getUserIdentity();")).toEqual([
      "ctx.auth",
      "getUserIdentity",
    ]);
    expect(authReferences("await requireVerifiedIdentity(ctx)")).toEqual([
      "requireVerifiedIdentity",
    ]);
    expect(authReferences("// never read ctx.auth\n/* getUserIdentity */ const a = 1;")).toEqual(
      [],
    );
  });
});

// ---- AC7: every route is accounted for ----------------------------------------------------------

/** The route paths Better Auth registers, read from a fresh router so the test holds no copy. */
function betterAuthRoutes(): Set<string> {
  const router = httpRouter();
  authComponent.registerRoutes(router, createAuth, { cors: true });
  return new Set(router.getRoutes().map(([path, method]) => `${method} ${path}`));
}

/**
 * Routes that are neither Better Auth's, nor `POST /agent/v1/<name>` of a table entry, nor a
 * `GITHUB_ROUTES` entry (GitHub calls those, authenticated by its own signature, never by a key).
 */
export function unregisteredRoutes(
  routes: readonly (readonly [string, string])[],
  baseline: ReadonlySet<string>,
  table: readonly Pick<AgentRouteDef, "name">[],
  githubTable: readonly { method: string; path: string }[] = [],
  files: readonly Pick<FileRouteDef, "method" | "pathPrefix">[] = [],
  desktopTable: readonly { method: string; path: string }[] = [],
  opsTable: readonly Pick<{ name: string }, "name">[] = [],
  authLimitedTable: readonly { path: string }[] = [],
  publicMetaTable: readonly { method: string; path: string }[] = [],
): string[] {
  const known = new Set([
    ...table.map((route) => `POST /agent/v1/${route.name}`),
    ...githubTable.map((route) => `${route.method} ${route.path}`),
    ...files.map((route) => `${route.method} ${route.pathPrefix}*`),
    ...desktopTable.map((route) => `${route.method} ${route.path}`),
    ...opsTable.map((route) => `POST /ops/v1/${route.name}`),
    ...authLimitedTable.map((route) => `POST ${route.path}`),
    ...publicMetaTable.map((route) => `${route.method} ${route.path}`),
  ]);
  return routes
    .map(([path, method]) => `${method} ${path}`)
    .filter((route) => !baseline.has(route) && !known.has(route));
}

/** `module:export` of every function stamped `__rumikGuard: "agent"` that no table entry names. */
export function unlistedAgentHandlers(
  mods: Record<string, Record<string, unknown>>,
  table: readonly Pick<AgentRouteDef, "handlerName">[],
): string[] {
  const listed = new Set(table.map((route) => route.handlerName));
  const found: string[] = [];
  for (const [moduleName, exports] of Object.entries(mods)) {
    for (const [name, value] of Object.entries(exports)) {
      if (
        typeof value === "function" &&
        (value as { __rumikGuard?: string }).__rumikGuard === "agent"
      ) {
        if (!listed.has(`${moduleName}:${name}`)) found.push(`${moduleName}:${name}`);
      }
    }
  }
  return found;
}

describe("AC7: the route table", () => {
  const loaded = import.meta.glob(
    [
      "../convex/**/*.{js,mjs,cjs,ts,tsx,mts,cts,jsx}",
      "!../convex/_generated/**",
      "!../convex/convex.config.ts",
    ],
    { eager: true },
  ) as Record<string, Record<string, unknown>>;
  const mods = Object.fromEntries(Object.entries(loaded).map(([k, v]) => [moduleOf(k), v]));

  it("registers only Better Auth routes, AGENT_ROUTES, GITHUB_ROUTES, FILE_ROUTES, DESKTOP_AUTH_ROUTES, OPS_ROUTES, AUTH_RATE_LIMITED_ROUTES, PUBLIC_META_ROUTES and operator waitlist entries", () => {
    const baseline = betterAuthRoutes();
    expect(baseline.size).toBeGreaterThan(0);
    // The operator waitlist: one handler per method, which authorizes each route of the kit.
    for (const method of ["GET", "POST"]) baseline.add(`${method} ${ADMIN_KIT_BASE_PATH}/*`);
    const routes = http.getRoutes();
    expect(
      unregisteredRoutes(
        routes,
        baseline,
        AGENT_ROUTES,
        GITHUB_ROUTES,
        FILE_ROUTES,
        DESKTOP_AUTH_ROUTES,
        OPS_ROUTES,
        AUTH_RATE_LIMITED_ROUTES,
        PUBLIC_META_ROUTES,
      ),
    ).toEqual([]);
    for (const route of PUBLIC_META_ROUTES) {
      expect(routes.map(([path, method]) => `${method} ${path}`)).toContain(
        `${route.method} ${route.path}`,
      );
    }
    for (const route of AUTH_RATE_LIMITED_ROUTES) {
      expect(routes.map(([path, method]) => `${method} ${path}`)).toContain(`POST ${route.path}`);
    }
    for (const route of OPS_ROUTES) {
      expect(routes.map(([path, method]) => `${method} ${path}`)).toContain(
        `POST /ops/v1/${route.name}`,
      );
    }
    for (const route of DESKTOP_AUTH_ROUTES) {
      expect(routes.map(([path, method]) => `${method} ${path}`)).toContain(
        `${route.method} ${route.path}`,
      );
    }
    for (const route of FILE_ROUTES) {
      expect(routes.map(([path, method]) => `${method} ${path}`)).toContain(
        `${route.method} ${route.pathPrefix}*`,
      );
    }
    for (const route of GITHUB_ROUTES) {
      expect(routes.map(([path, method]) => `${method} ${path}`)).toContain(
        `${route.method} ${route.path}`,
      );
    }
    for (const route of AGENT_ROUTES) {
      expect(routes.map(([path, method]) => `${method} ${path}`)).toContain(
        `POST /agent/v1/${route.name}`,
      );
    }
  });

  it("keeps GITHUB_ROUTES out of the agent namespace, and flags a GitHub route that is not listed", () => {
    for (const route of GITHUB_ROUTES) expect(route.path.startsWith("/agent/")).toBe(false);
    expect(
      unregisteredRoutes(
        [
          ["/webhooks/github", "POST"],
          ["/webhooks/other", "POST"],
        ],
        new Set(),
        [],
        [{ method: "POST", path: "/webhooks/github" }],
      ),
    ).toEqual(["POST /webhooks/other"]);
  });

  it("shapes OPS_ROUTES names as <noun>.<verb>, and flags an ops route that is not listed", () => {
    for (const route of OPS_ROUTES) expect(route.name).toMatch(/^[a-z]+\.[a-z]+$/);
    expect(
      unregisteredRoutes(
        [
          ["/ops/v1/allowlist.approve", "POST"],
          ["/ops/v1/allowlist.drop", "POST"],
        ],
        new Set(),
        [],
        [],
        [],
        [],
        [{ name: "allowlist.approve" }],
      ),
    ).toEqual(["POST /ops/v1/allowlist.drop"]);
  });

  it("the checker accepts PUBLIC_META_ROUTES entries and flags another well-known route", () => {
    expect(
      unregisteredRoutes(
        [
          ["/.well-known/rumik.json", "GET"],
          ["/.well-known/rumik.json", "OPTIONS"],
          ["/.well-known/other.json", "GET"],
        ],
        new Set(),
        [],
        [],
        [],
        [],
        [],
        [],
        PUBLIC_META_ROUTES,
      ),
    ).toEqual(["GET /.well-known/other.json"]);
  });

  it("the checker flags a stray route", () => {
    const baseline = new Set(["GET /api/auth/*"]);
    const table = [{ name: "agent.whoami" }];
    expect(
      unregisteredRoutes(
        [
          ["/api/auth/*", "GET"],
          ["/agent/v1/agent.whoami", "POST"],
          ["/agent/v1/issues.nuke", "POST"],
          ["/agent/v1/agent.whoami", "GET"],
          ["/debug", "GET"],
        ],
        baseline,
        table,
      ),
    ).toEqual(["POST /agent/v1/issues.nuke", "GET /agent/v1/agent.whoami", "GET /debug"]);
  });

  it("the checker accepts a FILE_ROUTES entry and flags another file route", () => {
    const files = [{ method: "GET" as const, pathPrefix: "/files/v1/" }];
    expect(
      unregisteredRoutes(
        [
          ["/files/v1/*", "GET"],
          ["/files/v1/*", "POST"],
          ["/files/v2/*", "GET"],
        ],
        new Set(),
        [],
        [],
        files,
      ),
    ).toEqual(["POST /files/v1/*", "GET /files/v2/*"]);
  });

  it("has unique names and handlers, and each handler is the one it names", () => {
    expect(new Set(AGENT_ROUTES.map((route) => route.name)).size).toBe(AGENT_ROUTES.length);
    expect(new Set(AGENT_ROUTES.map((route) => route.handlerName)).size).toBe(AGENT_ROUTES.length);
    for (const route of AGENT_ROUTES) {
      expect(route.name).toMatch(/^[a-z]+\.[a-z]+$/);
      expect(getFunctionName(route.handler), route.name).toBe(route.handlerName);
      expect(route.kind === "write" ? route.scope !== "any" : true, route.name).toBe(true);
    }
  });

  it("names only content model functions that exist", () => {
    for (const route of AGENT_ROUTES) {
      for (const model of route.models) {
        expect(FUNCTION_CLASSES[model], `${route.name} -> ${model}`).toBe("content");
      }
    }
  });

  it("lists every internal function stamped as an agent handler", () => {
    expect(unlistedAgentHandlers(mods, AGENT_ROUTES)).toEqual([]);
    for (const route of AGENT_ROUTES) {
      const [moduleName, name] = route.handlerName.split(":");
      const fn = mods[moduleName!]?.[name!] as { __rumikGuard?: string } | undefined;
      expect(fn?.__rumikGuard, route.handlerName).toBe("agent");
    }
  });

  it("the handler checker flags a stamped function the table lacks", () => {
    const stamped = Object.assign(() => undefined, { __rumikGuard: "agent" });
    const other = Object.assign(() => undefined, { __rumikGuard: "workspace" });
    expect(
      unlistedAgentHandlers(
        { agentApi: { listed: stamped, forgotten: stamped, member: other, value: 1 } },
        [{ handlerName: "agentApi:listed" }],
      ),
    ).toEqual(["agentApi:forgotten"]);
  });
});

// ---- AC7: a key without a route's scope is refused with 403 reason "scope" ----------------------

/** A body of the right shape for each route, so the scope check (not argument validation) answers. */
const SAMPLE_BODIES: Record<string, () => Record<string, unknown>> = {
  "issues.list": () => ({ teamKey: "TMA" }),
  "issues.get": () => ({ key: "RMK-1" }),
  "issues.activity": () => ({ key: "RMK-1" }),
  "attachments.get": () => ({ attachmentId: newLogicalId() }),
  "issues.start": () => ({
    key: "RMK-1",
    operationId: newLogicalId(),
    leaseToken: "t".repeat(43),
  }),
  "issues.create": () => ({
    operationId: newLogicalId(),
    issueId: newLogicalId(),
    teamKey: "TMA",
    title: "Sample",
  }),
  "drafts.create": () => ({
    operationId: newLogicalId(),
    changesetId: newLogicalId(),
    op: {
      opType: "update",
      targetKind: "issue",
      targetId: newLogicalId(),
      targetScopeKey: `team:${newLogicalId()}`,
      baseRev: 1,
      patch: { title: "x" },
    },
  }),
  "drafts.publish": () => ({ operationId: newLogicalId(), changesetId: newLogicalId() }),
  "comments.list": () => ({ key: "RMK-1" }),
  "comments.create": () => ({ key: "RMK-1", operationId: newLogicalId(), body: "Sample" }),
  "issues.update": () => ({
    key: "RMK-1",
    operationId: newLogicalId(),
    patch: { title: "Sample" },
  }),
  "docs.list": () => ({}),
  "docs.get": () => ({ key: "DOC-1" }),
  "docs.create": () => ({ operationId: newLogicalId(), docId: newLogicalId(), title: "Sample" }),
  "docs.update": () => ({
    key: "DOC-1",
    operationId: newLogicalId(),
    patch: { title: "Sample" },
  }),
  "docs.publish": () => ({
    key: "DOC-1",
    operationId: newLogicalId(),
    toScopeKey: `team:${newLogicalId()}`,
  }),
  "statuses.list": () => ({ teamKey: "TMA" }),
  "labels.list": () => ({ teamKey: "TMA" }),
  "projects.list": () => ({ teamKey: "TMA" }),
  "projects.create": () => ({ operationId: newLogicalId(), teamKey: "TMA", name: "Sample" }),
  "labels.create": () => ({ operationId: newLogicalId(), teamKey: "TMA", name: "Sample" }),
  "import.record": () => ({
    operationId: newLogicalId(),
    teamKey: "TMA",
    importSource: "linear",
    issues: [],
  }),
  "import.people": () => ({ teamKey: "TMA" }),
  "import.assign": () => ({
    operationId: newLogicalId(),
    teamKey: "TMA",
    personId: newLogicalId(),
    memberId: newLogicalId(),
  }),
  "import.forget": () => ({ operationId: newLogicalId(), teamKey: "TMA" }),
  "teams.create": () => ({ operationId: newLogicalId(), name: "Sample", key: "SMP" }),
  "workflow.get": () => ({ teamKey: "TMA" }),
  "workflow.apply": () => ({ teamKey: "TMA", document: {} }),
  "leases.renew": () => ({
    key: "RMK-1",
    operationId: newLogicalId(),
    leaseToken: "t".repeat(43),
  }),
  "leases.release": () => ({
    key: "RMK-1",
    operationId: newLogicalId(),
    leaseToken: "t".repeat(43),
  }),
};

describe("AC7: each scoped route refuses a key that lacks only its scope", () => {
  const ALL = [
    "read",
    "drafts:write",
    "publish",
    "lease",
    "workflow:write",
    "structure:write",
    "people:import",
  ] as const;

  for (const route of AGENT_ROUTES.filter((entry) => entry.scope !== "any")) {
    const required = Array.isArray(route.scope) ? route.scope : [route.scope];
    it(`${route.name} needs ${required.join(" or ")}`, async () => {
      const sample = SAMPLE_BODIES[route.name];
      expect(sample, `add a sample body for ${route.name}`).toBeDefined();
      const t = newTest();
      const s = await seedWorkspace(t);
      const lacking = await seedAgent(t, {
        workspaceId: s.workspaceId,
        memberId: s.alice.memberId,
        scopes: ALL.filter((scope) => !required.includes(scope)),
      });
      const response = await t.fetch(`/agent/v1/${route.name}`, {
        method: "POST",
        headers: { authorization: `Bearer ${lacking.key}` },
        body: JSON.stringify(sample!()),
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "FORBIDDEN", data: { reason: "scope" } },
      });
    });
  }
});
