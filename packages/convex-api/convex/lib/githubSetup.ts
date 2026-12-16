/**
 * The pure half of the GitHub setup flows (Manifest Flow, install and user OAuth): the `returnPath`
 * check, the manifest, the operator gate, the confirmation state and the redirect back to the web
 * app. No database, no `process.env`, no `fetch`: the callers pass every input, so a unit test
 * covers each rule.
 */
import { bytesToBase64Url } from "./githubCrypto";
import { hashToken } from "./tokens";

/** A state (and its `pendingResult`) lives this long; the callback and the confirmation both fall inside it. */
export const OAUTH_STATE_TTL_MS = 15 * 60_000;

const MAX_RETURN_PATH_LENGTH = 512;
const GITHUB_ORIGIN = "https://github.com";

/**
 * Is `path` a same-site path of the web app's workspace area? It must start with `/w/` and hold no
 * `//` (a protocol-relative URL), no `/\` (read as `//` by some browsers), no whitespace and no
 * control character, so `new URL(path, SITE_URL)` can only ever stay on the site.
 */
export function validateReturnPath(path: unknown): path is string {
  if (typeof path !== "string" || path.length > MAX_RETURN_PATH_LENGTH) return false;
  if (!path.startsWith("/w/")) return false;
  if (path.includes("//") || path.includes("\\")) return false;
  // `/w/../x` resolves out of `/w/`: judge the path as a URL would resolve it.
  if (!new URL(path, "https://site.invalid").pathname.startsWith("/w/")) return false;
  // oxlint-disable-next-line no-control-regex -- the control characters are what this rejects
  return !/[\s\u0000-\u001f\u007f]/.test(path);
}

/**
 * The organization a Manifest App registers under: `undefined` for none, the login when it is a
 * valid GitHub login (letters, digits and hyphens), `null` when it is not (it goes into a URL path).
 */
export function parseOrgLogin(login: string | undefined): string | null | undefined {
  if (login === undefined) return undefined;
  return /^[A-Za-z0-9-]{1,39}$/.test(login) ? login : null;
}

/**
 * The deployment's `INSTANCE_OPERATOR_EMAILS` gate: unset or blank lets every owner through; a list
 * lets only those addresses through (comma-separated, compared case-insensitively and whole).
 */
export function isOperatorAllowed(allowlist: string | undefined, email: string): boolean {
  const allowed = (allowlist ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "");
  if (allowed.length === 0) return true;
  const normalized = email.trim().toLowerCase();
  return normalized !== "" && allowed.includes(normalized);
}

/** A confirmation state is 32 random bytes as 43 base64url characters; anything else never reaches a lookup. */
export function isOAuthStateShape(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** A new state: the `token` goes to GitHub and the browser, only its SHA-256 `hash` is stored. */
export async function mintOAuthState(): Promise<{ token: string; hash: string }> {
  const token = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  return { token, hash: await hashToken(token) };
}

const trimSlashes = (url: string) => url.trim().replace(/\/+$/, "");

export type GitHubManifest = {
  url: string;
  hook_attributes: { url: string; active: true };
  redirect_url: string;
  callback_urls: string[];
  request_oauth_on_install: true;
  public: boolean;
  default_permissions: { pull_requests: "read"; metadata: "read"; members: "read" };
  default_events: string[];
};

/**
 * The manifest the setup page posts to GitHub, and the GitHub page it posts it to. A personal
 * registration defaults to a public App (so an organization can install it); an organization
 * registration defaults to private. Read-only: pull requests, metadata and organization members
 * (needed so `GET /user/memberships/orgs/{org}` can verify org-admin role on install).
 */
export function buildManifest(input: {
  siteUrl: string;
  convexSiteUrl: string;
  state: string;
  orgLogin?: string;
  isPublic?: boolean;
}): { manifest: GitHubManifest; formActionUrl: string } {
  const site = trimSlashes(input.siteUrl);
  const api = trimSlashes(input.convexSiteUrl);
  const formActionUrl =
    input.orgLogin === undefined
      ? `${GITHUB_ORIGIN}/settings/apps/new?state=${encodeURIComponent(input.state)}`
      : `${GITHUB_ORIGIN}/organizations/${input.orgLogin}/settings/apps/new?state=${encodeURIComponent(input.state)}`;
  return {
    formActionUrl,
    manifest: {
      url: site,
      hook_attributes: { url: `${api}/webhooks/github`, active: true },
      redirect_url: `${api}/integrations/github/manifest/callback`,
      callback_urls: [`${api}/integrations/github/oauth/callback`],
      request_oauth_on_install: true,
      public: input.orgLogin === undefined ? (input.isPublic ?? true) : Boolean(input.isPublic),
      default_permissions: { pull_requests: "read", metadata: "read", members: "read" },
      default_events: ["pull_request", "pull_request_review"],
    },
  };
}

/** The callback URL GitHub sends the browser to after the App is installed or a user authorizes it. */
export function oauthCallbackUrl(convexSiteUrl: string): string {
  return `${trimSlashes(convexSiteUrl)}/integrations/github/oauth/callback`;
}

/**
 * Where a callback sends the browser next: the stored `returnPath` on the web app's own origin with
 * `github_confirm=<state>` (the page then calls `github:confirmFlow`) or `github_error=<code>`.
 * Throws when the path would leave the site: the stored path was validated, this is the second lock.
 */
export function buildConfirmRedirect(
  siteUrl: string,
  returnPath: string,
  params: Record<string, string>,
): string {
  const site = new URL(trimSlashes(siteUrl));
  const target = new URL(returnPath, site);
  if (target.origin !== site.origin) throw new Error("returnPath leaves the site origin");
  if (!target.pathname.startsWith("/w/")) throw new Error("returnPath leaves /w/");
  // A stored path that already carries one of the two outcome parameters must not keep it.
  target.searchParams.delete("github_confirm");
  target.searchParams.delete("github_error");
  for (const [name, value] of Object.entries(params)) target.searchParams.set(name, value);
  return target.toString();
}
