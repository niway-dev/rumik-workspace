import { describe, expect, it } from "vitest";
import {
  LinearApiError,
  createLinearClient,
  fetchIssueByIdentifier,
  fetchLinearData,
  fetchLinearReference,
  type Fetch,
} from "../src/linear";
import { fakeLinear } from "./fixtures/linear";

const noSleep = async () => undefined;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("createLinearClient", () => {
  it("sends the personal API key raw in the Authorization header", async () => {
    const { fetch, requests } = fakeLinear();
    const client = createLinearClient({ apiKey: "lin_api_secret", fetch, sleep: noSleep });
    await fetchLinearData(client, { teamKeys: ["ENG"], includeClosed: false });
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((r) => r.authorization === "lin_api_secret")).toBe(true);
  });

  it("retries a rate-limited or failing response with backoff, then succeeds", async () => {
    const answers = [
      () => json({ errors: [{ message: "slow down", extensions: { code: "RATELIMITED" } }] }, 400),
      () => json({}, 503),
      () => json({ data: { ok: true } }),
    ];
    const waits: number[] = [];
    const fetch: Fetch = async () => answers.shift()!();
    const client = createLinearClient({
      apiKey: "k",
      fetch,
      sleep: async (ms) => void waits.push(ms),
    });
    await expect(client.request<{ ok: boolean }>("query { ok }")).resolves.toEqual({ ok: true });
    expect(waits).toEqual([2000, 4000]);
  });

  it("waits as long as Linear asks through Retry-After or the rate-limit reset", async () => {
    const answers = [
      () => new Response("{}", { status: 429, headers: { "retry-after": "7" } }),
      () =>
        new Response("{}", {
          status: 429,
          headers: { "x-ratelimit-requests-reset": String(Date.now() + 20_000) },
        }),
      () => new Response("{}", { status: 429, headers: { "retry-after": "9999" } }),
      () => json({ data: { ok: true } }),
    ];
    const waits: number[] = [];
    const fetch: Fetch = async () => answers.shift()!();
    const client = createLinearClient({
      apiKey: "k",
      fetch,
      sleep: async (ms) => void waits.push(ms),
    });
    await client.request("query { ok }");
    expect(waits[0]).toBe(7000);
    expect(waits[1]).toBeGreaterThan(15_000);
    expect(waits[1]).toBeLessThanOrEqual(20_000);
    expect(waits[2]).toBe(60_000);
  });

  it("gives up after five attempts", async () => {
    let calls = 0;
    const fetch: Fetch = async () => {
      calls += 1;
      return json({}, 429);
    };
    const client = createLinearClient({ apiKey: "k", fetch, sleep: noSleep });
    await expect(client.request("query { ok }")).rejects.toThrow(LinearApiError);
    expect(calls).toBe(5);
  });

  it("says the key was refused on 401 without retrying", async () => {
    let calls = 0;
    const fetch: Fetch = async () => {
      calls += 1;
      return json({ errors: [{ message: "Authentication required" }] }, 401);
    };
    const client = createLinearClient({ apiKey: "bad", fetch, sleep: noSleep });
    await expect(client.request("query { ok }")).rejects.toThrow(/refused the API key/);
    expect(calls).toBe(1);
  });

  it("surfaces GraphQL errors", async () => {
    const fetch: Fetch = async () => json({ errors: [{ message: "Field does not exist" }] });
    const client = createLinearClient({ apiKey: "k", fetch, sleep: noSleep });
    await expect(client.request("query { nope }")).rejects.toThrow(/Field does not exist/);
  });
});

