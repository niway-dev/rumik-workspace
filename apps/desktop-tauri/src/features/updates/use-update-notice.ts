import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useTranslations } from "@rumik/i18n";
import { toastUpdate } from "@rumik/web-ui";
import { commands, events, type UpdateStatus } from "@/bindings";

export type UpdateSource = {
  status(): Promise<UpdateStatus | null>;
  listen(handler: (status: UpdateStatus) => void): Promise<() => void>;
  restart(): Promise<unknown>;
};

const tauriUpdateSource: UpdateSource = {
  status: async () => (isTauri() ? commands.updateStatus() : null),
  listen: async (handler) =>
    isTauri()
      ? events.updateStatusChanged.listen((event) => handler(event.payload))
      : () => undefined,
  restart: () => commands.updateRestart(),
};

/**
 * Says when the Rust core has an update ready and offers the restart that brings it. The core
 * downloads and installs (`updater.rs`); the tray menu offers the same restart.
 */
export function useUpdateNotice(source: UpdateSource = tauriUpdateSource): void {
  const t = useTranslations("desktopUpdate");
  useEffect(() => {
    let live = true;
    // An event is newer than the status asked for on mount, whichever answers first.
    let heard = false;
    let stop: (() => void) | null = null;

    const show = (status: UpdateStatus) => {
      if (status.readyVersion === null) return;
      toastUpdate({
        message: status.installFailed ? t("failed") : t("ready", { version: status.readyVersion }),
        failed: status.installFailed,
        restartLabel: t("restart"),
        onRestart: () => {
          source.restart().catch((error: unknown) => {
            console.error("could not restart to update", error);
          });
        },
      });
    };

    const start = async () => {
      const unlisten = await source.listen((status) => {
        if (!live) return;
        heard = true;
        show(status);
      });
      if (!live) {
        unlisten();
        return;
      }
      stop = unlisten;
      const status = await source.status();
      if (live && !heard && status !== null) show(status);
    };
    start().catch((error: unknown) => {
      console.error("could not read the update state", error);
    });

    return () => {
      live = false;
      stop?.();
    };
  }, [source, t]);
}
