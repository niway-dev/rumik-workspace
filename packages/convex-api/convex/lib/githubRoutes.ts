import type { HttpRouter } from "convex/server";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";
import { readLimited } from "./agentTransport";
import { deploymentEnv } from "./githubEnv";
import { resolveGitHubAppCredentials, verifyWebhookSignature } from "./githubCrypto";
import { MAX_WEBHOOK_BODY_BYTES, classifyWebhook } from "./githubWebhook";

export type GitHubRouteDef = {
  /** Display name, and the key `githubRoute` dispatches on. */
  name: string;
  method: "GET" | "POST";
  path: string;
};

/**
 * Every route the GitHub integration registers, beside Better Auth's and `AGENT_ROUTES`.
 * `tests/agentRoutes.test.ts` accepts exactly these and checks that no path is also an agent route.
 * None carries a Convex or agent credential: the webhook is authenticated by its HMAC signature.
 * The Manifest Flow and OAuth callbacks join this table in Layer 9b.2.
 */
export const GITHUB_ROUTES: readonly GitHubRouteDef[] = [
  { name: "webhook", method: "POST", path: "/webhooks/github" },
];

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

function json(status: number, payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), { status, headers: JSON_HEADERS });
}

/**
 * `POST /webhooks/github`, in this order: the raw bytes (at most 5 MiB, else 413), the three
 * headers (else 400), the App's webhook secret (none or a broken config: 503), the HMAC over the
 * raw bytes (else 401), the payload's routing fields, a skip of every delivery not worth a row
 * (`200 { skipped }`, no database write), then `ingestWebhook` and `200`. Nothing before the
 * signature check touches the database except the read of the stored App config.
 */
export const webhookHandler = httpAction(async (ctx, request) => {
  const bytes = await readLimited(request, MAX_WEBHOOK_BODY_BYTES);
  if (bytes === null) return json(413, { ok: false, error: "payload_too_large" });

  const signature = request.headers.get("x-hub-signature-256");
  const deliveryId = request.headers.get("x-github-delivery");
  const event = request.headers.get("x-github-event");
  if (signature === null || !deliveryId || !event) {
    return json(400, { ok: false, error: "missing_headers" });
  }

  // Lazy: a deployment configured by environment variables never reads the stored config.
  const credentials = await resolveGitHubAppCredentials(deploymentEnv(), () =>
    ctx.runQuery(internal.githubInternal.getAppConfig, {}),
  );
  if (credentials.status !== "ok") return json(503, { ok: false, error: "not_configured" });

  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  if (!(await verifyWebhookSignature(credentials.credentials.webhookSecret, body, signature))) {
    return json(401, { ok: false, error: "invalid_signature" });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return json(400, { ok: false, error: "invalid_json" });
  }
  const classified = classifyWebhook(event, payload);
  if (!classified.ingest) return json(200, { ok: true, skipped: true });

  const { deduplicated } = await ctx.runMutation(internal.githubInternal.ingestWebhook, {
    deliveryId,
    event: classified.event,
    ...(classified.action !== undefined && { action: classified.action }),
    ...(classified.installationId !== undefined && { installationId: classified.installationId }),
    ...(classified.repoExternalId !== undefined && { repoExternalId: classified.repoExternalId }),
    ...(classified.prNumber !== undefined && { prNumber: classified.prNumber }),
  });
  return json(200, deduplicated ? { ok: true, deduplicated: true } : { ok: true });
});

const HANDLERS: Record<string, ReturnType<typeof httpAction>> = { webhook: webhookHandler };

/** Registers one `GITHUB_ROUTES` entry. `http.ts` calls it for each, with no auth context of its own. */
export function githubRoute(http: HttpRouter, def: GitHubRouteDef): void {
  const handler = HANDLERS[def.name];
  if (handler === undefined) throw new Error(`No handler for GitHub route ${def.name}`);
  http.route({ path: def.path, method: def.method, handler });
}
