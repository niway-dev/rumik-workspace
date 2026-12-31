import { RumikApiError } from "@rumik/agent-sdk";
import type { Command, Ctx } from "../ctx";
import { usageError } from "../errors";
import { readBodyOption } from "../files";
import { deleteSnapshot, requireSnapshot, type Snapshot } from "../session";
import {
  FIELD_TITLES,
  diffAgainstBaseline,
  fetchCurrent,
  type CurrentIssue,
  type IssueDiff,
} from "../tracking";
import { rebaseSnapshot } from "./issues";

/** What a person changed that this finish would write over or miss. */
function unseenChanges(diff: IssueDiff, wantedStatusId: string | undefined): string[] {
  const fields = diff.fields
    .filter(
      ({ field, after }) =>
        field !== "statusId" || (wantedStatusId !== undefined && after !== wantedStatusId),
    )
    .map(({ field }) => FIELD_TITLES[field]);
  const comments = [...diff.comments.added, ...diff.comments.edited].filter((row) => !row.own);
  return [
    ...fields,
    ...(diff.description.changed ? ["description"] : []),
    ...(comments.length === 0 ? [] : [`${comments.length} comment(s)`]),
  ];
}

function assertNothingUnseen(ctx: Ctx, key: string, unseen: string[], current: CurrentIssue): void {
  if (unseen.length === 0 || ctx.opts.bool("force")) return;
  throw new RumikApiError({
    code: "CONFLICT",
    status: 0,
    reason: "stale_snapshot",
    currentRev: current.read.issue.rev,
    message: `${key} changed since your snapshot (${unseen.join(", ")}); nothing was written. Run \`rumik issues diff ${key}\` to see what, then \`rumik issues diff ${key} --accept\` and finish again, or repeat with --force.`,
  });
}

/** The token to release with, or `null` when the lease already ended. Another agent's lease is a conflict. */
function heldToken(snapshot: Snapshot, current: CurrentIssue): string | null {
  const holder = current.read.lease?.holder ?? null;
  if (holder === null || snapshot.leaseToken === undefined) return null;
  if (
    holder.agentId !== undefined &&
    snapshot.agentId !== null &&
    holder.agentId !== snapshot.agentId
  ) {
    throw new RumikApiError({
      code: "CONFLICT",
      status: 0,
      reason: "leased",
      message: `${snapshot.key} is now held by ${holder.agentName ?? "another agent"}: your lease ended and they took it. Nothing was written.`,
    });
  }
  return snapshot.leaseToken;
}

const finish: Command = {
  path: ["issues", "finish"],
  summary:
    "End your work on an issue: set the status, comment, release the lease and delete the snapshot.",
  usage:
    "issues finish <KEY> [--status s] [--comment t | --comment-file f] [--body t | --body-file f] [--force] [--json]",
  example: 'rumik issues finish CORE-11 --status "In Review" --comment "Done in the linked PR."',
  options: {
    status: { type: "string", placeholder: "name", description: "The status to leave it in." },
    comment: { type: "string", placeholder: "text", description: "A closing comment." },
    "comment-file": {
      type: "string",
      placeholder: "file",
      description: "The closing comment from a file (- is stdin).",
    },
    body: { type: "string", placeholder: "markdown", description: "New description as Markdown." },
    "body-file": {
      type: "string",
      placeholder: "file",
      description: "New description from a file (- is stdin).",
    },
    force: { type: "boolean", description: "Finish even if people changed it since you started." },
  },
  positionals: ["KEY"],
  async run(ctx) {
    const client = ctx.client();
    const key = client.issueKey(ctx.args[0] ?? "");
    const snapshot = requireSnapshot(ctx.rt, key);
    if (ctx.opts.str("comment-file") === "-" && ctx.opts.str("body-file") === "-") {
      throw usageError("Only one of --comment-file and --body-file can read stdin.", {
        field: "comment-file",
      });
    }
    const comment = await readBodyOption(ctx, { text: "comment", file: "comment-file" });
    if (comment !== undefined && comment.trim() === "") {
      throw usageError("The comment is empty.", { field: "comment" });
    }
    const description = await readBodyOption(ctx);
    const statusName = ctx.opts.str("status");

    const current = await fetchCurrent(client, snapshot);
    const { issue } = current.read;
    const team = issue.scopeKey.slice("team:".length);
    const status =
      statusName === undefined ? undefined : await client.resolveStatus(team, statusName);
    const diff = diffAgainstBaseline(snapshot, current, ctx.rt.now());
    assertNothingUnseen(ctx, key, unseenChanges(diff, status?.id), current);
    const leaseToken = heldToken(snapshot, current);

    const moves = status !== undefined && status.id !== issue.statusId;
    const done: string[] = [];
    let commentId: string | undefined;
    let rev = issue.rev;
    let rebase: (() => Promise<void>) | undefined;
    try {
      if (moves || description !== undefined) {
        const result = await client.issues.update(key, {
          ...(moves ? { patch: { status: status.id }, teamKey: team } : {}),
          ...(description === undefined
            ? {}
            : {
                description: {
                  markdown: description,
                  baseRev: current.read.description?.bodyRev ?? 0,
                },
              }),
        });
        rev = result.rev;
        done.push("updated");
        rebase = () =>
          rebaseSnapshot(ctx, snapshot, {
            ...result,
            patched: moves ? ["statusId"] : [],
            descriptionMd: description,
          });
      }
      if (comment !== undefined) {
        commentId = (await client.comments.create(key, { body: comment })).commentId;
        done.push("commented");
      }
      if (leaseToken !== null) await client.leases.release(key, { leaseToken });
    } catch (error) {
      if (done.length > 0) {
        await rebase?.();
        ctx.note(
          `${key} was ${done.join(" and ")}, but a later step failed. Run \`rumik issues finish ${key}\` again with only what is missing.`,
        );
      }
      throw error;
    }
    if (leaseToken !== null) done.push("released");
    const snapshotDeleted = deleteSnapshot(ctx.rt, key);
    ctx.print(
      {
        key,
        rev,
        ...(status === undefined ? {} : { status: status.name }),
        ...(commentId === undefined ? {} : { commentId }),
        released: leaseToken !== null,
        snapshotDeleted,
      },
      `Finished ${key}${status === undefined ? "" : ` (${status.name})`}: ${done.length === 0 ? "nothing to write" : done.join(", ")}.${leaseToken === null ? " The lease had already ended." : ""}`,
    );
  },
};

export const finishCommands: Command[] = [finish];
