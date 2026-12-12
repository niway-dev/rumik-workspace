/**
 * `git check-ref-format` rules for a branch name, without spawning git. The domain tests
 * cross-check this against the real command.
 */
export function isValidGitRefName(name: string): boolean {
  if (name.length === 0 || name === "@") return false;
  // Control characters, space, DEL and the characters git reserves for revision syntax.
  // oxlint-disable-next-line no-control-regex
  if (/[\u0000- \u007f~^:?*[\\]/.test(name)) return false;
  if (name.includes("..") || name.includes("@{") || name.includes("//")) return false;
  if (name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) return false;
  // `git branch` refuses a name that looks like an option.
  if (name.startsWith("-")) return false;
  return name.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}
