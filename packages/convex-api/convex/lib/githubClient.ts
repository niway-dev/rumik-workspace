/**
 * A small GitHub REST client for the App, in the default Convex runtime. It signs the App JWT
 * (`lib/githubCrypto.ts`), mints and caches installation access tokens, and reads the installation
 * and its repositories. Every effect is an argument: `fetchImpl` (a test stubs it), the clock, and
 * the token store (the action backs it with `githubInstallationTokens`), so the file touches no
 * `process.env` and no database. It also reads pull requests and their reviews by the repository's
 * numeric id (which survives a rename) and the App's webhook deliveries.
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
/** Reviews are read oldest first; the newest `REVIEW_WINDOW` decide the state, so the rest is dropped. */
const REVIEW_WINDOW = 500;
const MAX_REVIEW_PAGES = 30;
const MAX_USER_INSTALLATION_PAGES = 5;
const GITHUB_WEB_BASE = "https://github.com";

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
    /** A sanitized `message` from a JSON error body, or `null`. */
    readonly apiMessage: string | null = null,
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
  /** `id` is optional: the response is not validated, so a caller checks it before trusting it. */
  account: { login: string; type: "Organization" | "User"; id?: number };
  suspended_at: string | null;
};

export type GitHubRepository = {
  id: number;
  full_name: string;
  default_branch: string;
  private: boolean;
};

/** The fields of a pull request the linking and the rules read. */
export type GitHubPullRequest = {
  id: number;
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft?: boolean;
  merged?: boolean;
  merged_at?: string | null;
  updated_at: string;
  head: { ref: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number; full_name: string } };
  user: { id: number; login: string } | null;
  requested_reviewers?: { id: number; type?: string }[];
  requested_teams?: unknown[];
};

export type GitHubReview = {
  id: number;
  user: { id: number; type?: string } | null;
  state: string;
  submitted_at: string | null;
};

/** One row of `GET /app/hook/deliveries`: what GitHub recorded about sending a webhook. */
export type GitHubHookDelivery = {
  /** A decimal integer string: GitHub delivery ids can exceed 2^53. */
  id: string;
  guid: string;
  delivered_at: string;
  redelivery: boolean;
  /** `0` when GitHub got no answer at all (a timeout). */
  status_code: number;
  event: string;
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
  // A secondary limit may arrive as a 403 without Retry-After; it is not a degraded App, and the
  // primary reset header does not describe it, so wait a fixed 60 seconds.
  if (
    error.status === 403 &&
    error.rateLimitRemaining !== "0" &&
    error.retryAfterMs === null &&
    /secondary rate limit|abuse detection/i.test(error.apiMessage ?? "")
  ) {
    return { kind: "rate_limited", retryAtMs: nowMs + 60_000 };
  }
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

/** A GitHub numeric id (installation, repository, delivery) is a decimal integer; anything else never reaches a path. */
function assertNumericId(id: string | number, what: string): string {
  const text = String(id);
  if (!/^\d{1,20}$/.test(text)) throw new Error(`Invalid GitHub ${what}.`);
  return text;
}

/** A GitHub installation id is a decimal integer; anything else (`..`, `1/../..`) never reaches a path. */
function assertInstallationId(installationId: string): void {
  if (!/^\d{1,20}$/.test(installationId)) throw new Error("Invalid GitHub installation id.");
}

/**
 * GitHub delivery ids can exceed 2^53, which `JSON.parse` rounds. Walk the JSON text skipping
 * string literals (respecting backslash escapes), and quote the unquoted integer value of each
 * object property `"id"` before parsing.
 */
function quoteDeliveryIds(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '"') {
      out += text[i++];
      continue;
    }
    const start = i++;
    while (i < text.length && text[i] !== '"') {
      if (text[i] === "\\") i++;
      i++;
    }
    const token = text.slice(start, Math.min(i + 1, text.length));
    i++;
    if (token === '"id"') {
      let j = i;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === ":") {
        j++;
        while (j < text.length && /\s/.test(text[j]!)) j++;
        const digitsStart = j;
        while (j < text.length && text[j]! >= "0" && text[j]! <= "9") j++;
        if (j > digitsStart && text[j] !== "." && text[j] !== "e" && text[j] !== "E") {
          out += `${token}${text.slice(i, digitsStart)}"${text.slice(digitsStart, j)}"`;
          i = j;
          continue;
        }
      }
    }
    out += token;
  }
  return out;
}

