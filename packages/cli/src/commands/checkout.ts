import { RumikApiError, exitCodeFor } from "@rumik/agent-sdk";
import { checkoutDocs, prepareRoot, type CheckoutResult } from "../checkout/checkout";
import type { ConflictHunk } from "../checkout/conflict";
import { readManifest } from "../checkout/manifest";
import { pushCheckout, type PushAction, type PushResult } from "../checkout/push";
import { countByStatus, scanCheckout, type FileStatus, type ScanItem } from "../checkout/scan";
import type { Command, Ctx } from "../ctx";
import { usageError } from "../errors";
import { indent, table, truncate } from "../format";
import { nextStepFor, shellQuote, type NextStep } from "../nextStep";

const dirArg = (ctx: Ctx): string => ctx.args[0] ?? "";

function loadCheckout(ctx: Ctx) {
  const root = prepareRoot(ctx.rt.cwd, dirArg(ctx), false);
  const manifest = readManifest(root);
  if (manifest === null) {
    throw usageError(
      `${dirArg(ctx)} has no .rumik-checkout.json: it is not a checkout. Run \`rumik docs checkout ${dirArg(ctx)}\` first.`,
    );
  }
  return { root, manifest };
}

const checkout: Command = {
  path: ["docs", "checkout"],
  summary: "Export the documents the key can read as real .md files, to edit with any tool.",
  usage: "docs checkout <dir> [--team <KEY>] [--doc <DOC-KEY>] [--json]",
  example: "rumik docs checkout ./docs --team CORE",
  options: {
    team: { type: "string", placeholder: "KEY", description: "Only this team's documents." },
    doc: { type: "string", placeholder: "DOC-KEY", description: "Only this document." },
  },
  positionals: ["dir"],
  checkoutFolder: true,
  async run(ctx) {
    const team = ctx.opts.str("team");
    const doc = ctx.opts.str("doc");
    if (team !== undefined && doc !== undefined) {
      throw usageError("Use --team or --doc, not both.", { field: "doc" });
    }
    const root = prepareRoot(ctx.rt.cwd, dirArg(ctx), true);
    const outcome = await checkoutDocs(
      { client: ctx.client(), note: ctx.note, workspace: () => ctx.workspace() },
      root,
      {
        ...(team === undefined ? {} : { team }),
        ...(doc === undefined ? {} : { doc }),
      },
    );
    const counts: Record<string, number> = {};
    for (const result of outcome.results) counts[result.action] = (counts[result.action] ?? 0) + 1;
    const summary = Object.entries(counts)
      .map(([action, count]) => `${count} ${action}`)
      .join(", ");
    const lines = [
      `Checked out ${outcome.results.length} document(s) into ${dirArg(ctx)}${summary === "" ? "" : ` (${summary})`}.`,
      ...(outcome.results.length === 0 ? [] : [table(outcome.results.map(checkoutRow))]),
      `Next: edit the .md files, then \`rumik docs status ${dirArg(ctx)}\` and \`rumik docs push ${dirArg(ctx)}\`.`,
    ];
    ctx.print({ dir: dirArg(ctx), counts, results: outcome.results }, lines.join("\n"));
  },
};

const checkoutRow = (result: CheckoutResult): string[] => [
  `  ${result.action}`,
  result.key,
  result.path,
  result.reason ?? "",
];

const STATUS_MARK: Record<FileStatus, string> = {
  clean: "  ",
  modified: "M ",
  new: "? ",
  deleted: "D ",
  invalid: "! ",
};

/** A refused line is a Markdown problem; anything else about a file is a checkout rule. */
const invalidGuide = (line: number): NextStep => ({ guide: line > 0 ? "markdown" : "docs" });

function fileStep(item: ScanItem): NextStep | undefined {
  if (item.invalid !== undefined) return invalidGuide(item.invalid.line);
  return item.conflicted === true ? { guide: "docs" } : undefined;
}

