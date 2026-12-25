/**
 * `<prefix>-<number>`. The replica's issue rows carry `number`, not `key`, so this is the only
 * place that builds it. `null` while the workspace row has not arrived (show a skeleton key) and
 * for an issue without a number (a create the server has not accepted yet: show "Not synced yet").
 */
export function issueKeyOf(
  issue: { data: { number?: unknown } },
  workspace: { data: { issuePrefix?: unknown } } | null | undefined,
): string | null {
  const prefix = workspace?.data.issuePrefix;
  const { number } = issue.data;
  if (typeof prefix !== "string" || typeof number !== "number") return null;
  return `${prefix}-${number}`;
}
