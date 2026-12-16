import type { FunctionReference, HttpRouter } from "convex/server";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";
import { appError, errorCopy } from "./errors";
import { requireKeyScope } from "../model/access";
import type { AgentReadEnvelope } from "./agentGuard";
import { shouldTouchAgentKey, type Access } from "./guard";
import { emitMeterTag } from "./metering";
import {
  errorResponse,
  okResponse,
  MAX_AGENT_DOC_BODY_BYTES,
  parseAgentRequest,
  rateLimitedResponse,
} from "./agentTransport";

export type AgentRouteScope = "any" | "read" | "drafts:write" | "publish" | "lease";
export type AgentRouteScopeSpec = AgentRouteScope | readonly Exclude<AgentRouteScope, "any">[];

type QueryRef = FunctionReference<"query", "internal", any, AgentReadEnvelope>;
type MutationRef = FunctionReference<"mutation", "internal">;

export type AgentRouteDef = {
  /** `<noun>.<verb>`: the path is `/agent/v1/<name>`. */
  name: string;
  /** The key scope (or any of several) the route needs (`any`: every valid key). The single source of that fact. */
  scope: AgentRouteScopeSpec;
  /** The request body cap in bytes; 64 KiB when absent (the doc routes carry whole bodies). */
  maxBodyBytes?: number;
  /** `<module>:<export>` of the internal handler, the form the AC7 test compares. */
  handlerName: string;
  /** The `model/*` functions the handler calls, as keys of `FUNCTION_CLASSES`; none may be governance. */
  models: readonly string[];
} & ({ kind: "read"; handler: QueryRef } | { kind: "write"; handler: MutationRef });

/**
 * Every `/agent/v1/*` route. `agentRoute` registers each one, `requireRouteScope` reads the scope
 * from here, and `tests/agentRoutes.test.ts` checks the table against `http.getRoutes()`, the
 * function classes and the internal functions stamped `__rumikGuard: "agent"`. The explicit type
 * breaks a cycle: this module is part of the generated `api` type that `internal` comes from.
 */
export const AGENT_ROUTES: readonly AgentRouteDef[] = [
  {
    name: "agent.whoami",
    kind: "read",
    scope: "any",
    handler: internal.agentApi.whoami,
    handlerName: "agentApi:whoami",
    models: [],
  },
  {
    name: "issues.list",
    kind: "read",
    scope: "read",
    handler: internal.agentApi.issuesList,
    handlerName: "agentApi:issuesList",
    models: [
      "model/access:requireKeyScope",
      "model/agentTracker:requireTeamByKey",
      "model/agentIssues:listTeamIssuesPage",
    ],
  },
  {
    name: "issues.get",
    kind: "read",
    scope: "read",
    handler: internal.agentApi.issuesGet,
    handlerName: "agentApi:issuesGet",
    models: ["model/access:requireKeyScope", "model/agentIssues:getIssueForAgent"],
  },
  {
    name: "issues.start",
    kind: "write",
    scope: "lease",
    handler: internal.agentApi.issuesStart,
    handlerName: "agentApi:issuesStart",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentIssues:startIssue",
    ],
  },
  {
    name: "issues.create",
    kind: "write",
    scope: "drafts:write",
    handler: internal.agentApi.issuesCreate,
    handlerName: "agentApi:issuesCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentIssues:createIssueForAgent",
    ],
  },
  {
    name: "drafts.create",
    kind: "write",
    scope: "drafts:write",
    handler: internal.agentApi.draftsCreate,
    handlerName: "agentApi:draftsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentIssues:appendAgentDraftOp",
    ],
  },
  {
    name: "drafts.publish",
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.draftsPublish,
    handlerName: "agentApi:draftsPublish",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentIssues:publishAgentDraft",
    ],
  },
  {
    name: "leases.renew",
    kind: "write",
    scope: "lease",
    handler: internal.agentApi.leasesRenew,
    handlerName: "agentApi:leasesRenew",
    models: [
      "model/access:requireKeyScope",
      "model/issues:getIssueByKey",
      "model/shared:requireLogicalId",
      "model/leases:renewLease",
    ],
  },
  {
    name: "leases.release",
    kind: "write",
    scope: "lease",
    handler: internal.agentApi.leasesRelease,
    handlerName: "agentApi:leasesRelease",
    models: [
      "model/access:requireKeyScope",
      "model/issues:getIssueByKey",
      "model/shared:requireLogicalId",
      "model/leases:releaseAgentLease",
    ],
  },
  {
    name: "comments.list",
    kind: "read",
    scope: "read",
    handler: internal.agentApi.commentsList,
    handlerName: "agentApi:commentsList",
    models: ["model/access:requireKeyScope", "model/agentTracker:listCommentsForAgent"],
  },
  {
    name: "comments.create",
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.commentsCreate,
    handlerName: "agentApi:commentsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentTracker:createCommentForAgent",
    ],
  },
  {
    name: "issues.update",
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.issuesUpdate,
    handlerName: "agentApi:issuesUpdate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentTracker:updateIssueForAgent",
    ],
  },
  {
    name: "statuses.list",
    kind: "read",
    scope: "read",
    handler: internal.agentApi.statusesList,
    handlerName: "agentApi:statusesList",
    models: ["model/access:requireKeyScope", "model/agentTracker:listStatusesForAgent"],
  },
  {
    name: "labels.list",
    kind: "read",
    scope: "read",
    handler: internal.agentApi.labelsList,
    handlerName: "agentApi:labelsList",
    models: ["model/access:requireKeyScope", "model/agentTracker:listLabelsForAgent"],
  },
  {
    name: "projects.list",
    kind: "read",
    scope: "read",
    handler: internal.agentApi.projectsList,
    handlerName: "agentApi:projectsList",
    models: ["model/access:requireKeyScope", "model/agentTracker:listProjectsForAgent"],
  },
  {
    name: "docs.list",
    kind: "read",
    scope: "read",
    handler: internal.agentApi.docsList,
    handlerName: "agentApi:docsList",
    models: ["model/access:requireKeyScope", "model/agentDocs:listDocsForAgent"],
  },
  {
    name: "docs.get",
    kind: "read",
    scope: "read",
    handler: internal.agentApi.docsGet,
    handlerName: "agentApi:docsGet",
    models: ["model/access:requireKeyScope", "model/agentDocs:getDocForAgent"],
  },
  {
    name: "docs.create",
    kind: "write",
    scope: "drafts:write",
    maxBodyBytes: MAX_AGENT_DOC_BODY_BYTES,
    handler: internal.agentApi.docsCreate,
    handlerName: "agentApi:docsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentDocs:createDocForAgent",
    ],
  },
  {
    name: "docs.update",
    kind: "write",
    scope: ["drafts:write", "publish"],
    maxBodyBytes: MAX_AGENT_DOC_BODY_BYTES,
    handler: internal.agentApi.docsUpdate,
    handlerName: "agentApi:docsUpdate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentDocs:updateDocForAgent",
    ],
  },
  {
    name: "docs.publish",
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.docsPublish,
    handlerName: "agentApi:docsPublish",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentDocs:requireDocByKey",
      "model/docs:publishAgentDoc",
    ],
  },
];

