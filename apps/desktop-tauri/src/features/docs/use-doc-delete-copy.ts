import { useMemo } from "react";
import { useTranslations } from "@rumik/i18n";

/** Every word of deleting a doc on the desktop, in the member's language. */
export function useDocDeleteCopy() {
  const t = useTranslations("docDelete");
  // The refusals shared with the Trash screen are said with its words.
  const trash = useTranslations("trash");
  return useMemo(
    () => ({
      messages: {
        offline: trash("offline"),
        offlineDraft: trash("offlineDraft"),
        missingIssue: trash("missingIssue"),
        noWorkspace: trash("noWorkspace"),
        untitled: trash("untitled"),
        noAccess: t("noAccess"),
        deleteOffline: t("offline"),
        undoFailed: (title: string, reason: string) => t("undoFailed", { title, reason }),
      },
      control: { name: t("name"), action: t("action"), hint: t("hint") },
      dialog: {
        title: (title: string) => t("confirmTitle", { title }),
        description: t("confirmDescription"),
        cancel: t("cancel"),
        confirm: t("confirm"),
      },
      trashed: (title: string) => t("trashed", { title }),
      undo: t("undo"),
      openTrash: t("openTrash"),
      gone: t("gone"),
    }),
    [t, trash],
  );
}
