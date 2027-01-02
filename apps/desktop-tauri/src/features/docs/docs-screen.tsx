import * as stylex from "@stylexjs/stylex";
import type { FunctionReturnType } from "convex/server";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
import {
  buildImportDestinations,
  canCompactTree,
  compactTree,
  extractOutline,
  mirrorPathOf,
} from "@rumik/domain/docs";
import type { ExplorerSection } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { blocksToMarkdown, markdownToBlocks } from "@rumik/markdown";
import {
  audienceCopy,
  buildLinkedIssues,
  buildTeamsByMember,
  createConvexDocCollabApi,
  editModeRefusal,
  editorBodyOf,
  isOtActive,
  replicaDocView,
  resolveLiveDoc,
  useDocAudience,
  useDocCollab,
  useDocDelete,
  useDocRowActions,
  useDocPrivateDraft,
  type DocPrivateDraft,
  usePrivateDraftEditor,
  useDocSearch,
  useDocSplit,
  usePublishUndo,
  type PublishUndoDoc,
  useDocOwnerNames,
  useDocUnpublishedBanner,
  useDocsExplorer,
  useMinuteNow,
  useNewDocFlow,
  useLoadedBodies,
  useOfflineDraft,
  useOfflineDraftActions,
  useOrphanedDrafts,
  useReplicaRows,
  useSettledOnline,
  useDocTimeline,
  useSoloMovePlanner,
  useSyncEngine,
  useSyncStatus,
} from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { PanelPortal, type PanelHost } from "@/features/nav/panel-portal";
import { useDocDeleteCopy } from "./use-doc-delete-copy";
import {
  Button,
  DocDeleteDialog,
  toastDone,
  toastFailed,
  toastRemoved,
  toastUndoFailed,
  DocsPageEditor,
  DocDraftBanner,
  type DocSplitControl,
  DocSplitDialog,
  DocInspectorDrawer,
  DocTimelinePanel,
  DocPropertiesStrip,
  DocSharePopover,
  DocsExplorerSidebar,
  DocsLanding,
  type DocsLandingProps,
  DocTitleField,
  DocsScreenLayout,
  docsBreadcrumb,
  useUiCopy,
  buildDocScopeOptions,
  docScopeMove,
  locateDoc,
  KnowledgeBankTable,
  MarkdownImportDialog,
  DocMergeView,
  consumeNewDocFocus,
  currentOs,
  describeDocAudience,
  markNewDocFocus,
  shortcutCrossOsLabel,
  shortcutKeysLabel,
  useCommandHandler,
  useCommandRegistry,
  useDocsTreePreferences,
  OrphanedDocDrafts,
  UnpublishedNoAccessBanner,
  buildDocumentLinkInput,
  buildKnowledgeBankRows,
  docScopeLabel,
  type DescriptionEditorHandle,
  type DescriptionEditorPort,
  type DocOutlineEntry,
  type TagFilter,
  type DocsRowActions,
  docsInScopes,
  tagFilterLabel,
  useDocsEditorMenus,
  useDocumentLinks,
  DocsTourDone,
  DocsTourStrip,
  useDocsTourStart,
  useForgetGoneDocsTour,
  useOptimisticStatus,
  useOptimisticTags,
} from "@rumik/web-ui";
import { useDocTimelineCopy } from "@rumik/i18n";
import { MirrorContext } from "@/features/mirror/mirror-sync-provider";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useTabDirtyRegistry } from "@/features/tabs/desktop-tabs-provider";
import { subscribeMarkdownDrop } from "./native-markdown-drop";
import { useDocsActions } from "./use-docs-actions";
import { useLinkedIssues } from "./use-linked-issues";
import { useAdeResolver } from "./use-ade-resolver";
import { useDocImageUpload, useDocImageUrls } from "./use-doc-images";
import { useLiveQuery } from "./use-live-query";
import { usePublishUndoCopy } from "./use-publish-undo-copy";
import { useTranslations } from "@rumik/i18n";
import { useErrorMessage } from "@rumik/i18n/ui";

/** Blocks <-> Markdown for the conflict view: the editor's own dialect. */
const MERGE_CODEC = { toMarkdown: blocksToMarkdown, toBlocks: markdownToBlocks };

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
  note: { color: v5.ink3, fontSize: typeScale.ui, margin: "8px 0" },
  tagFilter: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.label,
    gap: "8px",
    marginBottom: "10px",
  },
  tagFilterClear: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    padding: 0,
    textDecorationLine: "underline",
  },
  error: { color: v5.ink2, fontSize: typeScale.label, margin: "6px 0" },
});

export type DocsLocation = { docId: string | null; tab: "editor" | "table" };

type Props = {
  workspaceId: string;
  /** Set on a team's Docs: the explorer then shows that team's section only. */
  teamId?: string;
  teamKey?: string;
  location: DocsLocation;
  onNavigate(location: DocsLocation): void;
  /** Opens the issue a doc specifies in its team's screen. */
  onOpenIssue(teamId: string, issueId: string): void;
  /** Leaves Docs for the member's first place (the "← Workspace" link). */
  onBack(): void;
  /** The `Agents` badge opens the place where the member's agents are managed. */
  onOpenAgents(): void;
  /** Opens the Trash screen, from a delete toast or a doc that is in it. */
  onOpenTrash(): void;
  onOpenDocInNewTab?: (docId: string) => void;
  /** The shared panel's slot: the explorer is drawn there, not beside the header. */
  panelHost?: PanelHost;
};

/**
 * The desktop Docs tab: the Docs Explorer beside the header, then the Editor or the Knowledge bank
 * table. The explorer reads the replica (works offline); a doc's metadata, body and shares are live
 * and online-only, as on the web. The desktop reduces the web screen in one way: `⌘\` hiding the
 * explorer is not bound, and a folder is named in a dialog because the webview has no `prompt`.
 */
