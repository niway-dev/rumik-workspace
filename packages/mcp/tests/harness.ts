import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { RumikClient } from "@rumik/agent-sdk";
import { createServer } from "../src/server";

export const KEY = `rmk_${"a".repeat(43)}`;
export const BASE = "https://example.convex.site";

export type Call = { route: string; headers: Record<string, string>; body: any };

const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
export const fail = (status: number, code: string, message: string, data?: object) =>
  new Response(JSON.stringify({ error: { code, message, ...(data ? { data } : {}) } }), {
    status,
  });

const CONTEXT = {
  agent: { id: "a1", name: "Claude" },
  delegator: { id: "m1", displayName: "Ana" },
  workspace: { id: "w1", name: "Acme", slug: "acme", issuePrefix: "RMK" },
  scopes: ["read", "drafts:write", "publish", "lease"],
  personalScope: false,
  teams: [{ id: "t1", key: "CORE", name: "Core" }],
  context: {
    workspace: { labels: [], projects: [] },
    teams: [
      {
        teamKey: "CORE",
        teamId: "t1",
        statuses: [
          { id: "s1", name: "Backlog", category: "backlog" },
          { id: "s2", name: "In Progress", category: "started" },
        ],
        labels: [{ id: "l1", name: "Bug", scopeKey: "team:t1" }],
        projects: [],
      },
    ],
  },
};

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
export const DOC = {
  doc: {
    id: "doc-1",
    key: "DOC-3",
    number: 3,
    title: "Login design",
    scopeKey: "team:t1",
    rev: 2,
    status: "draft",
    tags: ["auth"],
    access: "write",
    live: false,
    teamKey: "CORE",
  },
  bodyRev: 4,
  content: { type: "doc", content: [para("Use OAuth.")] },
  links: [],
};

const ISSUE = {
  issue: {
    id: "i1",
    key: "CORE-11",
    number: 11,
    title: "Fix login",
    scopeKey: "team:t1",
    statusId: "s1",
    priority: 2,
    labelIds: ["l1"],
    rev: 3,
  },
  lease: null,
  description: { doc: { type: "doc", content: [para("It crashes.")] }, bodyRev: 5 },
  branchName: "core-11-fix-login",
};

type Handler = (call: Call) => Response;

/** A server over a fake `/agent/v1` and an MCP client wired to it in memory. */
export async function connect(routes: Record<string, Handler> = {}) {
  const calls: Call[] = [];
  const defaults: Record<string, Handler> = {
    "agent.whoami": () => ok(CONTEXT),
    "issues.list": () => ok({ issues: [ISSUE.issue], nextCursor: "c2" }),
    "issues.get": () => ok(ISSUE),
    "comments.list": () =>
      ok({
        comments: [
          {
            id: "c1",
            rootId: "i1",
            body: "Looks like the token.",
            author: { kind: "member", id: "m1" },
            createdAt: 1_700_000_000_000,
          },
        ],
      }),
    "docs.get": () => ok(DOC),
  };
  const fetch = async (url: string, init: { headers?: unknown; body?: unknown }) => {
    const route = url.split("/agent/v1/")[1] ?? "";
    const headers = Object.fromEntries(
      Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const call: Call = {
      route,
      headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body as string),
    };
    calls.push(call);
    const handler = routes[route] ?? defaults[route];
    return handler === undefined ? fail(500, "INTERNAL", `unexpected ${route}`) : handler(call);
  };
  const rumik = new RumikClient({
    baseUrl: BASE,
    apiKey: KEY,
    client: "mcp",
    fetch: fetch as never,
    sleep: async () => {},
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(rumik).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const content = result.content as { type: string; text: string }[];
    return { text: content.map((part) => part.text).join("\n"), isError: result.isError === true };
  };
  return {
    client,
    call,
    calls,
    callsTo: (route: string) => calls.filter((c) => c.route === route),
    ok,
  };
}
