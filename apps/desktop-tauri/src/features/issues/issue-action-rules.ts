import type { useTranslations } from "@rumik/i18n";
import type { IssueActionsMenuProps } from "@rumik/web-ui";

type Translate = ReturnType<typeof useTranslations<"issuePeek">>;

export function issueActionReasons(
  t: Translate,
  state: {
    draftMode: boolean;
    unsynced: boolean;
    workspaceId: string | null;
    online: boolean;
    draftCreate?: boolean;
    missing?: boolean;
    canWrite?: boolean;
    readOnlyReason?: string;
  },
): { actions: string | null; delete: string | null; properties: string | null } {
  const {
    draftMode,
    unsynced,
    workspaceId,
    online,
    draftCreate = false,
    missing = false,
    canWrite = true,
    readOnlyReason,
  } = state;
  const shared = unsynced
    ? t("actions.unsynced")
    : workspaceId === null
      ? t("actions.noWorkspace")
      : null;
  const properties = !canWrite
    ? workspaceId === null
      ? t("actions.noWorkspace")
      : (readOnlyReason ?? t("actions.noWorkspace"))
    : draftCreate
      ? t("actions.draftEdit")
      : missing || (draftMode && unsynced)
        ? t("actions.unsynced")
        : null;
  return {
    actions: draftMode
      ? t("actions.draftMode")
      : (shared ?? (online ? null : t("actions.offline"))),
    delete: draftMode ? t("actions.deleteDraftMode") : shared,
    properties,
  };
}

export function issueActionLabels(t: Translate): NonNullable<IssueActionsMenuProps["labels"]> {
  return {
    menu: t("actions.menu"),
    archive: t("actions.archive"),
    archiveHint: t("actions.archiveHint"),
    delete: t("actions.delete"),
    deleteHint: t("actions.deleteHint"),
    moveTo: (name, key) => t("actions.moveTo", { name, key }),
    moveToTeam: t("actions.moveToTeam"),
    copy: t("actions.copy"),
  };
}
