import { useEffect, useState } from "react";
import type { ConflictResolver } from "@rumik/domain/docs";
import { commands } from "@/bindings";
import { createClaudeResolver } from "./ade-conflict-resolver";

const claude = createClaudeResolver((prompt) => commands.adeRun(prompt));

/** The resolver the member configured in Settings, or `undefined` while none is. */
export function useAdeResolver(): ConflictResolver | undefined {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    commands
      .adeGetConfig()
      .then(
        (config) => live && setEnabled(config.preset === "claude" && config.binaryPath !== null),
      )
      .catch(() => live && setEnabled(false));
    return () => {
      live = false;
    };
  }, []);
  return enabled ? claude : undefined;
}