/**
 * The first statement of a route handler: the table's scope for `name`, checked on the key. An
 * unknown name is `INTERNAL`; `tests/agentRoutes.test.ts` runs every route's scope check.
 */
export function requireRouteScope(access: Access, name: string): void {
  const def = AGENT_ROUTES.find((route) => route.name === name);
  if (def === undefined) throw appError("INTERNAL", `Unknown agent route ${name}`);
  if (def.scope === "any") return;
  if (typeof def.scope === "string") {
    requireKeyScope(access, def.scope);
    return;
  }
  const matched = def.scope.find((scope) => access.agentKey?.scopes.includes(scope));
  requireKeyScope(access, matched ?? def.scope[0]!);
}

/**
 * Registers `POST /agent/v1/<name>`. The action authorizes nothing and never touches the platform
 * auth context: it checks the request's shape, hashes the key, debits a write (its own mutation, so
 * the debit commits even when the write fails) and calls the internal handler with the hash.
 */
export function agentRoute(http: HttpRouter, def: AgentRouteDef): void {
  http.route({
    path: `/agent/v1/${def.name}`,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const parsed = await parseAgentRequest(
        request,
        def.maxBodyBytes === undefined ? {} : { maxBodyBytes: def.maxBodyBytes },
      );
      if (!parsed.ok) return parsed.response;
      const { keyHash, source, body } = parsed;
      const args = { ...body, keyHash, source };
      try {
        if (def.kind === "write") {
          const debit = await ctx.runMutation(internal.agentAuth.debitWrite, { keyHash });
          emitMeterTag({ ws: debit.workspaceId, act: "agent", op: "http" });
          if (!debit.ok) {
            if (debit.hardCap) throw appError("QUOTA_EXCEEDED", errorCopy("QUOTA_EXCEEDED", ""));
            return rateLimitedResponse(debit.retryAfterMs, debit.reason);
          }
          return okResponse(await ctx.runMutation(def.handler, args));
        }
        const result = await ctx.runQuery(def.handler, args);
        emitMeterTag({ ws: result._agentMeta.ws, act: "agent", op: "http" });
        if (shouldTouchAgentKey(result._agentMeta.lastUsedAt, Date.now())) {
          try {
            await ctx.runMutation(internal.agentAuth.touchKey, { keyHash });
          } catch {
            // `lastUsedAt` is bookkeeping: a failed touch must not fail a read that succeeded.
          }
        }
        return okResponse(result.data);
      } catch (error) {
        return errorResponse(error);
      }
    }),
  });
}
