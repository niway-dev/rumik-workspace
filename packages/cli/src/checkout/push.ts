import { RumikApiError, type DocDetail, type ProseMirrorDoc } from "@rumik/agent-sdk";
import { canonicalBlock, mergeDocuments } from "@rumik/domain/docs";
import type { DocFrontmatterFields, DocStatus } from "@rumik/markdown";
import { normalizeError, usageError } from "../errors";
import { ensureCheckoutWorkspace, type Deps } from "./checkout";
import {
  clearConflictReport,
  reportDirOf,
  writeConflictReport,
  type ConflictReport,
} from "./conflict";
import { exportText, parseDocFile, type ParsedDocFile } from "./docfile";
import {
  basePathOf,
  withEntry,
  writeManifest,
  type Manifest,
  type ManifestEntry,
} from "./manifest";
import { deriveId, hashText, readFileSafe, writeFileAtomic } from "./paths";
import type { ScanItem } from "./scan";

export type PushAction =
  | "created"
  | "updated"
  | "merged"
  | "conflict"
  | "proposed"
  | "unchanged"
  | "invalid"
  | "failed"
  | "skipped"
  | "would-create"
  | "would-update";

export type PushResult = {
  path: string;
  action: PushAction;
  key?: string;
  /** A document created as the key's private draft (the key lacks the publish scope). */
  draft?: boolean;
  /** The changeset a `proposed` change was parked in, for the member to review. */
  changesetId?: string;
  bodyRev?: number;
  operationId?: string;
  note?: string;
  invalid?: { reason: string; line: number; construct: string };
  conflict?: ConflictReport;
  error?: { code: string; message: string; reason?: string; field?: string };
};

export type PushOptions = {
  team?: string;
  dryRun: boolean;
  /** What a clash does: write a conflict report (`report`, the default) or upload a proposal (`draft`). */
  onConflict?: "report" | "draft";
  /** Park every body change as a proposal instead of writing it. */
  draft?: boolean;
};

export type PushOutcome = {
  dir: string;
  dryRun: boolean;
  results: PushResult[];
  deleted: string[];
};

const FATAL = new Set(["UNAUTHENTICATED", "MEMBER_REVOKED"]);

const errorInfo = (error: RumikApiError): NonNullable<PushResult["error"]> => ({
  code: error.code,
  message: error.message,
  ...(error.reason === undefined ? {} : { reason: error.reason }),
  ...(error.field === undefined ? {} : { field: error.field }),
});

const sameContent = (a: unknown, b: unknown): boolean => canonicalBlock(a) === canonicalBlock(b);

/** The metadata a frontmatter edit changes: only what differs from the text the file was written from. */
function metaPatch(
  mine: DocFrontmatterFields,
  base: DocFrontmatterFields | undefined,
): { title?: string; tags?: string[]; icon?: string; status?: DocStatus } {
  if (base === undefined) return {};
  const patch: { title?: string; tags?: string[]; icon?: string; status?: DocStatus } = {};
  if (mine.title !== undefined && mine.title !== base.title) patch.title = mine.title;
  if (mine.tags !== undefined && JSON.stringify(mine.tags) !== JSON.stringify(base.tags ?? [])) {
    patch.tags = mine.tags;
  }
  if (mine.icon !== undefined && mine.icon !== base.icon) patch.icon = mine.icon;
  if (mine.status !== undefined && mine.status !== base.status) patch.status = mine.status;
  return patch;
}

/** The text and parse a file's changes are measured from: the base snapshot, or the remote text of a resolved conflict. */
function baseOf(
  root: string,
  entry: ManifestEntry,
  edited: boolean,
): { text: string; parsed: ParsedDocFile; rev: number } | null {
  const load = (rel: string, hash: string) => {
    const read = readFileSafe(root, rel);
    if (read.kind !== "text" || hashText(read.text) !== hash) return null;
    const parsed = parseDocFile(rel, read.text);
    return parsed.ok ? { text: read.text, parsed: parsed.file } : null;
  };
  // A conflicted file edited since the report is a resolution: it is measured from the remote text.
  if (entry.conflict !== undefined && edited) {
    const theirs = load(`${reportDirOf(entry.key)}/theirs.md`, entry.conflict.theirsHash);
    if (theirs !== null) return { ...theirs, rev: entry.conflict.theirsBodyRev };
  }
  const base = load(basePathOf(entry.key), entry.baseHash);
  return base === null ? null : { ...base, rev: entry.baseBodyRev };
}