function pushStep(result: PushResult, dir: string): NextStep | undefined {
  if (result.action === "invalid") return invalidGuide(result.invalid?.line ?? 0);
  if (result.action === "conflict") {
    const quoted = shellQuote(dir);
    return {
      guide: "docs",
      ...(quoted === undefined ? {} : { next: `rumik docs status ${quoted}` }),
    };
  }
  if (result.error === undefined) return undefined;
  const { guide, next } = nextStepFor(
    new RumikApiError({
      code: result.error.code as RumikApiError["code"],
      message: result.error.message,
      status: 0,
      reason: result.error.reason,
      field: result.error.field,
    }),
    { path: ["docs", "push"] },
  );
  return { guide, ...(next === undefined || result.error.code === "VALIDATION" ? {} : { next }) };
}

const guideLines = (steps: readonly (NextStep | undefined)[]): string[] =>
  [...new Set(steps.flatMap((step) => (step === undefined ? [] : [step.guide])))].map(
    (guide) => `guide: rumik guide ${guide}`,
  );

function scanRecord(item: ScanItem) {
  return {
    path: item.path,
    status: item.status,
    ...(item.entry === undefined ? {} : { key: item.entry.key, docId: item.entry.docId }),
    ...(item.conflicted === true ? { conflicted: true } : {}),
    ...(item.invalid === undefined ? {} : item.invalid),
    ...(item.note === undefined ? {} : { note: item.note }),
    ...fileStep(item),
  };
}

const status: Command = {
  path: ["docs", "status"],
  summary: "Show which files of a checkout are modified, new, deleted or invalid (reads only).",
  usage: "docs status <dir> [--json]",
  destination: "local",
  example: "rumik docs status ./docs",
  options: {},
  positionals: ["dir"],
  async run(ctx) {
    const { root, manifest } = loadCheckout(ctx);
    const items = scanCheckout(root, manifest);
    const counts = countByStatus(items);
    const shown = items.filter((item) => item.status !== "clean");
    const lines = [
      `${dirArg(ctx)}: ${counts.clean} clean, ${counts.modified} modified, ${counts.new} new, ${counts.deleted} deleted, ${counts.invalid} invalid.`,
      ...shown.map((item) => {
        const detail =
          item.invalid !== undefined
            ? `${item.invalid.reason}${item.invalid.line > 0 ? ` (line ${item.invalid.line}, ${item.invalid.construct})` : ` (${item.invalid.construct})`}`
            : item.conflicted === true
              ? "conflicted: edit it to resolve, then push"
              : (item.note ?? "");
        return `${STATUS_MARK[item.status]}${item.path}${detail === "" ? "" : `  ${detail}`}`;
      }),
      ...guideLines(shown.map(fileStep)),
    ];
    ctx.print({ dir: dirArg(ctx), counts, files: items.map(scanRecord) }, lines.join("\n"));
  },
};

const ACTION_MARK: Record<PushAction, string> = {
  created: "created",
  updated: "updated",
  merged: "merged",
  conflict: "CONFLICT",
  proposed: "proposed",
  unchanged: "unchanged",
  invalid: "invalid",
  failed: "FAILED",
  skipped: "skipped",
  "would-create": "would create",
  "would-update": "would update",
};

const preview = (text: string) => {
  const lines = text.split("\n");
  return lines.length > 6 ? `${lines.slice(0, 6).join("\n")}\n…` : text;
};

function hunkText(hunk: ConflictHunk): string {
  return [
    `hunk ${hunk.id} (${hunk.reason})`,
    indent(`base:\n${indent(preview(hunk.base) || "(nothing)")}`),
    indent(`mine:\n${indent(preview(hunk.mine) || "(nothing)")}`),
    indent(`theirs:\n${indent(preview(hunk.theirs) || "(nothing)")}`),
  ].join("\n");
}

function pushLine(result: PushResult): string {
  const head = `${ACTION_MARK[result.action]}  ${result.path}${result.key === undefined ? "" : ` -> ${result.key}`}`;
  switch (result.action) {
    case "invalid":
      return `${head}: ${result.invalid?.reason ?? ""}${result.invalid !== undefined && result.invalid.line > 0 ? ` (line ${result.invalid.line}, ${result.invalid.construct})` : ""}`;
    case "failed":
      return `${head}: [${result.error?.code}] ${truncate(result.error?.message ?? "", 160)}`;
    case "conflict": {
      const conflict = result.conflict!;
      return [
        `${head}: both changed it (${conflict.reason}); nothing was overwritten.`,
        indent(
          `Report: ${conflict.reportDir}/ (base.md, mine.md, theirs.md, merge.md). Edit ${result.path} to resolve it, then push again.`,
        ),
        ...conflict.hunks.map((hunk) => indent(hunkText(hunk))),
      ].join("\n");
    }
    default:
      return result.note === undefined ? head : `${head}  (${result.note})`;
  }
}

