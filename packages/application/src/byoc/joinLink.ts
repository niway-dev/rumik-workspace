import { ByocError } from "./errors";
import { checkServerOrigin, validateServerOrigin, type ValidatedOrigin } from "./origin";

export type JoinLinkScheme = "https" | "rumik";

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
};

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
 * Parses `https://rumik.dev/join?server=<origin>&token=<token>` or
 * `rumik://join?server=<origin>&token=<token>`. Strict on purpose: the web host must be exactly
 * `rumik.dev`, the path exactly `/join`, no credentials, port or fragment, exactly the two query
 * keys once each, the server a valid origin (`validateServerOrigin`) and the token well formed.
 * The server named by a link is untrusted until the owner confirms its host on screen.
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
  if (url.hash !== "") throw invalid("The join link has a fragment.");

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

  const keys = [...url.searchParams.keys()].sort();
  if (keys.length !== 2 || keys[0] !== "server" || keys[1] !== "token") {
    throw invalid("The join link needs exactly a server and a token.");
  }
  const server = url.searchParams.get("server");
  const check = checkServerOrigin(server);
  if (!check.ok) throw invalid(`The join link server is not accepted: ${check.reason}`);
  if (check.origin !== server) throw invalid("The join link server is not a normalized origin.");
  return {
    scheme,
    server: { origin: check.origin, host: check.host },
    token: requireToken(url.searchParams.get("token")),
  };
}

/** Builds a join link; the server origin and the token are validated first. */
export function buildJoinLink(input: {
  serverOrigin: string;
  token: string;
  scheme?: JoinLinkScheme;
}): string {
  const server = validateServerOrigin(input.serverOrigin);
  const token = requireToken(input.token);
  const query = new URLSearchParams({ server: server.origin, token }).toString();
  return input.scheme === "rumik"
    ? `rumik://join?${query}`
    : `https://${JOIN_WEB_HOST}/join?${query}`;
}
