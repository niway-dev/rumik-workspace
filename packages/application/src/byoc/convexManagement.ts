import { ByocError, redactSecrets } from "./errors";
import { validateServerOrigin } from "./origin";
import { hasControlChars } from "./text";

/** The slice of a `fetch` response the clients need; the platform `Response` satisfies it. */
export type FetchResponsePort = {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
};

/** The slice of `fetch` the client needs; the platform `fetch` satisfies it (Bun, browser, Tauri). */
export type FetchPort = (
  url: string,
  init: {
    method: "GET" | "POST";
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    credentials?: "omit" | "include" | "same-origin";
    redirect?: "error" | "follow" | "manual";
  },
) => Promise<FetchResponsePort>;

export const CONVEX_MANAGEMENT_API = "https://api.convex.dev/v1";

export type ConvexTeam = { id: string; name: string; slug?: string };
export type ConvexProject = { projectId: string; deploymentName: string; deploymentUrl: string };
export type DeploymentType = "dev" | "prod";

export type ConvexManagementOptions = {
  fetch: FetchPort;
  /** A Convex OAuth or team access token for the Management API. Never logged, never in an error. */
  accessToken: string;
  /** Defaults to {@link CONVEX_MANAGEMENT_API}. */
  baseUrl?: string;
  /** Per request; defaults to 15 s. */
  timeoutMs?: number;
};

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_HEADER = /^[\x20-\x7e]+$/;
const MIN_REDACT_LENGTH = 8;

/** `Authorization` value for a deploy key (`prod:name|token`). */
export const deployKeyAuthHeader = (deployKey: string): string => `Convex ${deployKey}`;
/** `Authorization` value for an OAuth or team access token. */
export const bearerAuthHeader = (token: string): string => `Bearer ${token}`;

/**
 * Talks to the Convex Management API (teams, projects) and a deployment's own API (environment
 * variables) through an injected `fetch`, with no Node or browser dependency. Every thrown error is
 * a `ByocError` whose message holds no token, header or env-var value.
 */
export class ConvexManagementClient {
  readonly #fetch: FetchPort;
  readonly #accessToken: string;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;

  constructor(options: ConvexManagementOptions) {
    if (!options.accessToken || options.accessToken.trim() === "") {
      throw new ByocError("MISSING_FIELD", "accessToken is required.", { field: "accessToken" });
    }
    this.#fetch = options.fetch;
    this.#accessToken = options.accessToken;
    this.#baseUrl = (options.baseUrl ?? CONVEX_MANAGEMENT_API).replace(/\/+$/, "");
    this.#timeoutMs = options.timeoutMs ?? 15_000;
  }

  /** `GET /v1/teams`. */
  async listTeams(): Promise<ConvexTeam[]> {
    const body = await this.#request(
      "GET",
      `${this.#baseUrl}/teams`,
      bearerAuthHeader(this.#accessToken),
    );
    const items = Array.isArray(body) ? body : isRecord(body) ? body.items : undefined;
    if (!Array.isArray(items)) throw invalidResponse("The teams list has an unexpected shape.");
    return items.map((item): ConvexTeam => {
      if (!isRecord(item) || !isIdLike(item.id) || typeof item.name !== "string") {
        throw invalidResponse("A team has an unexpected shape.");
      }
      return {
        id: String(item.id),
        name: item.name,
        ...(typeof item.slug === "string" ? { slug: item.slug } : {}),
      };
    });
  }

