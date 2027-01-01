import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

// How to move the pin: docs/features/ci-and-release.md.
const VERSION = "precompiled-2026-12-21-26984c6";

const ARTIFACTS: Partial<Record<string, { target: string; sha256: string }>> = {
  "linux-x64": {
    target: "x86_64-unknown-linux-gnu",
    sha256: "8020335d94d53b349d02deacf1e1e40e8789609f8daf8454822f5e5cfd61773e",
  },
  "linux-arm64": {
    target: "aarch64-unknown-linux-gnu",
    sha256: "bb228c5c4645cc82b5ef0a59edb7ff3fd3649f23c8cbf0d18a27093f2bbd6b24",
  },
  "darwin-arm64": {
    target: "aarch64-apple-darwin",
    sha256: "8cd3d17bde397cea7fdd1e44e9ddba552c361b54491cdbd87f546044a6009f0a",
  },
  "darwin-x64": {
    target: "x86_64-apple-darwin",
    sha256: "4935aa60628ed4dbb14456b1921f56589eb70adfe1e8c332c92ad74e27c52caf",
  },
};

export async function ensureBackendBinary(): Promise<string> {
  const artifact = ARTIFACTS[`${process.platform}-${process.arch}`];
  if (artifact === undefined) {
    throw new Error(`No pinned Convex backend for ${process.platform}-${process.arch}.`);
  }
  const cache = join(homedir(), ".cache", "rumik-e2e");
  const dir = join(cache, VERSION);
  const binary = join(dir, "convex-local-backend");
  if (existsSync(binary)) return binary;

  const url = `https://github.com/get-convex/convex-backend/releases/download/${VERSION}/convex-local-backend-${artifact.target}.zip`;
  console.log(`[e2e] downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== artifact.sha256) {
    throw new Error(`The Convex backend's sha256 is ${sha256}, expected ${artifact.sha256}.`);
  }
  // Unpacked aside and renamed, so a run that is killed never leaves half a binary in the cache.
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, "download-"));
  try {
    await writeFile(join(temp, "backend.zip"), bytes);
    const unzip = Bun.spawnSync(["unzip", "-q", "backend.zip", "convex-local-backend"], {
      cwd: temp,
      stderr: "inherit",
    });
    if (unzip.exitCode !== 0) throw new Error("Could not unzip the Convex backend.");
    await chmod(join(temp, "convex-local-backend"), 0o755);
    await rm(join(temp, "backend.zip"));
    await rename(temp, dir).catch((error: unknown) => {
      // Another run may have finished the same download first.
      if (!existsSync(binary)) throw error;
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return binary;
}
