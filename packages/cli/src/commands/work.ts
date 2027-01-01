import type { CommentView } from "@rumik/agent-sdk";
import type { Command, Ctx } from "../ctx";
import { usageError } from "../errors";
import { readBodyOption } from "../files";
import { fmtTime, indent } from "../format";
import { deleteSnapshot, readSnapshot, writeSnapshot } from "../session";

const keyArg = (ctx: Ctx) => ctx.client().issueKey(ctx.args[0] ?? "");

function renderComments(comments: CommentView[]): string {
  const live = comments.filter((comment) => comment.deletedAt === undefined);
  if (live.length === 0) return "No comments.";
  return live
    .map(
      (comment) =>
        `${comment.author.kind} ${comment.author.id}, ${fmtTime(comment.createdAt)}${comment.editedAt === undefined ? "" : " (edited)"} [${comment.id}]${comment.parentCommentId === undefined ? "" : ` reply to ${comment.parentCommentId}`}\n${indent(comment.body)}`,
    )
    .join("\n\n");
}

const commentsList: Command = {
  path: ["comments", "list"],
  summary: "List an issue's comments, oldest first.",
  usage: "comments list <KEY> [--json]",
  example: "rumik comments list CORE-11",
  options: {},
  positionals: ["KEY"],
  async run(ctx) {
    const { comments } = await ctx.client().comments.list(keyArg(ctx));
    ctx.print(
      { comments: comments.filter((c) => c.deletedAt === undefined) },
      renderComments(comments),
    );
  },
};

const commentsAdd: Command = {
  path: ["comments", "add"],
  summary: "Post a comment on an issue (needs the publish scope).",
  usage:
    "comments add <KEY> (--body <text> | --body-file <file>) [--reply-to <commentId>] [--json]",
  example: 'rumik comments add CORE-11 --body "Pushed the fix on core-11-login."',
  options: {
    body: { type: "string", placeholder: "text", description: "The comment text." },
    "body-file": {
      type: "string",
      placeholder: "file",
      description: "Read the comment from a file (- is stdin).",
    },
    "reply-to": { type: "string", placeholder: "commentId", description: "Reply to this comment." },
  },
  positionals: ["KEY"],
  async run(ctx) {
    const key = keyArg(ctx);
    const body = await readBodyOption(ctx);
    if (body === undefined || body.trim() === "") {
      throw usageError(
        'Missing the comment text. Example: rumik comments add CORE-11 --body "Done."',
        {
          field: "body",
        },
      );
    }
    const replyTo = ctx.opts.str("reply-to");
    const workspace = await ctx.workspace();
    const result = await ctx.client().comments.create(key, {
      body,
      ...(replyTo === undefined ? {} : { parentCommentId: replyTo }),
    });
    ctx.print(
      {
        key,
        commentId: result.commentId,
        operationId: result.operationId,
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      `Commented on ${key} [${result.commentId}] in ${workspace.slug}.`,
    );
  },
};

/** The lease token from `--lease-token`, else from the key's session snapshot. */
async function leaseTokenFor(ctx: Ctx, key: string): Promise<string> {
  const flag = ctx.opts.str("lease-token");
  if (flag !== undefined) return flag;
  const token = (await readSnapshot(ctx, key))?.leaseToken;
  if (token === undefined) {
    throw usageError(
      `No lease token for ${key}: there is no session snapshot with one. Run \`rumik issues start ${key}\` (which stores it) or pass --lease-token.`,
      { field: "lease-token", reason: "no_lease_token" },
    );
  }
  return token;
}

const renew: Command = {
  path: ["leases", "renew"],
  summary: "Extend the lease (sets the expiry to now plus the TTL, it does not add).",
  usage: "leases renew <KEY> [--ttl 15] [--run-url <url>] [--lease-token <t>] [--json]",
  example: "rumik leases renew CORE-11 --ttl 20",
  options: {
    ttl: { type: "string", placeholder: "minutes", description: "1 to 60 (default 15)." },
    "run-url": { type: "string", placeholder: "url", description: "Update the run link." },
    "lease-token": {
      type: "string",
      placeholder: "token",
      description: "Default: the snapshot's.",
    },
  },
  positionals: ["KEY"],
  async run(ctx) {
    const key = keyArg(ctx);
    const leaseToken = await leaseTokenFor(ctx, key);
    const ttlMinutes = ctx.opts.int("ttl", { min: 1, max: 60 });
    const runUrl = ctx.opts.str("run-url");
    const workspace = await ctx.workspace();
    const result = await ctx.client().leases.renew(key, {
      leaseToken,
      ...(ttlMinutes === undefined ? {} : { ttlMinutes }),
      ...(runUrl === undefined ? {} : { runUrl }),
    });
    const expiresAt = result.lease.holder?.expiresAt;
    const snapshot = await readSnapshot(ctx, key);
    if (snapshot !== null && expiresAt !== undefined) {
      await writeSnapshot(ctx, {
        ...snapshot,
        lease: { ...snapshot.lease, expiresAt, ...(runUrl === undefined ? {} : { runUrl }) },
      });
    }
    ctx.print(
      {
        key,
        lease: result.lease,
        operationId: result.operationId,
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      expiresAt === undefined
        ? `Renewed ${key} in ${workspace.slug}.`
        : `Renewed ${key} in ${workspace.slug}; the lease now ends ${fmtTime(expiresAt)}.`,
    );
  },
};

const release: Command = {
  path: ["leases", "release"],
  summary: "Release the lease and delete the session snapshot.",
  usage: "leases release <KEY> [--keep-snapshot] [--lease-token <t>] [--json]",
  example: "rumik leases release CORE-11",
  options: {
    "lease-token": {
      type: "string",
      placeholder: "token",
      description: "Default: the snapshot's.",
    },
    "keep-snapshot": {
      type: "boolean",
      description: "Keep .rumik/sessions/<workspace id>/<KEY>.json (for a later diff).",
    },
  },
  positionals: ["KEY"],
  async run(ctx) {
    const key = keyArg(ctx);
    const leaseToken = await leaseTokenFor(ctx, key);
    const workspace = await ctx.workspace();
    const result = await ctx.client().leases.release(key, { leaseToken });
    const removed = ctx.opts.bool("keep-snapshot") ? false : await deleteSnapshot(ctx, key);
    ctx.print(
      {
        key,
        released: true,
        snapshotDeleted: removed,
        operationId: result.operationId,
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      `Released ${key} in ${workspace.slug}.${removed ? " Session snapshot deleted." : ""}`,
    );
  },
};

const publish: Command = {
  path: ["drafts", "publish"],
  summary: "Publish a draft changeset your key created (needs the publish scope).",
  usage: "drafts publish <changesetId> [--json]",
  example: "rumik drafts publish 0192c7e0-1d2b-7000-8000-0123456789ab",
  options: {},
  positionals: ["changesetId"],
  async run(ctx) {
    const changesetId = (ctx.args[0] ?? "").trim();
    if (changesetId === "") throw usageError("Missing <changesetId>.", { field: "changesetId" });
    const workspace = await ctx.workspace();
    const result = await ctx.client().drafts.publish({ changesetId });
    ctx.print(
      { changesetId, ...result, workspace: { id: workspace.id, slug: workspace.slug } },
      `Published changeset ${changesetId} in ${workspace.slug}.`,
    );
  },
};

export const workCommands: Command[] = [commentsList, commentsAdd, renew, release, publish];