class PushState {
  results: PushResult[] = [];
  constructor(
    readonly deps: Deps,
    readonly root: string,
    public manifest: Manifest,
    readonly options: PushOptions,
  ) {}

  /** Records `detail` as what `path` was last in sync with, and refreshes the file when it was not edited since. */
  refresh(detail: DocDetail, path: string, sentHash: string): void {
    const text = exportText(detail);
    const { doc } = detail;
    const entry: ManifestEntry = {
      docId: doc.id,
      key: doc.key,
      scopeKey: doc.scopeKey,
      ...(doc.teamKey === undefined ? {} : { teamKey: doc.teamKey }),
      path,
      baseBodyRev: detail.bodyRev,
      docRev: doc.rev,
      baseHash: hashText(text),
    };
    writeFileAtomic(this.root, basePathOf(doc.key), text);
    const current = readFileSafe(this.root, path);
    if (current.kind === "text" && hashText(current.text) === sentHash) {
      writeFileAtomic(this.root, path, text);
    }
    clearConflictReport(this.root, doc.key);
    this.manifest = withEntry(this.manifest, entry);
    writeManifest(this.root, this.manifest);
  }

  recordConflict(
    entry: ManifestEntry,
    report: ConflictReport,
    mineHash: string,
    theirsHash: string,
  ) {
    this.manifest = withEntry(this.manifest, {
      ...entry,
      conflict: { theirsBodyRev: report.theirsBodyRev, theirsHash, mineHash },
    });
    writeManifest(this.root, this.manifest);
  }
}

const PUBLISH_MODE_NOTE = "the document needs a person to publish changes";

/** Adopts a live merge's returned text at `sentRev` (docs/features/cli.md, "Pushing"). */
async function adoptLiveMerge(
  state: PushState,
  item: ScanItem,
  sent: { content?: ProseMirrorDoc; operationId: string },
  sentRev: number,
  mineHash: string,
): Promise<PushResult> {
  const { key } = item.entry!;
  const merged = (note: string): PushResult => ({
    path: item.path,
    key,
    action: "merged",
    operationId: sent.operationId,
    note,
  });
  if (sent.content === undefined) {
    return merged(
      "merged into the live editing session; the server did not return the merged text, so the file was left as it is (push it again later)",
    );
  }
  const detail = await state.deps.client.docs.get(key);
  state.refresh({ ...detail, bodyRev: sentRev, content: sent.content }, item.path, mineHash);
  return merged("merged into the live editing session");
}

