/**
 * A small GitHub REST client for the App, in the default Convex runtime. It signs the App JWT
 * (`lib/githubCrypto.ts`), mints and caches installation access tokens, and reads the installation
 * and its repositories. Every effect is an argument: `fetchImpl` (a test stubs it), the clock, and
 * the token store (the action backs it with `githubInstallationTokens`), so the file touches no
 * `process.env` and no database. The pull request endpoints join it in Layer 9b.3.
 */
import {
  decryptField,
  encryptField,
  importAppPrivateKey,
  signAppJwt,
  type EncryptionSecrets,
  type GitHubAppCredentials,
} from "./githubCrypto";

export const GITHUB_API_BASE = "https://api.github.com";
/** A cached installation token is dropped this long before GitHub expires it. */
export const TOKEN_EXPIRY_BUFFER_MS = 5 * 60_000;
const MAX_REPO_PAGES = 10;

/** A non-2xx answer: the status and the headers recovery needs, never the response body. */
export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    /** `x-ratelimit-remaining`, when GitHub sent it. */
    readonly rateLimitRemaining: string | null,
    /** `x-ratelimit-reset` as epoch milliseconds, when GitHub sent it. */
    readonly rateLimitResetMs: number | null,
    readonly retryAfterMs: number | null,
  ) {
    super(`GitHub ${status} for ${path}`);
    this.name = "GitHubApiError";
  }
}

export type InstallationTokenStore = {
  get(installationId: string): Promise<{ encryptedToken: string; expiresAt: number } | null>;
  put(installationId: string, value: { encryptedToken: string; expiresAt: number }): Promise<void>;
};

export type GitHubClientConfig = {
  credentials: GitHubAppCredentials;
  secrets: EncryptionSecrets;
  tokenStore: InstallationTokenStore;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

export type GitHubInstallation = {
  id: number;
  account: { login: string; type: "Organization" | "User" };
  suspended_at: string | null;
};

export type GitHubRepository = {
  id: number;
  full_name: string;
  default_branch: string;
  private: boolean;
};

/** The `rel="next"` URL of a `Link` header, or `null`. */
export function nextLink(header: string | null): string | null {
  if (header === null) return null;
  for (const part of header.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/.exec(part);
    if (match) return match[1]!;
  }
  return null;
}

/** The delays before retry 1 to 5 of a failed event; a sixth failure is terminal. */
export const RETRY_BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000, 7_200_000] as const;

/** The delay before retrying after `attempts` failed runs (1 = the first failure); `null` once spent. */
export function retryDelayMs(attempts: number): number | null {
  return RETRY_BACKOFF_MS[attempts - 1] ?? null;
}

const MAX_RATE_LIMIT_WAIT_MS = 3_600_000;

export type FailureClass =
  /** The pull request or repository is gone: the event ends, nothing to retry. */
  | { kind: "terminal"; reason: string }
  /** GitHub refused the App (401, or 403 that is not a rate limit): degrade the installation. */
  | { kind: "degraded"; reason: string }
  /** 429, or 403 with `x-ratelimit-remaining: 0`: retry once the window resets. */
  | { kind: "rate_limited"; retryAtMs: number }
  /** 5xx, a timeout or a network error: retry with backoff. */
  | { kind: "retryable"; reason: string };

/** Pure. Maps an error from this client onto the recovery the event inbox applies (spec section 4). */
export function classifyGitHubError(error: unknown, nowMs: number): FailureClass {
  if (!(error instanceof GitHubApiError)) {
    return { kind: "retryable", reason: error instanceof Error ? error.message : "network error" };
  }
  if (error.status === 404) return { kind: "terminal", reason: "GitHub answered 404" };
  // A primary limit is a 403 with no calls left; a secondary limit is a 403 with `Retry-After`.
  const limited =
    error.status === 429 ||
    (error.status === 403 && (error.rateLimitRemaining === "0" || error.retryAfterMs !== null));
  if (limited) {
    const waitMs = error.retryAfterMs ?? (error.rateLimitResetMs ?? nowMs) - nowMs + 5_000;
    return {
      kind: "rate_limited",
      retryAtMs: nowMs + Math.min(Math.max(waitMs, 5_000), MAX_RATE_LIMIT_WAIT_MS),
    };
  }
  if (error.status === 401 || error.status === 403) {
    return { kind: "degraded", reason: `GitHub answered ${error.status}` };
  }
  return { kind: "retryable", reason: `GitHub answered ${error.status}` };
}

/** Is `url` an `https://api.github.com` address, by its parsed origin and not by a string prefix? */
function isGitHubApiUrl(url: string): boolean {
  try {
    return new URL(url).origin === GITHUB_API_BASE;
  } catch {
    return false;
  }
}

/** A GitHub installation id is a decimal integer; anything else (`..`, `1/../..`) never reaches a path. */
function assertInstallationId(installationId: string): void {
  if (!/^\d{1,20}$/.test(installationId)) throw new Error("Invalid GitHub installation id.");
}

