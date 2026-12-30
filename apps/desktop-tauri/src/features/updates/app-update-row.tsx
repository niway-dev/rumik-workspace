import { useEffect, useState } from "react";
import { useTranslations } from "@rumik/i18n";
import { Button, SettingsRow } from "@rumik/web-ui";
import type { UpdateCheck, UpdateStatus } from "@/bindings";
import {
  restartToUpdate,
  tauriUpdateSource,
  watchUpdateStatus,
  type UpdateSource,
} from "./update-source";

/** What each state adds under the version. A check that has not run yet leaves the row's hint. */
const CHECK_TEXT = {
  idle: null,
  checking: "checking",
  downloading: "downloading",
  upToDate: "upToDate",
  failed: "checkFailed",
  unsupported: "unsupported",
} as const satisfies Record<UpdateCheck, string | null>;

/** The version that runs, what the last check found, and the button for the next step. */
export function AppUpdateRow({
  row,
  source = tauriUpdateSource,
}: {
  row: { settingId: string; label: string; hint: string | undefined };
  source?: UpdateSource;
}) {
  const t = useTranslations("desktopUpdate");
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => watchUpdateStatus(source, setStatus), [source]);
  // Outside the app (the renderer in a browser) there is no updater to show.
  if (status === null) return <SettingsRow {...row} />;

  const version = status.currentVersion;
  const ready = status.readyVersion;
  const busy = status.check === "checking" || status.check === "downloading";
  const text = CHECK_TEXT[status.check];
  let answer = text === null ? row.hint : t(text, { version });
  if (ready !== null) {
    answer = status.installFailed ? t("failed") : t("ready", { version: ready });
  }
  return (
    <SettingsRow
      settingId={row.settingId}
      label={row.label}
      hint={
        <>
          {status.check === "upToDate" && ready === null ? null : `${t("version", { version })}. `}
          <span role="status">{answer}</span>
        </>
      }
    >
      {ready !== null ? (
        <Button size="sm" onClick={() => restartToUpdate(source)}>
          {t("restart")}
        </Button>
      ) : status.check === "unsupported" ? null : (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            source.check().catch((error: unknown) => {
              console.error("could not check for updates", error);
            });
          }}
        >
          {t("check")}
        </Button>
      )}
    </SettingsRow>
  );
}
