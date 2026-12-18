/** One block of a line diff. Lines start with `+` (added), `-` (removed) or a space (context). */
export type Hunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
};

type Op = { kind: " " | "+" | "-"; text: string };

/** Longest-common-subsequence edit script over lines, after trimming the shared head and tail. */
function editScript(a: string[], b: string[]): Op[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const ops: Op[] = a.slice(0, head).map((text) => ({ kind: " ", text }));
  if (midA.length * midB.length > 4_000_000) {
    // Two huge, unrelated texts: say "replaced" instead of spending seconds on an exact script.
    for (const text of midA) ops.push({ kind: "-", text });
    for (const text of midB) ops.push({ kind: "+", text });
  } else {
    const n = midA.length;
    const m = midB.length;
    const lcs: number[][] = Array.from({ length: n + 1 }, () =>
      Array.from({ length: m + 1 }, () => 0),
    );
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i]![j] =
          midA[i] === midB[j]
            ? lcs[i + 1]![j + 1]! + 1
            : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ kind: " ", text: midA[i]! });
        i++;
        j++;
      } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
        ops.push({ kind: "-", text: midA[i++]! });
      } else {
        ops.push({ kind: "+", text: midB[j++]! });
      }
    }
    while (i < n) ops.push({ kind: "-", text: midA[i++]! });
    while (j < m) ops.push({ kind: "+", text: midB[j++]! });
  }
  for (const text of a.slice(a.length - tail)) ops.push({ kind: " ", text });
  return ops;
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** A unified line diff of two Markdown texts: hunks with `context` unchanged lines around each change. */
export function diffLines(before: string, after: string, context = 2): Hunk[] {
  const ops = editScript(splitLines(before), splitLines(after));
  const changed = ops.flatMap((op, index) => (op.kind === " " ? [] : [index]));
  if (changed.length === 0) return [];
  // Merge changes whose context windows touch into one hunk.
  const ranges: [number, number][] = [];
  for (const index of changed) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length - 1, index + context);
    const last = ranges[ranges.length - 1];
    if (last !== undefined && start <= last[1] + 1) last[1] = end;
    else ranges.push([start, end]);
  }
  // Line numbers are 1-based; count how many old and new lines come before each op.
  const oldBefore: number[] = [];
  const newBefore: number[] = [];
  let o = 0;
  let n = 0;
  for (const op of ops) {
    oldBefore.push(o);
    newBefore.push(n);
    if (op.kind !== "+") o++;
    if (op.kind !== "-") n++;
  }
  return ranges.map(([start, end]) => {
    const slice = ops.slice(start, end + 1);
    return {
      oldStart: oldBefore[start]! + 1,
      oldLines: slice.filter((op) => op.kind !== "+").length,
      newStart: newBefore[start]! + 1,
      newLines: slice.filter((op) => op.kind !== "-").length,
      lines: slice.map((op) => `${op.kind}${op.text}`),
    };
  });
}

export function renderHunks(hunks: Hunk[]): string {
  return hunks
    .map(
      (hunk) =>
        `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join("\n")}`,
    )
    .join("\n");
}
