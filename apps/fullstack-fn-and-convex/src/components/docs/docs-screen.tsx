import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useConvex, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { toast } from "sonner";
import * as stylex from "@stylexjs/stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { extractOutline } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import {
  DocsPageEditor,
  currentOs,
  shortcutKeysLabel,
  type DescriptionEditorHandle,
  type DescriptionEditorPort,
  type DocOutlineEntry,
  DocDraftBanner,
  DocInspectorDrawer,
  DocPropertiesStrip,
  DocSharePopover,
  DocsLanding,
  DocTitleField,
  DocsScreenLayout,
  docsBreadcrumb,
  docStatusLabel,
  buildDocScopeOptions,
  docScopeMove,
  locateDoc,
  KnowledgeBankTable,
  DocMergeView,
  OrphanedDocDrafts,
  UnpublishedNoAccessBanner,
  buildDocumentLinkInput,
  buildKnowledgeBankRows,
  docScopeLabel,
  type TagFilter,
  consumeNewDocFocus,
  describeDocAudience,
  docsInScopes,
  tagFilterLabel,
  useDocsEditorMenus,
  useDocumentLinks,
  DocsTourDone,
  DocsTourStrip,
  useDocsTourStart,
  useForgetGoneDocsTour,
  useCommandRegistry,
  useOptimisticStatus,
  useOptimisticTags,
} from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { blocksToMarkdown, markdownToBlocks } from "@rumik/markdown";
import {
  audienceCopy,
  buildLinkedIssues,
  buildTeamsByMember,
  createConvexDocCollabApi,
  finishChangesetDoc,
  isOtActive,
  replicaDocView,
  resolveLiveDoc,
  resolveNewDocSection,
  selectDocScreenDrafts,
  serializeOnStore,
  unpublishedOriginCopy,
  useAllDocProposals,
  useConsumeUnpublishedReview,
  useDocCollab,
  useDocDraftActions,
  useDocSearch,
  useDocAudience,
  useDocOwnerNames,
  useDocsExplorer,
  useLoadedBodies,
  useMinuteNow,
  mergeReviewCopy,
  useDocProposals,
  useOfflineDocMerge,
  useOfflineDraft,
  useOfflineDraftActions,
  useOrphanedDrafts,
  useReplicaRows,
  useReportMergeScreen,
  useSettledOnline,
  useSoloMovePlanner,
  useSyncEngine,
  useUnpublishedDocs,
} from "@rumik/sync-react";

import { useDocsActions } from "@/components/docs/use-docs-actions";
import { useDocImageUpload, useDocImageUrls } from "@/hooks/use-doc-images";
import { errorData, errorMessage } from "@/lib/convex-errors";
import type { DocsSearch } from "@/lib/docs/docs-nav";
import { copyDocBodyMarkdown, useDocMergeDeps } from "@/lib/docs/use-doc-merge-deps";
import { useOnline } from "@/lib/docs/use-online";
import { useDocsNavigate } from "@/lib/docs/use-docs-navigate";
import { useLinkedIssues } from "@/lib/docs/use-linked-issues";

const styles = stylex.create({
  split: { display: "flex", flex: "1 1 auto", minHeight: 0 },
  main: {
    boxSizing: "border-box",
    flex: "1 1 auto",
    minWidth: 0,
    overflowY: "auto",
    // The block controls hang in the 68px before the column: this scroller clips what leaves its
    // padding box, so the start padding keeps them whole at every width (and in read-only, where
    // they are not drawn, the page does not move).
    padding: "20px 32px 20px 68px",
  },
  // One measure for the title, the properties and the page: 78 characters of 16px body text.
  canvas: { fontSize: "16px", margin: "0 auto", maxWidth: "78ch" },
  note: { color: v5.ink3, fontSize: "13px", margin: "8px 0" },
  tagFilter: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
    marginBottom: "10px",
  },
  tagFilterClear: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12.5px",
    padding: 0,
    textDecorationLine: "underline",
  },
});

/** Blocks <-> Markdown for the conflict view: the editor's own dialect. */
const MERGE_CODEC = { toMarkdown: blocksToMarkdown, toBlocks: markdownToBlocks };

type Props = {
  slug: string;
  workspaceId: string;
  /** Present in a team's Docs; Workspace Docs lists every joined team. */
  teamKey?: string;
  teamId?: string;
  search: DocsSearch;
};

