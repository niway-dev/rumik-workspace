import {
  RumikApiError,
  type CommentView,
  type IssueActivityEntry,
  type IssueView,
  type LinkedDoc,
  type RumikClient,
  type StatusCategory,
} from "@rumik/agent-sdk";
import type { Command, Ctx } from "../ctx";
import { findTeamElsewhere } from "../destination";
import { renderHunks } from "../diff";
import { usageError } from "../errors";
import { readBodyOption, readTextFile } from "../files";
import {
  PRIORITY_NAMES,
  fmtTime,
  indent,
  parsePriority,
  priorityName,
  table,
  truncate,
} from "../format";
import { metaLines, resolveMeta, type Meta } from "../meta";
import { loadNames, type NameBook } from "../names";
import {
  activeSessionOwner,
  assertSessionDirSafe,
  assertSessionFileWritable,
  readSnapshot,
  requireSnapshot,
  sessionPath,
  sessionRoot,
  writeSnapshot,
  type Snapshot,
  type TrackedField,
} from "../session";
import { resolveTeam } from "../link";
import { STATUS_CATEGORIES, missingFlag } from "../suggest";
import {
  FIELD_TITLES,
  describeValue,
  diffAgainstBaseline,
  docKeysOf,
  fetchCurrent,
  newSnapshot,
  rebaseAfterWrite,
  type IssueDiff,
  type IssueRead,
} from "../tracking";
import { relative } from "node:path";

const keyArg = (ctx: Ctx) => ctx.client().issueKey(ctx.args[0] ?? "");

function snapshotLabel(ctx: Ctx, key: string, workspaceId: string): string {
  const path = sessionPath(ctx.rt, key, workspaceId);
  return relative(ctx.rt.cwd, path) || path;
}

function parsePriorityFlag(ctx: Ctx): number | undefined {
  const raw = ctx.opts.str("priority");
  if (raw === undefined) return undefined;
  const value = parsePriority(raw);
  if (value === undefined) {
    throw usageError(
      `--priority "${raw}" is not valid. Valid values: ${PRIORITY_NAMES.join(", ")} (or 0 to 4).`,
      { field: "priority", options: [...PRIORITY_NAMES] },
    );
  }
  return value;
}

// ---- list -----------------------------------------------------------------------------------

const list: Command = {
  path: ["issues", "list"],
  summary: "List a team's issues in sort-key order.",
  usage:
    "issues list [--team <KEY>] [--status <name> | --status-category <c>] [--text <t>] [--limit N] [--cursor c | --all] [--json]",
  example: "rumik issues list --team CORE --status-category started",
  options: {
    team: {
      type: "string",
      placeholder: "KEY",
      description: "Team key (default: the linked team); the error lists the valid ones.",
    },
    status: {
      type: "string",
      placeholder: "name",
      description: "A status of the team; the error lists them.",
    },
    "status-category": {
      type: "string",
      placeholder: "category",
      description: `One of ${STATUS_CATEGORIES.join(", ")}.`,
    },
    text: {
      type: "string",
      placeholder: "text",
      description: "Match title text or exact issue key.",
    },
    limit: { type: "string", placeholder: "N", description: "Page size, 1 to 100 (default 50)." },
    cursor: {
      type: "string",
      placeholder: "cursor",
      description: "The nextCursor of the previous page.",
    },
    all: { type: "boolean", description: "Follow every page." },
  },
  positionals: [],
  async run(ctx) {
    const { team } = await resolveTeam(ctx, "rumik issues list --team CORE");
    const category = ctx.opts.oneOf("status-category", STATUS_CATEGORIES) as
      | StatusCategory
      | undefined;
    const statusName = ctx.opts.str("status");
    if (statusName !== undefined && category !== undefined) {
      throw usageError("Use --status or --status-category, not both.", { field: "status" });
    }
    const limit = ctx.opts.int("limit", { min: 1, max: 100 });
    const text = ctx.opts.str("text");
    if (ctx.opts.bool("all") && ctx.opts.has("cursor")) {
      throw usageError("Use --all or --cursor, not both.", { field: "cursor" });
    }
    const client = ctx.client();
    const statusId =
      statusName === undefined ? undefined : (await client.resolveStatus(team, statusName)).id;
    const issues = [];
    let cursor = ctx.opts.str("cursor");
    let next: string | null = null;
    do {
      const page = await client.issues.list({
        teamKey: team,
        ...(statusId === undefined ? {} : { statusId }),
        ...(category === undefined ? {} : { statusCategory: category }),
        ...(text === undefined ? {} : { text }),
        ...(limit === undefined ? {} : { limit }),
        ...(cursor === undefined ? {} : { cursor }),
      });
      issues.push(...page.issues);
      next = page.nextCursor;
      cursor = next ?? undefined;
    } while (ctx.opts.bool("all") && next !== null);
    const names = await loadNames(client);
    const rows = issues.map((issue) => [
      issue.key,
      names.status(issue.statusId),
      priorityName(issue.priority),
      truncate(issue.title, 80),
    ]);
    const lines = [
      rows.length > 0
        ? table(rows)
        : next === null
          ? "No issues match."
          : "No issues match on this page.",
    ];
    if (next !== null) lines.push(`More: rerun with --cursor ${next} (or --all).`);
    ctx.print({ issues, nextCursor: next }, lines.join("\n"));
  },
};

// ---- get ------------------------------------------------------------------------------------

