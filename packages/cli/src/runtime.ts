import type { FetchLike, RetryOptions } from "@rumik/agent-sdk";

export type Writer = { write(chunk: string): unknown };

/**
 * Everything a command touches outside its own arguments. The real process fills it in
 * (`bin.ts`); a test passes a temporary home, a fake `fetch` and buffers, so a command runs the
 * same code path in both.
 */
export type Runtime = {
  env: Record<string, string | undefined>;
  /** Where relative paths and `.rumik/` are found. */
  cwd: string;
  /** The user's home directory; config and cache live under it unless `XDG_*` says otherwise. */
  homeDir: string;
  stdout: Writer & { isTTY: boolean };
  stderr: Writer & { isTTY?: boolean };
  /** Reads all of standard input (`--body-file -`). */
  readStdin: () => Promise<string>;
  now: () => number;
  /** Replaces the global `fetch` (tests). */
  fetch?: FetchLike;
  /** Replaces the global `fetch` for Linear's GraphQL API (tests). */
  linearFetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Replaces the global `fetch` for the npm registry's update check (tests). */
  registryFetch?: FetchLike;
  retry?: RetryOptions;
  sleep?: (ms: number) => Promise<void>;
  version: string;
  /** Running from an installed package, not from a checkout: only then the update check runs. */
  installed?: boolean;
};