/** The Docs workspace page: header, then the Editor or the Knowledge bank table. */
export function DocsScreen({ slug, workspaceId, teamKey, teamId, search }: Props) {
  const goDocs = useDocsNavigate(slug, teamKey);
  const explorer = useDocsExplorer(teamId === undefined ? {} : { teamId });
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 960,
  );
  const [sharingFor, setSharingFor] = useState<string | null>(null);
  // A click on `#tag` in a doc: the Knowledge bank then lists the readable docs that carry it.
  const [tagFilter, setTagFilter] = useState<TagFilter | null>(null);

  const docQuery = useQuery(
    convexQuery(
      api.docs.getDoc,
      search.doc === undefined ? "skip" : { workspaceId, docId: search.doc },
    ),
  );
  const isOnline = useOnline();
  // Offline, a doc that was never opened has no live answer: the warm replica still lists it, and
  // a doc with an offline draft can be edited from it (the draft proves the member could write).
  const replicaDocId = search.doc ?? "";
  const replicaDoc =
    explorer.state === "ready"
      ? explorer.docs.find((entry) => entry.id === replicaDocId)
      : undefined;
  const replicaDraft = useOfflineDraft(replicaDocId);
  const doc =
    search.doc === undefined
      ? undefined
      : resolveLiveDoc(docQuery.data, () =>
          isOnline || replicaDoc === undefined
            ? undefined
            : (replicaDocView(replicaDoc, replicaDraft != null) as unknown as DocViewData),
        );

  useForgetGoneDocsTour({
    workspaceId,
    explorer,
    docId: search.doc,
    gone: docQuery.data === null || doc?.archivedAt !== undefined,
  });

  // Both are keyed by what the editor shows: another doc, or the same doc after a publish (a new
  // scope and body revision), starts from a fresh revision and a closed Share panel.
  const editorKey = doc ? `${doc.id}|${doc.scopeKey}` : null;
  // The editor writes its typed text into the draft before the reconnect merge starts.
  const editorHandle = useRef<DescriptionEditorHandle>(null);
  const online = useSettledOnline(isOnline, editorHandle);
  const { store, reader, engine } = useSyncEngine();
  // Bumped when a reconnect merge saved the doc: the editor reloads the merged body.
  const [mergeEpoch, setMergeEpoch] = useState(0);
  // The doc whose Offline Conflict tab is open: another doc starts on its editor.
  const [conflictsFor, setConflictsFor] = useState<string | null>(null);
  const [confirmingOfflineDiscard, setConfirmingOfflineDiscard] = useState(false);
  const conflictsOpen = conflictsFor !== null && conflictsFor === search.doc;
  const setConflictsOpen = (open: boolean) => setConflictsFor(open ? (search.doc ?? null) : null);
  const [revState, setRevState] = useState<{ key: string; rev: number } | null>(null);
  const rev = editorKey !== null && revState?.key === editorKey ? revState.rev : null;
  const onRev = useCallback(
    (next: number) => setRevState({ key: editorKey ?? "", rev: next }),
    [editorKey],
  );
  // What the editor reports of its live session, for the header's mode pill.
  const [liveState, setLiveState] = useState<{
    key: string;
    active: boolean;
    sessions: number;
  } | null>(null);
  const onLive = useCallback(
    (next: { active: boolean; sessions: number }) =>
      setLiveState((current) =>
        current?.key === (editorKey ?? "") &&
        current.active === next.active &&
        current.sessions === next.sessions
          ? current
          : { key: editorKey ?? "", ...next },
      ),
    [editorKey],
  );
  const live = editorKey !== null && liveState?.key === editorKey ? liveState : null;
  const openDocId = search.doc ?? null;
  const docProposals = useDocProposals(openDocId ?? "");
  const allProposals = useAllDocProposals();
  const unpublishedDocs = useUnpublishedDocs();
  const { agentProposal, ownDraft, ownDraftState, noAccessDrafts } = useMemo(
    () => selectDocScreenDrafts(openDocId, docProposals, allProposals, unpublishedDocs),
    [openDocId, docProposals, allProposals, unpublishedDocs],
  );
  const { deps: mergeDeps, discardChangeset } = useDocMergeDeps(workspaceId);
  const reviewingOwnDraft = useRef(false);
  const merge = useOfflineDocMerge({
    proposal: agentProposal,
    // A published or rejected proposal is spent: discard its changeset once its last doc is done.
    onDiscardProposal: (changesetId, opId) =>
      serializeOnStore(store, () =>
        finishChangesetDoc({
          store,
          reader,
          engine,
          changesetId,
          docId: openDocId ?? "",
          ...(opId === undefined ? {} : { opId }),
          discardChangeset,
        }),
      ),
    docId: openDocId ?? "",
    online,
    codec: MERGE_CODEC,
    onPublished: (next) => {
      setRevState({ key: editorKey ?? "", rev: next });
      setMergeEpoch((epoch) => epoch + 1);
      toast.success(
        reviewingOwnDraft.current
          ? "Your draft was published"
          : "Your offline edits were merged and published",
      );
    },
    deps: mergeDeps,
  });
  reviewingOwnDraft.current =
    merge.source === "proposal" &&
    (merge.proposalSource === "file" || merge.proposalSource === "app");
  const draftActions = useDocDraftActions({
    online,
    deps: mergeDeps,
    discardChangeset,
    onOpenReview: (draft, conflict) => {
      merge.openReview(draft, conflict);
      setConflictsOpen(true);
    },
    onPublished: (next) => {
      setRevState({ key: editorKey ?? "", rev: next });
      setMergeEpoch((epoch) => epoch + 1);
      toast.success("Your draft was published");
    },
  });
  const [autoOpenReview, setAutoOpenReview] = useState<{
    docId: string;
    changesetId: string | null;
    origin: "file" | "app" | "offline" | "agent";
  } | null>(null);
  useEffect(() => {
    setConfirmingOfflineDiscard(false);
    setAutoOpenReview(null);
  }, [openDocId]);
  useConsumeUnpublishedReview(openDocId, (handoff) => {
    if (handoff.conflict !== undefined) {
      merge.openReview(handoff.draft ?? null, handoff.conflict);
      setConflictsOpen(true);
      return;
    }
    setAutoOpenReview({
      docId: handoff.docId,
      changesetId: handoff.changesetId,
      origin: handoff.origin,
    });
  });
  useEffect(() => {
    if (autoOpenReview === null || autoOpenReview.docId !== openDocId || !online) return;
    if (autoOpenReview.origin === "offline") {
      if (merge.reviewing && merge.source === "draft") {
        setConflictsOpen(true);
        setAutoOpenReview(null);
      }
      return;
    }
    const target =
      autoOpenReview.changesetId === null
        ? null
        : (docProposals.find((entry) => entry.changesetId === autoOpenReview.changesetId) ?? null);
    if (target === null) return;
    setAutoOpenReview(null);
    if (merge.reviewing && merge.source === "proposal") {
      setConflictsOpen(true);
      return;
    }
    void draftActions.review(target).catch(() => {});
  }, [
    autoOpenReview,
    openDocId,
    online,
    merge.reviewing,
    merge.source,
    docProposals,
    draftActions,
  ]);
  const pendingDiscardKey =
    draftActions.pendingDiscard === null
      ? null
      : `${draftActions.pendingDiscard.changesetId}:${draftActions.pendingDiscard.docId}`;
  const ownDraftKey = ownDraft === null ? null : `${ownDraft.changesetId}:${ownDraft.docId}`;
  const agentProposalKey =
    agentProposal === null ? null : `${agentProposal.changesetId}:${agentProposal.docId}`;
  const agentProposalState =
    agentProposal === null
      ? "ready"
      : (unpublishedDocs.find(
          (entry) =>
            entry.docId === agentProposal.docId && entry.changesetId === agentProposal.changesetId,
        )?.state ?? "ready");
  const review = merge.reviewing ? mergeReviewCopy(merge) : null;
  const showConflicts = conflictsOpen && merge.reviewing && search.tab === "editor";
  useReportMergeScreen(showConflicts && review !== null);
  const mergeFiles = useDocImageUrls(
    workspaceId,
    doc?.id ?? "",
    !online || doc === undefined || doc === null || !showConflicts,
  );
  const canShare =
    search.tab === "editor" &&
    doc !== undefined &&
    doc !== null &&
    doc.scopeKey.startsWith("team:") &&
    doc.access === "write";
  const sharing = editorKey !== null && sharingFor === editorKey;
  const crumb = docsBreadcrumb({
    root: teamKey ?? "Workspace",
    tab: search.tab,
    doc: doc && explorer.state === "ready" ? locateDoc(explorer.sections, doc.id) : null,
    ...(doc ? { openDocLabel: doc.title || "Untitled" } : {}),
  });

  return (
    <DocsScreenLayout
      header={{
        breadcrumb: crumb,
        tab: showConflicts ? "conflicts" : search.tab,
        conflictCount: merge.conflictCount,
        ...(merge.source === "proposal" && review !== null
          ? { conflictsLabel: review.tabLabel }
          : {}),
        onTabChange: (tab) => {
          if (tab === "conflicts") {
            setConflictsOpen(true);
            // The tab opens over the editor: from the table, go back to it first.
            if (search.tab !== "editor") void goDocs({ doc: search.doc, tab: "editor" });
            return;
          }
          setConflictsOpen(false);
          void goDocs({ doc: search.doc, tab });
        },
        ...(doc && doc.scopeKey.startsWith("user:") ? { privateDraft: true } : {}),
        ...(search.tab === "editor" && doc
          ? {
              revision: rev ?? 0,
              sync: {
                label:
                  live?.active === true
                    ? `HOT · Convex OT${live.sessions > 1 ? ` · ${live.sessions} editing` : ""}`
                    : online
                      ? "Online"
                      : "Offline",
                live: live?.active === true,
              },
            }
          : {}),
        ...(canShare ? { onShare: () => setSharingFor(sharing ? null : editorKey) } : {}),
        inspectorOpen,
        onToggleInspector: () => setInspectorOpen((open) => !open),
        sharePanel:
          doc && canShare && sharing ? (
            <ShareHost
              workspaceId={workspaceId}
              docId={doc.id}
              sourceScopeKey={doc.scopeKey}
              teamNames={explorer.state === "ready" ? explorer.teamNames : {}}
              onClose={() => setSharingFor(null)}
            />
          ) : null,
      }}
      banner={
        <>
          <UnpublishedNoAccessBanner
            items={noAccessDrafts}
            online={online}
            busy={
              draftActions.busyKey !== null &&
              noAccessDrafts.some((item) => item.key === draftActions.busyKey)
            }
            confirmingKey={pendingDiscardKey}
            error={noAccessDrafts
              .map((item) => draftActions.errorFor(item.key))
              .find((message) => message !== undefined)}
            onCopyText={(key) => {
              const found = noAccessDrafts.find((item) => item.key === key);
              if (found !== undefined) copyDocBodyMarkdown(found.proposal.content);
            }}
            onDiscard={(key) => {
              const found = noAccessDrafts.find((item) => item.key === key);
              if (found !== undefined) draftActions.discard(found.proposal);
            }}
            onConfirmDiscard={() => void draftActions.confirmDiscard().catch(() => {})}
            onCancelDiscard={draftActions.cancelDiscard}
          />
          <OrphanedDrafts />
        </>
      }
    >
      {showConflicts && review !== null ? (
        <DocMergeView
          title={doc?.title || undefined}
          hunks={merge.hunks}
          resolutions={merge.resolutions}
          errors={merge.errors}
          onResolve={merge.resolve}
          onClearResolution={merge.clearResolution}
          attachments={{
            urls: mergeFiles?.urls,
            files: mergeFiles?.files,
            offline: !online,
            loading: online && mergeFiles === undefined,
          }}
          publishing={merge.publishing}
          publishError={merge.publishError}
          onPublish={() => void merge.publish()}
          labels={review}
          onClose={() => setConflictsOpen(false)}
          onDiscardDraft={() => {
            setConflictsOpen(false);
            void merge.discardDraft().then(() => setMergeEpoch((epoch) => epoch + 1));
          }}
        />
      ) : search.tab === "table" ? (
        <TableHost
          explorer={explorer}
          tagFilter={tagFilter}
          onClearTagFilter={() => setTagFilter(null)}
          onOpen={(docId) => void goDocs({ doc: docId, tab: "editor" })}
        />
      ) : search.doc === undefined ? (
        <Landing
          workspaceId={workspaceId}
          explorer={explorer}
          {...(teamKey === undefined ? {} : { teamKey })}
          {...(teamId === undefined ? {} : { teamId })}
          offline={!isOnline}
          onOpen={(docId) => void goDocs({ doc: docId, tab: "editor" })}
          onOpenTable={() => void goDocs({ tab: "table" })}
        />
      ) : doc === undefined ? (
        <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
          Loading…
        </p>
      ) : doc === null ? (
        <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
          Doc not found, or you cannot read it.
        </p>
      ) : (
        <DocEditor
          key={`${editorKey}|${mergeEpoch}`}
          slug={slug}
          workspaceId={workspaceId}
          doc={doc}
          liveServerDoc={doc === docQuery.data && !docQuery.isError}
          explorer={explorer}
          onOpenDoc={(docId) => void goDocs({ doc: docId, tab: "editor" })}
          onTagFilter={(filter) => {
            setTagFilter(filter);
            void goDocs({ doc: search.doc, tab: "table" });
          }}
          inspectorOpen={inspectorOpen}
          online={online}
          rev={rev}
          onRev={onRev}
          onLive={onLive}
          handleRef={editorHandle}
          mergePending={merge.hasDraft && online}
          unpublishedBanner={(() => {
            const mergeError = online ? (merge.publishError ?? merge.reconcileError) : undefined;
            if (merge.hasDraft) {
              const offlineCopy =
                merge.reviewing && merge.source === "draft" && review !== null
                  ? review
                  : unpublishedOriginCopy("offline");
              const merging = online && !merge.reviewing && mergeError === undefined;
              return (
                <DocDraftBanner
                  origin="offline"
                  state={doc.access === "view" ? "noAccess" : "ready"}
                  archived={doc.archivedAt !== undefined}
                  online={online}
                  merging={merging}
                  confirmingDiscard={confirmingOfflineDiscard}
                  detail={
                    merge.reviewing && merge.source === "draft" && review !== null
                      ? review.banner
                      : merging
                        ? "Merging your offline edits…"
                        : undefined
                  }
                  confirmMessage={offlineCopy.discardConfirmMessage}
                  confirmLabel={offlineCopy.discardLabel}
                  error={mergeError}
                  canRetry={merge.canRetry}
                  onRetry={() => void merge.reconcile()}
                  onPublish={
                    merge.reviewing ? () => setConflictsOpen(true) : () => void merge.reconcile()
                  }
                  onReview={merge.reviewing ? () => setConflictsOpen(true) : undefined}
                  onDiscard={() => setConfirmingOfflineDiscard(true)}
                  onConfirmDiscard={() => {
                    setConfirmingOfflineDiscard(false);
                    void merge.discardDraft().then(() => setMergeEpoch((epoch) => epoch + 1));
                  }}
                  onCancelDiscard={() => setConfirmingOfflineDiscard(false)}
                  onCopyText={
                    replicaDraft != null
                      ? () => copyDocBodyMarkdown(replicaDraft.draftContent)
                      : undefined
                  }
                />
              );
            }
            if (ownDraft !== null) {
              const origin = ownDraft.source === "file" ? "file" : "app";
              const originCopy = unpublishedOriginCopy(origin);
              return (
                <DocDraftBanner
                  origin={origin}
                  state={doc.access === "view" ? "noAccess" : ownDraftState}
                  archived={doc.archivedAt !== undefined}
                  online={online}
                  busy={draftActions.busyKey === ownDraftKey}
                  confirmingDiscard={
                    pendingDiscardKey !== null && pendingDiscardKey === ownDraftKey
                  }
                  detail={merge.reviewing && review !== null ? review.banner : undefined}
                  confirmMessage={originCopy.discardConfirmMessage}
                  confirmLabel={originCopy.discardLabel}
                  error={draftActions.errorFor(ownDraftKey) ?? mergeError}
                  canRetry={merge.canRetry}
                  onRetry={() => void merge.reconcile()}
                  onPublish={() => void draftActions.publish(ownDraft).catch(() => {})}
                  onReview={
                    merge.reviewing
                      ? () => setConflictsOpen(true)
                      : () => void draftActions.review(ownDraft).catch(() => {})
                  }
                  onDiscard={() => draftActions.discard(ownDraft)}
                  onConfirmDiscard={() => void draftActions.confirmDiscard().catch(() => {})}
                  onCancelDiscard={draftActions.cancelDiscard}
                  onCopyText={() => copyDocBodyMarkdown(ownDraft.content)}
                />
              );
            }
            if (agentProposal !== null) {
              const agentCopy =
                merge.reviewing && review !== null
                  ? review
                  : mergeReviewCopy({
                      source: "proposal",
                      proposalSource: agentProposal.source,
                      proposalName: agentProposal.name,
                      proposalMetaKeys: agentProposal.metaKeys,
                      conflictCount: merge.conflictCount,
                    });
              return (
                <DocDraftBanner
                  origin="agent"
                  state={doc.access === "view" ? "noAccess" : agentProposalState}
                  archived={doc.archivedAt !== undefined}
                  online={online}
                  busy={draftActions.busyKey === agentProposalKey}
                  confirmingDiscard={
                    pendingDiscardKey !== null && pendingDiscardKey === agentProposalKey
                  }
                  detail={agentCopy.banner}
                  confirmMessage={agentCopy.discardConfirmMessage}
                  confirmLabel={agentCopy.discardLabel}
                  error={draftActions.errorFor(agentProposalKey) ?? mergeError}
                  canRetry={merge.canRetry}
                  onRetry={() => void merge.reconcile()}
                  onPublish={
                    merge.reviewing && merge.conflictCount > 0
                      ? () => setConflictsOpen(true)
                      : () => void draftActions.publish(agentProposal).catch(() => {})
                  }
                  onReview={
                    merge.reviewing
                      ? () => setConflictsOpen(true)
                      : () => void draftActions.review(agentProposal).catch(() => {})
                  }
                  onDiscard={() => draftActions.discard(agentProposal)}
                  onConfirmDiscard={() => void draftActions.confirmDiscard().catch(() => {})}
                  onCancelDiscard={draftActions.cancelDiscard}
                  onCopyText={() => copyDocBodyMarkdown(agentProposal.content)}
                />
              );
            }
            if (mergeError !== undefined) {
              return (
                <DocDraftBanner
                  origin="agent"
                  state="ready"
                  online={online}
                  errorOnly
                  error={mergeError}
                  canRetry={merge.canRetry}
                  onRetry={() => void merge.reconcile()}
                />
              );
            }
            return null;
          })()}
        />
      )}
    </DocsScreenLayout>
  );
}

