// Document changes an agent parked for review (Layer 8b). `rumik docs push --on-conflict draft` and
// an MCP write without `publish` leave a doc `update` op in a changeset of the member's own
// `user:<id>` scope; it syncs to the replica like any draft. This file reads them back as
// proposals the Offline 3-way merge screen can open. Nothing here writes.
import { useMemo } from "react";
import type { LocalRow } from "@rumik/domain/repositories";
import { useReplicaRows } from "./hooks";

/** One body change an agent proposed for a doc, as the replica holds it. */
export type DocProposalView = {
  changesetId: string;
  /** The changeset's name, e.g. `docs push: DOC-4 Search design`. */
  name: string;
  source: "cli" | "mcp";
  docId: string;
  /** The scope the doc lives in. */
  scopeKey: string;
  /** The body revision the proposal was written from. */
  baseRev: number | null;
  /** The proposed body. */
  content: unknown;
  /** The text it was written from; `null` when the agent did not send it. */
  baseContent: unknown;
  /** Property edits (title, tags, icon, status) the proposal also carries; a merge screen does not apply them. */
  metaKeys: string[];
  updatedAt: number;
};

const META_KEYS = ["title", "tags", "icon", "status"] as const;

function parseJson(text: unknown): unknown | undefined {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The open agent changesets that propose a new body for `docId`, newest first. An op without a
 * readable `contentJson` (a property-only edit, or malformed text) is not a body proposal and is
 * skipped; so is a changeset of the app or the mirror, which have their own screens. Within one
 * changeset the last op for the doc wins.
 */
export function docProposalsOf(
  changesets: readonly LocalRow[],
  ops: readonly LocalRow[],
  docId: string,
): DocProposalView[] {
  const out: DocProposalView[] = [];
  for (const row of changesets) {
    const source = row.data.source;
    if (row.data.status !== "open" || row.data.archivedAt !== undefined) continue;
    if (source !== "cli" && source !== "mcp") continue;
    const mine = ops
      .filter(
        (op) =>
          op.data.changesetId === row.id &&
          op.data.targetKind === "doc" &&
          op.data.opType === "update" &&
          op.data.targetId === docId,
      )
      .sort((a, b) => Number(b.data.seq ?? 0) - Number(a.data.seq ?? 0));
    const op = mine[0];
    if (op === undefined) continue;
    const patch = (op.data.patch ?? {}) as Record<string, unknown>;
    const content = parseJson(patch.contentJson);
    if (content === undefined) continue;
    const baseContent = parseJson(patch.baseContentJson);
    out.push({
      changesetId: row.id,
      name: typeof row.data.name === "string" ? row.data.name : "",
      source,
      docId,
      scopeKey: String(op.data.targetScopeKey ?? ""),
      baseRev: typeof op.data.baseRev === "number" ? op.data.baseRev : null,
      content,
      baseContent: baseContent ?? null,
      metaKeys: META_KEYS.filter((key) => patch[key] !== undefined),
      updatedAt: typeof row.data.updatedAt === "number" ? row.data.updatedAt : 0,
    });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The proposals waiting on `docId`, from the replica; empty while the replica has not synced. */
export function useDocProposals(docId: string): DocProposalView[] {
  const changesets = useReplicaRows("changesets");
  const ops = useReplicaRows("changesetOps");
  return useMemo(
    () =>
      changesets === undefined || ops === undefined ? [] : docProposalsOf(changesets, ops, docId),
    [changesets, ops, docId],
  );
}