const liveComments = (comments: CommentView[]): CommentView[] =>
  comments.filter((comment) => comment.deletedAt === undefined);

function commentLines(comments: CommentView[]): string {
  const live = liveComments(comments);
  if (live.length === 0) return "No comments.";
  return live
    .map(
      (comment) =>
        `- ${comment.author.kind} ${comment.author.id}, ${fmtTime(comment.createdAt)}${comment.editedAt === undefined ? "" : " (edited)"} [${comment.id}]\n${indent(comment.body, "  ")}`,
    )
    .join("\n");
}

function issueFacts(
  issue: IssueView,
  names: NameBook,
  { bodyRev, branchName, docs }: { bodyRev?: number; branchName?: string; docs?: LinkedDoc[] } = {},
): string[] {
  const keys = docKeysOf(docs);
  const linked = issue.docIds ?? [];
  const labels = issue.labelIds.map((id) => names.label(id));
  return [
    `${issue.key}  ${issue.title}`,
    `status: ${names.status(issue.statusId)} | priority: ${priorityName(issue.priority)} | rev ${issue.rev}${bodyRev === undefined ? "" : ` | body rev ${bodyRev}`}`,
    `labels: ${labels.join(", ") || "none"} | project: ${issue.projectId === undefined ? "none" : names.project(issue.projectId)}${issue.assigneeMemberId === undefined ? "" : ` | assignee: ${issue.assigneeMemberId}`}`,
    ...(branchName === undefined ? [] : [`branch: ${branchName}`]),
    ...(issue.specDocId === undefined
      ? []
      : [
          keys.has(issue.specDocId)
            ? `spec doc: ${keys.get(issue.specDocId)}`
            : `spec doc id: ${issue.specDocId}`,
        ]),
    ...(linked.length === 0
      ? []
      : [`linked docs: ${linked.map((id) => keys.get(id) ?? id).join(", ")}`]),
  ];
}

function issueHeader(read: IssueRead, names: NameBook): string {
  const { issue, lease } = read;
  const lines = issueFacts(issue, names, {
    bodyRev: read.description?.bodyRev ?? 0,
    branchName: read.branchName,
    ...(read.docs === undefined ? {} : { docs: read.docs }),
  });
  if (issue.archivedAt !== undefined) lines.push("archived");
  lines.push(
    lease?.holder
      ? `lease: ${lease.holder.agentName ?? "a member"} until ${fmtTime(lease.holder.expiresAt)}${lease.holder.runUrl === undefined ? "" : ` (${lease.holder.runUrl})`}`
      : "lease: none",
  );
  return lines.join("\n");
}

const descriptionValue = (read: IssueRead) =>
  read.description === null
    ? null
    : { markdown: read.descriptionMarkdown, bodyRev: read.description.bodyRev };

const linkedDocsValue = (read: IssueRead) => (read.docs === undefined ? {} : { docs: read.docs });

const descriptionText = (read: IssueRead): string =>
  read.descriptionMarkdown === null ? "(no description)" : read.descriptionMarkdown.trimEnd();

const get: Command = {
  path: ["issues", "get"],
  summary: "Show an issue: metadata, then the description as Markdown (never ProseMirror JSON).",
  usage: "issues get <KEY> [--md | --json] [--comments] [--track]",
  example: "rumik issues get CORE-11 --comments",
  options: {
    md: { type: "boolean", description: "Print only the description Markdown, nothing else." },
    comments: { type: "boolean", description: "Include the comments." },
    track: {
      type: "boolean",
      description:
        "Save a session snapshot (or move an existing one's baseline to what you just read).",
    },
  },
  positionals: ["KEY"],
  async run(ctx) {
    if (ctx.json && ctx.opts.bool("md")) {
      throw usageError("Use --md or --json, not both.", { field: "md" });
    }
    const client = ctx.client();
    const key = keyArg(ctx);
    const read = await client.issues.get(key);
    const needComments = ctx.opts.bool("comments") || ctx.opts.bool("track");
    const comments = needComments ? (await client.comments.list(key)).comments : [];

    if (ctx.opts.bool("track")) {
      const owner = await activeSessionOwner(ctx);
      const who = await client.context();
      const existing = await readSnapshot(ctx, key);
      const fresh = newSnapshot({
        read,
        comments,
        workspaceId: owner.workspaceId,
        url: owner.url,
        agentId: who.agent.id,
        now: ctx.rt.now(),
        branchName: read.branchName,
      });
      const saved: Snapshot = existing === null ? fresh : { ...existing, synced: fresh.synced };
      await writeSnapshot(ctx, saved);
      ctx.note(
        existing === null
          ? `Tracking ${key}: snapshot saved to ${snapshotLabel(ctx, key, owner.workspaceId)}.`
          : `Tracking ${key}: baseline of ${snapshotLabel(ctx, key, owner.workspaceId)} moved to rev ${read.issue.rev}.`,
      );
    }

    const markdown = read.descriptionMarkdown;
    if (ctx.opts.bool("md")) {
      ctx.print({ markdown }, markdown ?? "");
      return;
    }
    const names = await loadNames(client);
    const value = {
      issue: read.issue,
      lease: read.lease,
      branchName: read.branchName,
      description: descriptionValue(read),
      ...linkedDocsValue(read),
      ...(ctx.opts.bool("comments") ? { comments: liveComments(comments) } : {}),
    };
    const parts = [issueHeader(read, names), "", descriptionText(read)];
    if (ctx.opts.bool("comments")) parts.push("", "Comments", commentLines(comments));
    ctx.print(value, parts.join("\n"));
  },
};