/** The view with no doc open. Its actions are commands the Docs panel beside the screen runs. */
function Landing({
  teamKey,
  teamId,
  workspaceId,
  ...props
}: {
  workspaceId: string;
  explorer: ReturnType<typeof useDocsExplorer>;
  teamKey?: string;
  teamId?: string;
  offline: boolean;
  onOpen(docId: string): void;
  onOpenTable(): void;
}) {
  const registry = useCommandRegistry();
  const os = currentOs();
  const memberNames = useDocOwnerNames(props.explorer);
  const now = useMinuteNow();
  const actions = useDocsActions(workspaceId);
  const { engine } = useSyncEngine();
  const tour = useDocsTourStart({
    workspaceId,
    memberId: props.explorer.state === "ready" ? props.explorer.memberId : undefined,
    create: actions.importDoc,
    sync: () => engine.syncOnce(),
    open: props.onOpen,
    message: errorMessage,
  });
  const createTarget = resolveNewDocSection(props.explorer, {
    ...(teamId === undefined ? {} : { teamId }),
    ...(teamKey === undefined ? {} : { teamKey }),
  });
  return (
    <DocsLanding
      {...props}
      now={now}
      {...(createTarget === undefined ? {} : { createTarget })}
      {...(memberNames === undefined ? {} : { memberNames })}
      {...(tour === undefined ? {} : { tour })}
      onNewDoc={() => void registry?.request("new-doc", { wait: false })}
      onImport={() => void registry?.request("import-doc", { wait: false })}
      onSearch={() => void registry?.request("open-command-menu", { wait: false })}
      newMenuKeys={shortcutKeysLabel("newMenu", "web", os)}
      commandMenuKeys={shortcutKeysLabel("commandMenu", "web", os)}
    />
  );
}

