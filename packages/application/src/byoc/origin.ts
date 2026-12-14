import { ByocError } from "./errors";

export type ValidatedOrigin = {
  /** Normalized `scheme://host[:port]`, no trailing slash, no path. */
  origin: string;
  /** `host[:port]`: the string the Host-Trust confirmation screen shows the owner. */
  host: string;
};

export type OriginCheck = ({ ok: true } & ValidatedOrigin) | { ok: false; reason: string };

const MAX_LENGTH = 2048;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
// Anything outside printable ASCII: whitespace and control characters (the URL parser silently
// strips tabs and newlines) and non-ASCII (homograph hosts).
const NOT_PRINTABLE_ASCII = /[^\x21-\x7e]/;

function reject(reason: string): OriginCheck {
  return { ok: false, reason };
}

/**
 * Anti-phishing parser for a server origin typed by the owner or carried by a join link. Accepts
 * `https://<dotted host>[:port]` only, plus `http://localhost[:port]` and `http://127.0.0.1[:port]`
 * for local development. Rejects embedded credentials, any path, query or fragment, other schemes,
 * single-label hosts, a trailing-dot host and non-ASCII input. Returns a value, never throws.
 */
export function checkServerOrigin(rawUrl: unknown): OriginCheck {
  if (typeof rawUrl !== "string") return reject("The server URL must be text.");
  const raw = rawUrl.trim();
  if (raw === "") return reject("Enter the server URL.");
  if (raw.length > MAX_LENGTH) return reject("The server URL is too long.");
  if (NOT_PRINTABLE_ASCII.test(raw)) {
    return reject("The server URL has spaces, control or non-ASCII characters.");
  }
  if (/[?#]/.test(raw)) return reject("The server URL cannot have a query or a fragment.");

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return reject("The server URL is not a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return reject("The server URL must start with https://.");
  }
  if (url.username !== "" || url.password !== "") {
    return reject("The server URL cannot contain credentials.");
  }
  if (url.pathname !== "/") return reject("The server URL cannot have a path.");

  const hostname = url.hostname;
  const local = LOCAL_HOSTS.has(hostname);
  if (url.protocol === "http:" && !local) {
    return reject("Only https:// servers are accepted (http:// only for localhost).");
  }
  if (!local && (!hostname.includes(".") || hostname.endsWith("."))) {
    return reject("The server host must be a full domain name.");
  }
  return { ok: true, origin: url.origin, host: url.host };
}

/** Like {@link checkServerOrigin}, throwing `ByocError("INVALID_ORIGIN")` with the reason. */
export function validateServerOrigin(rawUrl: unknown): ValidatedOrigin {
  const result = checkServerOrigin(rawUrl);
  if (!result.ok) throw new ByocError("INVALID_ORIGIN", result.reason, { field: "serverOrigin" });
  return { origin: result.origin, host: result.host };
}
