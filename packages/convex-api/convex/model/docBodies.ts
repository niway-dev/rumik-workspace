import { newLogicalId } from "@rumik/domain/scope";
import { extractWikiLinks } from "@rumik/markdown/links";
import { inlineTagKeys } from "@rumik/markdown/tags";
import type { Doc } from "../_generated/dataModel";
import { formatIssueKey, parseIssueKey } from "../lib/issueKey";
import type { WriteCtx } from "./shared";

/** Who writes: the verified workspace and the actor stamped on the rows (a member, or the system). */
export type BodyWriter = { workspaceId: string; actor: Doc<"docRevisions">["author"] };
/** The raw db is all a revision or a link rebuild needs. */
type DbCtx = Pick<WriteCtx, "db">;

/** A doc keeps its latest 50 revisions (`docRevisions` metadata + `docRevisionBodies` payload). */
export const MAX_DOC_REVISIONS = 50;
/** More links than this in one body are dropped from `docLinks` (the body itself is untouched). */
export const MAX_DOC_LINKS = 500;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

type RevisionSource = Doc<"docRevisions">["source"];

/**
 * Writes one revision of `doc` (metadata and payload) and trims the history to the latest
 * {@link MAX_DOC_REVISIONS}. `rev` is the body's `rev`, so within one `otEpoch` it counts up from
 * the epoch's first save; a publish restarts both at 1.
 */
export async function recordDocRevision(
  ctx: DbCtx,
  access: BodyWriter,
  doc: Pick<Doc<"docs">, "id" | "otEpoch">,
  input: { rev: number; contentJson: string; source: RevisionSource; changesetId?: string },
): Promise<void> {
  const revisionId = newLogicalId();
  await ctx.db.insert("docRevisions", {
    id: revisionId,
    workspaceId: access.workspaceId,
    rootKind: "doc",
    rootId: doc.id,
    epoch: doc.otEpoch,
    rev: input.rev,
    bodyRev: input.rev,
    contentHash: await sha256Hex(input.contentJson),
    author: access.actor,
    ...(input.changesetId === undefined ? {} : { changesetId: input.changesetId }),
    source: input.source,
    createdAt: Date.now(),
  });
  await ctx.db.insert("docRevisionBodies", {
    id: newLogicalId(),
    workspaceId: access.workspaceId,
    rootKind: "doc",
    rootId: doc.id,
    revisionId,
    contentJson: input.contentJson,
  });

  const all = await ctx.db
    .query("docRevisions")
    .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", doc.id))
    .order("desc")
    .collect();
  for (const stale of all.slice(MAX_DOC_REVISIONS)) {
    const bodies = await ctx.db
      .query("docRevisionBodies")
      .withIndex("by_revision", (q) => q.eq("revisionId", stale.id))
      .collect();
    for (const body of bodies) await ctx.db.delete(body._id);
    await ctx.db.delete(stale._id);
  }
}

/**
 * The `inlineTags` a doc row should now hold for `content`, or `null` when the stored value already
 * says the same (an absent value reads as no tags, so a legacy row with no tag in its body is never
 * rewritten). The manual `tags` are not an input and never change.
 */
export function nextInlineTags(
  stored: readonly string[] | undefined,
  content: unknown,
): string[] | null {
  const next = inlineTagKeys(content);
  const before = stored ?? [];
  return next.length === before.length && next.every((tag, index) => tag === before[index])
    ? null
    : next;
}

/**
 * Replaces the doc's `docLinks` with the wiki links of `content`. `PREFIX-N` keys resolve to the
 * doc (`DOC`) or the issue (the workspace's prefix) with that number; a key that matches no row
 * stays dangling (no `targetId`), and a `[[Ghost Title]]` is kept by its title. Targets resolve
 * through the caller's `ctx.db`, so a link to a row the writer cannot read stays dangling.
 * `hidePrivateTargets` also leaves a link dangling when its target is a `user:` draft: a publish
 * uses it, so the readers of the published doc never get the id of the author's private draft.
 */
export async function rebuildDocLinks(
  ctx: DbCtx,
  access: BodyWriter,
  doc: Pick<Doc<"docs">, "id">,
  content: unknown,
  options: { hidePrivateTargets?: boolean } = {},
): Promise<void> {
  const previous = await ctx.db
    .query("docLinks")
    .withIndex("by_root", (q) => q.eq("rootId", doc.id))
    .collect();
  for (const row of previous) await ctx.db.delete(row._id);

  const links = extractWikiLinks(content).slice(0, MAX_DOC_LINKS);
  if (links.length === 0) return;
  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", access.workspaceId))
    .first();
  const issuePrefix = workspace?.issuePrefix;
  const visible = <T extends { id: string; scopeKey: string }>(target: T | null): T | null =>
    target !== null && options.hidePrivateTargets === true && target.scopeKey.startsWith("user:")
      ? null
      : target;
  const knownPrefixes = new Set([
    ...(issuePrefix === undefined ? [] : [issuePrefix]),
    ...(workspace?.previousPrefixes ?? []),
  ]);

  for (const link of links) {
    let row: {
      targetKind: "issue" | "doc" | "ghost";
      targetId?: string;
      targetKey: string;
    } = { targetKind: "ghost", targetKey: link.key };
    if (link.kind === "key") {
      const parsed = parseIssueKey(link.key);
      if (parsed !== null && parsed.prefix === "DOC") {
        const target = await ctx.db
          .query("docs")
          .withIndex("by_ws_number", (q) =>
            q.eq("workspaceId", access.workspaceId).eq("number", parsed.number),
          )
          .first()
          .then(visible);
        row = {
          targetKind: "doc",
          targetKey: link.key,
          ...(target === null ? {} : { targetId: target.id }),
        };
      } else if (parsed !== null && knownPrefixes.has(parsed.prefix)) {
        const target = await ctx.db
          .query("issues")
          .withIndex("by_ws_number", (q) =>
            q.eq("workspaceId", access.workspaceId).eq("number", parsed.number),
          )
          .first()
          .then(visible);
        row = {
          targetKind: "issue",
          targetKey: formatIssueKey(parsed.prefix, parsed.number),
          ...(target === null ? {} : { targetId: target.id }),
        };
      } else {
        row = { targetKind: "issue", targetKey: link.key };
      }
    }
    await ctx.db.insert("docLinks", {
      id: newLogicalId(),
      workspaceId: access.workspaceId,
      rootKind: "doc",
      rootId: doc.id,
      ...row,
      ...(link.label === undefined ? {} : { label: link.label }),
    });
  }
}
