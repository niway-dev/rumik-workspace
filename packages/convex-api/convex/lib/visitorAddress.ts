// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { timingSafeEqualText } from "./tokens";

// Who a request counts as in the per-address rate limits: see docs/features/auth.md.

/** The visitor's address as the web Worker saw it, believed only beside the proxy secret. */
export const VISITOR_IP_HEADER = "x-rumik-visitor-ip";
/** `AUTH_PROXY_SECRET`, which only the web Worker and this deployment hold. */
export const PROXY_SECRET_HEADER = "x-rumik-proxy-secret";
/** A shorter secret counts as unset, so a typo cannot let callers name their own address. */
export const MIN_AUTH_PROXY_SECRET_LENGTH = 32;

/**
 * What one visitor is counted by: an IPv4 address, or the /64 of an IPv6 one. A single home or
 * server gets a whole /64, so counting full IPv6 addresses would hand out a fresh limit on demand.
 */
export function countedAddress(address: string): string {
  if (!address.includes(":")) return address;
  const mapped = /^::ffff:(\d+(?:\.\d+){3})$/i.exec(address);
  if (mapped !== null) return mapped[1]!;
  const [head = "", tail] = address.toLowerCase().split("::");
  const groups = (part: string) => part.split(":").filter((group) => group !== "");
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0");
  const network = [...left, ...zeros, ...right].slice(0, 4);
  return `${network.map((group) => group.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * The address a direct call came from, or `unknown`: the last `x-forwarded-for` hop, the one the
 * platform's own proxy appended (the first hop is whatever the client wrote, and so is any header
 * the platform does not set, such as `cf-connecting-ip` on a direct call). Without it, all such
 * requests share one bucket, which fails closed instead of letting a missing header switch the
 * limit off.
 */
export function clientAddress(headers: Headers): string {
  const hops = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((hop) => hop.trim())
    .filter((hop) => hop !== "");
  return hops.length > 0 ? countedAddress(hops[hops.length - 1]!) : "unknown";
}

/**
 * The address of the person behind an auth request. Calls through the web app all arrive from the
 * Worker's own address, so the Worker names the visitor and proves itself with the secret; without
 * a valid secret the header is ignored and the caller counts as {@link clientAddress}.
 */
export async function visitorAddress(
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): Promise<string> {
  const named = headers.get(VISITOR_IP_HEADER)?.trim() ?? "";
  const secret = env.AUTH_PROXY_SECRET?.trim() ?? "";
  if (named === "" || secret.length < MIN_AUTH_PROXY_SECRET_LENGTH) return clientAddress(headers);
  const proven = await timingSafeEqualText(headers.get(PROXY_SECRET_HEADER) ?? "", secret);
  return proven ? countedAddress(named) : clientAddress(headers);
}
