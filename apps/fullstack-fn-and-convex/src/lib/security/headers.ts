export const NONCE_REQUEST_HEADER = "x-csp-nonce";

export const STRICT_TRANSPORT_SECURITY = "max-age=31536000";

export const STATIC_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "microphone=(self), camera=(), geolocation=(), payment=()",
} as const;

export const ENFORCED_CONTENT_SECURITY_POLICY = [
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self' https://github.com",
].join("; ");

export type SecurityHeaderEnv = {
  VITE_CONVEX_URL: string;
  VITE_CONVEX_SITE_URL: string;
};

type OriginSet = {
  http: string;
  socket: string;
};

function parseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Invalid URL for security headers: ${JSON.stringify(value)}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`Unsupported protocol for security headers: ${url.protocol}`);
  }
  return url;
}

function originSet(value: string): OriginSet {
  const url = parseUrl(value);
  const secure = url.protocol === "https:";
  return {
    http: url.origin,
    socket: `${secure ? "wss" : "ws"}://${url.host}`,
  };
}

export function createCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]"
  );
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function fullContentSecurityPolicy({
  env,
  nonce,
}: {
  env: SecurityHeaderEnv;
  nonce: string;
}): string {
  const cloud = originSet(env.VITE_CONVEX_URL);
  const site = originSet(env.VITE_CONVEX_SITE_URL);
  const fileOrigins = unique([cloud.http, site.http]);
  const connectOrigins = unique([cloud.http, cloud.socket, site.http, site.socket]);

  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' blob: data: ${fileOrigins.join(" ")}`,
    `media-src 'self' blob: data: ${fileOrigins.join(" ")}`,
    `connect-src 'self' ${connectOrigins.join(" ")}`,
    "worker-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self' https://github.com",
  ].join("; ");
}

function hostNameOf(hostHeader: string): string | undefined {
  if (hostHeader.trim() === "") return undefined;
  try {
    return new URL(`http://${hostHeader}`).hostname;
  } catch {
    return undefined;
  }
}

export function buildSecurityHeaders({
  url,
  host,
  nonce,
  env,
}: {
  url: string;
  host?: string;
  nonce: string;
  env: SecurityHeaderEnv;
}): Record<string, string> {
  const headers: Record<string, string> = { ...STATIC_SECURITY_HEADERS };
  const hostname = parseUrl(url).hostname;
  const requestHost = host === undefined ? undefined : hostNameOf(host);
  const loopback =
    isLoopbackHost(hostname) || (requestHost !== undefined && isLoopbackHost(requestHost));
  if (!loopback) {
    headers["Strict-Transport-Security"] = STRICT_TRANSPORT_SECURITY;
  }
  headers["Content-Security-Policy"] = ENFORCED_CONTENT_SECURITY_POLICY;
  headers["Content-Security-Policy-Report-Only"] = fullContentSecurityPolicy({ env, nonce });
  return headers;
}

export function applySecurityHeaders(
  response: Response,
  securityHeaders: Record<string, string>,
): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(securityHeaders)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  const cookies =
    typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  if (cookies.length > 0) {
    headers.delete("set-cookie");
    for (const cookie of cookies) headers.append("set-cookie", cookie);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
