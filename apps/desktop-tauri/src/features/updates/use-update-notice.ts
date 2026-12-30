import { useEffect, useRef } from "react";
import { useTranslations } from "@rumik/i18n";
import { toastUpdate, toastUpdateCheck } from "@rumik/web-ui";
import type { UpdateStatus } from "@/bindings";
import {
  restartToUpdate,
  tauriUpdateSource,
  watchUpdateStatus,
  type UpdateSource,
} from "./update-source";

/**
 * Says when the Rust core has an update ready and offers the restart that brings it (the tray menu
 * offers the same one), and answers a check asked for in the macOS app menu.
 *
 * The core checks every few hours and publishes each step, so a notice the member closed comes back
 * only for another version, or when they ask (`announce`).
 */
export function useUpdateNotice(source: UpdateSource = tauriUpdateSource): void {
  const t = useTranslations("desktopUpdate");
  // Kept across a change of language, which runs the effect again.
  const said = useRef<string | null>(null);
  useEffect(
    () =>
      watchUpdateStatus(source, (status) => {
        if (status.readyVersion === null) {
          if (status.announce) toastUpdateCheck(checkNotice(status, t));
          return;
        }
        const notice = `${status.readyVersion} ${status.installFailed}`;
        if (!status.announce && said.current === notice) return;
        said.current = notice;
        toastUpdate({
          message: status.installFailed
            ? t("failed")
            : t("ready", { version: status.readyVersion }),
          failed: status.installFailed,
          restartLabel: t("restart"),
          onRestart: () => restartToUpdate(source),
        });
      }),
    [source, t],
  );
}

function checkNotice(
  { check, currentVersion }: UpdateStatus,
  t: ReturnType<typeof useTranslations<"desktopUpdate">>,
): Parameters<typeof toastUpdateCheck>[0] {
  switch (check) {
    case "checking":
      return { tone: "loading", message: t("checking") };
    case "downloading":
      return { tone: "loading", message: t("downloading") };
    case "upToDate":
      return { tone: "success", message: t("upToDate", { version: currentVersion }) };
    case "unsupported":
      return { tone: "info", message: t("unsupported") };
    // `idle` without a ready version: the update is there, but it was not brought in.
    case "failed":
    case "idle":
      return { tone: "error", message: t("checkFailed") };
  }
}
