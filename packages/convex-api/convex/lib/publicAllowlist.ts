/** Public Convex functions that do not use the guard. Each maps `module:export` to a one-line reason. */
export const PUBLIC_ALLOWLIST: Record<string, string> = {
  "auth:getCurrentUser": "returns the caller's own auth user; no workspace data",
};