export function createGitHubClient(config: GitHubClientConfig) {
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? Date.now;
  let privateKey: Promise<CryptoKey> | undefined;
  /** `x-ratelimit-remaining` per installation, updated only by installation-token requests. */
  const installationQuotas = new Map<string, number>();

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
    quotaInstallationId?: string,
  ): Promise<Response> {
    const url = urlOrPath.startsWith("/") ? `${GITHUB_API_BASE}${urlOrPath}` : urlOrPath;
    // A `Link` header names the next page; never send a token to a host other than GitHub's API.
    if (!isGitHubApiUrl(url)) throw new Error("Refusing a non-GitHub API URL.");
    const response = await fetchImpl(url, { method, headers: headers(bearer) });
    const remaining = response.headers.get("x-ratelimit-remaining");
    if (
      quotaInstallationId !== undefined &&
      remaining !== null &&
      remaining !== "" &&
      Number.isFinite(Number(remaining))
    ) {
      installationQuotas.set(quotaInstallationId, Number(remaining));
    }
    if (response.ok) return response;
    let apiMessage: string | null = null;
    try {
      const parsed = (await response.json()) as { message?: unknown } | null;
      if (typeof parsed?.message === "string") {
        let cleaned = "";
        let inControlRun = false;
        for (const char of parsed.message) {
          const code = char.charCodeAt(0);
          if (code < 0x20 || code === 0x7f) {
            if (!inControlRun) cleaned += " ";
            inControlRun = true;
          } else {
            cleaned += char;
            inControlRun = false;
          }
        }
        cleaned = cleaned.trim();
        apiMessage = cleaned === "" ? null : cleaned.slice(0, 200);
      }
    } catch {
      // A non-JSON error body (an HTML 502, say) carries no API message.
    }
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const retryAfterHeader = response.headers.get("retry-after");
    const retryAfterSeconds = Number(retryAfterHeader);
    const retryAfterDate = retryAfterHeader === null ? NaN : Date.parse(retryAfterHeader);
    const retryAfterMs =
      Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? retryAfterSeconds * 1000
        : retryAfterHeader !== null &&
            !Number.isFinite(retryAfterSeconds) &&
            Number.isFinite(retryAfterDate)
          ? retryAfterDate - now()
          : null;
    throw new GitHubApiError(
      response.status,
      new URL(url).pathname,
      response.headers.get("x-ratelimit-remaining"),
      Number.isFinite(reset) && reset > 0 ? reset * 1000 : null,
      retryAfterMs,
      apiMessage,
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
  async function installationToken(
    installationId: string,
    options: { fresh?: boolean } = {},
  ): Promise<string> {
    return (await resolveInstallationToken(installationId, options)).token;
  }

  async function resolveInstallationToken(
    installationId: string,
    options: { fresh?: boolean } = {},
  ): Promise<{ token: string; fromCache: boolean }> {
    assertInstallationId(installationId);
    const cached = options.fresh === true ? null : await config.tokenStore.get(installationId);
    if (cached !== null && cached.expiresAt > now()) {
      try {
        return {
          token: await decryptField(config.secrets, "installToken", cached.encryptedToken),
          fromCache: true,
        };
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
    return { token: body.token, fromCache: false };
  }

  /**
   * Runs a call with the installation's token. GitHub can revoke a token before the cache expires
   * it, which looks like a 401; one retry with a newly minted token tells that apart from an App
   * that is really refused. Only a cached token is retried.
   */
  async function withInstallationToken<T>(
    installationId: string,
    run: (token: string) => Promise<T>,
  ): Promise<T> {
    // Minting is outside the `try`: a 401 from `/access_tokens` is an App that is refused, not a
    // stale cache, and a token minted a moment ago is not retried either.
    const { token, fromCache } = await resolveInstallationToken(installationId);
    try {
      return await run(token);
    } catch (error) {
      if (!fromCache || !(error instanceof GitHubApiError) || error.status !== 401) throw error;
      return await run(await installationToken(installationId, { fresh: true }));
    }
  }

  /** `GET /app/installations/{id}` with the App JWT: the status GitHub holds, not the webhook's claim. */
  async function getInstallation(installationId: string): Promise<GitHubInstallation> {
    assertInstallationId(installationId);
    const response = await request("GET", `/app/installations/${installationId}`, await appJwt());
    return (await response.json()) as GitHubInstallation;
  }

  /** `GET /installation/repositories`, following `Link: rel="next"` up to 10 pages of 100. */
  async function listInstallationRepositories(
    installationId: string,
  ): Promise<{ repos: GitHubRepository[]; truncated: boolean }> {
    return await withInstallationToken(installationId, async (token) => {
      const repositories: GitHubRepository[] = [];
      let next: string | null = "/installation/repositories?per_page=100";
      for (let page = 0; next !== null && page < MAX_REPO_PAGES; page++) {
        const response = await request("GET", next, token, installationId);
        const body = (await response.json()) as { repositories: GitHubRepository[] };
        repositories.push(...body.repositories);
        next = nextLink(response.headers.get("link"));
      }
      return { repos: repositories, truncated: next !== null };
    });
  }

  /**
   * `GET /repositories/{id}/pulls/{number}`: the pull request as GitHub holds it now. The numeric
   * repository id (not `owner/name`) keeps the path valid after a rename.
   */
  async function getPullRequest(
    installationId: string,
    repoExternalId: string,
    prNumber: number,
  ): Promise<GitHubPullRequest> {
    const repo = assertNumericId(repoExternalId, "repository id");
    const number = assertNumericId(prNumber, "pull request number");
    return await withInstallationToken(installationId, async (token) => {
      const response = await request(
        "GET",
        `/repositories/${repo}/pulls/${number}`,
        token,
        installationId,
      );
      return (await response.json()) as GitHubPullRequest;
    });
  }

  /** `GET /repositories/{id}/pulls/{number}/reviews`, following `Link: rel="next"` up to 5 pages of 100. */
  async function listPullRequestReviews(
    installationId: string,
    repoExternalId: string,
    prNumber: number,
  ): Promise<GitHubReview[]> {
    const repo = assertNumericId(repoExternalId, "repository id");
    const number = assertNumericId(prNumber, "pull request number");
    return await withInstallationToken(installationId, async (token) => {
      const reviews: GitHubReview[] = [];
      let next: string | null = `/repositories/${repo}/pulls/${number}/reviews?per_page=100`;
      for (let page = 0; next !== null && page < MAX_REVIEW_PAGES; page++) {
        const response = await request("GET", next, token, installationId);
        reviews.push(...((await response.json()) as GitHubReview[]));
        next = nextLink(response.headers.get("link"));
      }
      // GitHub lists oldest first: when there are more than the window, it is the oldest that go.
      return reviews.slice(-REVIEW_WINDOW);
    });
  }

  /** `GET /app/hook/deliveries` (newest first) with the App JWT; `cursor` is the `rel="next"` URL of a page. */
  async function listHookDeliveries(
    cursor?: string,
  ): Promise<{ deliveries: GitHubHookDelivery[]; next: string | null }> {
    const response = await request(
      "GET",
      cursor ?? "/app/hook/deliveries?per_page=50",
      await appJwt(),
    );
    const deliveries = JSON.parse(quoteDeliveryIds(await response.text())) as GitHubHookDelivery[];
    for (const delivery of deliveries) {
      if (typeof delivery.id !== "string" || !/^\d{1,20}$/.test(delivery.id)) {
        throw new Error("Invalid GitHub delivery id.");
      }
    }
    return { deliveries, next: nextLink(response.headers.get("link")) };
  }

  /** `POST /app/hook/deliveries/{id}/attempts`: asks GitHub to send that delivery again. */
  async function redeliverHookDelivery(deliveryId: string | number): Promise<void> {
    const id = assertNumericId(deliveryId, "delivery id");
    await request("POST", `/app/hook/deliveries/${id}/attempts`, await appJwt());
  }

  /**
   * The ids of every installation the signed-in GitHub user can reach, from `GET /user/installations`
   * with that user's token, up to 5 pages of 100. The user token is used here and dropped: it is
   * never stored.
   */
  async function listUserInstallationIds(userToken: string): Promise<string[]> {
    const ids: string[] = [];
    let next: string | null = "/user/installations?per_page=100";
    for (let page = 0; next !== null && page < MAX_USER_INSTALLATION_PAGES; page++) {
      const response = await request("GET", next, userToken);
      const body = (await response.json()) as { installations?: { id: number }[] };
      for (const installation of body.installations ?? []) ids.push(String(installation.id));
      next = nextLink(response.headers.get("link"));
    }
    return ids;
  }

  /** `GET /user` with a user token: the numeric id and login of the GitHub account that authorized. */
  async function getAuthenticatedUser(userToken: string): Promise<{ id: number; login: string }> {
    const response = await request("GET", "/user", userToken);
    return (await response.json()) as { id: number; login: string };
  }

  /**
   * `GET /user/memberships/orgs/{org}` with a user token: returns the user's role only when the
   * membership is active, or `null` when GitHub answers 403/404 or the membership is pending.
   * Requires the read-only `members: read` organization permission on the App.
   */
  async function getUserOrgMembershipRole(
    userToken: string,
    org: string,
  ): Promise<"admin" | "member" | null> {
    try {
      const response = await request(
        "GET",
        `/user/memberships/orgs/${encodeURIComponent(org)}`,
        userToken,
      );
      const body = (await response.json()) as { state?: unknown; role?: unknown };
      if (body.state !== "active") return null;
      return body.role === "admin" || body.role === "member" ? body.role : null;
    } catch (error) {
      if (error instanceof GitHubApiError && (error.status === 403 || error.status === 404)) {
        return null;
      }
      throw error;
    }
  }

  return {
    appJwt,
    installationToken,
    getInstallation,
    listInstallationRepositories,
    getPullRequest,
    listPullRequestReviews,
    listHookDeliveries,
    redeliverHookDelivery,
    /** The calls GitHub says are left in this installation's window, or `null` before any. */
    rateLimitRemaining: (installationId?: string): number | null =>
      installationId === undefined ? null : (installationQuotas.get(installationId) ?? null),
    listUserInstallationIds,
    getAuthenticatedUser,
    getUserOrgMembershipRole,
  };
}

export type GitHubClient = ReturnType<typeof createGitHubClient>;

/** What `githubInternal:markEventResult` records for an event run. */
export type EventResult =
  | { kind: "processed" }
  | { kind: "terminal"; error: string }
  /** `retryAtMs: null` once the attempts are spent: the event stays `failed`. */
  | { kind: "failed"; error: string; retryAtMs: number | null; rateLimited?: boolean };

/**
 * Pure. The result of a run that threw `error` on its `attempts`-th try: 404 and a refused App end
 * the event, a rate limit waits for the reset (plus bounded jitter), anything else backs off (spec
 * section 4). The installation's own `degraded` status is applied by the Layer 9b.3 handlers.
 */
export function eventResultFromError(
  error: unknown,
  attempts: number,
  nowMs: number,
  random: () => number = Math.random,
): EventResult {
  const failure = classifyGitHubError(error, nowMs);
  switch (failure.kind) {
    case "terminal":
    case "degraded":
      return { kind: "terminal", error: failure.reason };
    case "rate_limited": {
      const unit = Math.min(1, Math.max(0, random()));
      const jitterMs = 5_000 + Math.round(unit * 25_000);
      return {
        kind: "failed",
        error: "GitHub rate limit",
        retryAtMs: failure.retryAtMs + jitterMs,
        rateLimited: true,
      };
    }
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

// ---- setup endpoints that are not the REST API ---------------------------------------------------

/** A setup step GitHub refused or answered with something unusable; `code` is a closed set for a redirect. */
export class GitHubSetupError extends Error {
  constructor(
    readonly code: "manifest_conversion_failed" | "oauth_exchange_failed",
    message: string,
  ) {
    super(message);
    this.name = "GitHubSetupError";
  }
}

/** What `POST /app-manifests/{code}/conversions` returns that the stored config needs. */
export type ManifestConversion = {
  id: number;
  slug: string;
  html_url: string;
  client_id: string;
  client_secret: string;
  webhook_secret: string;
  pem: string;
};

/** The code GitHub puts on the manifest redirect: it is placed in a URL path, so only its alphabet passes. */
export const isManifestCode = (code: string): boolean =>
  /^[A-Za-z0-9_.-]{1,200}$/.test(code) && code !== "." && code !== "..";

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value !== "";

/**
 * `POST /app-manifests/{code}/conversions`: trades the one-time manifest code for the new App's
 * credentials. The code is the only credential (no auth header); it is single-use at GitHub.
 */
export async function convertManifestCode(
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ManifestConversion> {
  const failure = (message: string) => new GitHubSetupError("manifest_conversion_failed", message);
  if (!isManifestCode(code)) throw failure("The manifest code is malformed.");
  const response = await fetchImpl(`${GITHUB_API_BASE}/app-manifests/${code}/conversions`, {
    method: "POST",
    headers: { accept: "application/vnd.github+json", "user-agent": "rumik-workspace" },
  });
  if (!response.ok) throw failure(`GitHub answered ${response.status} to the manifest conversion.`);
  const body = (await response.json()) as Partial<ManifestConversion>;
  if (
    typeof body.id !== "number" ||
    !isNonEmptyString(body.slug) ||
    !isNonEmptyString(body.html_url) ||
    !isNonEmptyString(body.client_id) ||
    !isNonEmptyString(body.client_secret) ||
    !isNonEmptyString(body.webhook_secret) ||
    !isNonEmptyString(body.pem)
  ) {
    throw failure("GitHub's manifest conversion answer is incomplete.");
  }
  return body as ManifestConversion;
}

/**
 * `POST https://github.com/login/oauth/access_token`: trades an OAuth `code` for the user's access
 * token, with the App's client id and secret. GitHub answers `200` with an `error` field on a bad
 * code, so both are failures. The caller uses the token in memory and never stores it.
 */
export async function exchangeOAuthCode(input: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const failure = (message: string) => new GitHubSetupError("oauth_exchange_failed", message);
  if (!/^[A-Za-z0-9_.-]{1,200}$/.test(input.code)) throw failure("The OAuth code is malformed.");
  const response = await (input.fetchImpl ?? fetch)(`${GITHUB_WEB_BASE}/login/oauth/access_token`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": "rumik-workspace",
    },
    body: JSON.stringify({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
    }),
  });
  if (!response.ok) throw failure(`GitHub answered ${response.status} to the code exchange.`);
  const body = (await response.json()) as { access_token?: unknown; error?: unknown };
  if (!isNonEmptyString(body.access_token)) {
    throw failure("GitHub did not return an access token for this code.");
  }
  return body.access_token;
}
