import { readBundle } from "./bundle";
import { chunkItems, type ConvexRunner } from "./convex";
import {
  IMPORT_ORDER,
  buildPlan,
  countByKind,
  type Gap,
  type ImportItem,
  type ImportKind,
  type Plan,
  type Target,
} from "./plan";

/**
 * One `importBatch` call carries at most this many items and this many bytes of JSON. An issue
 * writes about 8 documents (issue, body, two operations, a sequence, the counter, the mapping) and
 * a comment about 4, so a full batch stays near 200 documents and under 100 KB: far inside
 * Convex's per-mutation limits (16,384 documents, 8 MiB written). The byte cap is really the
 * command-line argument size the Convex CLI takes.
 */
export const MAX_BATCH_ITEMS = 25;
export const MAX_BATCH_BYTES = 90_000;
/** A batch that fails as a whole (a network or CLI error) is retried; its finished items are skipped through the mapping. */
const BATCH_ATTEMPTS = 3;

export type UploadOptions = {
  /** The folder `prepare` wrote. */
  bundleDir: string;
  convex: ConvexRunner;
  workspaceSlug: string;
  /** Email of the owner or admin the import acts as; the only owner when omitted. */
  actingEmail?: string;
  /** Linear team key to Rumik team key. */
  teamMap: Record<string, string>;
  dryRun: boolean;
  log: (line: string) => void;
  maxBatchBytes?: number;
  maxBatchItems?: number;
};

type Tally = {
  planned: number;
  existing: number;
  created: number;
  adopted: number;
  failed: number;
};

export type Report = {
  dryRun: boolean;
  issuePrefix: string;
  /** Per kind: in the plan, already imported earlier, and what this run did with the rest. */
  counts: Record<ImportKind, Tally>;
  gaps: Gap[];
  skipped: Plan["skipped"];
  repairs: Plan["repairs"];
  /** Per-item notes returned by the server (a value it left empty and why), deduplicated. */
  notes: { message: string; count: number }[];
  failures: { kind: string; linearId: string; error: string }[];
  /** New issue keys, in import order (a real run only). */
  keys: string[];
};

type ItemResult =
  | {
      kind: ImportKind;
      linearId: string;
      outcome: "created" | "existing" | "adopted";
      rumikId: string;
      key?: string;
      notes: string[];
    }
  | { kind: ImportKind; linearId: string; outcome: "failed"; error: string };

/** The same comparison the server makes when it adopts a row of the same name. */
const norm = (name: string) => name.trim().toLowerCase();

const emptyTally = (): Tally => ({ planned: 0, existing: 0, created: 0, adopted: 0, failed: 0 });

/** The Linear ids of `items` that already have a Rumik row. */
async function alreadyMapped(
  convex: ConvexRunner,
  workspaceId: string,
  items: ImportItem[],
): Promise<Set<string>> {
  const mapped = new Set<string>();
  for (const kind of IMPORT_ORDER) {
    const ids = items.filter((i) => i.kind === kind).map((i) => i.linearId);
    for (let i = 0; i < ids.length; i += 200) {
      const found = await convex.run<string[]>("linearImport:mappedIds", {
        workspaceId,
        kind,
        linearIds: ids.slice(i, i + 200),
      });
      for (const id of found) mapped.add(`${kind}:${id}`);
    }
  }
  return mapped;
}

/**
 * Stage 2: plans from the bundle and (unless `dryRun`) writes through the Convex internal
 * functions in dependency order, in batches. A dry run reads the bundle and the Rumik workspace
 * and writes nothing. A re-run, or a retried batch, skips every object that already has a
 * mapping. Importable: it returns a report and never exits the process.
 */
