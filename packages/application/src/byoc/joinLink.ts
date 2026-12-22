import { formatJoinLink, isDeploymentSlug } from "@rumik/domain/deployment";

import { ByocError } from "./errors";
import { checkServerOrigin, validateServerOrigin, type ValidatedOrigin } from "./origin";

export type JoinLinkScheme = "https" | "rumik";
export type JoinLinkFormat = "v2" | "v1";

/** The web host that serves `/join`; a link to any other host is not a Rumik join link. */
export const JOIN_WEB_HOST = "rumik.dev";

/**
 * An invitation token as the Convex server mints it (`newInviteToken`): 256 random bits as 43
 * base64url characters.
 */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type ParsedJoinLink = {
  scheme: JoinLinkScheme;
  server: ValidatedOrigin;
  token: string;
  derivedConvexUrl: string | null;
  format: JoinLinkFormat;
};

export type ParsedJoinInput =
  | { kind: "invite"; link: ParsedJoinLink }
  | { kind: "deployment"; server: ValidatedOrigin; derivedConvexUrl: string | null };

function invalid(message: string): ByocError {
  return new ByocError("INVALID_JOIN_LINK", message);
}

function requireToken(token: unknown): string {
  if (typeof token !== "string" || !INVITE_TOKEN_PATTERN.test(token)) {
    throw new ByocError("INVALID_TOKEN", "The invitation token is not valid.", { field: "token" });
  }
  return token;
}

/**
 * The Convex deployment URL that pairs with a `*.convex.site` address, or `null` when it cannot be
 * derived (self-hosted servers, loopback): the member then enters it by hand.
 */
export function deriveConvexCloudUrl(siteOrigin: string): string | null {
  try {
    const url = new URL(siteOrigin);
    if (url.protocol === "https:" && url.hostname.endsWith(".convex.site")) {
      return `https://${url.hostname.slice(0, -".convex.site".length)}.convex.cloud`;
    }
  } catch {
    return null;
  }
  return null;
}

function convexSiteOrigin(slug: string): ValidatedOrigin {
  return { origin: `https://${slug}.convex.site`, host: `${slug}.convex.site` };
}

function validateLinkTarget(rawTarget: string): ValidatedOrigin {
  let target = rawTarget;
  if (target.includes("%")) {
    try {
      target = decodeURIComponent(target);
    } catch {
      throw invalid("The join link target encoding is not valid.");
    }
  }
  if (target === "") throw invalid("The join link needs a workspace target.");
  if (isDeploymentSlug(target)) return convexSiteOrigin(target);
  const check = checkServerOrigin(target);
  if (!check.ok) throw invalid(`The join link server is not accepted: ${check.reason}`);
  if (check.origin !== target) throw invalid("The join link server is not a normalized origin.");
  return { origin: check.origin, host: check.host };
}

function parseFragment(fragment: string): { server: ValidatedOrigin; token: string } {
  if (fragment === "") throw invalid("The join link has an empty fragment.");
  const slash = fragment.lastIndexOf("/");
  if (slash <= 0) throw invalid("The join link needs a workspace target and a token.");
  const rawTarget = fragment.slice(0, slash);
  const rawToken = fragment.slice(slash + 1);
  if (rawTarget === "" || rawTarget.endsWith("/")) {
    throw invalid("The join link has an empty or trailing-slash target.");
  }
  return { server: validateLinkTarget(rawTarget), token: requireToken(rawToken) };
}

function parseLegacyQuery(url: URL): { server: ValidatedOrigin; token: string } {
  const keys = [...url.searchParams.keys()].sort();
  if (keys.length !== 2 || keys[0] !== "server" || keys[1] !== "token") {
    throw invalid("The join link needs exactly a server and a token.");
  }
  const server = url.searchParams.get("server");
  const check = checkServerOrigin(server);
  if (!check.ok) throw invalid(`The join link server is not accepted: ${check.reason}`);
  if (check.origin !== server) throw invalid("The join link server is not a normalized origin.");
  return {
    server: { origin: check.origin, host: check.host },
    token: requireToken(url.searchParams.get("token")),
  };
}

