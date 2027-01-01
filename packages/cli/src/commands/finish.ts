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

function unseenChanges(diff: IssueDiff, wantedStatusId: string | undefined): string[] {
  const fields = diff.fields
    .filter(
      ({ field, after }) =>
        field !== "statusId" || (wantedStatusId !== undefined && after !== wantedStatusId),
    )
    .map(({ field }) => FIELD_TITLES[field]);
  const comments =
    [...diff.comments.added, ...diff.comments.edited].filter((row) => !row.own).length +
    diff.comments.deleted.length;
  return [
    ...fields,
    ...(diff.description.changed ? ["description"] : []),
    ...(comments === 0 ? [] : [`${comments} comment(s)`]),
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

// See docs/features/cli.md (Decisions, issues finish).
function heldToken(snapshot: Snapshot, current: CurrentIssue): string | null {
  const holder = current.read.lease?.holder ?? null;
  if (holder === null) return null;
  if (
    holder.agentId !== undefined &&
    snapshot.agentId !== null &&
    holder.agentId !== snapshot.agentId
  ) {
    throw new RumikApiError({
      code: "CONFLICT",
      status: 0,
      reason: "leased",
      message: `${snapshot.key} is now held by ${holder.agentName ?? "another agent"}. Nothing was written.`,
    });
  }
  return snapshot.leaseToken ?? null;
}

async function release(ctx: Ctx, key: string, leaseToken: string): Promise<boolean> {
  try {
    await ctx.client().leases.release(key, { leaseToken });
    return true;
  } catch (error) {
    if (error instanceof RumikApiError && error.reason === "not_held") return false;
    throw error;
  }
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
    const snapshot = await requireSnapshot(ctx, key);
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
    const workspace = await ctx.workspace();

    const moves = status !== undefined && status.id !== issue.statusId;
    const done: string[] = [];
    let commentId: string | undefined;
    let rev = issue.rev;
    let released = false;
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
      if (leaseToken !== null) released = await release(ctx, key, leaseToken);
    } catch (error) {
      if (done.length > 0) {
        await rebase?.();
        ctx.note(
          `${key} was ${done.join(" and ")}, but a later step failed. Run \`rumik issues finish ${key}\` again with only what is missing.`,
        );
      }
      throw error;
    }
    if (released) done.push("released");
    const snapshotDeleted = await deleteSnapshot(ctx, key);
    ctx.print(
      {
        key,
        rev,
        ...(status === undefined ? {} : { status: status.name }),
        ...(commentId === undefined ? {} : { commentId }),
        released,
        snapshotDeleted,
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      `Finished ${key}${status === undefined ? "" : ` (${status.name})`} in ${workspace.slug}: ${done.length === 0 ? "nothing to write" : done.join(", ")}.${released ? "" : " There was no lease of this session to release."}`,
    );
  },
};

export const finishCommands: Command[] = [finish];
