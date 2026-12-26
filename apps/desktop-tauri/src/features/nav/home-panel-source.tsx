import { useLayoutEffect, useMemo } from "react";
import { useHomePanel } from "@rumik/sync-react";
import { useUiCopy } from "@rumik/web-ui";

export type HomePanelData = ReturnType<typeof useHomePanel>;

export const NO_HOME_PANEL: HomePanelData = { counts: {}, pins: [] };

/**
 * Runs `useHomePanel` beside the shell and hands it the counts and pins only when they change. The
 * hook reads Today, titles included, so called in the shell it re-rendered the screen on a rename
 * of an assigned issue. A leaf that draws nothing; it also keeps Today's read warm.
 */
export function HomePanelSource({ onChange }: { onChange: (panel: HomePanelData) => void }) {
  const copy = useUiCopy().issues;
  // A pinned preset reads like its tab on the team screen.
  const presetLabels = useMemo(
    () => ({ ...copy.presets, "agent-leases": copy.readyForAgents }),
    [copy],
  );
  const panel = useHomePanel({ presetLabels });
  const json = JSON.stringify(panel);
  useLayoutEffect(() => onChange(JSON.parse(json) as HomePanelData), [json, onChange]);
  return null;
}