/**
 * Parses the v2 fragment links (`https://rumik.dev/join#<slug-or-origin>/<token>` and
 * `rumik://join#<slug-or-origin>/<token>`) and the legacy v1 query links
 * (`?server=<origin>&token=<token>`). Strict on purpose: the web host/path must match exactly, no
 * credentials or port, tokens exactly 43 base64url characters, servers valid origins.
 */
export function parseJoinLink(link: unknown): ParsedJoinLink {
  if (typeof link !== "string" || link.trim() === "" || link.length > 4096) {
    throw invalid("The join link is empty or too long.");
  }
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    throw invalid("The join link is not a valid URL.");
  }
  if (url.username !== "" || url.password !== "") throw invalid("The join link has credentials.");
  if (url.port !== "") throw invalid("The join link has a port.");

  let scheme: JoinLinkScheme;
  if (url.protocol === "https:") {
    if (url.hostname !== JOIN_WEB_HOST) throw invalid("The join link is not on the Rumik host.");
    if (url.pathname !== "/join") throw invalid("The join link has the wrong path.");
    scheme = "https";
  } else if (url.protocol === "rumik:") {
    if (url.hostname !== "join") throw invalid("The join link has the wrong target.");
    if (url.pathname !== "" && url.pathname !== "/") throw invalid("The join link has a path.");
    scheme = "rumik";
  } else {
    throw invalid("The join link must be https or rumik.");
  }

  let server: ValidatedOrigin;
  let token: string;
  let format: JoinLinkFormat;
  if (url.hash !== "") {
    if (url.search !== "") throw invalid("The join link cannot have both a query and a fragment.");
    ({ server, token } = parseFragment(url.hash.slice(1)));
    format = "v2";
  } else {
    ({ server, token } = parseLegacyQuery(url));
    format = "v1";
  }
  return { scheme, server, token, derivedConvexUrl: deriveConvexCloudUrl(server.origin), format };
}

/**
 * Builds a join link. The `https` scheme emits the v2 fragment format via `formatJoinLink`; the
 * `rumik` scheme keeps the legacy query form because older desktop builds parse only that.
 */
export function buildJoinLink(input: {
  serverOrigin: string;
  token: string;
  scheme?: JoinLinkScheme;
}): string {
  const server = validateServerOrigin(input.serverOrigin);
  const token = requireToken(input.token);
  if (input.scheme === "rumik") {
    const query = new URLSearchParams({ server: server.origin, token }).toString();
    return `rumik://join?${query}`;
  }
  return formatJoinLink(server.origin, token);
}

function isInviteLink(url: URL): boolean {
  if (url.protocol === "https:") {
    return (
      url.hostname === JOIN_WEB_HOST &&
      (url.pathname === "/join" || url.pathname.startsWith("/join/"))
    );
  }
  return url.protocol === "rumik:" && url.hostname === "join";
}

/**
 * Parses the single Join screen input: a v1 or v2 invite link, a bare Convex deployment slug, or a
 * deployment origin (a bare dotted hostname gets `https://`). Every rejection is a typed ByocError.
 */
export function parseJoinInput(raw: string): ParsedJoinInput {
  if (typeof raw !== "string") {
    throw new ByocError("INVALID_ORIGIN", "The workspace address must be text.", {
      field: "serverOrigin",
    });
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    throw new ByocError("INVALID_ORIGIN", "Enter a workspace address.", { field: "serverOrigin" });
  }
  const schemeLessInvite = /^rumik\.dev\/join(?:[?#]|$)/.test(trimmed);
  const hasScheme = !schemeLessInvite && trimmed.includes("://");
  const inviteCandidate = schemeLessInvite ? `https://${trimmed}` : trimmed;
  let parsed: URL | null = null;
  try {
    parsed = new URL(inviteCandidate);
  } catch {
    parsed = null;
  }
  if (parsed !== null && isInviteLink(parsed)) {
    return { kind: "invite", link: parseJoinLink(inviteCandidate) };
  }
  if (!hasScheme && isDeploymentSlug(trimmed)) {
    const server = convexSiteOrigin(trimmed);
    return { kind: "deployment", server, derivedConvexUrl: deriveConvexCloudUrl(server.origin) };
  }
  const candidate = !hasScheme && trimmed.includes(".") ? `https://${trimmed}` : inviteCandidate;
  const server = validateServerOrigin(candidate);
  return { kind: "deployment", server, derivedConvexUrl: deriveConvexCloudUrl(server.origin) };
}
