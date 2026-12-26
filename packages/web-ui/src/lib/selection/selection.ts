export function rangeOf(order: readonly string[], anchor: string | null, target: string): string[] {
  const to = order.indexOf(target);
  if (to === -1) return [];
  const from = anchor === null ? -1 : order.indexOf(anchor);
  if (from === -1) return [target];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export function retainVisible(
  selected: ReadonlySet<string>,
  visible: readonly string[],
): ReadonlySet<string> {
  const shown = new Set(visible);
  const kept = [...selected].filter((id) => shown.has(id));
  return kept.length === selected.size ? selected : new Set(kept);
}
