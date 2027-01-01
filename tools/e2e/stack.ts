// What it starts and why it is isolated: docs/features/ci-and-release.md.
import { randomBytes } from "node:crypto";
import { openSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { ensureBackendBinary } from "./src/backend-binary";
import {
  CONVEX_SITE_URL,
  CONVEX_URL,
  FUNCTION_LOG,
  PORTS,
  REPO_ROOT,
  STACK_DIR,
  WEB_URL,
} from "./src/config";

const CONVEX_DIR = join(REPO_ROOT, "packages", "convex-api");
const WEB_DIR = join(REPO_ROOT, "apps", "fullstack-fn-and-convex");
const INSTANCE = "rumik-e2e";

/** The caller's environment without anything that could select a real Convex deployment. */
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("CONVEX_")),
);

const webEnv = {
  ...cleanEnv,
  VITE_CONVEX_URL: CONVEX_URL,
  VITE_CONVEX_SITE_URL: CONVEX_SITE_URL,
  // Empty beats a developer's dotenv file, so no test ever calls the real metering API.
  METERING_API_URL: "",
  METERING_USAGE_READ_TOKEN: "",
  // The server bundle needs more than Node's default heap on some machines.
  NODE_OPTIONS: "--max-old-space-size=6144",
};

const children = new Set<Bun.Subprocess>();

// `detached` gives each child its own process group, so `stop` also reaches what it started.
function track<Child extends Bun.Subprocess>(child: Child): Child {
  children.add(child);
  return child;
}

function start(name: string, command: string[], cwd: string, log: string, env = cleanEnv) {
  const file = openSync(log, "a");
  const child = track(
    Bun.spawn(command, {
      cwd,
      env,
      detached: true,
      stdin: "ignore",
      stdout: file,
      stderr: file,
    }),
  );
  void child.exited.then((code) => {
    if (stopping) return;
    console.error(`[e2e] ${name} stopped with code ${code}. Log: ${log}`);
    void stop(1);
  });
}

async function run(name: string, command: string[], cwd: string, env = cleanEnv) {
  const from = performance.now();
  const child = track(
    Bun.spawn(command, {
      cwd,
      env,
      detached: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    }),
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  children.delete(child);
  if (code !== 0) throw new Error(`${name} failed with code ${code}.\n${out}\n${err}`);
  console.log(`[e2e] ${name}: ${((performance.now() - from) / 1000).toFixed(1)} s`);
}

let stopping = false;
async function stop(code: number) {
  if (stopping) return;
  stopping = true;
  const groups = [...children].map((child) => child.pid);
  const signal = (name: NodeJS.Signals | 0) =>
    groups.filter((pid) => {
      try {
        return process.kill(-pid, name);
      } catch {
        return false;
      }
    });
  signal("SIGTERM");
  // Shorter than Playwright's graceful shutdown, which kills only this process when it ends.
  const deadline = Date.now() + 3_000;
  while (signal(0).length > 0 && Date.now() < deadline) await Bun.sleep(50);
  signal("SIGKILL");
  process.exit(code);
}

async function waitFor(url: string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const response = await fetch(url).catch(() => null);
    if (response?.ok) return;
    await Bun.sleep(100);
  }
  throw new Error(`${url} did not answer in 60 s. Logs: ${STACK_DIR}`);
}

/** A server left by another run would answer for this one, with other code behind it. */
async function requireFreePorts() {
  for (const port of Object.values(PORTS)) {
    const taken = await new Promise<boolean>((resolve) => {
      const socket = connect(port, "127.0.0.1");
      socket.once("connect", () => resolve(true)).once("error", () => resolve(false));
      socket.once("connect", () => socket.destroy());
    });
    if (taken) throw new Error(`Port ${port} is in use. Stop it, or set E2E_PORT_BASE.`);
  }
}

async function startConvex() {
  const binary = await ensureBackendBinary();
  const secret = randomBytes(32).toString("hex");
  const identity = ["--instance-name", INSTANCE, "--instance-secret", secret];
  const keygen = Bun.spawnSync([binary, "keygen", "admin-key", ...identity]);
  const adminKey = keygen.stdout.toString().trim().split("\n").at(-1);
  if (keygen.exitCode !== 0 || !adminKey) throw new Error("Could not make a Convex admin key.");

  start(
    "Convex backend",
    [
      binary,
      ...["--interface", "127.0.0.1", "--port", String(PORTS.convex)],
      ...["--site-proxy-port", String(PORTS.convexSite)],
      ...["--convex-origin", CONVEX_URL, "--convex-site", CONVEX_SITE_URL],
      ...identity,
      ...["--local-storage", join(STACK_DIR, "storage"), "--disable-beacon"],
      join(STACK_DIR, "db.sqlite3"),
    ],
    STACK_DIR,
    join(STACK_DIR, "convex-backend.log"),
  );
  await waitFor(`${CONVEX_URL}/version`);

  const target = join(STACK_DIR, "target.env");
  await writeFile(
    target,
    `CONVEX_SELF_HOSTED_URL=${CONVEX_URL}\nCONVEX_SELF_HOSTED_ADMIN_KEY=${adminKey}\n`,
  );
  const variables = join(STACK_DIR, "deployment.env");
  await writeFile(
    variables,
    [
      `SITE_URL=${WEB_URL}`,
      `BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}`,
      // Every test signs up its own members, all from one address.
      "AUTH_RATE_LIMIT_DISABLED=true",
      "",
    ].join("\n"),
  );
  const convex = (...args: string[]) => ["bunx", "convex", ...args, "--env-file", target];
  await run("Convex variables", convex("env", "set", "--from-file", variables), CONVEX_DIR);
  // `verify` owns types and generated code; a test run must not write to the checkout.
  await run(
    "Convex functions",
    convex("deploy", "-y", "--codegen", "disable", "--typecheck", "disable"),
    CONVEX_DIR,
  );
  // With no email provider, the deployment logs each verification link. Tests read it here.
  start("Convex logs", convex("logs"), CONVEX_DIR, FUNCTION_LOG);
}

async function buildWeb() {
  await run("Packages", ["bun", "run", "build", "--filter=./packages/*"], REPO_ROOT);
  await run("Web build", ["bun", "run", "build"], WEB_DIR, webEnv);
}

process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));

try {
  await requireFreePorts();
  await rm(STACK_DIR, { recursive: true, force: true });
  await mkdir(STACK_DIR, { recursive: true });
  await Promise.all([startConvex(), buildWeb()]);
  start(
    "Web app",
    ["bunx", "vite", "preview", "--port", String(PORTS.web), "--strictPort"],
    WEB_DIR,
    join(STACK_DIR, "web.log"),
    webEnv,
  );
  // Last on purpose: Playwright starts the tests when this address answers.
  await waitFor(`${WEB_URL}/auth/login`);
  console.log(`[e2e] ready at ${WEB_URL}`);
} catch (error) {
  // A child that fails because of the stop itself is not news.
  if (!stopping) console.error(`[e2e] ${error instanceof Error ? error.message : String(error)}`);
  await stop(1);
}
