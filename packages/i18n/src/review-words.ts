import { useMemo } from "react";
import { useTranslations } from "use-intl";

/**
 * The words of the draft review screens, in the shape `@rumik/sync-react`'s `ReviewWordsProvider`
 * takes. That package holds the same words in English; a test in the desktop app keeps the two
 * equal.
 */
export function useDocsReviewWords() {
  const t = useTranslations("docsReview");
  return useMemo(() => {
    const count =
      (key: "offline.tab" | "file.tab" | "app.tab" | "agent.tab") => (values: { count: number }) =>
        t(key, values);
    return {
      common: {
        publishedVersion: t("common.publishedVersion"),
        fromYou: t("common.fromYou"),
        fromTeam: t("common.fromTeam"),
        changedBoth: t("common.changedBoth"),
        deletedByYou: t("common.deletedByYou"),
        deletedByTeam: t("common.deletedByTeam"),
        deletedByBoth: t("common.deletedByBoth"),
        yourDraft: t("common.yourDraft"),
        reviewDraft: t("common.reviewDraft"),
        discardDraft: t("common.discardDraft"),
        chooseNext: t("common.chooseNext"),
        nothingOverlaps: t("common.nothingOverlaps"),
      },
      offline: {
        originLabel: t("offline.originLabel"),
        tab: count("offline.tab"),
        banner: t("offline.banner"),
        action: t("offline.action"),
        mineTitle: t("offline.mineTitle"),
        discardLabel: t("offline.discardLabel"),
        discardConfirm: t("offline.discardConfirm"),
        intro: t("offline.intro"),
      },
      file: {
        originLabel: t("file.originLabel"),
        tab: count("file.tab"),
        tabNone: t("file.tabNone"),
        banner: t("file.banner"),
        discardConfirm: t("file.discardConfirm"),
        intro: (values: { next: string }) => t("file.intro", values),
      },
      app: {
        originLabel: t("app.originLabel"),
        tab: count("app.tab"),
        tabNone: t("app.tabNone"),
        banner: t("app.banner"),
        discardConfirm: t("app.discardConfirm"),
        intro: (values: { next: string }) => t("app.intro", values),
      },
      agent: {
        originLabel: t("agent.originLabel"),
        tab: count("agent.tab"),
        tabNone: t("agent.tabNone"),
        mineTitle: t("agent.mineTitle"),
        banner: t("agent.banner"),
        bannerNamed: (values: { name: string }) => t("agent.bannerNamed", values),
        action: t("agent.action"),
        fromAgent: t("agent.fromAgent"),
        deletedByAgent: t("agent.deletedByAgent"),
        discardLabel: t("agent.discardLabel"),
        discardConfirm: t("agent.discardConfirm"),
        intro: (values: { next: string }) => t("agent.intro", values),
        also: (values: { properties: string }) => t("agent.also", values),
      },
      reasons: {
        modifyModify: t("reasons.modifyModify"),
        deleteModify: t("reasons.deleteModify"),
        insertInsert: t("reasons.insertInsert"),
        ambiguous: t("reasons.ambiguous"),
      },
      agentReasons: {
        modifyModify: t("agentReasons.modifyModify"),
        insertInsert: t("agentReasons.insertInsert"),
      },
      properties: {
        title: t("properties.title"),
        tags: t("properties.tags"),
        icon: t("properties.icon"),
        status: t("properties.status"),
      },
      banner: {
        newerVersion: t("banner.newerVersion"),
        archived: t("banner.archived"),
        noAccess: t("banner.noAccess"),
        syncing: t("banner.syncing"),
        merging: t("banner.merging"),
        offlineKept: t("banner.offlineKept"),
        offlineNeeds: t("banner.offlineNeeds"),
        alsoAgent: t("banner.alsoAgent"),
        reviewAgent: t("banner.reviewAgent"),
        keeps: (values: { changes: string }) => t("banner.keeps", values),
      },
      failures: {
        publishDraft: t("failures.publishDraft"),
        openDraft: t("failures.openDraft"),
        discardDraft: t("failures.discardDraft"),
        publishOffline: t("failures.publishOffline"),
        discardOffline: t("failures.discardOffline"),
      },
      unavailableTitle: t("unavailableTitle"),
      untitled: t("untitled"),
    };
  }, [t]);
}