/** Offline edits of docs the member lost access to: exported or discarded by hand. */
function OrphanedDrafts() {
  const orphans = useOrphanedDrafts();
  const actions = useOfflineDraftActions();
  return <OrphanedDocDrafts drafts={orphans} onDiscard={(docId) => void actions.discard(docId)} />;
}

type DocViewData = NonNullable<FunctionReturnType<typeof api.docs.getDoc>>;

function ShareHost(props: {
  workspaceId: string;
  docId: string;
  sourceScopeKey: string;
  teamNames: Record<string, string>;
  onClose(): void;
}) {
  const { workspaceId, docId, sourceScopeKey } = props;
  const actions = useDocsActions(workspaceId);
  const online = useOnline();
  const grants = useQuery(convexQuery(api.docGrants.listDocGrants, { workspaceId, docId }));
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sourceTeamId = sourceScopeKey.slice("team:".length);
  const active = (grants.data ?? []).filter((grant) => grant.archivedAt === undefined);
  // The sharing list is only known online and once it has loaded; the scope part needs no server.
  const audience = useDocAudience(
    { scopeKey: sourceScopeKey },
    { grants: online && grants.data !== undefined ? active : undefined },
  );
  const audienceLine = audienceCopy(audience, { online, describe: describeDocAudience });
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <DocSharePopover
      open
      onClose={props.onClose}
      busy={busy}
      error={error}
      unavailableReason={online ? undefined : "Sharing needs a connection."}
      audience={audienceLine}
      grants={active.map((grant) => ({
        id: grant.id,
        teamId: grant.granteeTeamId,
        teamName: props.teamNames[grant.granteeTeamId] ?? "Team",
        role: grant.role,
      }))}
      candidates={(teams.data ?? [])
        .filter(
          (team) =>
            team.teamId !== sourceTeamId &&
            !active.some((grant) => grant.granteeTeamId === team.teamId),
        )
        .map((team) => ({ id: team.teamId, name: team.name }))}
      onGrant={({ teamId, role }) =>
        void run(() => actions.grant({ docId, granteeTeamId: teamId, role }))
      }
      onRevoke={(grantId) => {
        const grant = active.find((entry) => entry.id === grantId);
        if (grant !== undefined) {
          void run(() => actions.revoke({ docId, granteeTeamId: grant.granteeTeamId }));
        }
      }}
    />
  );
}

