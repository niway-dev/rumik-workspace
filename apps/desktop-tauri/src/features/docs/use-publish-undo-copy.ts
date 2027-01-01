import { useMemo } from "react";
import { useTranslations } from "@rumik/i18n";

export function usePublishUndoCopy() {
  const t = useTranslations("publishUndo");
  const trash = useTranslations("trash");
  return useMemo(
    () => ({
      messages: {
        offline: t("offline"),
        offlineDraft: trash("offlineDraft"),
        unsaved: t("unsaved"),
        unpublished: t("unpublished"),
        unavailable: t("unavailable"),
      },
      published: (destination: string) => t("published", { destination }),
      undo: t("undo"),
      undone: (title: string) => t("undone", { title: title || trash("untitled") }),
    }),
    [t, trash],
  );
}
