import { useCallback, useMemo } from "react";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorMessage } from "@rumik/convex-api/convex/lib/errors";
import { useTranslations } from "@rumik/i18n";
import {
  useTrash,
  useTrashActions,
  useTrashPurge,
  type TrashDocServer,
  type TrashMessages,
  type TrashPurgeMessages,
  type TrashPurgeServer,
} from "@rumik/sync-react";
import { TrashView, type TrashViewCopy } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useIsOnline } from "@/features/directory/directory-support";

const styles = stylex.create({
  title: { fontSize: typeScale.h3, fontWeight: 600, margin: 0, padding: "14px 24px 0" },
});

/**
 * Archived and deleted issues and docs, read from the replica so the list draws offline. Issue
 * writes are queued; doc writes are live mutations and need a connection.
 */
export function DesktopTrashScreen({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations("trash");
  const client = useConvexClient();
  const trash = useTrash();
  const online = useIsOnline();
  const docs = useMemo<TrashDocServer>(
    () => ({
      deleteDoc: (args) => client.mutation(api.docs.deleteDoc, args),
      restoreDoc: (args) => client.mutation(api.docs.restoreDoc, args),
    }),
    [client],
  );
  const purgeServer = useMemo<TrashPurgeServer>(
    () => ({
      purgeIssues: (args) => client.mutation(api.issues.purgeIssues, args),
      purgeDoc: (args) => client.mutation(api.docs.purgeDoc, args),
    }),
    [client],
  );
  const isOnline = useCallback(() => online, [online]);
  const purgeMessages = useMemo<TrashPurgeMessages>(
    () => ({
      offline: t("purgeOffline"),
      offlineDraft: t("offlineDraft"),
      untitled: t("untitled"),
    }),
    [t],
  );
  const messages = useMemo<TrashMessages>(
    () => ({
      offline: t("offline"),
      offlineDraft: t("offlineDraft"),
      missingIssue: t("missingIssue"),
      noWorkspace: t("noWorkspace"),
      untitled: t("untitled"),
    }),
    [t],
  );
  const actions = useTrashActions({
    workspaceId,
    docs,
    isOnline,
    describeError: errorMessage,
    messages,
  });
  const purge = useTrashPurge({
    workspaceId,
    server: purgeServer,
    isOnline,
    describeError: errorMessage,
    messages: purgeMessages,
  });
  const ready = trash?.state === "ready" ? trash : undefined;

  const copy = useMemo<TrashViewCopy>(
    () => ({
      viewLabel: t("viewLabel"),
      trashTab: t("trashTab"),
      archivedTab: t("archivedTab"),
      typeFilter: t("typeFilter"),
      allTypes: t("allTypes"),
      issues: t("issues"),
      docs: t("docs"),
      issue: t("issue"),
      doc: t("doc"),
      selectAll: t("selectAll"),
      select: (label) => t("select", { label }),
      selected: (count) => t("selected", { count }),
      restore: t("restore"),
      delete: t("delete"),
      deleteNow: t("deleteNow"),
      purgeTitle: (label) => t("purgeTitle", { label }),
      purgeManyTitle: (count) => t("purgeManyTitle", { count }),
      purgeDescription: t("purgeDescription"),
      purgeConfirm: t("purgeConfirm"),
      cancel: t("cancel"),
      purgeFailed: (count) => t("purgeFailed", { count }),
      restoreToOpen: t("restoreToOpen"),
      privateMark: t("privateMark"),
      readOnly: t("readOnly"),
      draftKey: t("draftKey"),
      untitled: t("untitled"),
      deletedAgo: (days) => t("deletedAgo", { days }),
      daysLeft: (days) => t("daysLeft", { days }),
      archivedAgo: (days) => t("archivedAgo", { days }),
      noEditorInTrash: t("noEditorInTrash"),
      noEditorArchived: t("noEditorArchived"),
      emptyTrash: t("emptyTrash"),
      emptyArchived: t("emptyArchived"),
      emptyFiltered: t("emptyFiltered"),
      loading: t("loading"),
      stillSyncing: t("stillSyncing"),
      restoreFailed: (count) => t("restoreFailed", { count }),
      deleteFailed: (count) => t("deleteFailed", { count }),
      dismiss: t("dismiss"),
      showMore: t("showMore"),
    }),
    [t],
  );

  return (
    <div style={{ overflow: "auto", flex: "1 1 0", minHeight: 0 }}>
      <h1 {...stylex.props(styles.title)}>{t("title")}</h1>
      <TrashView
        items={ready?.items}
        complete={ready?.complete ?? false}
        onRestore={actions.restore}
        onDelete={actions.delete}
        onPurge={purge}
        copy={copy}
      />
    </div>
  );
}