export function DesktopDocsScreen({
  workspaceId,
  teamId,
  teamKey,
  location,
  onNavigate,
  onOpenIssue,
  onBack,
  onOpenAgents,
  onOpenTrash,
  onOpenDocInNewTab,
  panelHost,
}: Props) {
  const errorMessage = useErrorMessage();
  const { compact, setCompact, sort, setSort } = useDocsTreePreferences();
  const explorer = useDocsExplorer(teamId === undefined ? { sort } : { teamId, sort });
  const actions = useDocsActions(workspaceId);
  const leases = useReplicaRows("issueLeases");
  // A click on `#tag` in a doc: the Knowledge bank then lists the readable docs that carry it.
  const [tagFilter, setTagFilter] = useState<TagFilter | null>(null);
  const t = useTranslations("docsScreen");
  const copy = useUiCopy();
  const [failure, setFailure] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 960,
  );
  const [sharingFor, setSharingFor] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  // The ids of an import row live as long as the screen, so retrying a failed file replays it.
  const importIds = useRef(
    new Map<string, { docId: string; operationId: string; bodyOperationId: string }>(),
  );
  const importDestinations = useMemo(
    () =>
      explorer.state === "ready"
        ? buildImportDestinations(explorer.sections, explorer.teams).map((destination) =>
            destination.kind === "team"
              ? destination
              : {
                  ...destination,
                  label:
                    destination.kind === "drafts"
                      ? copy.docs.explorer.privateLabel
                      : copy.docs.explorer.workspace,
                },
          )
        : [],
    [explorer, copy],
  );

  // "Search docs" (the explorer's button, the landing view) opens the shell's command menu.
  const commandRegistry = useCommandRegistry();
  const openCommandMenu = () => void commandRegistry?.request("open-command-menu", { wait: false });
  useCommandHandler("import-doc", () => setImporting(true));

  const run = async (action: () => Promise<void>) => {
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure(errorMessage(error));
    }
  };

  const newDoc = useNewDocFlow({
    explorer,
    ...(teamId === undefined ? {} : { teamId }),
    ...(teamKey === undefined ? {} : { teamKey }),
    createDoc: actions.createDoc,
    markFocus: markNewDocFocus,
    onBeforeCreate: () => setFailure(null),
    onCreated: (id) => onNavigate({ docId: id, tab: "editor" }),
    onError: (error) => setFailure(errorMessage(error)),
  });
  useCommandHandler("new-doc", newDoc.createHere);

  const sections = useMemo(() => {
    if (explorer.state !== "ready") return [];
    return explorer.sections.map((section: ExplorerSection) => ({
      ...section,
      folders: explorer.folders
        .filter((folder) => folder.scopeKey === section.scopeKey)
        .map((folder) => ({
          id: folder.id,
          name: folder.name,
          ...(folder.parentFolderId === undefined ? {} : { parentFolderId: folder.parentFolderId }),
        })),
      nodes: compact ? compactTree(section.nodes) : section.nodes,
    }));
  }, [explorer, compact]);
  // The option is offered only when the tree has a chain to join.
  const canCompact =
    explorer.state === "ready" &&
    explorer.sections.some((section) => canCompactTree(section.nodes));
  const inboxCount =
    explorer.state === "ready"
      ? explorer.docs.filter((doc) => doc.status === "in_review").length
      : 0;
  const now = Date.now();
  const agentsCount = (leases ?? []).filter((row) => {
    const holder = row.data.holder as { expiresAt?: unknown } | null | undefined;
    return typeof holder?.expiresAt === "number" && holder.expiresAt > now;
  }).length;

  const docId = location.docId;
  const liveDoc = useLiveQuery(
    api.docs.getDoc,
    location.tab === "editor" && docId !== null ? { workspaceId, docId } : "skip",
  );
  const client = useConvexClient();
  const isOnline = useSyncStatus().state !== "offline";
  // Offline, a doc that was never opened has no live answer: the warm replica still lists it, and
  // a doc with an offline draft can be edited from it (the draft proves the member could write).
  const replicaDocId = docId ?? "";
  const replicaDoc =
    explorer.state === "ready"
      ? explorer.docs.find((entry) => entry.id === replicaDocId)
      : undefined;
  const replicaDraft = useOfflineDraft(replicaDocId);
  const doc =
    location.tab !== "editor" || docId === null
      ? undefined
      : resolveLiveDoc(liveDoc, () =>
          isOnline || replicaDoc === undefined
            ? undefined
            : (replicaDocView(replicaDoc, replicaDraft != null) as unknown as DocViewData),
        );
  useForgetGoneDocsTour({
    workspaceId,
    explorer,
    docId: docId ?? undefined,
    gone: liveDoc === null || doc?.archivedAt !== undefined,
  });

  // Both are keyed by what the editor shows: another doc, or the same doc after a publish (a new
  // scope and body revision), starts from a fresh revision and a closed Share panel.
  const editorKey = doc ? `${doc.id}|${doc.scopeKey}` : null;
  // Like the Share panel, the timeline belongs to the document it was opened on.
  const [timelineFor, setTimelineFor] = useState<string | null>(null);
  const timelineOpen = editorKey !== null && location.tab === "editor" && timelineFor === editorKey;
  const timelineTitle = useDocTimelineCopy().copy.title;
  // The editor writes its typed text into the draft before the reconnect merge starts.
  const editorHandle = useRef<DescriptionEditorHandle>(null);
  const online = useSettledOnline(isOnline, editorHandle);
  const resolver = useAdeResolver();
  // Bumped when a reconnect merge saved the doc: the editor reloads the merged body.
  const [mergeEpoch, setMergeEpoch] = useState(0);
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
  const publishedBody = useLiveQuery(
    api.bodies.getBody,
    doc ? { workspaceId, rootKind: "doc" as const, rootId: doc.id } : "skip",
  );
  const publishedRev = (publishedBody as { rev: number } | null | undefined)?.rev;
  const privateDraft = useDocPrivateDraft({
    client,
    workspaceId,
    doc: doc ?? null,
    online,
    ...(publishedRev === undefined ? {} : { publishedRev }),
    editor: editorHandle,
    onNotify: setFailure,
  });
  const {
    merge,
    review,
    showConflicts,
    setConflictsOpen,
    discardTokenRef,
    onDiscardMergeView,
    banner: draftBannerProps,
    noAccessBanner,
  } = useDocUnpublishedBanner({
    client,
    workspaceId,
    docId,
    doc,
    replicaDraft,
    online,
    inEditorTab: location.tab === "editor",
    codec: MERGE_CODEC,
    ...(resolver === undefined ? {} : { resolver }),
    onPublished: (next) => {
      setRevState({ key: editorKey ?? "", rev: next });
      setMergeEpoch((epoch) => epoch + 1);
      setFailure(null);
    },
    onMergeEpoch: () => setMergeEpoch((epoch) => epoch + 1),
    privateDraft,
    ...(publishedRev === undefined ? {} : { publishedRev }),
  });
  const split = useDocSplit({
    client,
    workspaceId,
    doc: doc ?? null,
    online,
    memberId: explorer.state === "ready" ? explorer.memberId : undefined,
    editor: editorHandle,
    flushDevice: privateDraft.flushDevice,
    onSplit: ({ rev: next }) => {
      setRevState({ key: editorKey ?? "", rev: next });
      setMergeEpoch((epoch) => epoch + 1);
      setFailure(null);
    },
  });
  const mergeFiles = useDocImageUrls(
    workspaceId,
    doc?.id ?? "",
    !online || doc === undefined || doc === null || !showConflicts,
  );
  // A doc in the Trash is still answered by the server: the screen says where it went.
  const trashed = doc?.deletedAt !== undefined;
  // What the header offers its actions on.
  const headerDoc = trashed ? undefined : doc;
  // The doc this screen shows right now: a delete that ends after it moved on navigates nowhere.
  const shownDocId = useRef<string | null>(null);
  useEffect(() => {
    shownDocId.current = docId;
    return () => {
      shownDocId.current = null;
    };
  }, [docId]);
  const deleteCopy = useDocDeleteCopy();
  const docDelete = useDocDelete({
    client,
    workspaceId,
    doc: location.tab === "editor" ? (headerDoc ?? null) : null,
    online,
    messages: deleteCopy.messages,
    describeError: errorMessage,
    onDeleted: ({ docId: deleted, title, undo }) => {
      if (shownDocId.current === deleted) onNavigate({ docId: null, tab: "editor" });
      toastRemoved({
        message: deleteCopy.trashed(title),
        onUndo: undo,
        undoLabel: deleteCopy.undo,
        onOpenTrash,
        trashLabel: deleteCopy.openTrash,
      });
    },
    onFailed: setFailure,
    onUndoFailed: (message) =>
      toastUndoFailed({ message, onOpenTrash, trashLabel: deleteCopy.openTrash }),
  });
  const undoDoc =
    headerDoc != null && !headerDoc.scopeKey.startsWith("user:") && location.tab === "editor"
      ? headerDoc
      : null;
  const undoAvailable = useLiveQuery(
    api.docs.getPublishUndo,
    undoDoc === null ? "skip" : { workspaceId, docId: undoDoc.id },
  );
  const undoCopy = usePublishUndoCopy();
  const publishUndo = usePublishUndo({
    client,
    workspaceId,
    doc: undoDoc,
    available: undoAvailable,
    online,
    editor: editorHandle,
    flushDevice: privateDraft.flushDevice,
    messages: undoCopy.messages,
    describeError: errorMessage,
    onUndone: ({ title }) => toastDone(undoCopy.undone(title)),
    onFailed: toastFailed,
  });
  const canShare =
    location.tab === "editor" &&
    headerDoc !== undefined &&
    headerDoc !== null &&
    headerDoc.scopeKey.startsWith("team:") &&
    headerDoc.access === "write";
  const sharing = editorKey !== null && sharingFor === editorKey;
  const crumb = docsBreadcrumb({
    words: copy.docs.explorer,
    root: teamKey ?? copy.docs.explorer.workspace,
    tab: location.tab,
    doc: doc && explorer.state === "ready" ? locateDoc(explorer.sections, doc.id) : null,
    ...(doc ? { openDocLabel: doc.title || copy.docs.explorer.untitled } : {}),
  });

  const rowActions = useDocRowActions({
    client,
    workspaceId,
    explorer,
    online,
    deletes: docDelete,
    messages: { offline: t("rowsOffline"), adminOnly: t("foldersAdminOnly") },
    describeError: errorMessage,
    onFailed: setFailure,
    ...(onOpenDocInNewTab === undefined ? {} : { onOpenDocInNewTab }),
  });

  const explorerList = (
    <DocsExplorerSidebar
      sections={sections}
      selectedDocId={docId}
      onGoHome={() => onNavigate({ docId: null, tab: "editor" })}
      compact={compact}
      canCompact={canCompact}
      onCompactChange={setCompact}
      sort={sort}
      onSortChange={setSort}
      // In the shell's panel the rail is the way out and the panel owns width and resize.
      inPanel={panelHost !== undefined}
      backHref="#"
      onBack={onBack}
      inboxCount={inboxCount}
      agentsCount={agentsCount}
      onOpenAgents={onOpenAgents}
      onOpenInbox={() => onNavigate({ docId, tab: "table" })}
      onOpenSearch={openCommandMenu}
      searchKeys={shortcutKeysLabel("commandMenu", "desktop", currentOs())}
      onOpenTable={() => onNavigate({ docId, tab: "table" })}
      onSelectDoc={(id) => onNavigate({ docId: id, tab: "editor" })}
      {...(newDoc.section === undefined ? {} : { newDocScopeKey: newDoc.section.scopeKey })}
      onNewDoc={newDoc.createAt}
      onCreateFolder={(target, name) => void run(() => actions.createFolder({ ...target, name }))}
      onImport={() => setImporting(true)}
      rowActions={rowActions}
    />
  );

  return (
    <DocsScreenLayout
      explorer={panelHost === undefined ? explorerList : undefined}
      header={{
        breadcrumb: crumb,
        tab: showConflicts ? "conflicts" : location.tab,
        conflictCount: merge.conflictCount,
        ...(merge.source === "proposal" && review !== null
          ? { conflictsLabel: review.tabLabel }
          : {}),
        onTabChange: (tab) => {
          if (tab === "conflicts") {
            setConflictsOpen(true);
            // The tab opens over the editor: from the table, go back to it first.
            if (location.tab !== "editor") onNavigate({ docId, tab: "editor" });
            return;
          }
          setConflictsOpen(false);
          onNavigate({ docId, tab });
        },
        ...(headerDoc && headerDoc.scopeKey.startsWith("user:") ? { privateDraft: true } : {}),
        ...(location.tab === "editor" && headerDoc && !headerDoc.scopeKey.startsWith("user:")
          ? {
              draftStatus: privateDraft.status,
              editMode: {
                mode: headerDoc.editMode === "publish" ? ("publish" as const) : ("live" as const),
                onChange: (mode: "live" | "publish") =>
                  void run(async () => {
                    await client.mutation(api.docs.setDocEditMode, {
                      workspaceId,
                      operationId: newLogicalId(),
                      docId: headerDoc.id,
                      mode,
                    });
                  }),
                ...editModeRefusal(headerDoc, online, {
                  archived: t("archived"),
                  access: t("fullAccessNeeded"),
                  offline: t("changeNeedsConnection"),
                }),
              },
            }
          : {}),
        ...(location.tab === "editor" && headerDoc
          ? {
              revision: rev ?? 0,
              sync: {
                label:
                  live?.active === true
                    ? `HOT · Convex OT${live.sessions > 1 ? ` · ${t("editingCount", { count: live.sessions })}` : ""}`
                    : online
                      ? t("online")
                      : t("offline"),
                live: live?.active === true,
              },
            }
          : {}),
        ...(location.tab === "editor" && headerDoc ? { split: split.action } : {}),
        ...(publishUndo.action === undefined ? {} : { undoPublish: publishUndo.action }),
        ...(docDelete.action === undefined
          ? {}
          : { remove: { ...docDelete.action, labels: deleteCopy.control } }),
        ...(canShare ? { onShare: () => setSharingFor(sharing ? null : editorKey) } : {}),
        ...(location.tab === "editor" && headerDoc
          ? {
              timeline: {
                label: timelineTitle,
                open: timelineOpen,
                onToggle: () => setTimelineFor(timelineOpen ? null : editorKey),
              },
            }
          : {}),
        // The timeline takes the inspector's place: asking for the inspector closes it.
        inspectorOpen: inspectorOpen && !timelineOpen,
        onToggleInspector: () => {
          setInspectorOpen((open) => timelineOpen || !open);
          setTimelineFor(null);
        },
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
          {failure === null ? null : (
            <p role="alert" {...stylex.props(styles.error)} style={{ paddingInline: 32 }}>
              {failure}
            </p>
          )}
          <UnpublishedNoAccessBanner {...noAccessBanner} />
          <OrphanedDrafts />
        </>
      }
      overlays={
        <>
          {panelHost === undefined ? null : (
            <PanelPortal host={panelHost}>{explorerList}</PanelPortal>
          )}
          <DocSplitDialog {...split.dialog} />
          <DocDeleteDialog {...docDelete.confirm} labels={deleteCopy.dialog} />
          <MarkdownImportDialog
            open={importing}
            onOpenChange={setImporting}
            destinations={importDestinations}
            online={isOnline}
            subscribeNativeDrop={subscribeMarkdownDrop}
            onImportFile={async (item) => {
              let ids = importIds.current.get(item.entryId);
              if (ids === undefined) {
                ids = {
                  docId: newLogicalId(),
                  operationId: newLogicalId(),
                  bodyOperationId: newLogicalId(),
                };
                importIds.current.set(item.entryId, ids);
              }
              try {
                await actions.importDoc({
                  ids,
                  scopeKey: item.scopeKey,
                  ...(item.folderId === undefined ? {} : { folderId: item.folderId }),
                  title: item.fields.title,
                  ...(item.fields.status === undefined
                    ? {}
                    : {
                        status: item.fields.status as
                          | "draft"
                          | "in_review"
                          | "published"
                          | "deprecated",
                      }),
                  ...(item.fields.tags === undefined ? {} : { tags: item.fields.tags }),
                  content: item.content,
                });
              } catch (error) {
                // The dialog shows the row's reason; keep the ids so a retry replays the same call.
                throw new Error(errorMessage(error));
              }
            }}
          />
        </>
      }
    >
      {showConflicts && review !== null ? (
        <DocMergeView
          title={doc?.title || undefined}
          hunks={merge.hunks}
          resolutions={merge.resolutions}
          errors={merge.errors}
          resolver={
            resolver === undefined
              ? undefined
              : {
                  label: resolver.label,
                  proposals: merge.proposals,
                  onRun: merge.runResolver,
                }
          }
          attachments={{
            urls: mergeFiles?.urls,
            files: mergeFiles?.files,
            offline: !online,
            loading: online && mergeFiles === undefined,
          }}
          onResolve={merge.resolve}
          onClearResolution={merge.clearResolution}
          publishing={merge.publishing}
          publishError={merge.publishError}
          onPublish={() => void merge.publish()}
          labels={review}
          onClose={() => setConflictsOpen(false)}
          onDiscardDraft={onDiscardMergeView}
        />
      ) : location.tab === "table" ? (
        <TableHost
          explorer={explorer}
          rowActions={rowActions}
          tagFilter={tagFilter}
          onClearTagFilter={() => setTagFilter(null)}
          onOpen={(id) => onNavigate({ docId: id, tab: "editor" })}
        />
      ) : docId === null ? (
        <Landing
          workspaceId={workspaceId}
          explorer={explorer}
          offline={!isOnline}
          {...(newDoc.section === undefined ? {} : { createTarget: newDoc.section })}
          onNewDoc={newDoc.createHere}
          onImport={() => setImporting(true)}
          onSearch={openCommandMenu}
          onOpen={(id) => onNavigate({ docId: id, tab: "editor" })}
          onOpenTable={() => onNavigate({ docId, tab: "table" })}
        />
      ) : doc === undefined ? (
        <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
          {t("loading")}
        </p>
      ) : doc === null ? (
        <p {...stylex.props(styles.note)} style={{ padding: "20px 32px" }}>
          {t("notFound")}
        </p>
      ) : trashed ? (
        <div style={{ padding: "20px 32px" }}>
          {/* Text typed offline is still on this device: keep the way to it. */}
          {draftBannerProps === null ? null : <DocDraftBanner {...draftBannerProps} />}
          <p {...stylex.props(styles.note)}>{deleteCopy.gone}</p>
          <Button variant="outline" size="sm" onClick={onOpenTrash}>
            {deleteCopy.openTrash}
          </Button>
        </div>
      ) : (
        <DocEditor
          key={`${editorKey}|${mergeEpoch}|${privateDraft.epoch}`}
          workspaceId={workspaceId}
          doc={doc}
          liveServerDoc={doc === liveDoc}
          explorer={explorer}
          onOpenDoc={(docId) => onNavigate({ docId, tab: "editor" })}
          onTagFilter={(filter) => {
            setTagFilter(filter);
            onNavigate({ docId, tab: "table" });
          }}
          inspectorOpen={inspectorOpen}
          timelineOpen={timelineOpen}
          onCloseTimeline={() => setTimelineFor(null)}
          online={online}
          rev={rev}
          onRev={onRev}
          onLive={onLive}
          onOpenIssue={onOpenIssue}
          handleRef={editorHandle}
          discardTokenRef={discardTokenRef}
          privateDraft={privateDraft}
          mergePending={merge.hasDraft && online && !privateDraft.active}
          hasOfflineDraft={merge.hasDraft && !privateDraft.active}
          split={split.action}
          onPublished={(published, destination) =>
            toastRemoved({
              message: undoCopy.published(destination),
              onUndo: () => publishUndo.undo(published),
              undoLabel: undoCopy.undo,
            })
          }
          unpublishedBanner={
            draftBannerProps === null ? null : <DocDraftBanner {...draftBannerProps} />
          }
        />
      )}
    </DocsScreenLayout>
  );
}

