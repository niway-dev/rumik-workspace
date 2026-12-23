/**
 * Empirical buildBoard benchmark: 1,000 and 5,000 live issues with 500 draft ops, 30 warmed runs.
 * Usage: bun packages/sync-react/scripts/bench-board-overlay.ts
 */
import { buildBoard, type BoardInput, type DraftOp, type IssueLike } from "../src/draft-overlay";

const TEAM = "team-bench";
const SCOPE = `team:${TEAM}`;

const statuses = [
  { id: "s-backlog", name: "Backlog", category: "backlog" as const, position: 1 },
  { id: "s-todo", name: "Todo", category: "unstarted" as const, position: 2 },
  { id: "s-spec", name: "Spec Review", category: "unstarted" as const, position: 3 },
  { id: "s-progress", name: "In Progress", category: "started" as const, position: 4 },
  { id: "s-done", name: "Done", category: "completed" as const, position: 5 },
];

const labels = Array.from({ length: 40 }, (_, index) => ({
  id: `l-${index}`,
  name: `label-${index}`,
  color: `#${(index * 0x234567 + 0x102030).toString(16).slice(-6).padStart(6, "0")}`,
}));
const members = Array.from({ length: 100 }, (_, index) => ({
  memberId: `m-${index}`,
  displayName: `Member ${index}`,
  status: "active",
}));
const projects = Array.from({ length: 20 }, (_, index) => ({
  id: `p-${index}`,
  name: `Project ${index}`,
}));

export function makeFixture(issueCount: number): BoardInput {
  const issues: IssueLike[] = Array.from({ length: issueCount }, (_, index) => {
    const labelIds = [
      labels[index % labels.length]!.id,
      labels[(index * 7 + 3) % labels.length]!.id,
    ];
    return {
      id: `i-${index}`,
      key: `RMK-${index + 1}`,
      teamId: TEAM,
      title: `Issue number ${index}`,
      statusId: statuses[index % statuses.length]!.id,
      priority: index % 5,
      labelIds,
      ...(index % 10 === 0 ? {} : { assigneeMemberId: `m-${index % members.length}` }),
      ...(index % 3 === 0 ? { projectId: projects[index % projects.length]!.id } : {}),
      ...(index % 41 === 0 && index > 0 ? { parentIssueId: `i-${index - 1}` } : {}),
      ...(index % 7 === 0
        ? { dueDate: `2026-12-${String((index % 28) + 1).padStart(2, "0")}` }
        : {}),
      ...(index % 7 === 0 ? { startDate: "2026-12-01" } : {}),
      createdAt: 1_700_000_000_000 + index,
      updatedAt: 1_700_000_100_000 + index,
      rev: 1 + (index % 4),
      sortKey: `k${String(index).padStart(6, "0")}`,
    };
  });

  const ops: DraftOp[] = [];
  let seq = 1;
  // 100 draft creates.
  for (let index = 0; index < 100; index += 1) {
    ops.push({
      seq: seq++,
      opType: "create",
      targetKind: "issue",
      targetId: `d-${index}`,
      targetScopeKey: SCOPE,
      patch: {
        issueId: `d-${index}`,
        teamId: TEAM,
        title: `Draft create ${index}`,
        statusId: statuses[index % statuses.length]!.id,
        priority: index % 5,
        labelIds: [labels[index % labels.length]!.id],
        ...(index % 2 === 0 ? { assigneeMemberId: `m-${index % members.length}` } : {}),
      },
    });
  }
  // 350 drafted updates spread over live issues.
  for (let index = 0; index < 350; index += 1) {
    const target = (index * 13) % issueCount;
    const kind = index % 7;
    const patch =
      kind === 0
        ? { title: `Renamed ${index}` }
        : kind === 1
          ? { statusId: statuses[(index + 2) % statuses.length]!.id }
          : kind === 2
            ? {
                priority: index % 5,
                labelIds: [
                  labels[index % labels.length]!.id,
                  labels[(index * 3) % labels.length]!.id,
                ],
              }
            : kind === 3
              ? { sortKey: `k${String(target).padStart(6, "0")}-${index}` }
              : kind === 4
                ? { assigneeMemberId: index % 2 === 0 ? null : `m-${index % members.length}` }
                : kind === 5
                  ? { projectId: index % 2 === 0 ? null : projects[index % projects.length]!.id }
                  : { dueDate: null };
    ops.push({
      seq: seq++,
      opType: "update",
      targetKind: "issue",
      targetId: `i-${target}`,
      targetScopeKey: SCOPE,
      baseRev: 1,
      patch,
    });
  }
  // 50 irrelevant ops (another team or another target kind) that must be ignored.
  for (let index = 0; index < 50; index += 1) {
    const foreign = index % 2 === 0;
    ops.push({
      seq: seq++,
      opType: "update",
      targetKind: foreign ? "issue" : "doc",
      targetId: foreign ? `i-${index}` : `doc-${index}`,
      targetScopeKey: foreign ? "team:other" : SCOPE,
      baseRev: 1,
      patch: { title: foreign ? "Foreign" : "Wrong kind" },
    });
  }
  // Shuffle deterministically so seq sorting is exercised.
  const shuffled = ops
    .map((op, index) => ({ op, order: (index * 97 + 31) % ops.length }))
    .sort((a, b) => a.order - b.order || a.op.seq - b.op.seq)
    .map(({ op }) => op);

  return {
    teamId: TEAM,
    defaultStatusId: "s-backlog",
    statuses,
    issues,
    labels,
    members,
    projects,
    ops: shuffled,
  };
}

export function digest(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function benchmark(issueCount: number, runs = 30) {
  const input = makeFixture(issueCount);
  for (let index = 0; index < 3; index += 1) buildBoard(input);
  const samples: number[] = [];
  let output = "";
  for (let index = 0; index < runs; index += 1) {
    const started = performance.now();
    output = JSON.stringify(buildBoard(input));
    samples.push(performance.now() - started);
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = samples.reduce((total, value) => total + value, 0);
  return {
    issues: issueCount,
    ops: input.ops.length,
    runs,
    medianMs: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(3)),
    meanMs: Number((sum / runs).toFixed(3)),
    minMs: Number(sorted[0]!.toFixed(3)),
    maxMs: Number(sorted[sorted.length - 1]!.toFixed(3)),
    outputBytes: output.length,
    digest: digest(output),
  };
}

const isMain = (import.meta as ImportMeta & { main?: boolean }).main === true;
if (isMain) {
  const results = [benchmark(1_000), benchmark(5_000)];
  console.log(JSON.stringify(results, null, 2));
}
