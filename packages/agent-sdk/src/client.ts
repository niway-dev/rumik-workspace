import { RumikApiError, localError } from "./errors";
import { newLeaseToken, newUuidV7 } from "./ids";
import { bodyToMarkdown, resolveBodyInput, type ProseMirrorDoc } from "./markdown";
import {
  findLabel,
  findProject,
  findStatus,
  findTeam,
  labelsOf,
  parseDocKeyArg,
  parseIssueKeyArg,
  projectsOf,
  statusOptions,
  teamOptions,
  unknownName,
} from "./resolve";
import type { RouteName } from "./routes";
import { Transport, type TransportOptions } from "./transport";
import type {
  AgentContext,
  AttachmentView,
  AgentTeamContext,
  CatalogRoute,
  CommentView,
  DocCreateResult,
  DocDetail,
  DocPage,
  DocUpdateResult,
  ImportAssignResult,
  ImportedIssueInput,
  ImportedPerson,
  ImportedPersonInput,
  ImportForgetResult,
  ImportRecordResult,
  IssueActivity,
  IssueDetail,
  IssuePage,
  LabelCreateResult,
  LabelRow,
  LeaseView,
  ProjectCreateResult,
  ProjectRow,
  StartedIssue,
  StatusCategory,
  StatusRow,
  TeamCreateResult,
  WhoAmI,
  WorkflowApplyResult,
  WorkflowDocument,
  WorkflowShowResult,
} from "./types";

export type WhoAmIWithContext = WhoAmI & { context: AgentContext };
export type CachedContext = { fetchedAt: number; whoami: WhoAmIWithContext };

/** Where the short-lived context lives. The default is memory; the CLI plugs in a file store. */
export type ContextStore = {
  get(): CachedContext | null | Promise<CachedContext | null>;
  set(value: CachedContext): void | Promise<void>;
  clear(): void | Promise<void>;
};

export function memoryContextStore(): ContextStore {
  let value: CachedContext | null = null;
  return {
    get: () => value,
    set: (next) => {
      value = next;
    },
    clear: () => {
      value = null;
    },
  };
}

export type RumikClientOptions = TransportOptions & {
  /** How long a cached `agent.whoami` context is trusted. 60 000 ms by default. */
  contextTtlMs?: number;
  contextStore?: ContextStore;
  /** For tests: the clock the cache reads. */
  now?: () => number;
};

type Json = Record<string, unknown>;
type WithRequest = { operationId: string };

const has = <T extends object>(value: T, key: keyof T) => value[key] !== undefined;

export type CreateIssueInput = {
  /** A UUIDv7 made if absent. Pass your own to make a retry across processes safe. */
  operationId?: string;
  issueId?: string;
  teamKey: string;
  title: string;
  /** A status name (any case) or id of the team. */
  status?: string;
  priority?: number;
  /** Label names or ids, of the team or the workspace. */
  labels?: string[];
  assigneeMemberId?: string;
  /** A project name or id. */
  project?: string;
  parentIssueId?: string;
  estimate?: number;
  startDate?: string;
  dueDate?: string;
  sortKey?: string;
  specDocId?: string;
  specDocKey?: string;
  docIds?: string[];
  docKeys?: string[];
  /** The description as Markdown, checked locally before the request. */
  description?: string;
  descriptionContent?: ProseMirrorDoc;
};
export type CreateIssueResult = (
  | { draft: false; issueId: string; number: number; key: string }
  | { draft: true; changesetId: string }
) &
  WithRequest & {
    issueId: string;
    /** An earlier call with this `operationId` answered. */
    replayed?: true;
    /** With `replayed`: since then the issue went to the Trash, was purged or its draft discarded. */
    deleted?: true;
  };

export type UpdateIssueInput = {
  operationId?: string;
  /** The issue's team key, to resolve names without reading the issue first. */
  teamKey?: string;
  patch?: {
    title?: string;
    status?: string;
    priority?: number;
    labels?: string[];
    project?: string | null;
    /** The id of an open sprint of the issue's team; `null` clears it. */
    sprintId?: string | null;
    assigneeMemberId?: string | null;
    parentIssueId?: string | null;
    startDate?: string | null;
    dueDate?: string | null;
    specDocId?: string | null;
    specDocKey?: string | null;
    docIds?: string[];
    docKeys?: string[];
  };
  /** A new description; `baseRev` is the `description.bodyRev` you read it at. */
  description?: {
    markdown?: string;
    content?: ProseMirrorDoc;
    baseRev: number;
    operationId?: string;
  };
};

