import { ConvexError, type Value } from "convex/values";

/** The closed list of application error codes. `INTERNAL` is a broken invariant. */
export const ERROR_CODES = [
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
export type ErrorCode = (typeof ERROR_CODES)[number];

const FALLBACK_COPY = "Something went wrong. Try again.";

/** English copy per application error code; a code added without copy fails the type-check. */
const ERROR_COPY: Record<ErrorCode, string> = {
  INTERNAL: FALLBACK_COPY,
  UNAUTHENTICATED: "Sign in with a verified email to continue.",
  MEMBER_REVOKED: "Your access to this workspace was removed.",
  FORBIDDEN: "You don't have permission to do that.",
  NOT_FOUND: "This item no longer exists.",
  CONFLICT: "That name or key is already taken.",
  ACCESS_LOST: "You lost access to this team.",
  VALIDATION: "Check the form and try again.",
  LAST_OWNER: "A workspace needs at least one active owner.",
  ALREADY_MEMBER: "Already a member.",
  TRIAL_LIMIT_REACHED:
    "This workspace reached a Rumik Cloud Early Access limit. Contact us for higher limits.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
  QUOTA_EXCEEDED:
    "This workspace reached its usage budget, so agent writes are paused. Reading, exporting and managing agent keys still work. See Settings → Usage & Quotas, then ask the deployment operator to raise the budget or move to your own deployment to resume.",
};

/**
 * Copy for a code that names the field that failed (`appError(code, message, { field })`), so the
 * form can say which input to change. A field with no entry here reads the code's copy.
 */
const FIELD_COPY: Partial<Record<ErrorCode, Record<string, string>>> = {
  CONFLICT: {
    slug: "This URL is already in use.",
    key: "That team key is already in use.",
    githubApp: "A GitHub App is already set up on this deployment.",
    githubInstallation: "This GitHub installation is already connected to another workspace.",
    githubWorkspaceInstallation:
      "This workspace already has a GitHub installation. Disconnect it first.",
    githubAccount: "This GitHub account is already linked to another member.",
    githubRepo: "This repository is already linked to the team.",
  },
};

/**
 * Copy for a code that carries a structured `reason` (`appError(code, message, { reason })`).
 */
const REASON_COPY: Partial<Record<ErrorCode, Record<string, string>>> = {
  CONFLICT: {
    demoteFirst: "Change this owner's role first, then remove them.",
    folderName: "A folder with this name already exists here.",
    notEmpty: "Folder is not empty",
  },
};

export type TrialLimitResource = "workspaces" | "members" | "issues" | "docs" | "agents";

const TRIAL_LIMIT_NOUNS: Record<
  Exclude<TrialLimitResource, "agents">,
  { singular: string; plural: string; scope: string }
> = {
  workspaces: { singular: "workspace", plural: "workspaces", scope: "per account" },
  members: { singular: "member", plural: "members", scope: "per workspace" },
  issues: { singular: "issue", plural: "issues", scope: "per workspace" },
  docs: { singular: "doc", plural: "docs", scope: "per workspace" },
};

function isTrialLimitResource(value: string | undefined): value is TrialLimitResource {
  return (
    value === "agents" ||
    (value !== undefined && Object.prototype.hasOwnProperty.call(TRIAL_LIMIT_NOUNS, value))
  );
}

/**
 * Specific user-facing Rumik Cloud Early Access copy for a `TRIAL_LIMIT_REACHED` resource.
 * Shared by `trialQuotas.ts` (as the server error message) and `errorCopy` (on clients).
 */
export function trialLimitCopy(resource: TrialLimitResource, limit?: number): string {
  if (resource === "agents") {
    return "Agent keys are not enabled on this workspace in Rumik Cloud Early Access. Contact us to request early team access.";
  }
  const noun = TRIAL_LIMIT_NOUNS[resource];
  const qualifier = resource === "members" ? " (including pending invitations)" : "";
  if (limit !== undefined && Number.isSafeInteger(limit) && limit > 0) {
    const label = limit === 1 ? noun.singular : noun.plural;
    return `Rumik Cloud Early Access allows at most ${limit} ${label}${qualifier} ${noun.scope}. Contact us for higher limits.`;
  }
  const prefix =
    resource === "workspaces"
      ? "You reached the Rumik Cloud Early Access"
      : "This workspace reached the Rumik Cloud Early Access";
  return `${prefix} ${noun.singular}${qualifier} limit. Contact us for higher limits.`;
}

/**
 * The copy a member reads for an error: the reason's or field's copy wins over the code's, and
 * the server `message` is used only for an unknown code or a specific `TRIAL_LIMIT_REACHED`
 * reason. Shared by the web and the desktop, which read the same codes.
 */
export function errorCopy(
  code: string,
  message: string,
  field?: string,
  resource?: string,
  limit?: number,
  reason?: string,
): string {
  if (code === "TRIAL_LIMIT_REACHED") {
    if (isTrialLimitResource(resource)) return trialLimitCopy(resource, limit);
    const trimmed = message.trim();
    if (trimmed !== "") return trimmed;
    return ERROR_COPY.TRIAL_LIMIT_REACHED;
  }
  const reasonTable = REASON_COPY[code as ErrorCode];
  const byReason =
    reason !== undefined &&
    reasonTable !== undefined &&
    Object.prototype.hasOwnProperty.call(reasonTable, reason)
      ? reasonTable[reason]
      : undefined;
  const fieldTable = FIELD_COPY[code as ErrorCode];
  const byField =
    field !== undefined &&
    fieldTable !== undefined &&
    Object.prototype.hasOwnProperty.call(fieldTable, field)
      ? fieldTable[field]
      : undefined;
  return (
    byReason ??
    byField ??
    (ERROR_COPY as Record<string, string | undefined>)[code] ??
    (message || FALLBACK_COPY)
  );
}

export type AppErrorData = { code: ErrorCode; message: string } & Record<string, Value>;

/** `extra` carries code-specific fields (for example `opSeq` on `ACCESS_LOST`); it never overrides `code` or `message`. */
export function appError(
  code: ErrorCode,
  message: string,
  extra?: Record<string, Value>,
): ConvexError<AppErrorData> {
  return new ConvexError({ ...extra, code, message });
}

export type ErrorData = {
  code: ErrorCode;
  message: string;
  opSeq?: number;
  reason?: string;
  /** The input that failed, for a code that names one (a taken `slug`, a taken team `key`). */
  field?: string;
  /** The capped resource for `TRIAL_LIMIT_REACHED` (`workspaces`, `members`, `issues`, `docs`, `agents`). */
  resource?: string;
  /** The cap value that was reached for `TRIAL_LIMIT_REACHED`. */
  limit?: number;
};

/**
 * Convex marks its errors with this symbol: `instanceof` fails across the several installed copies
 * of the `convex` package (this one and each app's), the marker does not.
 */
const CONVEX_ERROR = Symbol.for("ConvexError");

/** The structured data of a `ConvexError` thrown by `appError`; `null` for any other value. */
export function errorData(error: unknown): ErrorData | null {
  if (
    typeof error !== "object" ||
    error === null ||
    (error as Record<symbol, unknown>)[CONVEX_ERROR] !== true
  )
    return null;
  const data: unknown = (error as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const { code, message, opSeq, reason, field, resource, limit } = data as Record<string, unknown>;
  if (typeof code !== "string" || typeof message !== "string") return null;
  return {
    code: code as ErrorCode,
    message,
    ...(typeof opSeq === "number" ? { opSeq } : {}),
    ...(typeof reason === "string" ? { reason } : {}),
    ...(typeof field === "string" ? { field } : {}),
    ...(typeof resource === "string" ? { resource } : {}),
    ...(typeof limit === "number" && Number.isFinite(limit) ? { limit } : {}),
  };
}

/** The copy for any thrown value: the code's message wins, an unknown code keeps the server message. */
export function errorMessage(error: unknown): string {
  const data = errorData(error);
  if (data === null) return FALLBACK_COPY;
  return errorCopy(data.code, data.message, data.field, data.resource, data.limit, data.reason);
}

/**
 * The copy for a failed image upload. An upload refusal (`attachments.finalize`: too large, not an
 * image, a full issue) is a `VALIDATION` error carrying a `reason`, and its own message says which; a
 * workspace out of storage is `QUOTA_EXCEEDED` with `reason: "storage"` and names its limit;
 * an `ImageUploadError` (the client's own check, a failed POST) already has copy fit to show.
 * Any other error (a network failure, a server fault) is shown as the generic copy, never raw.
 */
export function uploadErrorMessage(error: unknown): string {
  const data = errorData(error);
  if (data === null) {
    return error instanceof Error && error.name === "ImageUploadError"
      ? error.message
      : FALLBACK_COPY;
  }
  // A refusal that carries a `reason` states its own limit: a size, a count, or the plan's storage.
  const ownMessage =
    data.reason !== undefined && (data.code === "VALIDATION" || data.code === "QUOTA_EXCEEDED");
  return ownMessage ? data.message : errorCopy(data.code, data.message);
}

/**
 * The copy for a refused sprint write. A sprint's `VALIDATION` and `CONFLICT` refusals (dates that
 * overlap another sprint, an archived or closed sprint, a sprint that still holds issues) carry a
 * message written for a person, which the generic copy of those codes would hide. Any other code
 * reads its own copy.
 */
export function sprintErrorMessage(error: unknown): string {
  const data = errorData(error);
  if (data === null) return FALLBACK_COPY;
  return data.code === "VALIDATION" || data.code === "CONFLICT"
    ? data.message
    : errorCopy(data.code, data.message, data.field);
}

/**
 * The copy for a refused doc or folder write. Its `VALIDATION` and `CONFLICT` refusals carry a
 * message written for a person (a folder name clash, a cycle, a depth cap) that the generic code
 * copy would hide. A structured reason or field still picks its specific copy; any other code
 * reads its own copy.
 */
export function docWriteErrorMessage(error: unknown): string {
  const data = errorData(error);
  if (data === null) return FALLBACK_COPY;
  if (data.code !== "VALIDATION" && data.code !== "CONFLICT") {
    return errorCopy(data.code, data.message, data.field, data.resource, data.limit, data.reason);
  }
  const reasonTable = REASON_COPY[data.code];
  const mappedReason =
    data.reason !== undefined &&
    reasonTable !== undefined &&
    Object.prototype.hasOwnProperty.call(reasonTable, data.reason)
      ? reasonTable[data.reason]
      : undefined;
  if (mappedReason !== undefined) return mappedReason;
  const trimmed = data.message.trim();
  return trimmed !== ""
    ? trimmed
    : errorCopy(data.code, data.message, data.field, data.resource, data.limit, data.reason);
}
