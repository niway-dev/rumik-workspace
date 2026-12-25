import type { MouseEvent } from "react";
import type { SettingsPageId, SettingsTarget } from "@rumik/web-ui";
import type { DesktopLocation } from "@/features/tabs/desktop-location";
import { DesktopSettingsPanel } from "./settings-panel";
import { SettingsPage, type SettingsHighlight } from "./settings-page";
import type { SettingsShell } from "./settings-shell";
import { useSignedInSettings } from "./use-visible-settings";

/** The Settings sidebar of a signed-in viewer, drawn in the area panel. */
export function SignedInSettingsPanel({
  location,
  onOpen,
  onOpenNewTab,
}: {
  /** The tab's location: a settings page, or the workspace screen listed under Teams. */
  location: DesktopLocation | null;
  onOpen(target: SettingsTarget, event?: MouseEvent): void;
  onOpenNewTab(target: SettingsTarget, event: MouseEvent): void;
}) {
  const { visible } = useSignedInSettings();
  const current: { page?: SettingsPageId; teamId?: string } | null =
    location?.kind === "settings"
      ? location
      : location?.kind === "workspace"
        ? { page: "teams" }
        : null;
  return (
    <DesktopSettingsPanel
      visible={visible}
      current={current}
      onOpen={onOpen}
      onOpenNewTab={onOpenNewTab}
    />
  );
}

/** The Settings page of a signed-in viewer, drawn in the tab panel. */
export function SignedInSettingsPage({
  location,
  highlight,
  webUrl,
  siteUrl,
  open,
}: {
  location: { page?: SettingsPageId; teamId?: string };
  highlight: SettingsHighlight | null;
} & Pick<SettingsShell, "webUrl" | "siteUrl" | "open">) {
  const { visible, data } = useSignedInSettings();
  return (
    <SettingsPage
      visible={visible}
      location={location}
      highlight={highlight}
      shell={{ ...data, webUrl, siteUrl, open }}
    />
  );
}