export type DocBodyWrite = {
  markdown?: string;
  content?: ProseMirrorDoc;
  /** The body revision you read (`docs.get().bodyRev`). */
  baseBodyRev: number;
  /** What you read, so a merge into a live editing session has a base when the server dropped it. */
  baseMarkdown?: string;
  baseContent?: ProseMirrorDoc;
  operationId?: string;
};

/**
 * The typed client of `/agent/v1`. Writes get their `operationId` (and ids such as `issueId` and
 * `docId`, and a lease token) generated when you do not pass them, are retried safely by the
 * transport, and take Markdown that is converted and checked locally. Names (teams, statuses, labels,
 * projects) are resolved through a short-lived cached context, and an unknown one fails locally with
 * the valid choices.
 */
export class RumikClient {
  readonly transport: Transport;
  private readonly store: ContextStore;
  private readonly ttl: number;
  private readonly now: () => number;

  constructor(options: RumikClientOptions) {
    this.transport = new Transport(options);
    this.store = options.contextStore ?? memoryContextStore();
    this.ttl = options.contextTtlMs ?? 60_000;
    this.now = options.now ?? Date.now;
  }

  /** The raw call, for a route this SDK has no helper for. */
  call<T>(name: RouteName, body: Json = {}): Promise<T> {
    return this.transport.call<T>(name, body);
  }

  // ---- identity and context -------------------------------------------------------------------

  whoami(options: { includeContext?: boolean } = {}): Promise<WhoAmI> {
    return this.call(
      "agent.whoami",
      options.includeContext === true ? { includeContext: true } : {},
    );
  }

  async catalog(): Promise<{ routes: CatalogRoute[] }> {
    return await this.call("agent.catalog");
  }

  /** `agent.whoami` with context, served from the cache while it is younger than the TTL. */
  async context(options: { refresh?: boolean } = {}): Promise<WhoAmIWithContext> {
    if (options.refresh !== true) {
      const cached = await this.store.get();
      if (cached !== null && this.now() - cached.fetchedAt < this.ttl) return cached.whoami;
    }
    const whoami = (await this.whoami({ includeContext: true })) as WhoAmIWithContext;
    await this.store.set({ fetchedAt: this.now(), whoami });
    return whoami;
  }

  async clearContext(): Promise<void> {
    await this.store.clear();
  }

  /**
   * Runs `fn` against the cached context. A name it cannot resolve may only be newer than the cache,
   * so the context is read again once before the error is final.
   */
  private async resolving<T>(fn: (whoami: WhoAmIWithContext) => T): Promise<T> {
    const cached = await this.store.get();
    const fresh = cached === null || this.now() - cached.fetchedAt >= this.ttl;
    try {
      return fn(await this.context());
    } catch (error) {
      if (fresh || !(error instanceof RumikApiError) || error.reason !== "unknown_name")
        throw error;
      return fn(await this.context({ refresh: true }));
    }
  }

  private teamOf(whoami: WhoAmIWithContext, input: string): AgentTeamContext {
    const team = findTeam(whoami.context, input);
    if (team === null) {
      throw unknownName("team", input, teamOptions(whoami.context), "teamKey");
    }
    return team;
  }

  /**
   * The team key behind `input` (a key in any case, or a team id), or the valid keys in the error.
   * A key without the `read` scope cannot read the context, so it sends the key as typed (upper-cased)
   * and the server decides.
   */
  async resolveTeamKey(input: string): Promise<string> {
    try {
      return await this.resolving((whoami) => this.teamOf(whoami, input).teamKey);
    } catch (error) {
      if (
        error instanceof RumikApiError &&
        error.code === "FORBIDDEN" &&
        error.reason === "scope"
      ) {
        return input.trim().toUpperCase();
      }
      throw error;
    }
  }

  resolveStatus(teamKey: string, input: string): Promise<StatusRow> {
    return this.resolving((whoami) => {
      const team = this.teamOf(whoami, teamKey);
      const status = findStatus(team, input);
      if (status === null) {
        throw unknownName(
          "status",
          input,
          statusOptions(team),
          "status",
          ` in team ${team.teamKey}`,
        );
      }
      return status;
    });
  }

