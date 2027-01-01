/** The codes the server answers with (`ERROR_CODES` in `convex/lib/errors.ts`), plus two client-side ones. */
export const SERVER_ERROR_CODES = [
  "UNAUTHENTICATED",
  "MEMBER_REVOKED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "ACCESS_LOST",
  "VALIDATION",
  "LAST_OWNER",
  "ALREADY_MEMBER",
  "TRIAL_LIMIT_REACHED",
  "RATE_LIMITED",
  "QUOTA_EXCEEDED",
  "INTERNAL",
] as const;

/** `NETWORK`: no usable HTTP answer (connection failure, or a body that is not the API's JSON). */
export type RumikErrorCode = (typeof SERVER_ERROR_CODES)[number] | "NETWORK";

const KNOWN_CODES: ReadonlySet<string> = new Set(SERVER_ERROR_CODES);

/** One workspace an error points at; `teams` is left out unless a team narrowed the list. */
export type WorkspaceCandidate = {
  workspace: string;
  teams?: readonly string[] | undefined;
};

/** Alias of {@link WorkspaceCandidate}. */
export type Candidate = WorkspaceCandidate;

export type RumikApiErrorInit = {
  code: RumikErrorCode;
  message: string;
  /** HTTP status; `0` when the error was raised locally before or without an answer. */
  status: number;
  field?: string | undefined;
  reason?: string | undefined;
  currentRev?: number | undefined;
  opSeq?: number | undefined;
  /** How long the server asked the caller to wait (`Retry-After`), in milliseconds. */
  retryAfterMs?: number | undefined;
  /** Valid values, when the error is "unknown name" (team, status, label, project). */
  options?: readonly string[] | undefined;
  /** Workspaces a destination error can go to. */
  candidates?: readonly WorkspaceCandidate[] | undefined;
  /** 1-based line of the unsupported Markdown construct. */
  line?: number | undefined;
  /** The unsupported Markdown construct (an mdast node type or a specific reason). */
  construct?: string | undefined;
  cause?: unknown;
};

/**
 * Every failure of the SDK: an error the server answered (`origin: "server"`, with its HTTP status
 * and the `code`, `field`, `reason`, `currentRev` it sent) or one found locally before any request
 * (`origin: "local"`, `status` 0: unsupported Markdown, an unknown team or status name, a bad key).
 */
export class RumikApiError extends Error {
  readonly code: RumikErrorCode;
  readonly status: number;
  readonly origin: "server" | "local";
  readonly field: string | undefined;
  readonly reason: string | undefined;
  readonly currentRev: number | undefined;
  readonly opSeq: number | undefined;
  readonly retryAfterMs: number | undefined;
  readonly options: readonly string[] | undefined;
  readonly candidates: readonly WorkspaceCandidate[] | undefined;
  readonly line: number | undefined;
  readonly construct: string | undefined;

  constructor(init: RumikApiErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "RumikApiError";
    this.code = init.code;
    this.status = init.status;
    this.origin = init.status === 0 && init.code !== "NETWORK" ? "local" : "server";
    this.field = init.field;
    this.reason = init.reason;
    this.currentRev = init.currentRev;
    this.opSeq = init.opSeq;
    this.retryAfterMs = init.retryAfterMs;
    this.options = init.options;
    this.candidates = init.candidates;
    this.line = init.line;
    this.construct = init.construct;
  }

  /** `CONFLICT` with `reason: "MERGE_CONFLICT"` (a body write that overlaps a live editing session). */
  get isMergeConflict(): boolean {
    return this.code === "CONFLICT" && this.reason === "MERGE_CONFLICT";
  }

  /** A body write refused because only a person publishes this document: propose it instead. */
  get isPublishMode(): boolean {
    return this.code === "FORBIDDEN" && this.reason === "PUBLISH_MODE";
  }

  /** The fields a script can rely on, without the stack. Undefined fields are left out. */
  toJSON(): Record<string, unknown> {
    const out: Record<string, unknown> = { code: this.code, message: this.message };
    if (this.status !== 0) out.status = this.status;
    for (const name of [
      "field",
      "reason",
      "currentRev",
      "opSeq",
      "retryAfterMs",
      "options",
      "candidates",
      "line",
      "construct",
    ] as const) {
      if (this[name] !== undefined) out[name] = this[name];
    }
    return out;
  }
}

/** A failure found before any request: bad input, an unknown name, Markdown the editor cannot hold. */
export function localError(
  message: string,
  extra: Omit<RumikApiErrorInit, "code" | "message" | "status"> = {},
): RumikApiError {
  return new RumikApiError({ code: "VALIDATION", message, status: 0, ...extra });
}

export function isRumikApiError(value: unknown): value is RumikApiError {
  return value instanceof RumikApiError;
}

/** The error code of a body the server sent, or `INTERNAL` for one this SDK does not know. */
export function toErrorCode(code: unknown): RumikErrorCode {
  return typeof code === "string" && KNOWN_CODES.has(code) ? (code as RumikErrorCode) : "INTERNAL";
}

/**
 * The process exit code of a failure, the one table the CLI documents: `1` error, `2` validation
 * (bad input, local or server), `3` auth or permissions, `4` conflict. `0` is success.
 */
export function exitCodeFor(error: unknown): 1 | 2 | 3 | 4 {
  if (!(error instanceof RumikApiError)) return 1;
  switch (error.code) {
    case "VALIDATION":
      return 2;
    case "UNAUTHENTICATED":
    case "MEMBER_REVOKED":
    case "FORBIDDEN":
    case "ACCESS_LOST":
    case "TRIAL_LIMIT_REACHED":
    case "QUOTA_EXCEEDED":
      return 3;
    case "CONFLICT":
    case "LAST_OWNER":
    case "ALREADY_MEMBER":
      return 4;
    default:
      return 1;
  }
}
