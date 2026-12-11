import { describe, expect, it } from "vitest";
import { ROOT_KINDS } from "../convex/lib/rootKinds";

// Vite's `import.meta.glob` options `eager`, `import` and `query` are in vite@7.3.1
// `types/importGlob.d.ts:16,20,24`; packages/convex-api resolves vitest 4.1.10, whose `vite` link
// points at 7.3.1, not the root catalog's 7.3.0 (which also installs).
const sources = import.meta.glob("../convex/model/*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Drops comments, keeps string contents out of the way of the bracket matching. */
function blank(source: string): string {
  let out = "";
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i++;
    } else if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      let literal = quote;
      for (i++; i < source.length && source[i] !== quote; i++) {
        literal += source[i] === "\\" ? (source[++i] ?? "") : source[i];
      }
      out += literal + quote;
    } else {
      out += c;
    }
  }
  return out;
}

/** The text of every argument of the call whose `(` is at `open`, split at depth-1 commas. */
function callArguments(source: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = open; i < source.length; i++) {
    const c = source[i]!;
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < source.length && source[j] !== c) j += source[j] === "\\" ? 2 : 1;
      current += source.slice(i, j + 1);
      i = j;
      continue;
    }
    if ("([{".includes(c)) {
      depth++;
      if (depth === 1) continue;
    } else if (")]}".includes(c)) {
      depth--;
      if (depth === 0) {
        if (current.trim() !== "") args.push(current.trim());
        return args;
      }
    } else if (c === "," && depth === 1) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += c;
  }
  throw new Error("unbalanced call");
}

/** The keys that sit directly in an object literal's braces. */
function topLevelKeys(literal: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  let current = "";
  const flush = () => {
    const match = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)/.exec(current);
    if (match !== null) keys.push(current.trimStart().startsWith("...") ? "..." : match[1]!);
    current = "";
  };
  for (let i = 0; i < literal.length; i++) {
    const c = literal[i]!;
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < literal.length && literal[j] !== c) j += literal[j] === "\\" ? 2 : 1;
      current += literal.slice(i, j + 1);
      i = j;
      continue;
    }
    if ("([{".includes(c)) {
      depth++;
      if (depth === 1) continue;
    } else if (")]}".includes(c)) {
      depth--;
      if (depth === 0) {
        flush();
        break;
      }
    } else if (c === "," && depth === 1) {
      flush();
      continue;
    }
    current += c;
  }
  return keys;
}

type Call = { file: string; fn: string; op: string };

/** Every `appendOperation(op)` (1st argument) and `appendOperationWith(db, ws, actor, op)` (4th). */
export function operationCalls(files: Record<string, string>): Call[] {
  const calls: Call[] = [];
  for (const [path, raw] of Object.entries(files)) {
    const source = blank(raw);
    for (const match of source.matchAll(/\b(appendOperationWith|appendOperation)\(/g)) {
      const fn = match[1]!;
      const args = callArguments(source, match.index! + match[0].length - 1);
      calls.push({ file: path, fn, op: args[fn === "appendOperation" ? 0 : 3] ?? "" });
    }
  }
  return calls;
}

/** Why a call is not acceptable, or `null`. */
export function problemWith(call: Call): string | null {
  if (!call.op.startsWith("{") || !call.op.endsWith("}"))
    return "the operation is not an inline object literal";
  const keys = topLevelKeys(call.op);
  if (keys.includes("...")) return "the operation spreads another object";
  if (!keys.includes("rootRev")) return "the operation has no rootRev";
  const rootKind = /\brootKind:\s*"(\w+)"/.exec(call.op)?.[1];
  if (rootKind === undefined || !Object.keys(ROOT_KINDS).includes(rootKind)) {
    return "the rootKind is not a literal from ROOT_KINDS";
  }
  return null;
}

describe("rootRev", () => {
  it("appendOperation callers pass rootRev", () => {
    const calls = operationCalls(sources);
    // A scan that finds nothing proves nothing: the model modules hold dozens of writers.
    expect(calls.length).toBeGreaterThanOrEqual(30);
    const failures = calls
      .map((call) => ({ call, problem: problemWith(call) }))
      .filter((entry) => entry.problem !== null)
      .map((entry) => `${entry.call.file}: ${entry.call.fn}: ${entry.problem}`);
    expect(failures).toEqual([]);
  });

  it("the scan itself rejects what it should", () => {
    const bad = (source: string) => operationCalls({ "x.ts": source }).map(problemWith);
    expect(bad("await ctx.sys.appendOperation({ kind: 'update', rootKind: 'issue' });")).toEqual([
      "the operation has no rootRev",
    ]);
    expect(bad("await ctx.sys.appendOperation(op);")).toEqual([
      "the operation is not an inline object literal",
    ]);
    expect(bad("await appendOperationWith(db, ws, actor, { ...base, rootRev: 1 });")).toEqual([
      "the operation spreads another object",
    ]);
    expect(
      bad("await appendOperationWith(db, ws, actor, { rootRev: 1, rootKind: 'doc' });"),
    ).toEqual(["the rootKind is not a literal from ROOT_KINDS"]);
    // A rootRev nested in the patch does not count; a good call passes.
    expect(
      bad('await ctx.sys.appendOperation({ rootKind: "issue", patch: { rootRev: 1 } });'),
    ).toEqual(["the operation has no rootRev"]);
    expect(
      bad(
        'await ctx.sys.appendOperation({ rootKind: "issue", rootRev: rev, patch: { a: [1, 2] } });',
      ),
    ).toEqual([null]);
  });
});