export function createGitHubClient(config: GitHubClientConfig) {
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? Date.now;
  let privateKey: Promise<CryptoKey> | undefined;

  const headers = (bearer: string): Record<string, string> => ({
    accept: "application/vnd.github+json",
    authorization: `Bearer ${bearer}`,
    "x-github-api-version": "2022-11-28",
    "user-agent": "rumik-workspace",
  });

  async function request(
    method: "GET" | "POST",
    urlOrPath: string,
    bearer: string,
  ): Promise<Response> {
    const url = urlOrPath.startsWith("/") ? `${GITHUB_API_BASE}${urlOrPath}` : urlOrPath;
    // A `Link` header names the next page; never send a token to a host other than GitHub's API.
    if (!isGitHubApiUrl(url)) throw new Error("Refusing a non-GitHub API URL.");
    const response = await fetchImpl(url, { method, headers: headers(bearer) });
    if (response.ok) return response;
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const retryAfter = Number(response.headers.get("retry-after"));
    throw new GitHubApiError(
      response.status,
      new URL(url).pathname,
      response.headers.get("x-ratelimit-remaining"),
      Number.isFinite(reset) && reset > 0 ? reset * 1000 : null,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null,
    );
  }

  /** A fresh App JWT; the imported key is reused for the life of the client. */
  async function appJwt(): Promise<string> {
    privateKey ??= importAppPrivateKey(config.credentials.privateKeyPem);
    return await signAppJwt({
      appId: config.credentials.appId,
      privateKey: await privateKey,
      nowMs: now(),
    });
  }

  /**
   * An installation access token: the cached one while it is valid, else a new one from
   * `POST /app/installations/{id}/access_tokens`, stored encrypted until five minutes before
   * GitHub expires it. A cached value that no longer decrypts is a miss, not an error.
   */
  async function installationToken(installationId: string): Promise<string> {
    assertInstallationId(installationId);
    const cached = await config.tokenStore.get(installationId);
    if (cached !== null && cached.expiresAt > now()) {
      try {
        return await decryptField(config.secrets, "installToken", cached.encryptedToken);
      } catch {
        // A key rotated since it was cached: mint a new token below.
      }
    }
    const response = await request(
      "POST",
      `/app/installations/${installationId}/access_tokens`,
      await appJwt(),
    );
    const body = (await response.json()) as { token: string; expires_at: string };
    const expiresAt = Date.parse(body.expires_at) - TOKEN_EXPIRY_BUFFER_MS;
    await config.tokenStore.put(installationId, {
      encryptedToken: await encryptField(config.secrets, "installToken", body.token),
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : now(),
    });
    return body.token;
  }

  /** `GET /app/installations/{id}` with the App JWT: the status GitHub holds, not the webhook's claim. */
  async function getInstallation(installationId: string): Promise<GitHubInstallation> {
    assertInstallationId(installationId);
    const response = await request("GET", `/app/installations/${installationId}`, await appJwt());
    return (await response.json()) as GitHubInstallation;
  }

  /** `GET /installation/repositories`, following `Link: rel="next"` up to 10 pages of 100. */
  async function listInstallationRepositories(installationId: string): Promise<GitHubRepository[]> {
    const token = await installationToken(installationId);
    const repositories: GitHubRepository[] = [];
    let next: string | null = "/installation/repositories?per_page=100";
    for (let page = 0; next !== null && page < MAX_REPO_PAGES; page++) {
      const response = await request("GET", next, token);
      const body = (await response.json()) as { repositories: GitHubRepository[] };
      repositories.push(...body.repositories);
      next = nextLink(response.headers.get("link"));
    }
    return repositories;
  }

  return { appJwt, installationToken, getInstallation, listInstallationRepositories };
}

export type GitHubClient = ReturnType<typeof createGitHubClient>;

/** What `githubInternal:markEventResult` records for an event run. */
export type EventResult =
  | { kind: "processed" }
  | { kind: "terminal"; error: string }
  /** `retryAtMs: null` once the five attempts are spent: the event stays `failed`. */
  | { kind: "failed"; error: string; retryAtMs: number | null };

/**
 * Pure. The result of a run that threw `error` on its `attempts`-th try: 404 and a refused App end
 * the event, a rate limit waits for the reset, anything else backs off (spec section 4). The
 * installation's own `degraded` status is applied by the Layer 9b.3 handlers.
 */
export function eventResultFromError(error: unknown, attempts: number, nowMs: number): EventResult {
  const failure = classifyGitHubError(error, nowMs);
  switch (failure.kind) {
    case "terminal":
    case "degraded":
      return { kind: "terminal", error: failure.reason };
    case "rate_limited":
      return { kind: "failed", error: "GitHub rate limit", retryAtMs: failure.retryAtMs };
    case "retryable": {
      const delay = retryDelayMs(attempts);
      return {
        kind: "failed",
        error: failure.reason,
        retryAtMs: delay === null ? null : nowMs + delay,
      };
    }
  }
}
