import { useMemo } from "react";
import { useLocale, useTranslations } from "use-intl";

/** The words and times of a document's timeline, in the shape its panel takes. */
export function useDocTimelineCopy() {
  const t = useTranslations("docTimeline");
  const locale = useLocale();
  return useMemo(() => {
    const time = new Intl.DateTimeFormat(locale, {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
    const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" });
    return {
      formatTime: (at: number) => time.format(at),
      formatDay: (at: number) => day.format(at),
      /** Why going back waits while the document is read-only here. */
      readOnly: t("readOnly"),
      copy: {
        title: t("title"),
        close: t("close"),
        loading: t("loading"),
        offline: t("offline"),
        error: t("error"),
        retry: t("retry"),
        empty: t("empty"),
        draftsError: t("draftsError"),
        draftVersion: t("draftVersion"),
        closedDraft: t("closedDraft"),
        onlyYou: t("onlyYou"),
        expires: (date: string) => t("expires", { date }),
        expired: (date: string) => t("expired", { date }),
        loadMore: t("loadMore"),
        loadingMore: t("loadingMore"),
        versions: (count: number) => t("versions", { count }),
        back: t("back"),
        versionLoading: t("versionLoading"),
        versionError: t("versionError"),
        emptyVersion: t("emptyVersion"),
        goBack: t("goBack"),
        goingBack: t("goingBack"),
        confirmText: t("confirmText"),
        confirm: t("confirm"),
        shareText: t("shareText"),
        share: t("share"),
        cancel: t("cancel"),
        done: t("done"),
        blocked: t("blocked"),
        refused: t("refused"),
        sources: {
          save: t("sources.save"),
          publish: t("sources.publish"),
          ot_snapshot: t("sources.ot_snapshot"),
          agent: t("sources.agent"),
          mirror: t("sources.mirror"),
        },
        authors: {
          agent: t("authors.agent"),
          github: t("authors.github"),
          system: t("authors.system"),
          former: t("authors.former"),
          unnamed: t("authors.unnamed"),
        },
      },
    };
  }, [t, locale]);
}