  /** `POST /v1/teams/{teamId}/create_project`. */
  async createProject(input: {
    teamId: string;
    projectName: string;
    deploymentType: DeploymentType;
  }): Promise<ConvexProject> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(input.teamId))) {
      throw new ByocError("INVALID_FIELD", "teamId is not valid.", { field: "teamId" });
    }
    const projectName = typeof input.projectName === "string" ? input.projectName.trim() : "";
    if (projectName.length < 1 || projectName.length > 100 || hasControlChars(projectName)) {
      throw new ByocError("INVALID_FIELD", "projectName must be 1 to 100 characters.", {
        field: "projectName",
      });
    }
    if (input.deploymentType !== "dev" && input.deploymentType !== "prod") {
      throw new ByocError("INVALID_FIELD", "deploymentType must be dev or prod.", {
        field: "deploymentType",
      });
    }
    const body = await this.#request(
      "POST",
      `${this.#baseUrl}/teams/${encodeURIComponent(String(input.teamId))}/create_project`,
      bearerAuthHeader(this.#accessToken),
      { projectName, deploymentType: input.deploymentType },
    );
    if (
      !isRecord(body) ||
      !isIdLike(body.projectId) ||
      typeof body.deploymentName !== "string" ||
      typeof body.deploymentUrl !== "string"
    ) {
      throw invalidResponse("The created project has an unexpected shape.");
    }
    return {
      projectId: String(body.projectId),
      deploymentName: body.deploymentName,
      deploymentUrl: validateServerOrigin(body.deploymentUrl).origin,
    };
  }

  /**
   * `POST <deploymentUrl>/api/v1/update_environment_variables` with `{ changes: [{ name, value }] }`.
   * `authHeader` is the full `Authorization` value (`deployKeyAuthHeader` or `bearerAuthHeader`);
   * the deployment URL must be an accepted origin, so a credential never goes to a plain-http or
   * lookalike address. Returns the names that were set, never their values.
   */
  async updateEnvironmentVariables(input: {
    deploymentUrl: string;
    authHeader: string;
    envVars: Record<string, string>;
  }): Promise<{ updated: string[] }> {
    const origin = validateServerOrigin(input.deploymentUrl).origin;
    if (typeof input.authHeader !== "string" || !SAFE_HEADER.test(input.authHeader)) {
      throw new ByocError("INVALID_FIELD", "authHeader is not valid.", { field: "authHeader" });
    }
    const entries = Object.entries(input.envVars ?? {});
    if (entries.length === 0) {
      throw new ByocError("INVALID_INPUT", "There are no environment variables to set.");
    }
    for (const [name, value] of entries) {
      if (!ENV_NAME.test(name) || typeof value !== "string" || value.includes("\u0000")) {
        throw new ByocError("INVALID_FIELD", "An environment variable is not valid.", {
          field: ENV_NAME.test(name) ? name : "envVars",
        });
      }
    }
    await this.#request(
      "POST",
      `${origin}/api/v1/update_environment_variables`,
      input.authHeader,
      { changes: entries.map(([name, value]) => ({ name, value })) },
      entries.map(([, value]) => value).filter((value) => value.length >= MIN_REDACT_LENGTH),
    );
    return { updated: entries.map(([name]) => name) };
  }

  async #request(
    method: "GET" | "POST",
    url: string,
    authHeader: string,
    body?: unknown,
    extraSecrets: readonly string[] = [],
  ): Promise<unknown> {
    // The bare credential (after any scheme, e.g. `Convex `) is redacted too: an error body can echo it alone.
    const bareCredential = authHeader.replace(/^[A-Za-z]+\s+/, "");
    const secrets = [this.#accessToken, authHeader, bareCredential, ...extraSecrets];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    let response: Awaited<ReturnType<FetchPort>>;
    let text: string;
    try {
      response = await this.#fetch(url, {
        method,
        headers: {
          authorization: authHeader,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
      text = await response.text();
    } catch (error) {
      // The cause is dropped on purpose: a fetch error can echo the request, headers included.
      const reason =
        error instanceof Error && error.name === "AbortError" ? "timed out" : "could not connect";
      throw new ByocError("NETWORK", `The request to Convex ${reason}.`);
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      // Redact the whole message first, then cut: a secret that straddles the cut must not leave a prefix.
      const detail = redactSecrets(errorDetail(text), secrets).slice(0, MAX_DETAIL_LENGTH);
      throw new ByocError(
        "HTTP_ERROR",
        `Convex responded with status ${response.status}${detail === "" ? "" : `: ${detail}`}.`,
        { status: response.status },
      );
    }
    if (text.trim() === "") return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw invalidResponse("The response was not JSON.");
    }
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isIdLike = (value: unknown): value is string | number =>
  (typeof value === "string" && value !== "") ||
  (typeof value === "number" && Number.isFinite(value));
const invalidResponse = (message: string) => new ByocError("INVALID_RESPONSE", message);

const MAX_DETAIL_LENGTH = 200;

/** The `message` or `code` of a Convex JSON error body, whitespace-normalized and not yet cut; raw text is never echoed. */
function errorDetail(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      const detail = parsed.message ?? parsed.code;
      if (typeof detail === "string") return detail.replace(/\s+/g, " ").trim();
    }
  } catch {
    // A non-JSON body (an HTML error page) is not shown.
  }
  return "";
}