/** The view with no doc open. Its own component, so owner names are read only while it shows. */
function Landing({
  workspaceId,
  ...props
}: Omit<DocsLandingProps, "explorer" | "memberNames" | "tour"> & {
  workspaceId: string;
  explorer: ReturnType<typeof useDocsExplorer>;
}) {
  const errorMessage = useErrorMessage();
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
  return (
    <DocsLanding
      {...props}
      now={now}
      {...(memberNames === undefined ? {} : { memberNames })}
      {...(tour === undefined ? {} : { tour })}
      newMenuKeys={shortcutCrossOsLabel("newMenu", "desktop")}
      commandMenuKeys={shortcutCrossOsLabel("commandMenu", "desktop")}
    />
  );
}

function ShareHost(props: {
  workspaceId: string;
  docId: string;
  sourceScopeKey: string;
  teamNames: Record<string, string>;
  onClose(): void;
}) {
  const errorMessage = useErrorMessage();
  const { workspaceId, docId, sourceScopeKey } = props;
  const actions = useDocsActions(workspaceId);
  const online = useSyncStatus().state !== "offline";
  const grants = useLiveQuery(api.docGrants.listDocGrants, { workspaceId, docId });
  const teams = useLiveQuery(api.teams.listTeams, { workspaceId });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sourceTeamId = sourceScopeKey.slice("team:".length);
  const active = (grants ?? []).filter((grant) => grant.archivedAt === undefined);
  const audience = useDocAudience(
    { scopeKey: sourceScopeKey },
    { grants: online && grants !== undefined ? active : undefined },
  );
  const t = useTranslations("docsScreen");
  const copy = useUiCopy();
  const audienceLine = audienceCopy(audience, {
    online,
    describe: (ready) => describeDocAudience(ready, copy.docs.audience),
    sharingNote: t("sharingListNeedsConnection"),
  });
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
      unavailableReason={online ? undefined : t("sharingNeedsConnection")}
      audience={audienceLine}
      grants={active.map((grant) => ({
        id: grant.id,
        teamId: grant.granteeTeamId,
        teamName: props.teamNames[grant.granteeTeamId] ?? copy.docs.share.team,
        role: grant.role,
      }))}
      candidates={(teams ?? [])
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
  rowActions,
  tagFilter,
  onClearTagFilter,
  onOpen,
}: {
  explorer: ReturnType<typeof useDocsExplorer>;
  rowActions: DocsRowActions;
  /** Show only the readable docs that carry this tag (manual, or typed in the clicked doc). */
  tagFilter: TagFilter | null;
  onClearTagFilter(): void;
  onOpen(docId: string): void;
}) {
  const t = useTranslations("docsScreen");
  const copy = useUiCopy().docs;
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const { hits } = useDocSearch(query);
  const members = useReplicaRows("members");
  const rows = useMemo(
    () => buildKnowledgeBankRows({ explorer, members, hits, query, status, tagFilter, copy }),
    [explorer, hits, members, query, status, tagFilter, copy],
  );
  return (
    <div {...stylex.props(styles.main)}>
      {tagFilter === null ? null : (
        <p {...stylex.props(styles.tagFilter)} role="status">
          <span>
            {t.rich("docsTagged", {
              tag: tagFilterLabel(tagFilter),
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </span>
          <button type="button" onClick={onClearTagFilter} {...stylex.props(styles.tagFilterClear)}>
            {t("clearFilter")}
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
        rowActions={rowActions}
        sections={explorer.state === "ready" ? explorer.sections : []}
      />
    </div>
  );
}

/** Offline edits of docs the member lost access to: exported or discarded by hand. */
function OrphanedDrafts() {
  const orphans = useOrphanedDrafts();
  const actions = useOfflineDraftActions();
  return <OrphanedDocDrafts drafts={orphans} onDiscard={(id) => void actions.discard(id)} />;
}

type DocViewData = NonNullable<FunctionReturnType<typeof api.docs.getDoc>>;

/** A doc status in the UI language; a status the app does not know is shown as stored. */
function docStatusName(names: object, status: string): string {
  const named = (names as Record<string, unknown>)[status];
  return typeof named === "string" ? named : status;
}

function DocEditor({
  workspaceId,
  doc,
  liveServerDoc,
  explorer,
  onOpenDoc,
  onTagFilter,
  inspectorOpen,
  timelineOpen,
  onCloseTimeline,
  online,
  rev,
  onRev,
  onLive,
  onOpenIssue,
  handleRef,
  discardTokenRef,
  privateDraft,
  mergePending,
  hasOfflineDraft,
  unpublishedBanner,
  split,
  onPublished,
}: {
  workspaceId: string;
  doc: DocViewData;
  /**
   * `doc` is the live query's current answer, not a replica copy made while offline. Only then is
   * its `otSession` an answer: the solo block-move gate never opens on a guess.
   */
  liveServerDoc: boolean;
  explorer: ReturnType<typeof useDocsExplorer>;
  /** Opens a doc in this Docs tab (a link target, or the recovery link of a failed link). */
  onOpenDoc(docId: string): void;
  /** A writer clicked `#tag`: show the readable docs that carry it. */
  onTagFilter(filter: TagFilter): void;
  inspectorOpen: boolean;
  /** The timeline is shown in the inspector's place. */
  timelineOpen: boolean;
  onCloseTimeline(): void;
  /** Online once the typed text was written into the draft: `useSettledOnline` of the screen. */
  online: boolean;
  rev: number | null;
  onRev(rev: number): void;
  /** The live session as the header shows it. */
  onLive(status: { active: boolean; sessions: number }): void;
  onOpenIssue(teamId: string, issueId: string): void;
  /** The editor's handle, shared with the screen so it can flush before a merge. */
  handleRef: RefObject<DescriptionEditorHandle | null>;
  discardTokenRef: RefObject<number>;
  /** While `active`, the editor writes to the member's private draft, never to the body. */
  privateDraft: DocPrivateDraft;
  /** Online with an offline draft not merged yet: the editor waits for the merge. */
  mergePending: boolean;
  hasOfflineDraft: boolean;
  unpublishedBanner?: ReactNode;
  split: DocSplitControl;
  onPublished(doc: PublishUndoDoc, destination: string): void;
}) {
  const errorMessage = useErrorMessage();
  const actions = useDocsActions(workspaceId);
  const client = useConvexClient();
  const body = useLiveQuery(api.bodies.getBody, { workspaceId, rootKind: "doc", rootId: doc.id });
  const issues = useLinkedIssues(doc.id);
  const workspaces = useReplicaRows("workspaces");
  const teams = useReplicaRows("teams");
  const members = useReplicaRows("members");
  const teamMembers = useReplicaRows("teamMembers");
  const t = useTranslations("docsScreen");
  const copy = useUiCopy();
  const [title, setTitle] = useState(doc.title);
  const [lastTitle, setLastTitle] = useState(doc.title);
  if (doc.title !== lastTitle) {
    setLastTitle(doc.title);
    setTitle(doc.title);
  }
  // A doc just created from New doc opens with the caret in its (empty) title.
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const newDocId = doc.id;
  useEffect(() => {
    if (consumeNewDocFocus(newDocId)) titleRef.current?.focus();
  }, [newDocId]);
  const [message, setMessage] = useState<string | null>(null);
  // An action that belongs to one message (the recovery link of a failed link insertion).
  const [messageAction, setMessageAction] = useState<{
    forMessage: string;
    label: string;
    run(): void;
  } | null>(null);

  // The tabs ask this editor before they unmount it: a switch or a close must not drop typed text.
  const registry = useTabDirtyRegistry();
  const handle = handleRef;
  useEffect(
    () =>
      registry?.register({
        isDirty: () => handle.current?.isDirty() ?? false,
        flush: async () => (await handle.current?.flush()) ?? "clean",
      }),
    [registry],
  );

  const draft = useOfflineDraft(doc.id);
  const draftActions = useOfflineDraftActions();
  const mountDiscardToken = useRef(discardTokenRef.current);
  const serverBody = body as { rev: number; content: unknown } | null | undefined;
  const loadedBodies = useLoadedBodies(serverBody);
  // Offline edits stay on screen until a reconnect merge publishes them.
  // While the draft is still being read (`undefined`) nothing loads: the editor takes its first
  // body once, and the server's copy would hide the offline text that is about to arrive.
  const isPrivate = privateDraft.active;
  const bodyData = editorBodyOf(draft, privateDraft, serverBody);
  const loadedRev = bodyData === undefined ? undefined : (bodyData?.rev ?? 0);
  useEffect(() => {
    if (loadedRev !== undefined && rev === null) onRev(loadedRev);
  }, [loadedRev, rev, onRev]);

  // Title, properties and Publish are live mutations: offline they are read-only like the body.
  // Cross-team `edit` grants can edit the body (including links and solo moves), not metadata.
  const canWrite = doc.access === "write" && online;
  const canEditBodyOnline = (doc.access === "write" || doc.access === "edit") && online;
  // Offline editing needs a body that was loaded online: its text is the merge base.
  const offlineEditable = !online && doc.access === "write" && bodyData !== undefined;
  const readOnlyBody =
    doc.access === "view" ||
    (!online && !offlineEditable) ||
    (online && mergePending) ||
    !privateDraft.ready ||
    privateDraft.publishing;
  // Images are a live call (an upload, a signed URL): offline the page says so and shows alt text.
  const uploadImage = useDocImageUpload(workspaceId);
  const resolvedFiles = useDocImageUrls(workspaceId, doc.id, !online);
  const images = useMemo(
    () => ({
      unavailable: online ? null : t("imagesNeedConnection"),
      upload: (file: File, onProgress?: (fraction: number) => void) =>
        uploadImage(file, doc.id, onProgress),
      urls: resolvedFiles?.urls,
      files: resolvedFiles?.files,
      offline: !online,
      notify: (text: string) => setMessage(text),
    }),
    [online, uploadImage, doc.id, resolvedFiles],
  );
  // Live collaboration (Layer 7.4): presence, and OT once a second editor is here. Only for a doc
  // this member can edit, while online and with no offline draft waiting for its merge.
  const [port, setPort] = useState<DescriptionEditorPort | null>(null);
  const timelineText = useDocTimelineCopy();
  const timeline = useDocTimeline({
    client,
    workspaceId,
    docId: doc.id,
    online,
    open: timelineOpen,
    editor: () => handle.current,
  });
  const memberNames = useMemo(
    () => new Map((members ?? []).map((row) => [row.id, String(row.data.displayName ?? "")])),
    [members],
  );
  const tourProgress = {
    workspaceId,
    memberId: explorer.state === "ready" ? explorer.memberId : undefined,
    docId: doc.id,
    port,
    rev,
  };
  // The headings and inline `#tags` of the text in the editor, as typed.
  const [activeHeading, setActiveHeading] = useState<number | null>(null);
  const [liveOutline, setLiveOutline] = useState<DocOutlineEntry[] | null>(null);
  const [liveInlineTags, setLiveInlineTags] = useState<string[] | null>(null);
  const collabApi = useMemo(
    () => createConvexDocCollabApi(client, { workspaceId, docId: doc.id }),
    [client, workspaceId, doc.id],
  );
  const collab = useDocCollab({
    api: collabApi,
    port,
    // A private draft never joins a live session: only presence, so it shows who has the doc open.
    enabled:
      doc.access !== "view" &&
      doc.archivedAt === undefined &&
      online &&
      (isPrivate || (!mergePending && draft === null)),
    liveEditing: !isPrivate,
    otSessionEpoch: doc.otSession?.epoch,
    // Only the live query's own answer says "no session": a replica copy is "unknown".
    otSessionKnown: liveServerDoc,
    // The real socket: the online flag above stays true when only Convex drops, and the cached
    // session answer is only trusted after a round trip on the current connection.
    connection: client,
    onDiverged: (edit) => {
      if (isPrivate) {
        void privateDraft.save({
          content: edit.content,
          rev: edit.baseRev,
          publishedBase: edit.baseContent,
        });
        return;
      }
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
          () => setMessage(edit.reason === "rejected" ? t("sentAsDraft") : t("draftConflict")),
          (error: unknown) => setMessage(errorMessage(error)),
        );
    },
    onFailure: (error) => {
      if (isPrivate || errorData(error)?.reason === "PUBLISH_MODE") return;
      setMessage(t("liveStopped", { message: errorMessage(error) }));
    },
  });

  const keepPrivate = usePrivateDraftEditor({
    draft: privateDraft,
    port,
    editor: handle,
    publishedAt: loadedBodies.contentOf,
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
    client,
  );
  const isDraft = doc.scopeKey.startsWith("user:");
  const peers = (collab.presence?.members ?? []).map(
    (id) => (members ?? []).find((row) => row.id === id)?.data.displayName ?? t("someone"),
  );
  const sessions = collab.presence?.sessions ?? 0;
  const editing = Math.max(peers.length, sessions);
  useEffect(() => onLive({ active: collab.active, sessions }), [onLive, collab.active, sessions]);
  // The editor also renders outside the mirror's provider (tests, other shells): then it is off.
  const mirror = useContext(MirrorContext);
  const mirrorPath =
    mirror === null || mirror.root === null || explorer.state !== "ready"
      ? null
      : mirrorPathOf(doc, explorer.folders);
  const mirrorState =
    mirror === null || mirror.root === null
      ? "off"
      : mirror.status === "offline" || mirror.status === "waiting"
        ? "paused"
        : "mirrored";
  const ownerName =
    (members ?? []).find((row) => row.id === doc.ownerMemberId)?.data.displayName ?? "";
  const scopeLabel = docScopeLabel(doc.scopeKey, explorer, copy.docs);

  const scopeOptions = useMemo(
    () =>
      explorer.state === "ready"
        ? buildDocScopeOptions({
            teams: explorer.memberTeams,
            workspaceLabel: copy.docs.scope.workspace,
          })
        : [],
    [explorer, copy],
  );

  const linked = useMemo(
    () => buildLinkedIssues(issues, workspaces?.[0], teams),
    [issues, workspaces, teams],
  );
  const linkedSpec = linked.find((issue) => issue.isSpec) ?? null;
  const teamIds = new Set((teams ?? []).map((team) => team.id));

  const run = async (action: () => Promise<unknown>, done?: string) => {
    setMessage(null);
    try {
      await action();
      if (done !== undefined) setMessage(done);
    } catch (error) {
      setMessage(errorMessage(error));
    }
  };

  // Status and tags show as set while the write is in flight; a refused write puts them back.
  // The message is cleared by the member's next edit, not by a queued write: it would hide the
  // refusal of the write before it.
  const docStatus = useOptimisticStatus(doc.id, doc.status, doc.rev, async (status) => {
    try {
      const patch = { status: status as "draft" | "in_review" | "published" | "deprecated" };
      return (await actions.updateDoc(doc.id, patch)).rev;
    } catch (error) {
      setMessage(errorMessage(error));
      throw error;
    }
  });
  const docTags = useOptimisticTags(doc.id, doc.tags, doc.rev, async (tags) => {
    try {
      return (await actions.updateDoc(doc.id, { tags })).rev;
    } catch (error) {
      setMessage(errorMessage(error));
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
        copy.docs,
      ),
    [doc.id, doc.scopeKey, doc.folderId, explorer, copy],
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
    notify: (text, action) => {
      setMessage(text);
      setMessageAction(action === undefined ? null : { forMessage: text, ...action });
    },
    errorMessage,
  });

  return (
    <div {...stylex.props(styles.split)}>
      <div {...stylex.props(styles.main)}>
        <div {...stylex.props(styles.canvas)}>
          <DocsTourStrip {...tourProgress} />
          <DocTitleField
            ref={titleRef}
            aria-label={t("titleLabel")}
            placeholder={copy.docs.explorer.untitled}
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
            onStatusChange={(status) => {
              setMessage(null);
              docStatus.change(status);
            }}
            ownerName={String(ownerName)}
            linkedTicket={
              linkedSpec === null ? null : { key: linkedSpec.key, title: linkedSpec.title }
            }
            onOpenLinkedTicket={
              linkedSpec === null ? undefined : () => onOpenIssue(linkedSpec.teamId, linkedSpec.id)
            }
            scopeLabel={scopeLabel}
            scopeKey={doc.scopeKey}
            scopeOptions={scopeOptions}
            onScopeChange={(toScopeKey) => {
              const publishes = docScopeMove(doc.scopeKey, toScopeKey) === "publish";
              const destination = scopeOptions.find((option) => option.scopeKey === toScopeKey);
              void run(
                async () => {
                  // A move restarts or re-keys the editor: typed text must be saved first.
                  if ((await handle.current?.flush()) === "blocked") {
                    throw new Error(t("saveBeforeMove"));
                  }
                  await actions.moveDocScope(doc.id, doc.scopeKey, toScopeKey);
                  if (publishes) {
                    onPublished(
                      { id: doc.id, title: doc.title },
                      destination?.label ?? copy.docs.scope.workspace,
                    );
                  }
                },
                publishes ? undefined : t("moved"),
              );
            }}
            tags={docTags.tags}
            onTagsChange={(tags) => {
              setMessage(null);
              docTags.change(tags);
            }}
            inlineTags={liveInlineTags ?? doc.inlineTags}
            onInlineTagClick={(tag) => onTagFilter({ tag, docId: doc.id })}
            readOnly={!canWrite}
          />
          {isDraft ? (
            <p {...stylex.props(styles.note)}>
              {t("draftNote")} {online ? t("publishFromScope") : t("publishNeedsConnection")}
            </p>
          ) : null}
          {online ? null : !offlineEditable ? (
            <p {...stylex.props(styles.note)}>{t("openOnlineOnce")}</p>
          ) : !hasOfflineDraft ? (
            <p {...stylex.props(styles.note)}>
              {isPrivate ? t("offlinePrivate") : t("offlineShared")}
            </p>
          ) : null}
          {unpublishedBanner}
          {message === null ? null : (
            <p role="status" {...stylex.props(styles.note)}>
              {message}
              {messageAction !== null && messageAction.forMessage === message ? (
                <>
                  {" "}
                  <Button type="button" variant="link" onClick={messageAction.run}>
                    {messageAction.label}
                  </Button>
                </>
              ) : null}
            </p>
          )}
          {peers.length > 1 || (collab.presence?.sessions ?? 0) > 1 ? (
            <p {...stylex.props(styles.note)} aria-live="polite">
              {t("editingNow", { names: peers.join(", ") })}
              {collab.active ? ` · ${t("live")}` : ""}
            </p>
          ) : null}
          {bodyData === undefined ? (
            <p {...stylex.props(styles.note)}>{t("loading")}</p>
          ) : (
            <DocsPageEditor
              ref={handle}
              onActiveHeadingChange={setActiveHeading}
              menus={menus}
              members={members}
              blockMovePlanner={movePlanner}
              serverOversized={doc.otSession?.oversized === true}
              split={split}
              onCollabPort={setPort}
              collab={{
                active: collab.active,
                flush: collab.flush,
                hasUnsynced: collab.hasUnsynced,
              }}
              onDirtyChange={() => registry?.notify()}
              onOutlineChange={setLiveOutline}
              onInlineTagsChange={setLiveInlineTags}
              body={bodyData}
              readOnly={readOnlyBody}
              images={images}
              onResolveGhostLink={
                canEditBodyOnline && !readOnlyBody ? links.resolveGhostLink : undefined
              }
              {...links.viewProps}
              readOnlyNotice={doc.access === "view" ? t("readOnlyAccess") : undefined}
              onNotify={(text) => setMessage(text)}
              onSave={async ({ content, baseRev }) => {
                if (isPrivate) return keepPrivate(content, baseRev);
                if (!online || (draft !== null && draft !== undefined)) {
                  // Offline, or a draft is still waiting for its merge: keep the text on this
                  // device. The first save fixes the merge base.
                  try {
                    // The merge base is the body the editor loaded (`baseRev`), which may be
                    // older than what the live query shows now. A later save keeps the first base.
                    const baseContent =
                      draft !== null && draft !== undefined
                        ? draft.baseContent
                        : loadedBodies.contentOf(baseRev);
                    if (baseContent === undefined) {
                      setMessage(t("reloadOnline"));
                      return { status: "failed" };
                    }
                    if (discardTokenRef.current !== mountDiscardToken.current) {
                      return { status: "failed" };
                    }
                    const wrote = await draftActions.save(
                      {
                        docId: doc.id,
                        scopeKey: doc.scopeKey,
                        baseBodyRev: draft?.baseBodyRev ?? baseRev,
                        baseContent,
                        draftContent: content,
                      },
                      { shouldWrite: () => discardTokenRef.current === mountDiscardToken.current },
                    );
                    return wrote ? { status: "saved", rev: baseRev } : { status: "failed" };
                  } catch (error) {
                    setMessage(errorMessage(error));
                    return { status: "failed" };
                  }
                }
                try {
                  const result = await client.mutation(api.bodies.saveBody, {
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
                  // The mode changed before this screen heard of it: the text is a draft, no error.
                  if (errorData(error)?.reason === "PUBLISH_MODE") {
                    return keepPrivate(content, baseRev);
                  }
                  if (errorData(error)?.code === "CONFLICT") return { status: "conflict" };
                  setMessage(errorMessage(error));
                  return { status: "failed" };
                }
              }}
              onReload={async () => {
                try {
                  // Reload asks the server: the caller discards the typed text when this succeeds.
                  const fresh = (await client.query(api.bodies.getBody, {
                    workspaceId,
                    rootKind: "doc",
                    rootId: doc.id,
                  })) as { rev: number; content: unknown } | null;
                  if (fresh !== null) {
                    onRev(fresh.rev);
                    loadedBodies.remember(fresh.rev, fresh.content);
                  }
                  return fresh;
                } catch {
                  return undefined;
                }
              }}
            />
          )}
          <DocsTourDone {...tourProgress} />
          {links.dialog}
          {menus.dialog}
        </div>
      </div>
      {timelineOpen ? (
        <DocTimelinePanel
          timeline={timeline}
          canGoBack={doc.access !== "view" && doc.archivedAt === undefined}
          blockedReason={readOnlyBody || !canEditBodyOnline ? timelineText.readOnly : undefined}
          // Going back replaces the text of the member's own draft: ask first.
          confirmReplace={isPrivate && privateDraft.status !== null}
          editsAreShared={!isPrivate && !doc.scopeKey.startsWith("user:")}
          memberNames={memberNames}
          formatTime={timelineText.formatTime}
          formatDay={timelineText.formatDay}
          attachments={{
            urls: resolvedFiles?.urls,
            files: resolvedFiles?.files,
            offline: !online,
            loading: online && resolvedFiles === undefined,
          }}
          onClose={onCloseTimeline}
          copy={timelineText.copy}
        />
      ) : inspectorOpen ? (
        <DocInspectorDrawer
          outline={liveOutline ?? extractOutline(bodyData?.content)}
          activeHeading={activeHeading}
          onSelectHeading={(entry) => {
            if (entry.index !== undefined) handle.current?.revealHeading(entry.index);
          }}
          properties={{
            status: {
              label: docStatusName(copy.docs.status, docStatus.status),
              published: docStatus.status === "published",
            },
            owner: String(ownerName),
            scope: scopeLabel,
          }}
          revision={rev ?? 0}
          syncLabel={online ? t("online") : t("offline")}
          presenceLabel={
            editing > 1
              ? `${t("editingCount", { count: editing })}${collab.active ? ` · ${t("live")}` : ""}`
              : t("solo")
          }
          {...(mirror === null || mirror.root === null
            ? {}
            : {
                mirror: {
                  label: t(
                    mirrorState === "mirrored"
                      ? "mirrored"
                      : mirrorState === "paused"
                        ? "mirrorPaused"
                        : "mirrorOff",
                  ),
                  active: mirrorState === "mirrored",
                  ...(mirrorPath === null
                    ? {}
                    : { path: mirrorPath, copyText: `${mirror.root}/${mirrorPath}` }),
                },
              })}
          linkedIssues={linked.map((issue) => ({
            id: issue.id,
            key: issue.key,
            title: issue.title,
            statusName: issue.statusName,
            statusCategory: issue.statusCategory,
            isSpec: issue.isSpec,
          }))}
          onOpenIssue={(issueId) => {
            const issue = linked.find((entry) => entry.id === issueId);
            if (issue === undefined || !teamIds.has(issue.teamId)) return;
            onOpenIssue(issue.teamId, issue.id);
          }}
        />
      ) : null}
    </div>
  );
}
