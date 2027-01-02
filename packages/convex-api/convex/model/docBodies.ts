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
const MAX_PRUNED_PER_SAVE = 2;
/** More links than this in one body are dropped from `docLinks` (the body itself is untouched). */
export const MAX_DOC_LINKS = 500;

/** A revision's `contentHash`, also what tells two draft checkpoints apart. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

type RevisionSource = Doc<"docRevisions">["source"];

/**
 * Writes one revision of `doc` (metadata and payload) and trims the history toward the latest
 * {@link MAX_DOC_REVISIONS} (docs/features/docs-bank.md, "Undo publish"). `rev` is the body's
 * `rev`, so within one `otEpoch` it counts up from the epoch's first save; a publish restarts both
 * at 1.
 */
export async function recordDocRevision(
  ctx: DbCtx,
  access: BodyWriter,
  doc: Pick<Doc<"docs">, "id" | "otEpoch">,
  input: {
    rev: number;
    contentJson: string;
    source: RevisionSource;
    changesetId?: string;
    maxPruned?: number;
  },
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

  // Keep the workspace filter, the surplus is deleted: docs/features/docs-bank.md
  const all = await ctx.db
    .query("docRevisions")
    .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", doc.id))
    .filter((q) => q.eq(q.field("workspaceId"), access.workspaceId))
    .order("desc")
    .collect();
  for (const stale of all
    .slice(MAX_DOC_REVISIONS)
    .slice(-(input.maxPruned ?? MAX_PRUNED_PER_SAVE))) {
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
  const links = extractWikiLinks(content).slice(0, MAX_DOC_LINKS);
  if (links.length === 0) {
    for (const row of previous) await ctx.db.delete(row._id);
    return;
  }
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

  // Resolve each target number once per call; alias prefixes and repeated numbers share the lookup.
  const targetIds = new Map<string, Promise<string | null>>();
  const targetId = (kind: "doc" | "issue", number: number): Promise<string | null> => {
    const key = `${kind}:${number}`;
    const cached = targetIds.get(key);
    if (cached !== undefined) return cached;
    const lookup = (async () => {
      const target =
        kind === "doc"
          ? await ctx.db
              .query("docs")
              .withIndex("by_ws_number", (q) =>
                q.eq("workspaceId", access.workspaceId).eq("number", number),
              )
              .first()
          : await ctx.db
              .query("issues")
              .withIndex("by_ws_number", (q) =>
                q.eq("workspaceId", access.workspaceId).eq("number", number),
              )
              .first();
      return visible(target)?.id ?? null;
    })();
    targetIds.set(key, lookup);
    return lookup;
  };

  type DesiredRow = {
    targetKind: "issue" | "doc" | "ghost";
    targetKey: string;
    targetId?: string;
    label?: string;
  };
  const desired: DesiredRow[] = [];
  for (const link of links) {
    let row: {
      targetKind: "issue" | "doc" | "ghost";
      targetKey: string;
      targetId?: string;
    } = { targetKind: "ghost", targetKey: link.key };
    if (link.kind === "key") {
      const parsed = parseIssueKey(link.key);
      if (parsed !== null && parsed.prefix === "DOC") {
        const id = await targetId("doc", parsed.number);
        row = {
          targetKind: "doc",
          targetKey: link.key,
          ...(id === null ? {} : { targetId: id }),
        };
      } else if (parsed !== null && knownPrefixes.has(parsed.prefix)) {
        const id = await targetId("issue", parsed.number);
        row = {
          targetKind: "issue",
          targetKey: formatIssueKey(parsed.prefix, parsed.number),
          ...(id === null ? {} : { targetId: id }),
        };
      } else {
        row = { targetKind: "issue", targetKey: link.key };
      }
    }
    desired.push({ ...row, ...(link.label === undefined ? {} : { label: link.label }) });
  }

  const signature = (row: DesiredRow): string =>
    JSON.stringify([row.targetKind, row.targetKey, row.targetId ?? "", row.label ?? ""]);
  const unmatched = new Map<string, number>();
  for (const row of desired)
    unmatched.set(signature(row), (unmatched.get(signature(row)) ?? 0) + 1);
  const matched = new Map<string, number>();
  for (const row of previous) {
    const key = signature(row);
    const remaining = unmatched.get(key) ?? 0;
    if (remaining > 0) {
      unmatched.set(key, remaining - 1);
      matched.set(key, (matched.get(key) ?? 0) + 1);
    } else {
      await ctx.db.delete(row._id);
    }
  }
  for (const row of desired) {
    const key = signature(row);
    const skip = matched.get(key) ?? 0;
    if (skip > 0) {
      matched.set(key, skip - 1);
      continue;
    }
    await ctx.db.insert("docLinks", {
      id: newLogicalId(),
      workspaceId: access.workspaceId,
      rootKind: "doc",
      rootId: doc.id,
      targetKind: row.targetKind,
      targetKey: row.targetKey,
      ...(row.targetId === undefined ? {} : { targetId: row.targetId }),
      ...(row.label === undefined ? {} : { label: row.label }),
    });
  }
}