  resolveLabels(teamKey: string, inputs: readonly string[]): Promise<LabelRow[]> {
    return this.resolving((whoami) => {
      const team = this.teamOf(whoami, teamKey);
      return inputs.map((input) => {
        const label = findLabel(whoami.context, team, input);
        if (label === null) {
          const options = labelsOf(whoami.context, team).map((row) => row.name);
          throw unknownName("label", input, options, "labels", ` in team ${team.teamKey}`);
        }
        return label;
      });
    });
  }

  resolveProject(teamKey: string, input: string): Promise<ProjectRow> {
    return this.resolving((whoami) => {
      const team = this.teamOf(whoami, teamKey);
      const project = findProject(whoami.context, team, input);
      if (project === null) {
        const options = projectsOf(whoami.context, team).map((row) => row.name);
        throw unknownName("project", input, options, "project", ` in team ${team.teamKey}`);
      }
      return project;
    });
  }

  /** The key of `CORE-11`, checked locally. */
  issueKey(input: string): string {
    return parseIssueKeyArg(input);
  }

  /** The key of `DOC-3`, checked locally. */
  docKey(input: string): string {
    return parseDocKeyArg(input);
  }

  /** The team an issue belongs to, read through its `scopeKey` (`team:<id>`). */
  private async teamKeyOfIssue(key: string): Promise<string> {
    const { issue } = await this.call<IssueDetail>("issues.get", { key });
    const teamId = issue.scopeKey.startsWith("team:") ? issue.scopeKey.slice("team:".length) : "";
    return await this.resolving((whoami) => {
      const team = whoami.context.teams.find((row) => row.teamId === teamId);
      if (team === undefined)
        throw unknownName("team", teamId, teamOptions(whoami.context), "teamKey");
      return team.teamKey;
    });
  }

  // ---- issues ---------------------------------------------------------------------------------

