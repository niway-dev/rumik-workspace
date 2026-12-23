import { useLayoutEffect } from "react";
import { useHomePanel } from "@rumik/sync-react";

export type HomePanelData = ReturnType<typeof useHomePanel>;

export const NO_HOME_PANEL: HomePanelData = { counts: {}, pins: [] };

/**
 * Runs `useHomePanel` beside the shell and hands it the counts and pins only when they change. The
 * hook reads Today, titles included, so called in the shell it re-rendered the screen on a rename
 * of an assigned issue. A leaf that draws nothing; it also keeps Today's read warm.
 */
export function HomePanelSource({
  isAdminOnWeb,
  onChange,
}: {
  isAdminOnWeb: boolean;
  onChange: (panel: HomePanelData) => void;
}) {
  const panel = useHomePanel({ isAdminOnWeb });
  const json = JSON.stringify(panel);
  useLayoutEffect(() => onChange(JSON.parse(json) as HomePanelData), [json, onChange]);
  return null;
}
