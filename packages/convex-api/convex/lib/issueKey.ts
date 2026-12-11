const ISSUE_KEY = /^([A-Z]{2,5})-([1-9]\d*)$/;

export function formatIssueKey(prefix: string, n: number): string {
  return `${prefix}-${n}`;
}

/** `null` unless `key` is an uppercase prefix, a dash and a number without leading zeros. */
export function parseIssueKey(key: string): { prefix: string; number: number } | null {
  const match = ISSUE_KEY.exec(key);
  if (match === null) return null;
  const number = Number(match[2]);
  if (!Number.isSafeInteger(number)) return null;
  return { prefix: match[1]!, number };
}