// ---- create ---------------------------------------------------------------------------------

async function readCommentsFile(ctx: Ctx, path: string): Promise<string[]> {
  const raw = await readTextFile(ctx, path, "comments-file");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw usageError(
      `--comments-file: ${path} is not valid JSON; expected an array of strings or of {"body": "..."} objects.`,
      {
        field: "comments-file",
      },
    );
  }
  const bodies: string[] = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const body = typeof item === "string" ? item : (item as { body?: unknown } | null)?.body;
      if (typeof body !== "string" || body.trim() === "") {
        throw usageError(
          `--comments-file: every item must be a non-empty string or an object with a "body" string.`,
          {
            field: "comments-file",
          },
        );
      }
      bodies.push(body);
    }
    return bodies;
  }
  throw usageError(`--comments-file: ${path} must hold a JSON array.`, { field: "comments-file" });
}

const create: Command = {
  path: ["issues", "create"],
  summary: "Create an issue (a private draft when the key lacks the publish scope).",
  usage:
    "issues create [--team <KEY>] --title <t> [--status s] [--priority p] [--labels a,b] [--project p] [--spec DOC-3] [--docs DOC-4,DOC-5] [--body-file f.md | --body t] [--comments-file c.json] [--json]",
  example:
    'rumik issues create --team CORE --title "Fix login" --priority high --labels bug --body-file plan.md',
  options: {
    team: {
      type: "string",
      placeholder: "KEY",
      description: "Team key (default: the linked team).",
    },
    title: { type: "string", placeholder: "text", description: "Issue title (required)." },
    status: {
      type: "string",
      placeholder: "name",
      description: "A status of the team; the error lists them.",
    },
    priority: {
      type: "string",
      placeholder: "p",
      description: `${PRIORITY_NAMES.join(", ")} or 0 to 4.`,
    },
    labels: { type: "string", placeholder: "a,b", description: "Comma-separated label names." },
    project: {
      type: "string",
      placeholder: "name",
      description: 'A project of the team (default: the linked one; "" for none).',
    },
    spec: {
      type: "string",
      placeholder: "DOC-3",
      description: "Link a spec document: the one to read first.",
    },
    docs: {
      type: "string",
      placeholder: "DOC-4,DOC-5",
      description: "Link other documents (attachments), comma-separated.",
    },
    body: { type: "string", placeholder: "markdown", description: "Description as Markdown." },
    "body-file": {
      type: "string",
      placeholder: "file",
      description: "Description from a file (- is stdin).",
    },
    "comments-file": {
      type: "string",
      placeholder: "file",
      description: 'JSON array of comment strings (or {"body"} objects) to post after creating.',
    },
  },
  positionals: [],
  async run(ctx) {
    const { team, link } = await resolveTeam(
      ctx,
      'rumik issues create --team CORE --title "Fix login"',
    );
    const title = ctx.opts.str("title");
    if (title === undefined || title.trim() === "") {
      throw usageError(
        'Missing --title. Example: rumik issues create --team CORE --title "Fix login"',
        {
          field: "title",
        },
      );
    }
    const description = await readBodyOption(ctx);
    const priority = parsePriorityFlag(ctx);
    const commentsFile = ctx.opts.str("comments-file");
    const commentBodies =
      commentsFile === undefined ? [] : await readCommentsFile(ctx, commentsFile);
    const client = ctx.client();
    const workspace = await ctx.workspace();
    const status = ctx.opts.str("status");
    const labels = ctx.opts.csv("labels");
    const project = ctx.opts.str("project") ?? link?.project;
    const spec = ctx.opts.str("spec");
    const docs = ctx.opts.csv("docs");
    const result = await client.issues.create({
      teamKey: team,
      title: title.trim(),
      ...(status === undefined ? {} : { status }),
      ...(priority === undefined ? {} : { priority }),
      ...(labels === undefined ? {} : { labels }),
      ...(project === undefined || project.trim() === "" ? {} : { project }),
      ...(spec === undefined ? {} : { specDocKey: spec }),
      ...(docs === undefined ? {} : { docKeys: docs }),
      ...(description === undefined ? {} : { description }),
    });

    const posted: { commentId: string; operationId: string }[] = [];
    if (commentBodies.length > 0) {
      if (result.draft) {
        ctx.note(
          `The issue is a draft, so its ${commentBodies.length} comment(s) were not posted. Publish it (rumik drafts publish ${result.changesetId}), then add them with rumik comments add.`,
        );
      } else {
        for (const [index, body] of commentBodies.entries()) {
          try {
            const comment = await client.comments.create(result.key, { body });
            posted.push({ commentId: comment.commentId, operationId: comment.operationId });
          } catch (error) {
            ctx.note(
              `${result.key} was created; comment ${index + 1} of ${commentBodies.length} failed, so ${posted.length} were posted.`,
            );
            throw error;
          }
        }
      }
    }
    const workspaceValue = { id: workspace.id, slug: workspace.slug };
    const value = result.draft
      ? {
          draft: true,
          changesetId: result.changesetId,
          issueId: result.issueId,
          operationId: result.operationId,
          comments: posted,
          workspace: workspaceValue,
        }
      : {
          draft: false,
          key: result.key,
          issueId: result.issueId,
          number: result.number,
          operationId: result.operationId,
          comments: posted,
          workspace: workspaceValue,
        };
    ctx.print(
      value,
      result.draft
        ? `Created a private draft in ${workspace.slug} (changeset ${result.changesetId}); the key lacks the publish scope.\nPublish it with: rumik drafts publish ${result.changesetId}`
        : `Created ${result.key}${posted.length === 0 ? "" : ` with ${posted.length} comment(s)`} in ${workspace.slug}.\nNext: rumik issues start ${result.key}`,
    );
  },
};