async function pushModified(
  state: PushState,
  item: ScanItem,
  dryRun: boolean,
): Promise<PushResult> {
  const entry = item.entry!;
  const text = item.text!;
  const mine = item.parsed!;
  const mineHash = hashText(text);
  const result = (action: PushAction, extra: Partial<PushResult> = {}): PushResult => ({
    path: item.path,
    key: entry.key,
    action,
    ...extra,
  });
  const base = baseOf(state.root, entry, item.conflicted !== true);
  const patch = metaPatch(mine.fields, base?.parsed.fields);
  const hasPatch = Object.keys(patch).length > 0;
  const bodyChanged = base === null || !sameContent(mine.content, base.parsed.content);
  if (!bodyChanged && !hasPatch) {
    // Only formatting changed: nothing to send, and the file becomes the new base.
    if (!dryRun) {
      writeFileAtomic(state.root, basePathOf(entry.key), text);
      state.manifest = withEntry(state.manifest, { ...entry, baseHash: mineHash });
      writeManifest(state.root, state.manifest);
    }
    return result("unchanged", { note: "only formatting changed; nothing to send" });
  }
  if (dryRun) {
    const what = bodyChanged ? (hasPatch ? "body and metadata" : "body") : "metadata";
    return result("would-update", {
      note: state.options.draft === true && bodyChanged ? `${what}, as a proposal` : what,
    });
  }

  const baseRev = base?.rev ?? entry.baseBodyRev;
  // A proposal is a body review: a metadata-only edit has nothing for the merge screen to show.
  if (state.options.draft === true && bodyChanged) {
    return await propose(state, item, { base, baseRev, patch, why: "sent with --draft" });
  }
  const send = async (
    content: ProseMirrorDoc,
    rev: number,
    baseContent: ProseMirrorDoc | undefined,
  ) => {
    const seed = [
      entry.docId,
      String(rev),
      hashText(canonicalBlock(content)),
      JSON.stringify(patch),
      ...(entry.docRev === undefined ? [] : [String(entry.docRev)]),
    ];
    return await state.deps.client.docs.update(entry.key, {
      operationId: deriveId("rumik-docs-update", ...seed),
      ...(hasPatch ? { patch } : {}),
      ...(bodyChanged
        ? {
            body: {
              content,
              baseBodyRev: rev,
              ...(baseContent === undefined ? {} : { baseContent }),
              operationId: deriveId("rumik-docs-update-body", ...seed),
            },
          }
        : {}),
    });
  };

  try {
    let sent;
    try {
      sent = await send(mine.content, baseRev, base?.parsed.content);
    } catch (error) {
      if (!(error instanceof RumikApiError) || !bodyChanged) throw error;
      if (error.isPublishMode) {
        return await propose(state, item, { base, baseRev, patch, why: PUBLISH_MODE_NOTE });
      }
      if (error.code !== "CONFLICT") throw error;
      return await resolveConflict(state, item, { error, base, baseRev, patch, mineHash, send });
    }
    if (sent.merged === true) return await adoptLiveMerge(state, item, sent, baseRev, mineHash);
    const detail = await state.deps.client.docs.get(entry.key);
    // A live session's stored body may lag what this file holds: take only the properties.
    if (!bodyChanged && detail.doc.live === true) {
      state.refresh({ ...detail, bodyRev: baseRev, content: mine.content }, item.path, mineHash);
      return result("updated", { operationId: sent.operationId });
    }
    state.refresh(detail, item.path, mineHash);
    return result("updated", { bodyRev: detail.bodyRev, operationId: sent.operationId });
  } catch (error) {
    return failure(result, error);
  }
}

/**
 * Parks the file's change as a proposal in one changeset per document (a retry of the same file at
 * the same base replays). The file and the manifest are left as they are: the member publishes the
 * proposal, or resolves it in the Offline 3-way merge screen, and `rumik docs checkout` brings the
 * result back.
 */
async function propose(
  state: PushState,
  item: ScanItem,
  ctx: {
    base: ReturnType<typeof baseOf>;
    baseRev: number;
    patch: ReturnType<typeof metaPatch>;
    why: string;
  },
): Promise<PushResult> {
  const entry = item.entry!;
  const mine = item.parsed!;
  const seed = [
    "rumik-docs-propose",
    entry.docId,
    String(ctx.baseRev),
    hashText(canonicalBlock(mine.content)),
    JSON.stringify(ctx.patch),
    ...(entry.docRev === undefined ? [] : [String(entry.docRev)]),
  ];
  const changesetId = deriveId(...seed, "changeset");
  try {
    const sent = await state.deps.client.drafts.proposeDocUpdate({
      changesetId,
      name: `docs push: ${entry.key} ${mine.title}`.slice(0, 120),
      operationId: deriveId(...seed, "op"),
      doc: { id: entry.docId, scopeKey: entry.scopeKey },
      baseBodyRev: ctx.baseRev,
      content: mine.content,
      ...(ctx.base === null ? {} : { baseContent: ctx.base.parsed.content }),
      ...(Object.keys(ctx.patch).length === 0 ? {} : { patch: ctx.patch }),
    });
    return {
      path: item.path,
      key: entry.key,
      action: "proposed",
      changesetId,
      operationId: sent.operationId,
      note: `${ctx.why}; the change waits as a proposal for a member to review and publish, the file is untouched`,
    };
  } catch (error) {
    return failure(
      (action, extra) => ({ path: item.path, key: entry.key, action, ...extra }),
      error,
    );
  }
}

