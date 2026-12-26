import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { SwitcherCopy } from "@rumik/web-ui";

/** The words of the rail's workspace switcher. */
export function useWorkspaceSwitcherCopy(): SwitcherCopy {
  const t = useTranslations("workspaceSwitcher");
  return useMemo<SwitcherCopy>(
    () => ({
      caption: t("caption"),
      addWorkspace: t("addWorkspace"),
      workspaceSettings: t("workspaceSettings"),
      signIn: t("signIn"),
      currentWorkspace: t("currentWorkspace"),
      switchWorkspace: (name) => t("switchWorkspace", { name }),
      signOut: (name) => t("signOut", { name }),
    }),
    [t],
  );
}
