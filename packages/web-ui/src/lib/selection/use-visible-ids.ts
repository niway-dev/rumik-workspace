import { useEffect, useRef } from "react";

export function useVisibleIds(
  ids: readonly string[],
  report: ((ids: readonly string[]) => void) | undefined,
): void {
  const latest = useRef(ids);
  latest.current = ids;
  const key = ids.join(" ");
  useEffect(() => {
    report?.(latest.current);
  }, [key, report]);
}