/** A CONFLICT on a body write: merge locally when only the revision is stale, else report it and keep both sides. */
async function resolveConflict(
  state: PushState,
  item: ScanItem,
  ctx: {
    error: RumikApiError;
    base: ReturnType<typeof baseOf>;
    baseRev: number;
    patch: ReturnType<typeof metaPatch>;
    mineHash: string;
    send(
      content: ProseMirrorDoc,
      rev: number,
      baseContent: ProseMirrorDoc | undefined,
    ): Promise<{ merged?: boolean; content?: ProseMirrorDoc; operationId: string }>;
  },
): Promise<PushResult> {
  const entry = item.entry!;
  const mine = item.parsed!;
  const theirs = await state.deps.client.docs.get(entry.key);
  const theirsText = exportText(theirs);
  const theirsContent = (theirs.content ?? {
    type: "doc",
    content: [{ type: "paragraph" }],
  }) as ProseMirrorDoc;
  const base = ctx.base;
  let reason = ctx.error.isMergeConflict ? "MERGE_CONFLICT" : "overlap";

  // The remote moved on and nobody is editing it live: a clean local 3-way merge is applied.
  if (!ctx.error.isMergeConflict && base !== null) {
    const merged = mergeDocuments(base.parsed.content, mine.content, theirsContent);
    if (merged.status === "clean") {
      try {
        const sent = await ctx.send(
          merged.content as ProseMirrorDoc,
          theirs.bodyRev,
          theirsContent,
        );
        if (sent.merged === true)
          return await adoptLiveMerge(state, item, sent, theirs.bodyRev, ctx.mineHash);
        const detail = await state.deps.client.docs.get(entry.key);
        state.refresh(detail, item.path, ctx.mineHash);
        return {
          path: item.path,
          key: entry.key,
          action: "merged",
          bodyRev: detail.bodyRev,
          operationId: sent.operationId,
          note: `merged with remote changes (body revision ${theirs.bodyRev})`,
        };
      } catch (error) {
        if (!(error instanceof RumikApiError)) throw error;
        if (error.isPublishMode) {
          return await propose(state, item, {
            base,
            baseRev: ctx.baseRev,
            patch: ctx.patch,
            why: PUBLISH_MODE_NOTE,
          });
        }
        if (error.code !== "CONFLICT") throw error;
        reason = error.isMergeConflict ? "MERGE_CONFLICT" : "changed_again";
      }
    }
  }
  if (state.options.onConflict === "draft") {
    return await propose(state, item, {
      base,
      baseRev: ctx.baseRev,
      patch: ctx.patch,
      why: `both changed it (${reason})`,
    });
  }
  const report = writeConflictReport(state.root, {
    key: entry.key,
    path: item.path,
    reason,
    baseText: base?.text ?? null,
    mineText: item.text!,
    theirsText,
    theirsBodyRev: theirs.bodyRev,
    baseContent: base?.parsed.content ?? null,
    mineContent: mine.content,
    theirsContent,
  });
  state.recordConflict(entry, report, ctx.mineHash, hashText(theirsText));
  return {
    path: item.path,
    key: entry.key,
    action: "conflict",
    conflict: report,
    error: errorInfo(ctx.error),
  };
}

