/**
 * Parses `METERING_LOG_STREAM_SECRETS`, a JSON object of `deployment -> HMAC secret`. The error
 * names the variable and never echoes its value.
 */
export function parseSecrets(raw: string): Record<string, string> {
  const invalid = () =>
    new Error(
      'METERING_LOG_STREAM_SECRETS must be a non-empty JSON object of deployment names to distinct non-empty secrets, e.g. {"happy-animal-123":"<secret>"}',
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw invalid();
  const entries = Object.entries(parsed);
  if (entries.length === 0) throw invalid();
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [deployment, secret] of entries) {
    if (deployment.length === 0 || typeof secret !== "string" || secret.length === 0)
      throw invalid();
    // A shared secret would attribute one deployment's webhooks to the other.
    if (seen.has(secret)) throw invalid();
    seen.add(secret);
    out[deployment] = secret;
  }
  return out;
}
