import { describe, expect, test } from "bun:test";

import { PROBE_VAR, parseArgs, run, type SpikeIo } from "./spike-convex-byoc";

// Every value below is fake.
const KEY = "prod:fake-deploy|0123456789abcdef0123456789abcdef";

function io(env: Record<string, string | undefined>, reply?: { status: number; text?: string }) {
  const out: string[] = [];
  const err: string[] = [];
  const requests: { url: string; headers: Record<string, string>; body?: string }[] = [];
  const harness: SpikeIo = {
    env,
    fetch: async (url, init) => {
      requests.push({ url, headers: init.headers, body: init.body });
      const status = reply?.status ?? 200;
      return { ok: status < 300, status, text: async () => reply?.text ?? "" };
    },
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  };
  return { harness, out, err, requests };
}

describe("parseArgs", () => {
  test("defaults to a dry run", () => {
    expect(parseArgs([])).toEqual({ mode: "dry-run" });
    expect(parseArgs(["--dry-run"])).toEqual({ mode: "dry-run" });
  });

  test("reads a deployment url in both forms", () => {
    const url = "https://x-1.convex.cloud";
    expect(parseArgs(["--deployment-url", url])).toEqual({ mode: "live", deploymentUrl: url });
    expect(parseArgs([`--deployment-url=${url}`])).toEqual({ mode: "live", deploymentUrl: url });
  });

  test("refuses secrets as arguments and unknown or conflicting flags", () => {
    for (const argv of [
      ["--deploy-key", KEY],
      [`--deploy-key=${KEY}`],
      ["--token=abc"],
      ["--nope"],
      ["--deployment-url"],
      ["--dry-run", "--deployment-url", "https://x-1.convex.cloud"],
    ]) {
      expect(parseArgs(argv).mode).toBe("error");
    }
  });
});

describe("run", () => {
  test("the dry run is offline and prints no secret", async () => {
    const { harness, out, requests } = io({});
    expect(await run([], harness)).toBe(0);
    expect(requests).toHaveLength(0);
    const text = out.join("\n");
    expect(text).toContain("OK");
    expect(text).toContain("[REDACTED]");
    expect(text).not.toMatch(/[A-Za-z0-9_-]{43}/);
  });

  test("the live probe posts one probe variable with the deploy key from the environment", async () => {
    const { harness, out, requests } = io({ CONVEX_DEPLOY_KEY: KEY });
    expect(await run(["--deployment-url", "https://x-1.convex.cloud"], harness)).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://x-1.convex.cloud/api/v1/update_environment_variables");
    expect(requests[0]!.headers.authorization).toBe(`Convex ${KEY}`);
    expect(JSON.parse(requests[0]!.body!).changes).toEqual([
      { name: PROBE_VAR, value: expect.any(String) },
    ]);
    expect(out.join("\n")).not.toContain(KEY);
  });

  test("the live probe needs the key in the environment", async () => {
    const { harness, err, requests } = io({});
    expect(await run(["--deployment-url", "https://x-1.convex.cloud"], harness)).toBe(1);
    expect(requests).toHaveLength(0);
    expect(err.join("\n")).toContain("CONVEX_DEPLOY_KEY");
  });

  test("a rejected probe fails without echoing the key", async () => {
    const { harness, err } = io(
      { CONVEX_DEPLOY_KEY: KEY },
      { status: 401, text: JSON.stringify({ message: `bad key Convex ${KEY}` }) },
    );
    expect(await run(["--deployment-url", "https://x-1.convex.cloud"], harness)).toBe(1);
    const text = err.join("\n");
    expect(text).toContain("401");
    expect(text).not.toContain(KEY);
  });

  test("an unsafe deployment url is refused before any request", async () => {
    const { harness, requests } = io({ CONVEX_DEPLOY_KEY: KEY });
    expect(await run(["--deployment-url", "http://evil.example"], harness)).toBe(1);
    expect(requests).toHaveLength(0);
  });

  test("a bad argument exits 2", async () => {
    const { harness, err } = io({});
    expect(await run(["--deploy-key", KEY], harness)).toBe(2);
    expect(err.join("\n")).not.toContain(KEY);
  });
});