export async function uploadBundle(options: UploadOptions): Promise<Report> {
  const { convex, log } = options;
  const bundle = readBundle(options.bundleDir);
  const target = await convex.run<Target>("linearImport:describeTarget", {
    workspaceSlug: options.workspaceSlug,
    ...(options.actingEmail === undefined ? {} : { actingEmail: options.actingEmail }),
  });
  log(
    `Rumik workspace ${options.workspaceSlug} (${target.issuePrefix}), importing as the member ${target.actingMemberId}`,
  );

  const plan = buildPlan({
    linear: bundle.data,
    target,
    teamMap: options.teamMap,
    includeClosed: bundle.manifest.includeClosed,
  });

  const counts = {} as Record<ImportKind, Tally>;
  for (const kind of IMPORT_ORDER) counts[kind] = emptyTally();
  for (const [kind, n] of Object.entries(countByKind(plan.items))) {
    counts[kind as ImportKind].planned = n;
  }
  const report: Report = {
    dryRun: options.dryRun,
    issuePrefix: target.issuePrefix,
    counts,
    gaps: plan.gaps,
    skipped: plan.skipped,
    repairs: plan.repairs,
    notes: [],
    failures: [],
    keys: [],
  };

  const fetched = new Set(bundle.manifest.teamKeys.map((key) => key.toUpperCase()));
  for (const linearKey of Object.keys(options.teamMap)) {
    if (!fetched.has(linearKey.toUpperCase())) {
      plan.gaps.push({
        level: "error",
        message: `Linear team ${linearKey} is not in the bundle (it holds ${[...fetched].join(", ")}); run prepare with --team ${linearKey}`,
        count: 1,
      });
    }
  }

  const blocking = plan.gaps.some((gap) => gap.level === "error");
  if (blocking) {
    if (!options.dryRun) throw new ImportBlockedError(report);
    return report;
  }

  const mapped = await alreadyMapped(convex, target.workspaceId, plan.items);
  const maxBytes = options.maxBatchBytes ?? MAX_BATCH_BYTES;
  const taken = {
    status: new Set(target.statuses.map((s) => `${s.teamId}|${norm(s.name)}`)),
    label: new Set(target.labels.map((l) => `${l.scopeKey}|${norm(l.name)}`)),
    project: new Set(target.projects.map((p) => `${p.scopeKey}|${norm(p.name)}`)),
  };
  const wouldAdopt = (item: ImportItem): boolean => {
    if (item.kind === "status") return taken.status.has(`${item.teamId}|${norm(item.name)}`);
    if (item.kind === "label") return taken.label.has(`${item.scopeKey}|${norm(item.name)}`);
    if (item.kind === "project") return taken.project.has(`${item.scopeKey}|${norm(item.name)}`);
    return false;
  };
  const pending: ImportItem[] = [];
  for (const item of plan.items) {
    if (mapped.has(`${item.kind}:${item.linearId}`)) counts[item.kind].existing += 1;
    else if (options.dryRun && wouldAdopt(item)) counts[item.kind].adopted += 1;
    else if (new TextEncoder().encode(JSON.stringify(item)).length > maxBytes) {
      // One `convex run` argument cannot carry it; report it and go on instead of failing every retry.
      counts[item.kind].failed += 1;
      report.failures.push({
        kind: item.kind,
        linearId: item.linearId,
        error: `too large to send (over ${maxBytes} bytes of JSON); import it by hand`,
      });
    } else pending.push(item);
  }
  if (options.dryRun) return report;

  const notes = new Map<string, number>();
  const batches = chunkItems(pending, maxBytes, options.maxBatchItems ?? MAX_BATCH_ITEMS);
  let done = 0;
  for (const batch of batches) {
    const results = await runBatch(convex, log, {
      workspaceId: target.workspaceId,
      actingMemberId: target.actingMemberId,
      items: batch,
    });
    for (const result of results) {
      const tally = counts[result.kind];
      if (result.outcome === "failed") {
        tally.failed += 1;
        report.failures.push({ kind: result.kind, linearId: result.linearId, error: result.error });
        continue;
      }
      tally[result.outcome] += 1;
      if (result.key !== undefined && result.outcome === "created") report.keys.push(result.key);
      for (const note of result.notes) notes.set(note, (notes.get(note) ?? 0) + 1);
    }
    done += batch.length;
    log(`Imported ${done} of ${pending.length}`);
  }
  report.notes = [...notes].map(([message, count]) => ({ message, count }));
  return report;
}