describe("fetchLinearData", () => {
  const read = (options: { teamKeys: string[]; includeClosed: boolean }) => {
    const linear = fakeLinear();
    const client = createLinearClient({ apiKey: "k", fetch: linear.fetch, sleep: noSleep });
    return fetchLinearData(client, options);
  };

  it("follows the cursor of a paginated list to its last page", async () => {
    const data = await read({ teamKeys: ["ENG"], includeClosed: false });
    expect(data.labels.map((l) => l.id)).toEqual([
      "l-bug",
      "l-group",
      "l-api",
      "l-ops",
      "l-badcolor",
    ]);
  });

  it("normalizes teams, states, labels and projects", async () => {
    const data = await read({ teamKeys: ["ENG"], includeClosed: false });
    expect(data.teams.map((t) => t.key)).toEqual(["ENG", "OPS"]);
    expect(data.states[0]).toEqual({
      id: "s-backlog",
      name: "Backlog",
      type: "backlog",
      teamId: "t-eng",
    });
    expect(data.labels.find((l) => l.id === "l-bug")?.teamId).toBeNull();
    expect(data.labels.find((l) => l.id === "l-group")?.isGroup).toBe(true);
    expect(data.projects.find((p) => p.id === "p-launch")).toMatchObject({
      leadEmail: "owner@example.com",
      teamIds: ["t-eng"],
    });
  });

  it("reads only the chosen team and leaves closed issues out by default", async () => {
    const data = await read({ teamKeys: ["eng"], includeClosed: false });
    expect(data.issues.map((i) => i.identifier).sort()).toEqual(["ENG-1", "ENG-2"]);
  });

  it("reads closed issues with includeClosed", async () => {
    const data = await read({ teamKeys: ["ENG"], includeClosed: true });
    expect(data.issues.map((i) => i.identifier).sort()).toEqual(["ENG-1", "ENG-2", "ENG-3"]);
  });

  it("follows extra comment pages without duplicates and orders comments by date", async () => {
    const data = await read({ teamKeys: ["ENG"], includeClosed: false });
    const parent = data.issues.find((i) => i.identifier === "ENG-1")!;
    expect(parent.comments.map((c) => c.id)).toEqual(["c-1", "c-2", "c-4"]);
    expect(parent.comments[1]!.parentId).toBe("c-1");
    expect(parent.comments[2]).toMatchObject({ authorName: "Zed", authorEmail: null });
  });

  it("maps an issue's relations to plain ids", async () => {
    const data = await read({ teamKeys: ["ENG"], includeClosed: false });
    const parent = data.issues.find((i) => i.identifier === "ENG-1")!;
    expect(parent).toMatchObject({
      stateId: "s-progress",
      stateType: "started",
      teamId: "t-eng",
      assigneeEmail: "owner@example.com",
      projectId: "p-launch",
      parentId: null,
      labelIds: ["l-bug", "l-api"],
    });
    const child = data.issues.find((i) => i.identifier === "ENG-2")!;
    expect(child.parentId).toBe("i-parent");
    expect(child.comments[0]!.authorName).toBeNull();
  });
});

describe("lookups used by `rumik import linear`", () => {
  const client = () => {
    const { fetch, requests } = fakeLinear();
    return { client: createLinearClient({ apiKey: "k", fetch, sleep: noSleep }), requests };
  };

  it("reads the reference data without any issue", async () => {
    const { client: linear, requests } = client();
    const reference = await fetchLinearReference(linear);
    expect(reference.teams.map((t) => t.key)).toEqual(["ENG", "OPS"]);
    expect(reference.states.length).toBeGreaterThan(0);
    expect(reference.labels.map((l) => l.id)).toContain("l-badcolor");
    expect(reference.projects.map((p) => p.name)).toContain("Launch");
    expect(requests.some((r) => r.query.includes("issues(first: 25"))).toBe(false);
  });

  it("reads one issue by identifier, with its comments past the first page", async () => {
    const { client: linear } = client();
    const issue = await fetchIssueByIdentifier(linear, "ENG-1");
    expect(issue).toMatchObject({
      identifier: "ENG-1",
      teamId: "t-eng",
      labelIds: ["l-bug", "l-api"],
    });
    expect(issue!.comments.map((c) => c.id)).toEqual(["c-1", "c-2", "c-4"]);
  });

  it("answers null for an identifier Linear does not know and rethrows other errors", async () => {
    const { client: linear } = client();
    await expect(fetchIssueByIdentifier(linear, "ENG-404")).resolves.toBeNull();
    const failing = createLinearClient({
      apiKey: "k",
      sleep: noSleep,
      fetch: async () => new Response("{}", { status: 401 }),
    });
    await expect(fetchIssueByIdentifier(failing, "ENG-1")).rejects.toBeInstanceOf(LinearApiError);
  });
});