async function pushNew(
  state: PushState,
  item: ScanItem,
  team: string,
  dryRun: boolean,
): Promise<PushResult> {
  const parsed = item.parsed!;
  const text = item.text!;
  const hash = hashText(text);
  const result = (action: PushAction, extra: Partial<PushResult> = {}): PushResult => ({
    path: item.path,
    action,
    ...(item.note === undefined ? {} : { note: item.note }),
    ...extra,
  });
  if (dryRun) return result("would-create", { note: `in team ${team.toUpperCase()}` });
  try {
    const seed = ["rumik-docs-create", team.toUpperCase(), item.path, hash];
    const tags = parsed.fields.tags;
    const created = await state.deps.client.docs.create({
      title: parsed.title,
      teamKey: team,
      ...(tags === undefined || tags.length === 0 ? {} : { tags }),
      ...(parsed.fields.status === undefined ? {} : { status: parsed.fields.status }),
      content: parsed.content,
      docId: deriveId(...seed, "doc"),
      operationId: deriveId(...seed, "op"),
      bodyOperationId: deriveId(...seed, "body"),
    });
    const detail = await state.deps.client.docs.get(created.key);
    state.refresh(detail, item.path, hash);
    return result("created", {
      key: created.key,
      draft: created.draft,
      operationId: created.operationId,
      bodyRev: detail.bodyRev,
      ...(created.draft
        ? {
            note: `a private draft (the key lacks the publish scope); publish it with \`rumik docs publish ${created.key} --team ${team.toUpperCase()}\``,
          }
        : {}),
    });
  } catch (error) {
    return failure(result, error);
  }
}

function failure(
  result: (action: PushAction, extra?: Partial<PushResult>) => PushResult,
  error: unknown,
): PushResult {
  return result("failed", { error: errorInfo(normalizeError(error)) });
}

/**
 * Sends every local change, one document per request with a deterministic `operationId` (a retry of
 * the same file at the same base replays instead of writing twice). A document that clashes does
 * not stop the others and is never overwritten; `.rumik-checkout.json` and `.rumik-base/` move only
 * for the files that went up. A `deleted` file is reported, never deleted on the server.
 */
export async function pushCheckout(
  deps: Deps,
  root: string,
  manifest: Manifest,
  items: readonly ScanItem[],
  options: PushOptions,
): Promise<PushOutcome> {
  const withWorkspace = await ensureCheckoutWorkspace(deps, root, manifest, {
    save: !options.dryRun,
  });
  const state = new PushState(deps, root, withWorkspace, options);
  const team = options.team ?? withWorkspace.teamKey;
  const fresh = items.filter((item) => item.status === "new");
  if (fresh.length > 0 && team === undefined) {
    throw usageError(
      `${fresh.length} new file(s) need a team to be created in. Pass --team <KEY> (for example \`rumik docs push <dir> --team CORE\`).`,
      { field: "team" },
    );
  }
  // Resolved once before the loop, so an unknown team stops before any modified file is sent.
  const resolvedTeam =
    fresh.length > 0 && team !== undefined ? await deps.client.resolveTeamKey(team) : team;
  let stopped: PushResult["error"];
  for (const item of items) {
    if (item.status === "clean" || item.status === "deleted") continue;
    if (item.status === "invalid") {
      state.results.push({
        path: item.path,
        ...(item.entry === undefined ? {} : { key: item.entry.key }),
        action: "invalid",
        invalid: item.invalid!,
      });
      continue;
    }
    if (stopped !== undefined) {
      state.results.push({
        path: item.path,
        action: "skipped",
        note: `not attempted: ${stopped.message}`,
      });
      continue;
    }
    const result =
      item.status === "new"
        ? await pushNew(state, item, resolvedTeam!, options.dryRun)
        : await pushModified(state, item, options.dryRun);
    state.results.push(result);
    if (result.error !== undefined && FATAL.has(result.error.code)) stopped = result.error;
  }
  return {
    dir: root,
    dryRun: options.dryRun,
    results: state.results,
    deleted: items.filter((item) => item.status === "deleted").map((item) => item.path),
  };
}
