import { useCallback, useEffect, useRef, useState } from "react";
import type { SettingsPageId, SettingsTarget } from "@rumik/web-ui";
import type { SettingsHighlight } from "./settings-page";

/**
 * The row a search result points at. It is shell state, never part of the tab's location: it lasts
 * until Settings moves to another page.
 */
export function useSettingsHighlight(
  current: { page?: SettingsPageId; teamId?: string } | null,
): [SettingsHighlight | null, (target: SettingsTarget) => void] {
  const [highlight, setHighlight] = useState<SettingsHighlight | null>(null);
  const jumps = useRef(0);
  const arrived = useRef(false);
  const page = current === null ? null : (current.page ?? "preferences");
  const teamId = current?.teamId;

  useEffect(() => {
    if (highlight === null) return;
    if (page === highlight.page && teamId === highlight.teamId) {
      arrived.current = true;
    } else if (arrived.current) {
      setHighlight(null);
    }
  }, [highlight, page, teamId]);

  const point = useCallback((target: SettingsTarget) => {
    arrived.current = false;
    if (target.settingId === undefined) {
      setHighlight(null);
      return;
    }
    jumps.current += 1;
    setHighlight({
      page: target.page,
      settingId: target.settingId,
      seq: jumps.current,
      ...(target.teamId === undefined ? {} : { teamId: target.teamId }),
    });
  }, []);

  return [highlight, point];
}
