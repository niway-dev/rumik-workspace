/**
 * Spike S1 harness (docs/specs/2026-12-14-byoc-multi-server-and-setup-design.md): exercises the
 * BYOC provisioning engine and, on demand, probes the live Convex Deployment API contract.
 *
 *   bun scripts/spike-convex-byoc.ts [--dry-run]
 *     Default. Offline: generates a secret, validates origins and join links, builds the env-var
 *     payload and replays the request the client would send against an in-memory fetch.
 *
 *   CONVEX_DEPLOY_KEY=... bun scripts/spike-convex-byoc.ts --deployment-url https://<name>.convex.cloud
 *     Live. POSTs ONE harmless variable (`RUMIK_SPIKE_S1_PROBE=<timestamp>`) to
 *     `<deployment-url>/api/v1/update_environment_variables` and reports the HTTP outcome, so the
 *     contract can be confirmed on demand. Point it at a throwaway dev deployment.
 *
 * The deploy key is read from the environment only, never from an argument. Secret values (the
 * deploy key, generated secrets) are never printed.
 */
import {
  ByocError,
  ConvexManagementClient,
  buildByocEnvVars,
  buildJoinLink,
  deployKeyAuthHeader,
  generateAuthSecret,
  parseJoinLink,
  redactEnvVars,
  redactSecrets,
  validateServerOrigin,
  type FetchPort,
} from "../packages/application/src/byoc/index";

export const PROBE_VAR = "RUMIK_SPIKE_S1_PROBE";

export type SpikeArgs =
  | { mode: "dry-run" }
  | { mode: "live"; deploymentUrl: string }
  | { mode: "error"; message: string };

/** `--dry-run` (default) or `--deployment-url <url>`; anything else is an error, a secret never is. */
export function parseArgs(argv: readonly string[]): SpikeArgs {
  let dryRun = false;
  let deploymentUrl: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--dry-run") dryRun = true;
    else if (arg === "--deployment-url") {
      deploymentUrl = argv[++i];
      if (deploymentUrl === undefined || deploymentUrl.startsWith("--")) {
        return { mode: "error", message: "--deployment-url needs a value." };
      }
    } else if (arg.startsWith("--deployment-url=")) {
      deploymentUrl = arg.slice("--deployment-url=".length);
    } else if (/^--(deploy-key|key|token|secret)\b/.test(arg)) {
      return {
        mode: "error",
        message: "Secrets are never passed as arguments; set CONVEX_DEPLOY_KEY in the environment.",
      };
    } else {
      return { mode: "error", message: `Unknown argument: ${arg.split("=")[0]}.` };
    }
  }
  if (dryRun && deploymentUrl !== undefined) {
    return { mode: "error", message: "--dry-run and --deployment-url cannot be combined." };
  }
  return deploymentUrl === undefined ? { mode: "dry-run" } : { mode: "live", deploymentUrl };
}

export type SpikeIo = {
  env: Record<string, string | undefined>;
  fetch: FetchPort;
  log: (line: string) => void;
  error: (line: string) => void;
};

/** The offline run: every step must hold, and the request shape is replayed without a network. */
export async function dryRun(io: Pick<SpikeIo, "log">): Promise<number> {
  const secret = generateAuthSecret();
  const server = validateServerOrigin("https://acme-eng.convex.site");
  const token = generateAuthSecret();
  const link = buildJoinLink({ serverOrigin: server.origin, token, scheme: "rumik" });
  const parsed = parseJoinLink(link);
  if (parsed.server.origin !== server.origin || parsed.token !== token) {
    throw new Error("join link round trip failed");
  }
  const envVars = buildByocEnvVars({
    authSecret: secret,
    siteUrl: server.origin,
    email: { provider: "none" },
  });

  let seen = { url: "(no request)", changes: 0 };
  const recorder: FetchPort = async (url, init) => {
    seen = {
      url,
      changes: (JSON.parse(init.body ?? "{}") as { changes?: unknown[] }).changes?.length ?? 0,
    };
    return { ok: true, status: 200, text: async () => "" };
  };
  const client = new ConvexManagementClient({ fetch: recorder, accessToken: "dry-run-token" });
  await client.updateEnvironmentVariables({
    deploymentUrl: "https://dry-run-123.convex.cloud",
    authHeader: deployKeyAuthHeader("dry:run|key"),
    envVars,
  });

  io.log("S1 dry run (offline): OK");
  io.log(`  secret      ${secret.length} chars, base64url (value not shown)`);
  io.log(`  origin      ${server.origin} (host ${server.host})`);
  io.log(`  join link   round trip OK (${parsed.scheme})`);
  io.log(`  env vars    ${JSON.stringify(redactEnvVars(envVars))}`);
  io.log(`  request     POST ${seen.url}`);
  io.log(`              ${seen.changes} changes`);
  return 0;
}

/** The live probe: one harmless variable against the Deployment API. */
export async function liveProbe(deploymentUrl: string, io: SpikeIo): Promise<number> {
  const key = io.env.CONVEX_DEPLOY_KEY?.trim();
  if (!key) {
    io.error(
      "CONVEX_DEPLOY_KEY is not set. Export it in the environment; it is never an argument.",
    );
    return 1;
  }
  const client = new ConvexManagementClient({ fetch: io.fetch, accessToken: key });
  const value = `probe-${new Date().toISOString()}`;
  try {
    const result = await client.updateEnvironmentVariables({
      deploymentUrl,
      authHeader: deployKeyAuthHeader(key),
      envVars: { [PROBE_VAR]: value },
    });
    io.log("S1 live probe: OK");
    io.log(
      `  POST ${validateServerOrigin(deploymentUrl).origin}/api/v1/update_environment_variables`,
    );
    io.log(`  set  ${result.updated.join(", ")} (a harmless probe variable; remove it when done)`);
    return 0;
  } catch (error) {
    const message = error instanceof ByocError ? error.message : "Unexpected failure.";
    io.error(`S1 live probe FAILED: ${redactSecrets(message, [key])}`);
    if (error instanceof ByocError && error.status !== undefined) {
      io.error(`  HTTP ${error.status}: the contract or the key needs a look.`);
    }
    return 1;
  }
}

export async function run(argv: readonly string[], io: SpikeIo): Promise<number> {
  const args = parseArgs(argv);
  if (args.mode === "error") {
    io.error(`error: ${args.message}`);
    io.error("usage: bun scripts/spike-convex-byoc.ts [--dry-run | --deployment-url <https url>]");
    return 2;
  }
  try {
    return args.mode === "dry-run" ? await dryRun(io) : await liveProbe(args.deploymentUrl, io);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected failure.";
    io.error(`error: ${redactSecrets(message, [io.env.CONVEX_DEPLOY_KEY ?? ""])}`);
    return 1;
  }
}

if (import.meta.main) {
  process.exit(
    await run(process.argv.slice(2), {
      env: process.env,
      fetch: (url, init) => fetch(url, init),
      log: (line) => process.stdout.write(`${line}\n`),
      error: (line) => process.stderr.write(`${line}\n`),
    }),
  );
}
