/**
 * The Linear importer's command line, run in `packages/linear-importer`:
 *
 *   bun run import prepare --team ENG [--include-closed] [--out .linear-bundle]
 *   bun run import upload  --workspace <slug> --team ENG=ENG [--dry-run] [--as <email>]
 *
 * `prepare` reads Linear into a local bundle you can inspect; `upload` sends the bundle to Rumik
 * on the personal dev deployment, in batches, and can be run again safely. The stages are plain
 * functions (`prepareBundle`, `uploadBundle`) so a future `rumik import linear` can call them;
 * only `main` below touches the process. See docs/features/linear-importer.md.
 */
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { bunExec, createConvexRunner, refuseTarget } from "./convex";
import { createLinearClient } from "./linear";
import { prepareBundle } from "./prepare";
import { ImportBlockedError, formatReport, uploadBundle } from "./upload";

export const USAGE = `Usage:
  bun run import prepare --team <LINEAR_KEY> [--team ...] [--include-closed] [--out <dir>]
  bun run import upload --workspace <slug> --team <LINEAR_KEY>=<RUMIK_KEY> [--team ...]
                        [--bundle <dir>] [--as <email>] [--dry-run]

prepare   read Linear (needs LINEAR_API_KEY) into a bundle folder; open items only unless
          --include-closed. Writes nothing to Rumik.
upload    send the bundle to the Rumik workspace with that slug, as its owner (or --as an admin).
          --dry-run prints counts and every mapping gap and writes nothing. Safe to run again:
          what is already imported is skipped.

The bundle defaults to .linear-bundle/ (git-ignored; it holds private Linear data). The upload
always targets the personal dev deployment of packages/convex-api.`;

const DEFAULT_BUNDLE = ".linear-bundle";

/** `ENG=RMK` pairs to a map; throws on a malformed pair. */
export function parseTeamMap(entries: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const entry of entries) {
    const [linearKey, rumikKey, ...rest] = entry.split("=");
    if (!linearKey?.trim() || !rumikKey?.trim() || rest.length > 0) {
      throw new Error(`--team expects <LINEAR_KEY>=<RUMIK_KEY>, got "${entry}"`);
    }
    map[linearKey.trim()] = rumikKey.trim();
  }
  return map;
}

/** Linear team keys for `prepare`: `ENG` or `ENG=RMK` (the right side is ignored here). */
export function parseTeamKeys(entries: string[]): string[] {
  return entries.map((entry) => entry.split("=")[0]!.trim()).filter((key) => key !== "");
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      workspace: { type: "string" },
      team: { type: "string", multiple: true, default: [] },
      as: { type: "string" },
      out: { type: "string" },
      bundle: { type: "string" },
      "include-closed": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const stage = positionals[0];
  if (values.help || (stage !== "prepare" && stage !== "upload")) {
    console.log(USAGE);
    return values.help ? 0 : 1;
  }
  const log = (line: string) => console.error(line);
  if (stage === "upload" && values["include-closed"]) {
    console.error(
      "--include-closed belongs to prepare: the bundle already says which issues it holds.",
    );
    return 1;
  }

  if (stage === "prepare") {
    const apiKey = process.env.LINEAR_API_KEY;
    if (apiKey === undefined || apiKey === "") {
      console.error(
        "LINEAR_API_KEY is not set. Run through `bun run import` (Varlock) with the key in .env.local.",
      );
      return 1;
    }
    const teamKeys = parseTeamKeys(values.team ?? []);
    if (teamKeys.length === 0) {
      console.error("prepare needs at least one --team <LINEAR_KEY>.");
      return 1;
    }
    const outDir = resolve(values.out ?? DEFAULT_BUNDLE);
    const manifest = await prepareBundle({
      linear: createLinearClient({ apiKey }),
      teamKeys,
      includeClosed: values["include-closed"] ?? false,
      outDir,
      log,
    });
    console.log(`Bundle written to ${outDir}`);
    console.log(JSON.stringify(manifest.counts));
    return 0;
  }

  if (values.workspace === undefined) {
    console.error("upload needs --workspace <slug>.");
    return 1;
  }
  const convexDir = resolve(import.meta.dir, "../../convex-api");
  const refusal = refuseTarget(convexDir, process.env);
  if (refusal !== null) {
    console.error(refusal);
    return 1;
  }
  try {
    const report = await uploadBundle({
      bundleDir: resolve(values.bundle ?? DEFAULT_BUNDLE),
      convex: createConvexRunner({ convexDir, exec: bunExec }),
      workspaceSlug: values.workspace,
      ...(values.as === undefined ? {} : { actingEmail: values.as }),
      teamMap: parseTeamMap(values.team ?? []),
      dryRun: values["dry-run"] ?? false,
      log,
    });
    console.log(formatReport(report));
    const failed = report.gaps.some((g) => g.level === "error") || report.failures.length > 0;
    return failed ? 1 : 0;
  } catch (error) {
    if (error instanceof ImportBlockedError) {
      console.error(error.message);
      console.error(formatReport(error.report));
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