function TableHost({
  explorer,
  tagFilter,
  onClearTagFilter,
  onOpen,
}: {
  explorer: ReturnType<typeof useDocsExplorer>;
  /** Show only the readable docs that carry this tag (manual, or typed in the clicked doc). */
  tagFilter: TagFilter | null;
  onClearTagFilter(): void;
  onOpen(docId: string): void;
}) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const { hits } = useDocSearch(query);
  const members = useReplicaRows("members");
  const rows = useMemo(
    () => buildKnowledgeBankRows({ explorer, members, hits, query, status, tagFilter }),
    [explorer, hits, members, query, status, tagFilter],
  );
  return (
    <div {...stylex.props(styles.main)}>
      {tagFilter === null ? null : (
        <p {...stylex.props(styles.tagFilter)} role="status">
          <span>
            Docs tagged <strong>{tagFilterLabel(tagFilter)}</strong>
          </span>
          <button type="button" onClick={onClearTagFilter} {...stylex.props(styles.tagFilterClear)}>
            Clear filter
          </button>
        </p>
      )}
      <KnowledgeBankTable
        rows={rows}
        query={query}
        onQueryChange={setQuery}
        statusFilter={status}
        onStatusFilterChange={setStatus}
        onOpen={onOpen}
      />
    </div>
  );
}

