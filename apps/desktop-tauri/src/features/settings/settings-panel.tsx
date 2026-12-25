import type { MouseEvent } from "react";
import {
  SettingsPanel,
  type SettingsPageId,
  type SettingsTarget,
  type VisibleSettings,
} from "@rumik/web-ui";
import { isCapturingShortcut } from "@/lib/shortcut-capture";
import { useSettingsCopy } from "./settings-copy";

/** The Settings sidebar: the pages this viewer can open, and search over their rows. */
export function DesktopSettingsPanel({
  visible,
  current,
  onOpen,
  onOpenNewTab,
}: {
  visible: VisibleSettings;
  current: { page?: SettingsPageId; teamId?: string } | null;
  onOpen(target: SettingsTarget, event?: MouseEvent): void;
  onOpenNewTab?(target: SettingsTarget, event: MouseEvent): void;
}) {
  const copy = useSettingsCopy();
  return (
    <SettingsPanel
      visible={visible}
      current={
        current === null
          ? null
          : {
              page: current.page ?? "preferences",
              ...(current.teamId === undefined ? {} : { teamId: current.teamId }),
            }
      }
      resolve={(target) => ({
        onClick: (event) => onOpen(target, event as MouseEvent | undefined),
        ...(onOpenNewTab === undefined
          ? {}
          : { onAuxClick: (event) => onOpenNewTab(target, event as MouseEvent) }),
      })}
      isShortcutBlocked={isCapturingShortcut}
      copy={copy.panel}
    />
  );
}