// Never throw here, the write is done: docs/features/cli.md (How it works).
export async function rebaseSnapshot(
  ctx: Ctx,
  snapshot: Snapshot,
  write: {
    rev: number;
    bodyRev?: number | undefined;
    descriptionMd: string | undefined;
    patched: TrackedField[];
  },
): Promise<void> {
  const { key } = snapshot;
  try {
    const fresh = await ctx.client().issues.get(key);
    await writeSnapshot(
      ctx,
      rebaseAfterWrite(snapshot, {
        rev: write.rev,
        bodyRev: write.bodyRev,
        ...(write.descriptionMd === undefined
          ? {}
          : { descriptionMd: fresh.descriptionMarkdown ?? write.descriptionMd }),
        patched: write.patched,
        issue: fresh.issue,
        now: ctx.rt.now(),
      }),
    );
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).replace(/[.\s]+$/, "");
    ctx.note(
      `Updated ${key} at rev ${write.rev}, but refreshing its snapshot failed: ${reason}. Run \`rumik issues diff ${key} --accept\` to complete it.`,
    );
  }
}

// ---- update ---------------------------------------------------------------------------------

const update: Command = {
  path: ["issues", "update"],
  summary: "Change fields or the description; refuses when the issue moved since your snapshot.",
  usage:
    "issues update <KEY> [--title t] [--status s] [--priority p] [--labels a,b] [--project p] [--spec DOC-3 | --clear-spec] [--docs DOC-4,DOC-5 | --clear-docs] [--body-file f.md | --body t] [--base-rev N] [--force] [--json]",
  example: 'rumik issues update CORE-11 --status "In Review" --body-file description.md',
  options: {
    title: { type: "string", placeholder: "text", description: "New title." },
    status: {
      type: "string",
      placeholder: "name",
      description: "A status of the issue's team; the error lists them.",
    },
    priority: {
      type: "string",
      placeholder: "p",
      description: `${PRIORITY_NAMES.join(", ")} or 0 to 4.`,
    },
    labels: { type: "string", placeholder: "a,b", description: "Replace the labels." },
    project: { type: "string", placeholder: "name", description: "Set the project." },
    spec: {
      type: "string",
      placeholder: "DOC-3",
      description: "Link a spec document: the one to read first.",
    },
    "clear-spec": { type: "boolean", description: "Remove the spec link." },
    docs: {
      type: "string",
      placeholder: "DOC-4,DOC-5",
      description: "Replace the other linked documents (attachments).",
    },
    "clear-docs": { type: "boolean", description: "Remove every linked document but the spec." },
    body: { type: "string", placeholder: "markdown", description: "New description as Markdown." },
    "body-file": {
      type: "string",
      placeholder: "file",
      description: "New description from a file (- is stdin).",
    },
    "base-rev": {
      type: "string",
      placeholder: "N",
      description:
        "The description revision you edited from (default: the snapshot's, else the current one).",
    },
    force: { type: "boolean", description: "Write even if the issue changed since your snapshot." },
  },
  positionals: ["KEY"],
  async run(ctx) {
    const client = ctx.client();
    const key = keyArg(ctx);
    const description = await readBodyOption(ctx);
    const priority = parsePriorityFlag(ctx);
    const title = ctx.opts.str("title");
    const status = ctx.opts.str("status");
    const labels = ctx.opts.csv("labels");
    const project = ctx.opts.str("project");
    const spec = ctx.opts.str("spec");
    const clearSpec = ctx.opts.bool("clear-spec");
    if (spec !== undefined && clearSpec) {
      throw usageError("Use --spec or --clear-spec, not both.", { field: "spec" });
    }
    const docs = ctx.opts.csv("docs");
    const clearDocs = ctx.opts.bool("clear-docs");
    if (docs !== undefined && clearDocs) {
      throw usageError("Use --docs or --clear-docs, not both.", { field: "docs" });
    }
    const patch = {
      ...(title === undefined ? {} : { title }),
      ...(status === undefined ? {} : { status }),
      ...(priority === undefined ? {} : { priority }),
      ...(labels === undefined ? {} : { labels }),
      ...(project === undefined ? {} : { project }),
      ...(spec === undefined ? {} : { specDocKey: spec }),
      ...(clearSpec ? { specDocKey: null } : {}),
      ...(docs === undefined ? {} : { docKeys: docs }),
      ...(clearDocs ? { docKeys: [] } : {}),
    };
    if (Object.keys(patch).length === 0 && description === undefined) {
      throw usageError(
        "Nothing to update. Pass at least one of --title, --status, --priority, --labels, --project, --spec, --clear-spec, --docs, --clear-docs, --body or --body-file.",
      );
    }

    const workspace = await ctx.workspace();
    const snapshot = await readSnapshot(ctx, key);
    const force = ctx.opts.bool("force");
    const explicitBase = ctx.opts.int("base-rev", { min: 0 });
    let baseRev = explicitBase;
    if (
      (snapshot !== null && !force) ||
      (description !== undefined && explicitBase === undefined)
    ) {
      const current = await client.issues.get(key);
      const currentBody = current.description?.bodyRev ?? 0;
      if (snapshot !== null && !force) {
        const moved: string[] = [];
        if (current.issue.rev !== snapshot.synced.rev) {
          moved.push(`rev ${snapshot.synced.rev} to ${current.issue.rev}`);
        }
        if (currentBody !== snapshot.synced.bodyRev) {
          moved.push(`body rev ${snapshot.synced.bodyRev} to ${currentBody}`);
        }
        if (moved.length > 0) {
          throw new RumikApiError({
            code: "CONFLICT",
            status: 0,
            reason: "stale_snapshot",
            currentRev: current.issue.rev,
            message: `${key} changed since your snapshot (${moved.join(", ")}). Run \`rumik issues diff ${key}\` to see what, then repeat with --force to write over it.`,
          });
        }
      }
      if (description !== undefined && baseRev === undefined) {
        baseRev = snapshot !== null && !force ? snapshot.synced.bodyRev : currentBody;
        if (snapshot === null) {
          ctx.note(
            `No snapshot for ${key}: the description is written against its current revision ${baseRev}.`,
          );
        }
      }
    }

    const result = await client.issues.update(key, {
      ...(Object.keys(patch).length === 0 ? {} : { patch }),
      ...(description === undefined
        ? {}
        : { description: { markdown: description, baseRev: baseRev ?? 0 } }),
    });

    if (snapshot !== null) {
      const patched: TrackedField[] = [];
      if (title !== undefined) patched.push("title");
      if (status !== undefined) patched.push("statusId");
      if (priority !== undefined) patched.push("priority");
      if (labels !== undefined) patched.push("labelIds");
      if (project !== undefined) patched.push("projectId");
      if (spec !== undefined || clearSpec) patched.push("specDocId");
      if (docs !== undefined || clearDocs) patched.push("docIds");
      await rebaseSnapshot(ctx, snapshot, { ...result, patched, descriptionMd: description });
    }
    ctx.print(
      {
        key,
        rev: result.rev,
        ...(result.bodyRev === undefined ? {} : { bodyRev: result.bodyRev }),
        operationId: result.operationId,
        ...(result.bodyOperationId === undefined
          ? {}
          : { bodyOperationId: result.bodyOperationId }),
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      `Updated ${key} (rev ${result.rev}${result.bodyRev === undefined ? "" : `, body rev ${result.bodyRev}`}) in ${workspace.slug}.`,
    );
  },
};

// ---- start ----------------------------------------------------------------------------------

type StartedContent = { read: IssueRead; comments: CommentView[] } | null;

type StartRequest = { ttlMinutes?: number; runUrl?: string; ifStatusId?: string };

async function startAndSave(ctx: Ctx, key: string, request: StartRequest) {
  const client = ctx.client();
  const { ttlMinutes, runUrl, ifStatusId } = request;
  // Keep this order: docs/features/cli.md.
  const owner = await activeSessionOwner(ctx);
  const workspace = await ctx.workspace();
  assertSessionDirSafe(ctx.rt, owner.workspaceId);
  assertSessionFileWritable(ctx.rt, key, owner);
  const started = await client.issues.start(key, {
    ...(ttlMinutes === undefined ? {} : { ttlMinutes }),
    ...(runUrl === undefined ? {} : { runUrl }),
    ...(ifStatusId === undefined ? {} : { ifStatusId }),
  });
  // Persist the token and the state `start` returned before anything else can fail: a lost
  // token would leave the lease claimed with no way to renew, release or write under it.
  const agentId = await agentIdOf(ctx);
  const expiresAt = started.lease.holder?.expiresAt ?? ctx.rt.now() + (ttlMinutes ?? 15) * 60_000;
  const leaseInfo = { expiresAt, ...(runUrl === undefined ? {} : { runUrl }) };
  const snapshotOf = (read: IssueRead, comments: CommentView[]) =>
    newSnapshot({
      read,
      comments,
      workspaceId: owner.workspaceId,
      url: owner.url,
      agentId,
      now: ctx.rt.now(),
      branchName: started.branchName,
      leaseToken: started.leaseToken,
      lease: leaseInfo,
    });
  const minimal: IssueRead = {
    issue: started.issue,
    lease: started.lease,
    description: null,
    branchName: started.branchName,
    descriptionMarkdown: null,
  };
  await writeSnapshot(ctx, snapshotOf(minimal, []));
  // The enriched snapshot is taken after the start, so its baseline already includes the move
  // to started. A failure here leaves the minimal snapshot (and the token) on disk.
  let content: StartedContent = null;
  try {
    const read = await client.issues.get(key);
    const comments = (await client.comments.list(key)).comments;
    await writeSnapshot(ctx, snapshotOf(read, comments));
    content = { read, comments };
  } catch (error) {
    if (!(error instanceof RumikApiError) || error.code !== "FORBIDDEN") {
      ctx.note(
        `Started ${key} and saved its lease token, but reading it back failed; run \`rumik issues diff ${key} --accept\` to complete the snapshot.`,
      );
      throw error;
    }
    ctx.note(
      "The key cannot read (no read scope), so the snapshot has no description or comments; `issues diff` will be limited.",
    );
  }
  return { key, started, expiresAt, leaseInfo, content, workspace };
}

async function printStarted(
  ctx: Ctx,
  outcome: Awaited<ReturnType<typeof startAndSave>>,
  meta?: Meta,
): Promise<void> {
  const { key, started, expiresAt, leaseInfo, content, workspace } = outcome;
  const names = await loadNames(ctx.client());
  const status = names.status(started.issue.statusId);
  ctx.print(
    {
      ...meta,
      ...(meta === undefined ? { workspace: { id: workspace.id, slug: workspace.slug } } : {}),
      key,
      status,
      issue: started.issue,
      branchName: started.branchName,
      lease: leaseInfo,
      operationId: started.operationId,
      snapshot: relative(sessionRoot(ctx.rt), sessionPath(ctx.rt, key, workspace.id)),
      ...(content === null
        ? {}
        : {
            description: descriptionValue(content.read),
            ...linkedDocsValue(content.read),
            comments: liveComments(content.comments),
          }),
    },
    [
      ...(meta === undefined ? [] : [...metaLines(meta), ""]),
      `Started ${key} (${status}) in ${workspace.slug}. Branch: ${started.branchName}`,
      `Lease until ${fmtTime(expiresAt)}; renew with: rumik leases renew ${key}`,
      `Snapshot: ${snapshotLabel(ctx, key, workspace.id)}. Before you write back, run: rumik issues diff ${key}`,
      "",
      ...(content === null
        ? [
            ...issueFacts(started.issue, names),
            "",
            "(description and comments not read: the key has no read scope)",
          ]
        : [
            ...issueFacts(content.read.issue, names, {
              bodyRev: content.read.description?.bodyRev ?? 0,
              ...(content.read.docs === undefined ? {} : { docs: content.read.docs }),
            }),
            "",
            descriptionText(content.read),
            "",
            "Comments",
            commentLines(content.comments),
          ]),
    ].join("\n"),
  );
}

const start: Command = {
  path: ["issues", "start"],
  summary:
    "Claim the lease, start the issue, save the session snapshot and print the issue with its comments.",
  usage: "issues start <KEY> [--ttl 15] [--run-url <url>] [--json]",
  example: "rumik issues start CORE-11 --ttl 30 --run-url https://ci.example.com/run/42",
  options: {
    ttl: {
      type: "string",
      placeholder: "minutes",
      description: "Lease length, 1 to 60 (default 15).",
    },
    "run-url": {
      type: "string",
      placeholder: "url",
      description: "A link to this run, shown on the lease chip.",
    },
  },
  positionals: ["KEY"],
  async run(ctx) {
    const key = keyArg(ctx);
    const ttlMinutes = ctx.opts.int("ttl", { min: 1, max: 60 });
    const runUrl = ctx.opts.str("run-url");
    const outcome = await startAndSave(ctx, key, {
      ...(ttlMinutes === undefined ? {} : { ttlMinutes }),
      ...(runUrl === undefined ? {} : { runUrl }),
    });
    await printStarted(ctx, outcome);
  },
};

// ---- next -----------------------------------------------------------------------------------

async function resolveQueue(ctx: Ctx, teamInput: string, statusInput: string) {
  const client = ctx.client();
  try {
    const teamKey = await client.resolveTeamKey(teamInput);
    const status = await client.resolveStatus(teamKey, statusInput);
    return { teamKey, status };
  } catch (error) {
    if (
      error instanceof RumikApiError &&
      error.reason === "unknown_name" &&
      error.field === "teamKey"
    ) {
      const elsewhere = await findTeamElsewhere(
        ctx.rt,
        ctx.resolution?.creds?.profile ?? null,
        teamInput,
      );
      if (elsewhere !== null) throw elsewhere;
      await client.call("issues.list", { teamKey: teamInput.trim().toUpperCase() });
    }
    throw error;
  }
}

const priorityRank = (priority: number | undefined): number =>
  priority !== undefined && priority >= 1 && priority <= 4 ? priority : 5;

async function queueInStatus(
  client: ReturnType<Ctx["client"]>,
  teamKey: string,
  statusId: string,
): Promise<IssueView[]> {
  const issues: IssueView[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.issues.list({
      teamKey,
      statusId,
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    issues.push(...page.issues);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return issues.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));
}

function printEmptyQueue(ctx: Ctx, meta: Meta): void {
  ctx.print({ ...meta, issue: null }, [...metaLines(meta), "", "No issues ready."].join("\n"));
}

const next: Command = {
  path: ["issues", "next"],
  summary:
    "Show the next unleased issue in a status queue; --start claims it and prints its comments too.",
  usage:
    "issues next [--team <KEY>] [--status <name>] [--start] [--ttl 15] [--run-url <url>] [--json]",
  example: 'rumik issues next --team CORE --status "Ready for Agent work" --start',
  options: {
    team: {
      type: "string",
      placeholder: "KEY",
      description: "Team key (default: the linked team); the error lists the valid ones.",
    },
    status: {
      type: "string",
      placeholder: "name",
      description: "The queue status (default: the linked queue); the error lists them.",
    },
    start: { type: "boolean", description: "Claim the lease and start the issue." },
    ttl: {
      type: "string",
      placeholder: "minutes",
      description: "With --start: lease length, 1 to 60 (default 15).",
    },
    "run-url": {
      type: "string",
      placeholder: "url",
      description: "With --start: a link to this run, shown on the lease chip.",
    },
  },
  positionals: [],
  async run(ctx) {
    const example = 'rumik issues next --team CORE --status "Ready for Agent work" --start';
    const { team: teamInput, link } = await resolveTeam(ctx, example);
    const statusInput = ctx.opts.str("status") ?? link?.queue;
    const client = ctx.client();
    if (statusInput === undefined || statusInput.trim() === "") {
      await client.resolveTeamKey(teamInput);
      throw await missingFlag(ctx, "status", example);
    }
    const withStart = ctx.opts.bool("start");
    const ttlMinutes = ctx.opts.int("ttl", { min: 1, max: 60 });
    const runUrl = ctx.opts.str("run-url");
    const { teamKey, status } = await resolveQueue(ctx, teamInput, statusInput);
    if (withStart && status.category !== "backlog" && status.category !== "unstarted") {
      throw usageError(
        `--status "${status.name}" is a ${status.category} status; --start needs a backlog or unstarted status because issues.start only moves issues out of those.`,
        { field: "status", reason: "queue_category" },
      );
    }
    const meta = await resolveMeta(ctx, teamInput);
    const queue = await queueInStatus(client, teamKey, status.id);
    if (!withStart) {
      const names = await loadNames(client);
      for (const candidate of queue) {
        const read = await client.issues.get(candidate.key);
        if (read.lease !== null || read.issue.statusId !== status.id) continue;
        if (read.issue.archivedAt !== undefined) continue;
        ctx.print(
          {
            ...meta,
            issue: read.issue,
            lease: read.lease,
            branchName: read.branchName,
            description: descriptionValue(read),
            ...linkedDocsValue(read),
          },
          [...metaLines(meta), "", issueHeader(read, names), "", descriptionText(read)].join("\n"),
        );
        return;
      }
      printEmptyQueue(ctx, meta);
      return;
    }
    for (const candidate of queue) {
      let outcome;
      try {
        outcome = await startAndSave(ctx, candidate.key, {
          ...(ttlMinutes === undefined ? {} : { ttlMinutes }),
          ...(runUrl === undefined ? {} : { runUrl }),
          ifStatusId: status.id,
        });
      } catch (error) {
        if (
          error instanceof RumikApiError &&
          error.code === "CONFLICT" &&
          (error.reason === "leased" || error.reason === "status" || error.reason === "archived")
        ) {
          continue;
        }
        throw error;
      }
      await printStarted(ctx, outcome, meta);
      return;
    }
    printEmptyQueue(ctx, meta);
  },
};

async function agentIdOf(ctx: Ctx): Promise<string | null> {
  try {
    return (await ctx.client().context()).agent.id;
  } catch {
    try {
      return (await ctx.client().whoami()).agent.id;
    } catch {
      return null;
    }
  }
}

// ---- diff -----------------------------------------------------------------------------------

function docIdsIn(entries: Iterable<readonly [string, unknown]>): string[] {
  return [...entries].flatMap(([field, value]) =>
    field === "docIds" || field === "specDocId"
      ? [value].flat().filter((id): id is string => typeof id === "string")
      : [],
  );
}

// See docs/features/cli.md (document ids in `diff` and `history`).
async function docKeysFor(
  client: RumikClient,
  ids: readonly string[],
  known: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, string>> {
  const keys = new Map(known);
  const missing = new Set(ids.filter((id) => !keys.has(id)));
  let cursor: string | undefined;
  while (missing.size > 0) {
    const page = await client.docs.list({
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const doc of page.docs) if (missing.delete(doc.id)) keys.set(doc.id, doc.key);
    if (page.nextCursor === null) break;
    cursor = page.nextCursor;
  }
  return keys;
}

function renderDiff(diff: IssueDiff, names: NameBook, docKeys: Map<string, string>): string {
  if (!diff.changed) {
    return `${diff.key}: no changes since the session baseline (rev ${diff.rev.from}).`;
  }
  const lines = [
    `${diff.key}: changed since the session baseline (rev ${diff.rev.from} to ${diff.rev.to}${diff.bodyRev.from === diff.bodyRev.to ? "" : `, body rev ${diff.bodyRev.from} to ${diff.bodyRev.to}`})`,
  ];
  if (diff.fields.length > 0) {
    lines.push("", "Fields");
    for (const change of diff.fields) {
      const who =
        change.by === undefined || change.at === undefined
          ? ""
          : `  by ${change.by.name} (${change.by.kind}) at ${fmtTime(change.at)}`;
      lines.push(
        `  ${FIELD_TITLES[change.field]}: ${describeValue(change.field, change.before, names, docKeys)} -> ${describeValue(change.field, change.after, names, docKeys)}${who}`,
      );
    }
  }
  if (diff.description.changed) {
    lines.push("", "Description", renderHunks(diff.description.hunks));
  }
  const visible = [...diff.comments.added, ...diff.comments.edited].filter((c) => !c.own);
  if (visible.length > 0 || diff.comments.deleted.length > 0) {
    lines.push("", "Comments");
    for (const comment of diff.comments.added.filter((c) => !c.own)) {
      lines.push(
        `  new, ${comment.author.kind} ${comment.author.id}, ${fmtTime(comment.createdAt)} [${comment.id}]`,
        indent(comment.body, "    "),
      );
    }
    for (const comment of diff.comments.edited.filter((c) => !c.own)) {
      lines.push(
        `  edited, ${comment.author.kind} ${comment.author.id}, ${fmtTime(comment.editedAt ?? comment.createdAt)} [${comment.id}]`,
        indent(comment.body, "    "),
      );
    }
    for (const id of diff.comments.deleted) lines.push(`  deleted [${id}]`);
  }
  if (diff.lease !== null) {
    lines.push(
      "",
      `Lease: ${diff.lease.expired ? "expired" : "held"}, ends ${fmtTime(diff.lease.expiresAt)}`,
    );
  }
  if (diff.activity.truncated) {
    lines.push(
      "",
      "More than 200 operations happened since the baseline; the activity list is the newest 200.",
    );
  }
  return lines.join("\n");
}

const diff: Command = {
  path: ["issues", "diff"],
  summary:
    "Show what changed on the issue since your session snapshot: fields, description, comments.",
  usage: "issues diff <KEY> [--accept] [--json]",
  example: "rumik issues diff CORE-11",
  options: {
    accept: {
      type: "boolean",
      description: "After showing it, move the baseline to the current state.",
    },
  },
  positionals: ["KEY"],
  async run(ctx) {
    const client = ctx.client();
    const key = keyArg(ctx);
    const snapshot = await requireSnapshot(ctx, key);
    const current = await fetchCurrent(client, snapshot);
    const result = diffAgainstBaseline(snapshot, current, ctx.rt.now());
    const names = await loadNames(client);
    const changedDocIds = docIdsIn(
      result.fields.flatMap((change) => [
        [change.field, change.before] as const,
        [change.field, change.after] as const,
      ]),
    );
    const docKeys = await docKeysFor(
      client,
      ctx.json ? [] : changedDocIds,
      docKeysOf(current.read.docs),
    );
    // Accept before printing, so a failed write never leaves a printed result behind.
    if (ctx.opts.bool("accept")) {
      const fresh = newSnapshot({
        read: current.read,
        comments: current.comments,
        workspaceId: snapshot.workspaceId,
        url: snapshot.url,
        agentId: snapshot.agentId,
        now: ctx.rt.now(),
        branchName: snapshot.branchName,
      });
      await writeSnapshot(ctx, { ...snapshot, synced: fresh.synced });
      ctx.note(`Baseline of ${key} moved to rev ${current.read.issue.rev}.`);
    }
    ctx.print(result, renderDiff(result, names, docKeys));
  },
};

// ---- history --------------------------------------------------------------------------------

function describePatch(
  patch: Record<string, unknown>,
  names: NameBook,
  docKeys: ReadonlyMap<string, string>,
): string {
  return Object.keys(patch)
    .sort()
    .map((name) => {
      const value = patch[name];
      if (name in FIELD_TITLES) {
        const field = name as TrackedField;
        return `${FIELD_TITLES[field]}: ${describeValue(field, value, names, docKeys)}`;
      }
      return `${name}: ${truncate(typeof value === "string" ? value : JSON.stringify(value), 60)}`;
    })
    .join("; ");
}

function historyLine(
  entry: IssueActivityEntry,
  names: NameBook,
  docKeys: ReadonlyMap<string, string>,
): string {
  const onBehalf = entry.onBehalfOf === undefined ? "" : ` for ${entry.onBehalfOf.name}`;
  return `r${entry.rev}  ${fmtTime(entry.createdAt)}  ${entry.kind}  ${entry.actor.name} (${entry.actor.kind})${onBehalf}${Object.keys(entry.patch).length === 0 ? "" : `\n    ${describePatch(entry.patch, names, docKeys)}`}`;
}

const history: Command = {
  path: ["issues", "history"],
  summary: "Recent operations on an issue, newest first, with who did what.",
  usage: "issues history <KEY> [--since-rev N | --since-snapshot] [--limit 20] [--json]",
  example: "rumik issues history CORE-11 --limit 10",
  options: {
    "since-rev": {
      type: "string",
      placeholder: "N",
      description: "Only operations after this revision.",
    },
    "since-snapshot": {
      type: "boolean",
      description: "Only operations after your snapshot's baseline revision.",
    },
    limit: { type: "string", placeholder: "N", description: "1 to 200 (default 20)." },
  },
  positionals: ["KEY"],
  async run(ctx) {
    const client = ctx.client();
    const key = keyArg(ctx);
    if (ctx.opts.has("since-rev") && ctx.opts.bool("since-snapshot")) {
      throw usageError("Use --since-rev or --since-snapshot, not both.", { field: "since-rev" });
    }
    let sinceRev = ctx.opts.int("since-rev", { min: 0 });
    if (ctx.opts.bool("since-snapshot")) {
      const snapshot = await requireSnapshot(ctx, key);
      sinceRev = snapshot.synced.activityFrom ?? snapshot.synced.rev;
    }
    const limit = ctx.opts.int("limit", { min: 1, max: 200 }) ?? 20;
    const result = await client.issues.activity(key, {
      ...(sinceRev === undefined ? {} : { sinceRev }),
      limit,
    });
    const names = await loadNames(client);
    const docKeys = await docKeysFor(
      client,
      ctx.json ? [] : docIdsIn(result.activity.flatMap((entry) => Object.entries(entry.patch))),
    );
    const lines =
      result.activity.length === 0
        ? [`No operations on ${key}${sinceRev === undefined ? "" : ` after rev ${sinceRev}`}.`]
        : result.activity.map((entry) => historyLine(entry, names, docKeys));
    if (result.truncated) {
      lines.push(
        `More happened than the ${limit} shown (newest first). Raise --limit (up to 200).`,
      );
    }
    ctx.print(result, lines.join("\n"));
  },
};

export const issueCommands: Command[] = [list, get, create, update, start, next, diff, history];