function DocEditor({
  slug,
  workspaceId,
  doc,
  liveServerDoc,
  explorer,
  onOpenDoc,
  onTagFilter,
  inspectorOpen,
  online,
  rev,
  onRev,
  onLive,
  handleRef,
  mergePending,
  unpublishedBanner,
}: {
  slug: string;
  workspaceId: string;
  doc: DocViewData;
  /**
   * `doc` is the server's current live answer, not a replica copy made while offline. Only then is
   * its `otSession` an answer: the solo block-move gate never opens on a guess.
   */
  liveServerDoc: boolean;
  explorer: ReturnType<typeof useDocsExplorer>;
  /** Opens a doc in this Docs workspace (a link target, or the recovery link of a failed link). */
  onOpenDoc(docId: string): void;
  /** A writer clicked `#tag`: show the readable docs that carry it. */
  onTagFilter(filter: TagFilter): void;
  inspectorOpen: boolean;
  /** Online once the typed text was written into the draft: `useSettledOnline` of the screen. */
  online: boolean;
  rev: number | null;
  onRev(rev: number): void;
  /** The live session as the header shows it. */
  onLive(status: { active: boolean; sessions: number }): void;
  /** The editor's handle, shared with the screen so it can flush before a merge. */
  handleRef: RefObject<DescriptionEditorHandle | null>;
  /** Online with an offline draft not merged yet: the editor waits for the merge. */
  mergePending: boolean;
  unpublishedBanner?: ReactNode;
}) {
  const navigate = useNavigate();
  const actions = useDocsActions(workspaceId);
  const saveBody = useMutation(api.bodies.saveBody);
  const convexClient = useConvex();
  const body = useQuery(
    convexQuery(api.bodies.getBody, { workspaceId, rootKind: "doc", rootId: doc.id }),
  );
  const issues = useLinkedIssues(doc.id);
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const members = useReplicaRows("members");
  const teamMembers = useReplicaRows("teamMembers");
  const [title, setTitle] = useState(doc.title);
  const [lastTitle, setLastTitle] = useState(doc.title);
  if (doc.title !== lastTitle) {
    setLastTitle(doc.title);
    setTitle(doc.title);
  }
  // A doc just created from New doc opens with the caret in its (empty) title.
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const docId = doc.id;
  useEffect(() => {
    if (consumeNewDocFocus(docId)) titleRef.current?.focus();
  }, [docId]);

  const draft = useOfflineDraft(doc.id);
  const draftActions = useOfflineDraftActions();
  const serverBody = body.data as { rev: number; content: unknown } | null | undefined;
  const loadedBodies = useLoadedBodies(serverBody);
  // Offline edits stay on screen until a reconnect merge publishes them.
  // While the draft is still being read (`undefined`) nothing loads: the editor takes its first
  // body once, and the server's copy would hide the offline text that is about to arrive.
  const bodyData =
    draft === undefined
      ? undefined
      : draft === null
        ? serverBody
        : { rev: draft.baseBodyRev, content: draft.draftContent };
  const loadedRev = bodyData === undefined ? undefined : (bodyData?.rev ?? 0);
  useEffect(() => {
    if (loadedRev !== undefined && rev === null) onRev(loadedRev);
  }, [loadedRev, rev, onRev]);

  // Title, properties and Publish are live mutations: offline they are read-only like the body.
  // Cross-team `edit` grants can edit the body (including links and solo moves), not metadata.
  const canWrite = doc.access === "write" && online;
  const canEditBodyOnline = (doc.access === "write" || doc.access === "edit") && online;
  const handle = handleRef;
  // Offline editing needs a body that was loaded online: its text is the merge base.
  const offlineEditable = !online && doc.access === "write" && bodyData !== undefined;
  const readOnlyBody =
    doc.access === "view" || (!online && !offlineEditable) || (online && mergePending);
  // Images are a live call (an upload, a signed URL): offline the page says so and shows alt text.
  const uploadImage = useDocImageUpload(workspaceId);
  const resolvedFiles = useDocImageUrls(workspaceId, doc.id, !online);
  const images = useMemo(
    () => ({
      unavailable: online ? null : "You're offline. Images need a connection.",
      upload: (file: File, onProgress?: (fraction: number) => void) =>
        uploadImage(file, docId, onProgress),
      urls: resolvedFiles?.urls,
      files: resolvedFiles?.files,
      offline: !online,
      notify: (message: string) => toast.error(message),
    }),
    [online, uploadImage, docId, resolvedFiles],
  );
  // Live collaboration (Layer 7.4): presence, and OT once a second editor is here. Only for a doc
  // this member can edit, while online and with no offline draft waiting for its merge.
  const [port, setPort] = useState<DescriptionEditorPort | null>(null);
  const tourProgress = {
    workspaceId,
    memberId: explorer.state === "ready" ? explorer.memberId : undefined,
    docId: doc.id,
    port,
    rev,
  };
  // The headings and inline `#tags` of the text in the editor, as typed.
  const [liveOutline, setLiveOutline] = useState<DocOutlineEntry[] | null>(null);
  const [activeHeading, setActiveHeading] = useState<number | null>(null);
  const [liveInlineTags, setLiveInlineTags] = useState<string[] | null>(null);
  const collabApi = useMemo(
    () => createConvexDocCollabApi(convexClient, { workspaceId, docId: doc.id }),
    [convexClient, workspaceId, doc.id],
  );
  const collab = useDocCollab({
    api: collabApi,
    port,
    enabled:
      doc.access !== "view" &&
      doc.archivedAt === undefined &&
      online &&
      !mergePending &&
      draft === null,
    otSessionEpoch: doc.otSession?.epoch,
    // Only the server's own live answer says "no session": a replica copy is "unknown".
    otSessionKnown: liveServerDoc,
    // The real socket: the online flag above stays true when only Convex drops, and the cached
    // session answer is only trusted after a round trip on the current connection.
    connection: convexClient,
    onDiverged: (edit) => {
      // The session could not take the typed text (a merge conflict, or a refused change): keep it
      // as an offline draft, which the reconnect merge publishes or turns into a conflict to review.
      void draftActions
        .save({
          docId: doc.id,
          scopeKey: doc.scopeKey,
          baseBodyRev: edit.baseRev,
          baseContent: edit.baseContent,
          draftContent: edit.content,
        })
        .then(
          () =>
            toast(
              edit.reason === "rejected"
                ? "Your latest text could not be sent to the live session: it is saved as a draft."
                : "Your unsaved text conflicts with a collaborator's edit: review the conflict.",
            ),
          (error: unknown) => toast.error(errorMessage(error)),
        );
    },
    onFailure: (error) => toast.error(`Live collaboration stopped: ${errorMessage(error)}`),
  });

  // Block moves are solo-only. `canMoveSolo()` is true only for a mounted, enabled (online, writer,
  // not archived, no merge waiting) editor whose live server doc says no session exists
  // (`otSessionKnown`) with nothing attached or leaving; the planner adds the editor state, the
  // write permission and the connection. All of it is read when a gesture asks.
  const movePlanner = useSoloMovePlanner(
    () =>
      port === null
        ? null
        : {
            state: port.getState(),
            readOnly: readOnlyBody || !canEditBodyOnline,
            online,
            collaboration: collab.canMoveSolo() ? "solo" : "live",
          },
    // The planner also reads the real socket at each gesture: `online` stays true when only
    // Convex drops.
    convexClient,
  );
  const isDraft = doc.scopeKey.startsWith("user:");
  const peers = (collab.presence?.members ?? []).map(
    (id) => (members ?? []).find((row) => row.id === id)?.data.displayName ?? "Someone",
  );
  const sessions = collab.presence?.sessions ?? 0;
  const editing = Math.max(peers.length, sessions);
  useEffect(() => onLive({ active: collab.active, sessions }), [onLive, collab.active, sessions]);
  const ownerName =
    (members ?? []).find((row) => row.id === doc.ownerMemberId)?.data.displayName ?? "";
  const scopeLabel = docScopeLabel(doc.scopeKey, explorer);

  const scopeOptions = useMemo(
    () => (explorer.state === "ready" ? buildDocScopeOptions({ teams: explorer.memberTeams }) : []),
    [explorer],
  );

  const linked = useMemo(
    () => buildLinkedIssues(issues, workspaces?.[0], teams),
    [issues, workspaces, teams],
  );

  const run = async (action: () => Promise<unknown>, done?: string) => {
    try {
      await action();
      if (done !== undefined) toast.success(done);
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  // Status and tags show as set while the write is in flight; a refused write puts them back.
  const docStatus = useOptimisticStatus(doc.id, doc.status, doc.rev, async (status) => {
    try {
      const patch = { status: status as "draft" | "in_review" | "published" | "deprecated" };
      return (await actions.updateDoc(doc.id, patch)).rev;
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  });
  const docTags = useOptimisticTags(doc.id, doc.tags, doc.rev, async (tags) => {
    try {
      return (await actions.updateDoc(doc.id, { tags })).rev;
    } catch (error) {
      toast.error(errorMessage(error));
      throw error;
    }
  });

  // Document references (Layer 3): what the writer may link to, from the replica the screen
  // already holds, so a suggestion never reads a doc the viewer cannot read. A writer's click on
  // `[[Ghost Title]]` finds the doc, asks when several match, and creates one only on confirmation.
  const linkInput = useMemo(
    () =>
      buildDocumentLinkInput(
        {
          id: doc.id,
          scopeKey: doc.scopeKey,
          ...(doc.folderId === undefined ? {} : { folderId: doc.folderId }),
        },
        explorer,
      ),
    [doc.id, doc.scopeKey, doc.folderId, explorer],
  );
  // `#` tags, `@` people and the `/` Web link, from what the replica already holds.
  const tagDocs = useMemo(
    () => (explorer.state === "ready" ? docsInScopes(explorer.docs, explorer.sections) : undefined),
    [explorer],
  );
  const teamsByMember = useMemo(() => buildTeamsByMember(teams, teamMembers), [teams, teamMembers]);
  const menus = useDocsEditorMenus({
    docId: doc.id,
    members,
    teamsByMember,
    docs: tagDocs,
    onTagFilter,
  });
  const links = useDocumentLinks({
    input: linkInput,
    ready: explorer.state === "ready",
    canWrite: canEditBodyOnline && !readOnlyBody,
    sourceScopeWritable:
      doc.access === "write" &&
      (isDraft ||
        doc.scopeKey === "ws" ||
        (explorer.state === "ready" &&
          explorer.sections.some(
            (section) => section.kind !== "shared" && section.scopeKey === doc.scopeKey,
          ))),
    ...(explorer.state === "ready" ? { draftScopeKey: `user:${explorer.memberId}` } : {}),
    newId: newLogicalId,
    createLinkedDoc: actions.createLinkedDoc,
    createdForIntent: actions.createdForIntent,
    openDoc: onOpenDoc,
    notify: (message, action) =>
      toast(
        message,
        action === undefined ? undefined : { action: { label: action.label, onClick: action.run } },
      ),
    errorMessage,
  });

  return (
    <div {...stylex.props(styles.split)}>
      <div {...stylex.props(styles.main)}>
        <div {...stylex.props(styles.canvas)}>
          <DocsTourStrip {...tourProgress} />
          <DocTitleField
            ref={titleRef}
            aria-label="Doc title"
            placeholder="Untitled"
            value={title}
            readOnly={!canWrite}
            onChange={setTitle}
            onBlur={() => {
              const next = title.trim();
              if (next === doc.title) return;
              if (next === "") return setTitle(doc.title);
              void run(() => actions.updateDoc(doc.id, { title: next }));
            }}
          />
          <DocPropertiesStrip
            status={docStatus.status}
            onStatusChange={docStatus.change}
            ownerName={String(ownerName)}
            linkedTicket={
              linked[0] === undefined ? null : { key: linked[0].key, title: linked[0].title }
            }
            onOpenLinkedTicket={
              linked[0] === undefined || linked[0].teamKey === ""
                ? undefined
                : () => {
                    const issue = linked[0]!;
                    void navigate({
                      to: "/w/$slug/team/$teamKey/issues",
                      params: { slug, teamKey: issue.teamKey },
                      search: { layout: "board", peek: issue.key },
                    });
                  }
            }
            scopeLabel={scopeLabel}
            scopeKey={doc.scopeKey}
            scopeOptions={scopeOptions}
            onScopeChange={(toScopeKey) =>
              void run(
                async () => {
                  // A move restarts or re-keys the editor: typed text must be saved first.
                  if ((await handle.current?.flush()) === "blocked") {
                    throw new Error("Save or reload your edits before moving this doc.");
                  }
                  await actions.moveDocScope(doc.id, doc.scopeKey, toScopeKey);
                },
                docScopeMove(doc.scopeKey, toScopeKey) === "publish" ? "Published" : "Moved",
              )
            }
            tags={docTags.tags}
            onTagsChange={docTags.change}
            inlineTags={liveInlineTags ?? doc.inlineTags}
            onInlineTagClick={(tag) => onTagFilter({ tag, docId: doc.id })}
            readOnly={!canWrite}
          />
          {isDraft ? (
            <p {...stylex.props(styles.note)}>
              Private draft — only you can see this doc.{" "}
              {online
                ? "Publish it from the Scope menu when ready."
                : "Publishing needs a connection."}
            </p>
          ) : null}
          {online || unpublishedBanner != null ? null : offlineEditable ? (
            <p {...stylex.props(styles.note)}>
              You are offline: your edits stay on this device and merge when you reconnect.
            </p>
          ) : (
            <p {...stylex.props(styles.note)}>
              Open this doc while online once to edit it offline.
            </p>
          )}
          {unpublishedBanner}
          {peers.length > 1 || (collab.presence?.sessions ?? 0) > 1 ? (
            <p {...stylex.props(styles.note)} aria-live="polite">
              Editing now: {peers.join(", ")}
              {collab.active ? " · live" : ""}
            </p>
          ) : null}
          <DocsPageEditor
            onOutlineChange={setLiveOutline}
            onActiveHeadingChange={setActiveHeading}
            onInlineTagsChange={setLiveInlineTags}
            menus={menus}
            members={members}
            blockMovePlanner={movePlanner}
            serverOversized={doc.otSession?.oversized === true}
            images={images}
            body={bodyData}
            readOnly={readOnlyBody}
            onResolveGhostLink={
              canEditBodyOnline && !readOnlyBody ? links.resolveGhostLink : undefined
            }
            {...links.viewProps}
            ref={handle}
            onCollabPort={setPort}
            collab={{
              active: collab.active,
              flush: collab.flush,
              hasUnsynced: collab.hasUnsynced,
            }}
            readOnlyNotice={
              doc.access === "view" ? "You can read this doc, not edit it." : undefined
            }
            onNotify={(message, kind) => (kind === "error" ? toast.error(message) : toast(message))}
            onSave={async ({ content, baseRev }) => {
              if (!online || (draft !== null && draft !== undefined)) {
                // Offline, or a draft is still waiting for its merge: keep the text on this
                // device. The first save fixes the merge base.
                try {
                  // The merge base is the body the editor loaded (`baseRev`), which may be older
                  // than what the server query shows now. A later save keeps the first base.
                  const baseContent =
                    draft !== null && draft !== undefined
                      ? draft.baseContent
                      : loadedBodies.contentOf(baseRev);
                  if (baseContent === undefined) {
                    toast.error("Reload this doc while online before editing it offline.");
                    return { status: "failed" };
                  }
                  await draftActions.save({
                    docId: doc.id,
                    scopeKey: doc.scopeKey,
                    baseBodyRev: draft?.baseBodyRev ?? baseRev,
                    baseContent,
                    draftContent: content,
                  });
                  return { status: "saved", rev: baseRev };
                } catch (error) {
                  toast.error(errorMessage(error));
                  return { status: "failed" };
                }
              }
              try {
                const result = await saveBody({
                  workspaceId,
                  operationId: newLogicalId(),
                  rootKind: "doc",
                  rootId: doc.id,
                  baseRev,
                  content: content as never,
                });
                onRev(result.rev);
                loadedBodies.remember(result.rev, content);
                return { status: "saved", rev: result.rev };
              } catch (error) {
                if (isOtActive(error)) return { status: "failed" };
                if (errorData(error)?.code === "CONFLICT") return { status: "conflict" };
                toast.error(errorMessage(error));
                return { status: "failed" };
              }
            }}
            onReload={async () => {
              const fresh = await body.refetch();
              if (fresh.isError || fresh.data === undefined) return undefined;
              const data = fresh.data as { rev: number; content: unknown } | null;
              if (data !== null) {
                onRev(data.rev);
                loadedBodies.remember(data.rev, data.content);
              }
              return data;
            }}
          />
          <DocsTourDone {...tourProgress} />
          {links.dialog}
          {menus.dialog}
        </div>
      </div>
      {inspectorOpen ? (
        <DocInspectorDrawer
          outline={liveOutline ?? extractOutline(bodyData?.content)}
          activeHeading={activeHeading}
          onSelectHeading={(entry) => {
            if (entry.index !== undefined) handle.current?.revealHeading(entry.index);
          }}
          properties={{
            status: {
              label: docStatusLabel(docStatus.status),
              published: docStatus.status === "published",
            },
            owner: String(ownerName),
            scope: scopeLabel,
          }}
          revision={rev ?? 0}
          syncLabel={online ? "Online" : "Offline"}
          presenceLabel={
            editing > 1 ? `${editing} editing${collab.active ? " · live" : ""}` : "Solo"
          }
          linkedIssues={linked.map((issue) => ({
            id: issue.id,
            key: issue.key,
            title: issue.title,
            meta: "spec",
          }))}
          onOpenIssue={(issueId) => {
            const issue = linked.find((entry) => entry.id === issueId);
            if (issue === undefined || issue.teamKey === "") return;
            void navigate({
              to: "/w/$slug/team/$teamKey/issues",
              params: { slug, teamKey: issue.teamKey },
              search: { layout: "board", peek: issue.key },
            });
          }}
        />
      ) : null}
    </div>
  );
}
