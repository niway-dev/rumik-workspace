import { assertReplaceableBundleDir, manifestFor, writeBundle, type Manifest } from "./bundle";
import { fetchLinearData, type LinearClient } from "./linear";

export type PrepareOptions = {
  linear: LinearClient;
  /** Linear team keys to fetch, such as `ENG`. */
  teamKeys: string[];
  includeClosed: boolean;
  /** The folder the bundle is written to; it is replaced. */
  outDir: string;
  now?: () => Date;
  log?: (line: string) => void;
};

/**
 * Stage 1: reads the chosen Linear teams (and the workspace's labels and projects) and writes the
 * bundle to `outDir`. It touches Linear read-only and Rumik not at all. Importable: it returns the
 * manifest and never exits the process.
 */
export async function prepareBundle(options: PrepareOptions): Promise<Manifest> {
  assertReplaceableBundleDir(options.outDir);
  const data = await fetchLinearData(options.linear, {
    teamKeys: options.teamKeys,
    includeClosed: options.includeClosed,
    ...(options.log === undefined ? {} : { log: options.log }),
  });
  const known = new Set(data.teams.map((team) => team.key.toUpperCase()));
  const missing = options.teamKeys.filter((key) => !known.has(key.toUpperCase()));
  if (missing.length > 0) {
    throw new Error(
      `Linear has no team with key ${missing.join(", ")}. Known keys: ${[...known].join(", ")}`,
    );
  }
  const manifest = manifestFor(data, {
    teamKeys: options.teamKeys,
    includeClosed: options.includeClosed,
    fetchedAt: (options.now?.() ?? new Date()).toISOString(),
  });
  writeBundle(options.outDir, { manifest, data });
  return manifest;
}