  readonly issues = {
    list: async (input: {
      teamKey: string;
      statusId?: string;
      statusCategory?: StatusCategory;
      text?: string;
      cursor?: string;
      limit?: number;
    }): Promise<IssuePage> => {
      const { teamKey, ...rest } = input;
      return await this.call("issues.list", {
        teamKey: await this.resolveTeamKey(teamKey),
        ...rest,
      });
    },

    /** The issue with its description also as Markdown (`null` when it has none). */
    get: async (
      keyInput: string,
    ): Promise<IssueDetail & { descriptionMarkdown: string | null }> => {
      const detail = await this.call<IssueDetail>("issues.get", {
        key: parseIssueKeyArg(keyInput),
      });
      return {
        ...detail,
        descriptionMarkdown:
          detail.description === null ? null : bodyToMarkdown(detail.description.doc),
      };
    },

    /** The history, newest revision first; `sinceRev` keeps only later operations (`rumik issues diff`). */
    activity: async (
      keyInput: string,
      options: { sinceRev?: number; limit?: number } = {},
    ): Promise<IssueActivity> =>
      await this.call("issues.activity", { key: parseIssueKeyArg(keyInput), ...options }),

    /**
     * Claims the lease and starts the issue. The lease token is made here when you pass none, and is
     * returned: keep it, `renew` and `release` need the same one.
     */
    start: async (
      keyInput: string,
      options: {
        operationId?: string;
        leaseToken?: string;
        ttlMinutes?: number;
        runUrl?: string;
        typeOverride?: string;
        ifStatusId?: string;
      } = {},
    ): Promise<StartedIssue & WithRequest & { leaseToken: string }> => {
      const operationId = options.operationId ?? newUuidV7();
      const leaseToken = options.leaseToken ?? newLeaseToken();
      const { operationId: _o, leaseToken: _t, ...rest } = options;
      const started = await this.call<StartedIssue>("issues.start", {
        key: parseIssueKeyArg(keyInput),
        operationId,
        leaseToken,
        ...rest,
      });
      return { ...started, operationId, leaseToken };
    },

    create: async (input: CreateIssueInput): Promise<CreateIssueResult> => {
      const operationId = input.operationId ?? newUuidV7();
      const issueId = input.issueId ?? newUuidV7();
      const description =
        input.description !== undefined || input.descriptionContent !== undefined
          ? resolveBodyInput(
              { markdown: input.description, content: input.descriptionContent },
              "description",
            )
          : undefined;
      const teamKey = await this.resolveTeamKey(input.teamKey);
      const body: Json = { operationId, issueId, teamKey, title: input.title };
      if (input.status !== undefined) {
        body.statusId = (await this.resolveStatus(teamKey, input.status)).id;
      }
      if (input.labels !== undefined) {
        body.labelIds = (await this.resolveLabels(teamKey, input.labels)).map((l) => l.id);
      }
      if (input.project !== undefined) {
        body.projectId = (await this.resolveProject(teamKey, input.project)).id;
      }
      if (input.specDocKey !== undefined)
        body.specDocKey = parseDocKeyArg(input.specDocKey, "specDocKey");
      if (input.docKeys !== undefined)
        body.docKeys = input.docKeys.map((value) => parseDocKeyArg(value, "docKeys"));
      for (const name of [
        "priority",
        "assigneeMemberId",
        "parentIssueId",
        "estimate",
        "startDate",
        "dueDate",
        "sortKey",
        "specDocId",
        "docIds",
      ] as const) {
        if (has(input, name)) body[name] = input[name];
      }
      if (description !== undefined) body.descriptionJson = JSON.stringify(description);
      const result = await this.call<Omit<CreateIssueResult, "operationId">>("issues.create", body);
      return { ...result, operationId, issueId } as CreateIssueResult;
    },

    update: async (
      keyInput: string,
      input: UpdateIssueInput,
    ): Promise<{ rev: number; bodyRev?: number } & WithRequest & { bodyOperationId?: string }> => {
      const key = parseIssueKeyArg(keyInput);
      if (input.patch === undefined && input.description === undefined) {
        throw localError("Send a patch, a description, or both.", {
          field: "patch",
          reason: "missing",
        });
      }
      const operationId = input.operationId ?? newUuidV7();
      const body: Json = { key, operationId };
      if (input.patch !== undefined) {
        const { status, labels, project, specDocKey, docKeys, ...plain } = input.patch;
        const patch: Json = { ...plain };
        const needsTeam =
          status !== undefined ||
          labels !== undefined ||
          (project !== undefined && project !== null);
        const teamKey = !needsTeam
          ? ""
          : input.teamKey !== undefined
            ? await this.resolveTeamKey(input.teamKey)
            : await this.teamKeyOfIssue(key);
        if (status !== undefined) patch.statusId = (await this.resolveStatus(teamKey, status)).id;
        if (labels !== undefined) {
          patch.labelIds = (await this.resolveLabels(teamKey, labels)).map((l) => l.id);
        }
        if (project !== undefined) {
          patch.projectId =
            project === null ? null : (await this.resolveProject(teamKey, project)).id;
        }
        if (specDocKey !== undefined) {
          patch.specDocKey = specDocKey === null ? null : parseDocKeyArg(specDocKey, "specDocKey");
        }
        if (docKeys !== undefined) {
          patch.docKeys = docKeys.map((value) => parseDocKeyArg(value, "docKeys"));
        }
        body.patch = patch;
      }
      let bodyOperationId: string | undefined;
      if (input.description !== undefined) {
        const description = input.description;
        bodyOperationId = description.operationId ?? newUuidV7();
        body.body = {
          operationId: bodyOperationId,
          baseRev: description.baseRev,
          content: resolveBodyInput(description, "description"),
        };
      }
      const result = await this.call<{ rev: number; bodyRev?: number }>("issues.update", body);
      return {
        ...result,
        operationId,
        ...(bodyOperationId === undefined ? {} : { bodyOperationId }),
      };
    },
  };

  // ---- attachments ----------------------------------------------------------------------------

  readonly attachments = {
    /**
     * An image, video or PDF named by an `attachment:<id>` link: its type, size, file name and a
     * signed URL to download the bytes (no key needed on that URL, so do not log it). Agents read
     * attachments; they never upload.
     */
    get: async (attachmentId: string): Promise<{ attachment: AttachmentView }> =>
      await this.call("attachments.get", { attachmentId }),
  };

  // ---- comments and leases --------------------------------------------------------------------

