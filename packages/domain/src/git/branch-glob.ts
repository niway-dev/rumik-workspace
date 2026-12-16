/** The longest glob a rule may hold. */
export const MAX_BRANCH_GLOB_LENGTH = 128;

/**
 * Why `pattern` cannot be a branch glob, or `null` when it can: non-empty, at most 128 characters,
 * and no whitespace or control characters (a branch name never holds either).
 */
export function validateBranchGlob(pattern: string): string | null {
  if (pattern === "") return "A branch pattern cannot be empty.";
  if (pattern.length > MAX_BRANCH_GLOB_LENGTH) {
    return `A branch pattern is at most ${MAX_BRANCH_GLOB_LENGTH} characters.`;
  }
  // oxlint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(pattern)) {
    return "A branch pattern cannot hold whitespace or control characters.";
  }
  return null;
}

/**
 * Does `branch` match `pattern`? `*` is any run of characters except `/`, `**` any run including
 * `/`, `?` exactly one character that is not `/`; everything else matches itself. A table over
 * pattern and branch positions, so the cost is O(pattern x branch) whatever the pattern holds: no
 * regular expression is built, so a hostile pattern cannot backtrack.
 */
export function matchBranchGlob(pattern: string, branch: string): boolean {
  // Collapse `**` runs into one token so `***` is not a quadratic pattern.
  type Token =
    | { kind: "star" }
    | { kind: "globstar" }
    | { kind: "any" }
    | { kind: "char"; char: string };
  const tokens: Token[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === "*") {
      let end = i;
      while (pattern[end + 1] === "*") end++;
      tokens.push({ kind: end > i ? "globstar" : "star" });
      i = end;
    } else if (char === "?") {
      tokens.push({ kind: "any" });
    } else {
      tokens.push({ kind: "char", char });
    }
  }

  // reachable[j] = the tokens consumed so far can have consumed exactly the first j characters.
  let reachable = Array.from({ length: branch.length + 1 }, () => false);
  reachable[0] = true;
  for (const token of tokens) {
    const next = Array.from({ length: branch.length + 1 }, () => false);
    if (token.kind === "star" || token.kind === "globstar") {
      // Zero characters, or one more character while the run is still allowed.
      for (let j = 0; j <= branch.length; j++) {
        if (reachable[j]) next[j] = true;
        if (j > 0 && next[j - 1] && (token.kind === "globstar" || branch[j - 1] !== "/")) {
          next[j] = true;
        }
      }
    } else {
      for (let j = 1; j <= branch.length; j++) {
        if (!reachable[j - 1]) continue;
        const ch = branch[j - 1]!;
        if (token.kind === "any" ? ch !== "/" : ch === token.char) next[j] = true;
      }
    }
    reachable = next;
  }
  return reachable[branch.length]!;
}
