import { useEffect, useState } from "react";
import type { ConflictResolver } from "@rumik/domain/docs";
import { commands } from "@/bindings";
import { createClaudeResolver } from "./ade-conflict-resolver";

const claude = createClaudeResolver((prompt) => commands.adeRun(prompt));

/** Fired by the Settings card after it saved the config, so an open Docs screen re-reads it. */
export const ADE_CONFIG_CHANGED = "rumik:ade-config-changed";

/** The resolver the member configured in Settings, or `undefined` while none is. */
export function useAdeResolver(): ConflictResolver | undefined {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () => {
      commands
        .adeGetConfig()
        .then(
          (config) => live && setEnabled(config.preset === "claude" && config.binaryPath !== null),
        )
        .catch(() => live && setEnabled(false));
    };
    read();
    window.addEventListener(ADE_CONFIG_CHANGED, read);
    return () => {
      live = false;
      window.removeEventListener(ADE_CONFIG_CHANGED, read);
    };
  }, []);
  return enabled ? claude : undefined;
}

/** Whether the member picked the Claude CLI in Settings; the note AI tools stay hidden until then. */
export function useAdeConfigured(): boolean {
  return useAdeResolver() !== undefined;
}
