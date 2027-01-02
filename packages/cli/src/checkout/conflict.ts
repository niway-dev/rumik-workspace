import { mergeBlocks, blocksOfDoc, type MergeHunk } from "@rumik/domain/docs";
import { blocksToMarkdown } from "@rumik/markdown";
import { CONFLICTS_DIR, assertKey, removeOwnDir, writeFileAtomic } from "./paths";

/** One part of a body the local and the remote edit both changed, as Markdown. */
export type ConflictHunk = {
  id: number;
  reason: string;
  base: string;
  mine: string;
  theirs: string;
};

/** What a push tells about a document it did not overwrite. */
export type ConflictReport = {
  key: string;
  path: string;
  /** `MERGE_CONFLICT` (the server refused a merge into a live editing session), `overlap` (local 3-way merge found a clash) or `changed_again`. */
  reason: string;
  /** The folder holding `base.md`, `mine.md`, `theirs.md` and `merge.md`, relative to the checkout. */
  reportDir: string;
  theirsBodyRev: number;
  hunks: ConflictHunk[];
};

export function reportDirOf(key: string): string {
  assertKey(key, "a document");
  return `${CONFLICTS_DIR}/${key}`;
}

type Blocks = Record<string, unknown>[];

const md = (blocks: Blocks): string => blocksToMarkdown(blocks).replace(/\n+$/, "");

/** The clashing hunks of a 3-way merge of three ProseMirror bodies (none when it merges cleanly). */
export function conflictHunks(base: unknown, mine: unknown, theirs: unknown): ConflictHunk[] {
  const result = mergeBlocks(blocksOfDoc(base), blocksOfDoc(mine), blocksOfDoc(theirs));
  return result.hunks
    .filter((hunk): hunk is Extract<MergeHunk, { kind: "conflict" }> => hunk.kind === "conflict")
    .map((hunk) => ({
      id: hunk.id,
      reason: hunk.reason,
      base: md(hunk.base),
      mine: md(hunk.mine),
      theirs: md(hunk.theirs),
    }));
}

/** The merged body with diff3 markers where a hunk needs a decision. Frontmatter is not part of it. */
function mergeText(base: unknown, mine: unknown, theirs: unknown, theirsBodyRev: number): string {
  const result = mergeBlocks(blocksOfDoc(base), blocksOfDoc(mine), blocksOfDoc(theirs));
  const parts: string[] = [];
  for (const hunk of result.hunks) {
    if (hunk.kind === "stable") {
      if (hunk.blocks.length > 0) parts.push(md(hunk.blocks));
      continue;
    }
    parts.push(
      [
        "<<<<<<< mine (your local file)",
        md(hunk.mine),
        "||||||| base (what you checked out)",
        md(hunk.base),
        "=======",
        md(hunk.theirs),
        `>>>>>>> theirs (the server, body revision ${theirsBodyRev})`,
      ].join("\n"),
    );
  }
  return `${parts.join("\n\n")}\n`;
}

/**
 * Writes the three texts of a conflict (and the merged draft with markers) under
 * `.rumik-conflicts/<KEY>/`. Nothing that is a document is touched: the folder is dot-named, so a
 * scan never mistakes its files for new documents.
 */
export function writeConflictReport(
  root: string,
  input: {
    key: string;
    path: string;
    reason: string;
    baseText: string | null;
    mineText: string;
    theirsText: string;
    theirsBodyRev: number;
    baseContent: unknown;
    mineContent: unknown;
    theirsContent: unknown;
  },
): ConflictReport {
  const dir = reportDirOf(input.key);
  removeOwnDir(root, dir);
  const write = (name: string, text: string) => writeFileAtomic(root, `${dir}/${name}`, text);
  if (input.baseText !== null) write("base.md", input.baseText);
  write("mine.md", input.mineText);
  write("theirs.md", input.theirsText);
  const hunks =
    input.baseContent === null
      ? []
      : conflictHunks(input.baseContent, input.mineContent, input.theirsContent);
  write(
    "merge.md",
    input.baseContent === null
      ? input.mineText
      : mergeText(input.baseContent, input.mineContent, input.theirsContent, input.theirsBodyRev),
  );
  return {
    key: input.key,
    path: input.path,
    reason: input.reason,
    reportDir: dir,
    theirsBodyRev: input.theirsBodyRev,
    hunks,
  };
}

/** Removes a conflict report once its document was pushed. */
export function clearConflictReport(root: string, key: string): void {
  removeOwnDir(root, reportDirOf(key));
}