  readonly comments = {
    list: async (keyInput: string): Promise<{ comments: CommentView[] }> =>
      await this.call("comments.list", { key: parseIssueKeyArg(keyInput) }),

    create: async (
      keyInput: string,
      input: { body: string; parentCommentId?: string; operationId?: string },
    ): Promise<{ commentId: string } & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const result = await this.call<{ commentId: string }>("comments.create", {
        key: parseIssueKeyArg(keyInput),
        operationId,
        body: input.body,
        ...(input.parentCommentId === undefined ? {} : { parentCommentId: input.parentCommentId }),
      });
      return { ...result, operationId };
    },
  };

  readonly leases = {
    renew: async (
      keyInput: string,
      input: { leaseToken: string; ttlMinutes?: number; runUrl?: string; operationId?: string },
    ): Promise<{ lease: LeaseView } & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const { operationId: _o, ...rest } = input;
      const result = await this.call<{ lease: LeaseView }>("leases.renew", {
        key: parseIssueKeyArg(keyInput),
        operationId,
        ...rest,
      });
      return { ...result, operationId };
    },

    release: async (
      keyInput: string,
      input: { leaseToken: string; operationId?: string },
    ): Promise<{ lease: LeaseView } & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const result = await this.call<{ lease: LeaseView }>("leases.release", {
        key: parseIssueKeyArg(keyInput),
        operationId,
        leaseToken: input.leaseToken,
      });
      return { ...result, operationId };
    },
  };

  // ---- drafts ---------------------------------------------------------------------------------

  readonly drafts = {
    create: async (input: {
      changesetId: string;
      op: {
        opType: "create" | "update";
        targetKind: string;
        targetId: string;
        targetScopeKey: string;
        baseRev?: number;
        unknownBase?: boolean;
        patch: unknown;
      };
      name?: string;
      operationId?: string;
    }): Promise<{ changesetId: string; opCount: number } & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const { operationId: _o, ...rest } = input;
      const result = await this.call<{ changesetId: string; opCount: number }>("drafts.create", {
        operationId,
        ...rest,
      });
      return { ...result, operationId };
    },

    /**
     * Parks a document change as a proposal in the agent's changeset: a body update measured from
     * `baseBodyRev`, with the text it was written from (`baseContent`) so the reviewing member's
     * 3-way merge screen has all three sides. Nothing is published; the member (or a key with the
     * `publish` scope) does that.
     */
    proposeDocUpdate: async (input: {
      changesetId: string;
      doc: { id: string; scopeKey: string };
      baseBodyRev: number;
      content: ProseMirrorDoc;
      baseContent?: ProseMirrorDoc;
      patch?: { title?: string; tags?: string[]; icon?: string; status?: string };
      name?: string;
      operationId?: string;
    }): Promise<{ changesetId: string; opCount: number } & WithRequest> => {
      return await this.drafts.create({
        changesetId: input.changesetId,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.operationId === undefined ? {} : { operationId: input.operationId }),
        op: {
          opType: "update",
          targetKind: "doc",
          targetId: input.doc.id,
          targetScopeKey: input.doc.scopeKey,
          baseRev: input.baseBodyRev,
          patch: {
            ...input.patch,
            contentJson: JSON.stringify(input.content),
            ...(input.baseContent === undefined
              ? {}
              : { baseContentJson: JSON.stringify(input.baseContent) }),
          },
        },
      });
    },

    publish: async (input: {
      changesetId: string;
      operationId?: string;
    }): Promise<Json & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const result = await this.call<Json>("drafts.publish", {
        operationId,
        changesetId: input.changesetId,
      });
      return { ...result, operationId };
    },
  };

  // ---- statuses, labels, projects -------------------------------------------------------------

  readonly teams = {
    statuses: async (teamKey: string) =>
      await this.call<{ statuses: StatusRow[] }>("statuses.list", {
        teamKey: await this.resolveTeamKey(teamKey),
      }),
    labels: async (teamKey: string) =>
      await this.call<{ labels: LabelRow[] }>("labels.list", {
        teamKey: await this.resolveTeamKey(teamKey),
      }),
    projects: async (teamKey: string) =>
      await this.call<{ projects: ProjectRow[] }>("projects.list", {
        teamKey: await this.resolveTeamKey(teamKey),
      }),
    /**
     * Creates a team led by the key's delegator, who must be an owner or admin. Needs
     * `structure:write` on a key that is not limited to some teams.
     */
    create: async (input: {
      name: string;
      key: string;
      operationId?: string;
    }): Promise<TeamCreateResult & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const result = await this.call<TeamCreateResult>("teams.create", {
        operationId,
        name: input.name,
        key: input.key,
      });
      await this.clearContext();
      return { ...result, operationId };
    },
  };

  readonly labels = {
    /**
     * Creates a label in the team (`#808080` without a color). When the team or the workspace
     * already has one of that name the server returns it with `created: false`.
     */
    create: async (input: {
      teamKey: string;
      name: string;
      color?: string;
      operationId?: string;
    }): Promise<LabelCreateResult & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const teamKey = await this.resolveTeamKey(input.teamKey);
      const result = await this.call<LabelCreateResult>("labels.create", {
        operationId,
        teamKey,
        name: input.name,
        ...(input.color === undefined ? {} : { color: input.color }),
      });
      await this.clearContext();
      return { ...result, operationId };
    },
  };

  readonly projects = {
    /**
     * Creates a project in the team. When the team or the workspace already has one of that name the
     * server returns it with `created: false`.
     */
    create: async (input: {
      teamKey: string;
      name: string;
      operationId?: string;
    }): Promise<ProjectCreateResult & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const teamKey = await this.resolveTeamKey(input.teamKey);
      const result = await this.call<ProjectCreateResult>("projects.create", {
        operationId,
        teamKey,
        name: input.name,
      });
      await this.clearContext();
      return { ...result, operationId };
    },
  };

  readonly import = {
    /**
     * Records where up to 50 imported issues came from. `people` needs the `people:import` scope
     * and an owner or admin behind the key, or the server refuses the whole call.
     */
    record: async (input: {
      teamKey: string;
      source: "linear";
      issues: ImportedIssueInput[];
      people?: ImportedPersonInput[];
      operationId?: string;
    }): Promise<ImportRecordResult & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const teamKey = await this.resolveTeamKey(input.teamKey);
      const result = await this.call<ImportRecordResult>("import.record", {
        operationId,
        teamKey,
        importSource: input.source,
        issues: input.issues,
        ...(input.people === undefined ? {} : { people: input.people }),
      });
      return { ...result, operationId };
    },

    /** One page; call again with `cursor` until the answer has none. */
    people: async (input: {
      teamKey: string;
      cursor?: string;
    }): Promise<{ people: ImportedPerson[]; cursor?: string }> =>
      await this.call("import.people", {
        teamKey: await this.resolveTeamKey(input.teamKey),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      }),

    /** Fills empty assignees only. Also needs the `publish` scope. */
    assign: async (input: {
      teamKey: string;
      personId: string;
      memberId: string;
      cursor?: string;
      operationId?: string;
    }): Promise<ImportAssignResult & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const teamKey = await this.resolveTeamKey(input.teamKey);
      const result = await this.call<ImportAssignResult>("import.assign", {
        operationId,
        teamKey,
        personId: input.personId,
        memberId: input.memberId,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      });
      return { ...result, operationId };
    },

    forget: async (input: {
      teamKey: string;
      personId?: string;
      operationId?: string;
    }): Promise<ImportForgetResult & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const teamKey = await this.resolveTeamKey(input.teamKey);
      const result = await this.call<ImportForgetResult>("import.forget", {
        operationId,
        teamKey,
        ...(input.personId === undefined ? {} : { personId: input.personId }),
      });
      return { ...result, operationId };
    },
  };

  // ---- workflow -------------------------------------------------------------------------------

  readonly workflow = {
    get: async (input: { teamKey: string }): Promise<WorkflowShowResult> =>
      await this.call("workflow.get", { teamKey: await this.resolveTeamKey(input.teamKey) }),

    apply: async (input: {
      teamKey: string;
      document: WorkflowDocument;
      dryRun?: boolean;
    }): Promise<WorkflowApplyResult> => {
      const teamKey = await this.resolveTeamKey(input.teamKey);
      const result = await this.call<WorkflowApplyResult>("workflow.apply", {
        teamKey,
        document: input.document,
        ...(input.dryRun === true ? { dryRun: true } : {}),
      });
      if (input.dryRun !== true) await this.clearContext();
      return result;
    },
  };

  // ---- docs -----------------------------------------------------------------------------------

  readonly docs = {
    list: async (
      input: { teamKey?: string; scopeKey?: string; cursor?: string; limit?: number } = {},
    ): Promise<DocPage> => {
      const { teamKey, ...rest } = input;
      return await this.call("docs.list", {
        ...(teamKey === undefined ? {} : { teamKey: await this.resolveTeamKey(teamKey) }),
        ...rest,
      });
    },

    /** The document with its body also as Markdown (no frontmatter; empty when it has no body yet). */
    get: async (keyInput: string): Promise<DocDetail & { markdown: string }> => {
      const detail = await this.call<DocDetail>("docs.get", { key: parseDocKeyArg(keyInput) });
      return { ...detail, markdown: bodyToMarkdown(detail.content) };
    },

    create: async (input: {
      title: string;
      teamKey?: string;
      scopeKey?: string;
      folderId?: string;
      icon?: string;
      tags?: string[];
      status?: "draft" | "in_review" | "published" | "deprecated";
      markdown?: string;
      content?: ProseMirrorDoc;
      operationId?: string;
      docId?: string;
      bodyOperationId?: string;
    }): Promise<DocCreateResult & WithRequest & { bodyOperationId?: string }> => {
      const operationId = input.operationId ?? newUuidV7();
      const docId = input.docId ?? newUuidV7();
      const body: Json = { operationId, docId, title: input.title };
      if (input.teamKey !== undefined) body.teamKey = await this.resolveTeamKey(input.teamKey);
      for (const name of ["scopeKey", "folderId", "icon", "tags", "status"] as const) {
        if (has(input, name)) body[name] = input[name];
      }
      let bodyOperationId: string | undefined;
      if (input.markdown !== undefined || input.content !== undefined) {
        bodyOperationId = input.bodyOperationId ?? newUuidV7();
        body.body = { operationId: bodyOperationId, content: resolveBodyInput(input, "body") };
      }
      const result = await this.call<DocCreateResult>("docs.create", body);
      return {
        ...result,
        operationId,
        ...(bodyOperationId === undefined ? {} : { bodyOperationId }),
      };
    },

    update: async (
      keyInput: string,
      input: {
        operationId?: string;
        patch?: { title?: string; icon?: string | null; status?: string; tags?: string[] };
        body?: DocBodyWrite;
      },
    ): Promise<DocUpdateResult & WithRequest & { bodyOperationId?: string }> => {
      const key = parseDocKeyArg(keyInput);
      if (input.patch === undefined && input.body === undefined) {
        throw localError("Send a patch, a body, or both.", { field: "patch", reason: "missing" });
      }
      const operationId = input.operationId ?? newUuidV7();
      const body: Json = { key, operationId };
      if (input.patch !== undefined) body.patch = input.patch;
      let bodyOperationId: string | undefined;
      if (input.body !== undefined) {
        const write = input.body;
        bodyOperationId = write.operationId ?? newUuidV7();
        const sent: Json = {
          operationId: bodyOperationId,
          baseBodyRev: write.baseBodyRev,
          content: resolveBodyInput(write, "body"),
        };
        if (write.baseMarkdown !== undefined || write.baseContent !== undefined) {
          sent.baseContent = resolveBodyInput(
            { markdown: write.baseMarkdown, content: write.baseContent },
            "baseMarkdown",
          );
        }
        body.body = sent;
      }
      const result = await this.call<DocUpdateResult>("docs.update", body);
      return {
        ...result,
        operationId,
        ...(bodyOperationId === undefined ? {} : { bodyOperationId }),
      };
    },

    publish: async (
      keyInput: string,
      input: { teamKey?: string; toScopeKey?: string; folderId?: string; operationId?: string },
    ): Promise<{ rev: number; otEpoch: number } & WithRequest> => {
      const operationId = input.operationId ?? newUuidV7();
      const body: Json = { key: parseDocKeyArg(keyInput), operationId };
      if (input.teamKey !== undefined) body.teamKey = await this.resolveTeamKey(input.teamKey);
      if (input.toScopeKey !== undefined) body.toScopeKey = input.toScopeKey;
      if (input.folderId !== undefined) body.folderId = input.folderId;
      const result = await this.call<{ rev: number; otEpoch: number }>("docs.publish", body);
      return { ...result, operationId };
    },
  };
}