/** Conflict wins (4), then the first failure's own code, then invalid files (2). */
export function pushExitCode(results: readonly PushResult[]): number {
  if (results.some((result) => result.action === "conflict")) return 4;
  const failed = results.find((result) => result.action === "failed");
  if (failed?.error !== undefined) {
    return exitCodeFor(
      new RumikApiError({
        code: failed.error.code as RumikApiError["code"],
        message: failed.error.message,
        status: 0,
      }),
    );
  }
  return results.some((result) => result.action === "invalid") ? 2 : 0;
}

const push: Command = {
  path: ["docs", "push"],
  summary:
    "Send a checkout's changes, one document at a time; a clash is reported, never overwritten.",
  usage:
    "docs push <dir> [--team <KEY>] [--on-conflict report|draft] [--draft] [--dry-run] [--json]",
  example: "rumik docs push ./docs --on-conflict draft",
  options: {
    team: {
      type: "string",
      placeholder: "KEY",
      description: "The team new files are created in (default: the checkout's --team).",
    },
    "on-conflict": {
      type: "string",
      placeholder: "report|draft",
      description:
        "What a clash does: write a conflict report to resolve by hand (report, the default) or upload your change as a proposal a member resolves in the Offline 3-way merge screen (draft).",
    },
    draft: {
      type: "boolean",
      description:
        "Park every body change as a proposal for a member to review and publish; nothing is written to the document.",
    },
    "dry-run": { type: "boolean", description: "Show what would be sent; change nothing." },
  },
  positionals: ["dir"],
  checkoutFolder: true,
  async run(ctx) {
    const { root, manifest } = loadCheckout(ctx);
    const items = scanCheckout(root, manifest);
    const team = ctx.opts.str("team");
    const dryRun = ctx.opts.bool("dry-run");
    const draft = ctx.opts.bool("draft");
    const onConflict = ctx.opts.str("on-conflict");
    if (onConflict !== undefined && onConflict !== "report" && onConflict !== "draft") {
      throw usageError(`--on-conflict takes report or draft, not "${onConflict}".`, {
        field: "on-conflict",
      });
    }
    const workspace = await ctx.workspace();
    const outcome = await pushCheckout(
      { client: ctx.client(), note: ctx.note, workspace: () => ctx.workspace() },
      root,
      manifest,
      items,
      {
        ...(team === undefined ? {} : { team }),
        dryRun,
        ...(draft ? { draft } : {}),
        ...(onConflict === undefined ? {} : { onConflict }),
      },
    );
    const counts: Partial<Record<PushAction, number>> = {};
    for (const result of outcome.results) counts[result.action] = (counts[result.action] ?? 0) + 1;
    const summary = Object.entries(counts)
      .map(([action, count]) => `${count} ${ACTION_MARK[action as PushAction]}`)
      .join(", ");
    const lines = [
      ...outcome.results.map(pushLine),
      ...(outcome.deleted.length === 0
        ? []
        : [
            `${outcome.deleted.length} file(s) deleted locally (${outcome.deleted.join(", ")}); their documents stay on the server, push never deletes.`,
          ]),
      outcome.results.length === 0 ? "Nothing to push." : `${dryRun ? "Dry run: " : ""}${summary}.`,
      ...guideLines(outcome.results.map((result) => pushStep(result, dirArg(ctx)))),
      `Workspace: ${workspace.slug}.`,
    ];
    ctx.print(
      {
        dir: dirArg(ctx),
        dryRun,
        counts,
        results: outcome.results.map((result) => ({
          ...result,
          ...pushStep(result, dirArg(ctx)),
        })),
        deleted: outcome.deleted,
        workspace: { id: workspace.id, slug: workspace.slug },
      },
      lines.join("\n"),
    );
    const code = pushExitCode(outcome.results);
    return code === 0 ? undefined : code;
  },
};

export const checkoutCommands: Command[] = [checkout, status, push];