async function runBatch(
  convex: ConvexRunner,
  log: (line: string) => void,
  args: { workspaceId: string; actingMemberId: string; items: ImportItem[] },
): Promise<ItemResult[]> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await convex.run<ItemResult[]>("linearImport:importBatch", args);
    } catch (error) {
      if (attempt >= BATCH_ATTEMPTS) throw error;
      log(
        `Batch failed (attempt ${attempt} of ${BATCH_ATTEMPTS}), retrying: ${String(error).slice(0, 200)}`,
      );
    }
  }
}

/** A real run refuses to write anything while the mapping has an error gap. */
export class ImportBlockedError extends Error {
  constructor(readonly report: Report) {
    super("The import cannot start: fix the mapping errors below.");
  }
}

const LABELS: Record<ImportKind, string> = {
  status: "statuses",
  label: "labels",
  project: "projects",
  issue: "issues",
  comment: "comments",
};

/** The text a run prints at the end: counts, every mapping gap, notes and failures. */
export function formatReport(report: Report): string {
  const lines: string[] = [];
  lines.push(
    report.dryRun
      ? "DRY RUN: nothing was written."
      : `Import finished into the ${report.issuePrefix} workspace.`,
  );
  lines.push(
    "",
    report.dryRun
      ? "kind       planned  already imported  would adopt  would create"
      : "kind       planned  already imported  created  adopted  failed",
  );
  for (const kind of IMPORT_ORDER) {
    const c = report.counts[kind];
    const name = LABELS[kind].padEnd(10);
    lines.push(
      report.dryRun
        ? `${name} ${String(c.planned).padStart(7)}  ${String(c.existing).padStart(16)}  ${String(c.adopted).padStart(11)}  ${String(c.planned - c.existing - c.adopted - c.failed).padStart(12)}`
        : `${name} ${String(c.planned).padStart(7)}  ${String(c.existing).padStart(16)}  ${String(c.created).padStart(7)}  ${String(c.adopted).padStart(7)}  ${String(c.failed).padStart(6)}`,
    );
  }
  const gapLines = (level: Gap["level"]) =>
    report.gaps.filter((g) => g.level === level).map((g) => `  - ${g.message} (x${g.count})`);
  const errors = gapLines("error");
  const warnings = gapLines("warning");
  lines.push("", `Mapping gaps: ${errors.length} errors, ${warnings.length} warnings`);
  lines.push(
    ...errors.map((l) => l.replace("  - ", "  ERROR ")),
    ...warnings.map((l) => l.replace("  - ", "  warn  ")),
  );
  if (report.skipped.length > 0) {
    lines.push("", "Left out on purpose:");
    lines.push(...report.skipped.map((s) => `  - ${s.reason}: ${s.count}`));
  }
  if (report.repairs.length > 0) {
    lines.push("", `Descriptions repaired (${report.repairs.length} changes):`);
    lines.push(
      ...report.repairs.map(
        (r) =>
          `  - ${r.issue} line ${r.line}: ${r.construct} ${r.action}${r.reason === undefined ? "" : ` (${r.reason})`}`,
      ),
    );
  }
  if (report.notes.length > 0) {
    lines.push("", "Values the server left empty:");
    lines.push(...report.notes.map((n) => `  - ${n.message} (x${n.count})`));
  }
  if (report.failures.length > 0) {
    lines.push(
      "",
      `Failed items (${report.failures.length}); fix and re-run, the rest stays imported:`,
    );
    lines.push(...report.failures.map((f) => `  - ${f.kind} ${f.linearId}: ${f.error}`));
  }
  return lines.join("\n");
}
