import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData, errorMessage } from "@rumik/convex-api/convex/lib/errors";
import { useTranslations } from "@rumik/i18n";
import { newLogicalId } from "@rumik/domain/scope";
import { blocksToMarkdown, markdownToBlocks } from "@rumik/markdown";
import {
  NOTE_BODY_LIMIT_BYTES,
  noteBodySize,
  noteDraftExport,
  useNoteActions,
  useNoteBody,
  useNoteSearch,
  useNotes,
  useOfflineNoteDraftActions,
  useOfflineNoteMerge,
  useOrphanedNoteDrafts,
  useSettledOnline,
  useSyncStatus,
  type NoteBodySize,
  type NoteRow,
} from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  DescriptionEditorView,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Keys,
  OfflineConflictView,
  OrphanedDraftsNotice,
  Skeleton,
  shortcutKeys,
  useCommandHandler,
  type DescriptionEditorHandle,
} from "@rumik/web-ui";
import { mergeReviewCopy } from "@rumik/sync-react";
import { useConvexClient, useReplicaKey } from "@/features/sync/desktop-sync-provider";
import { useTabDirtyRegistry } from "@/features/tabs/desktop-tabs-provider";
import { isMac } from "@/features/tabs/native-window";
import { PanelPortal, type PanelHost } from "@/features/nav/panel-portal";
import { formatNoteDate } from "./note-format";
import { DictationNoteStatus } from "./dictation/dictation-note-status";
import { MeetingControls } from "./dictation/meeting-controls";
import { NoteAudio } from "./note-audio";
import { NoteAiPanel, type NoteAiTeam } from "./ai/note-ai-panel";
import { createDocFromNote } from "./ai/spawn-doc";
import { createNoteAndDictate } from "./dictation/create-and-dictate";
import { useRecordAction } from "./dictation/use-record-action";
import { editorSink } from "./dictation/editor-sink";
import { useDictation } from "./dictation/dictation-provider";
import { useNoteServer } from "./use-note-server";

const MERGE_CODEC = { toMarkdown: blocksToMarkdown, toBlocks: markdownToBlocks };

const styles = stylex.create({
  split: { display: "flex", flex: "1 1 auto", minHeight: 0 },
  list: {
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 300px",
    flexDirection: "column",
    gap: "8px",
    minHeight: 0,
    overflowY: "auto",
    padding: "12px",
  },
  // In the shell's panel the panel owns the width, the edge and the title: the list fills it.
  listInPanel: {
    borderRightStyle: "none",
    flex: "1 1 auto",
    width: "100%",
  },
  listHead: { alignItems: "center", display: "flex", gap: "8px", justifyContent: "space-between" },
  heading: { color: v5.ink, fontSize: "14px", fontWeight: 600, margin: 0 },
  tools: { alignItems: "center", display: "flex", gap: "4px" },
  search: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "13px",
    padding: "6px 8px",
    width: "100%",
  },
  rows: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  row: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    fontFamily: "inherit",
    gap: "2px",
    padding: "8px",
    textAlign: "left",
    width: "100%",
  },
  // Notes are private: the open one is marked in the private (amber) colors, as the rail marks the area.
  rowSelected: { backgroundColor: v5.dbadge, color: v5.dink },
  rowTop: { alignItems: "center", display: "flex", gap: "6px", justifyContent: "space-between" },
  rowTitle: {
    fontSize: "13px",
    fontWeight: 500,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  excerpt: {
    color: v5.ink3,
    fontSize: "12px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  pill: {
    backgroundColor: v5.chip,
    borderRadius: "999px",
    color: v5.ink2,
    flex: "0 0 auto",
    fontSize: "11px",
    padding: "1px 8px",
  },
  main: {
    boxSizing: "border-box",
    flex: "1 1 auto",
    minWidth: 0,
    overflowY: "auto",
    padding: "20px 32px 20px 68px",
  },
  canvas: { fontSize: "16px", margin: "0 auto", maxWidth: "78ch" },
  emptyCanvas: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    paddingTop: "18vh",
    textAlign: "center",
  },
  emptyTitle: { color: v5.ink2, fontSize: "14px", margin: 0 },
  emptyActions: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "center",
  },
  note: { color: v5.ink3, fontSize: "13px", margin: "8px 0" },
  warning: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    fontSize: "13px",
    margin: "8px 0",
    padding: "8px 10px",
  },
  error: {
    borderColor: v5.danger,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.danger,
    fontSize: "13px",
    margin: "8px 0",
    padding: "8px 10px",
  },
  meta: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    margin: "4px 0 12px",
  },
  title: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "28px",
    fontWeight: 600,
    outline: "none",
    padding: 0,
    width: "100%",
  },
  badge: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "999px",
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.dink,
    fontSize: "11.5px",
    padding: "1px 8px",
  },
  skeletonShort: { height: "120px" },
  skeletonBody: { height: "160px" },
  spacer: { flex: "1 1 auto" },
  menuButton: { fontSize: "16px", lineHeight: 1 },
});

type Props = {
  workspaceId: string;
  noteId: string | null;
  onNavigate(noteId: string | null): void;
  /** The teams the member can send a ticket proposal to. */
  teams: readonly NoteAiTeam[];
  /** Opens a team's issues, where a proposed ticket waits in the New issue dialog. */
  onOpenTeam(teamId: string): void;
  /** The shared panel's slot: the notes list is drawn there, not beside the note. */
  panelHost?: PanelHost;
};

/** What the list shows for a note: its title, else `Note · <date time>`. */
function titleOf(note: NoteRow, fallback: (date: string) => string): string {
  if (note.title !== "") return note.title;
  return fallback(formatNoteDate(note.createdAt));
}

/**
 * The desktop Notes tab: the member's own notes on the left (replica, so it works offline) and one
 * note's header and Scratchpad editor on the right. Notes are private: nothing here shares one.
 */
export function DesktopNotesScreen({
  workspaceId,
  noteId,
  onNavigate,
  teams,
  onOpenTeam,
  panelHost,
}: Props) {
  const t = useTranslations("notes");
  const notes = useNotes();
  const [search, setSearch] = useState("");
  const hits = useNoteSearch(search);
  const server = useNoteServer(workspaceId);
  const actions = useNoteActions(workspaceId, server);
  const [failure, setFailure] = useState<string | null>(null);
  // The note this screen just created: it opens with the caret in the text, ready to capture.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const creating = useRef(false);
  const dictation = useDictation();
  const toggleInNote = dictation.toggleInNote;

  const create = useCallback(
    async (record = false) => {
      if (creating.current) return;
      creating.current = true;
      setFailure(null);
      try {
        setSearch("");
        // With `record`, dictation starts once the note exists and is open. A start error is shown on
        // the note and in the indicator, and the note stays as an ordinary empty note.
        await createNoteAndDictate({
          createNote: async () => {
            const created = await actions.createNote();
            setCreatedId(created.noteId);
            return created.noteId;
          },
          open: onNavigate,
          ...(record ? { dictate: toggleInNote } : {}),
        });
      } catch (error) {
        setFailure(errorMessage(error));
      } finally {
        creating.current = false;
      }
    },
    [actions, onNavigate, toggleInNote],
  );
  useCommandHandler("new-note", () => void create());
  useCommandHandler("record-note", () => void create(true));
  // The empty canvas's Record a meeting goes through the same guarded path as the New menu: it
  // stops a running session, ignores a press while one opens or finishes, and with dictation off
  // opens a plain note and says so instead of asking the Rust side to start.
  const recordFromCanvas = useRecordAction({
    openNewNote: () => void create(),
    recordNewNote: () => void create(true),
  });

  const shown = useMemo(() => {
    if (notes === undefined) return undefined;
    if (search.trim() === "") return notes;
    const live = new Set(notes.map((note) => note.id));
    return hits.filter((note) => live.has(note.id) && note.archivedAt === undefined);
  }, [notes, hits, search]);
  const fallback = (date: string) => t("untitledFallback", { date });
  const inPanel = panelHost !== undefined;
  const mac = isMac();
  const newNoteKeys = shortcutKeys("new-note", "desktop", mac ? "mac" : "other") ?? [];
  const newNoteShortcut = mac ? "Meta+Shift+N" : "Control+Shift+N";

  const list = (
    <nav aria-label={t("listLabel")} {...stylex.props(styles.list, inPanel && styles.listInPanel)}>
      {inPanel ? null : (
        <div {...stylex.props(styles.listHead)}>
          <h2 {...stylex.props(styles.heading)}>{t("title")}</h2>
        </div>
      )}
      <div {...stylex.props(styles.tools)}>
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-label={t("newNote")}
          aria-keyshortcuts={newNoteShortcut}
          onClick={() => void create()}
        >
          {t("newNote")}
          <Keys keys={newNoteKeys} />
        </Button>
      </div>
      <input
        type="search"
        aria-label={t("searchLabel")}
        placeholder={t("searchPlaceholder")}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        {...stylex.props(styles.search)}
      />
      {failure === null ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {failure}
        </p>
      )}
      {shown === undefined ? (
        <p {...stylex.props(styles.note)}>{t("loading")}</p>
      ) : shown.length === 0 ? (
        <p {...stylex.props(styles.note)}>{search.trim() === "" ? t("empty") : t("noResults")}</p>
      ) : (
        <ul {...stylex.props(styles.rows)}>
          {shown.map((note) => (
            <li key={note.id}>
              <button
                type="button"
                aria-current={note.id === noteId ? "true" : undefined}
                onClick={() => onNavigate(note.id)}
                {...stylex.props(styles.row, note.id === noteId && styles.rowSelected)}
              >
                <span {...stylex.props(styles.rowTop)}>
                  <span {...stylex.props(styles.rowTitle)}>{titleOf(note, fallback)}</span>
                  <span {...stylex.props(styles.pill)}>{t(`modes.${note.mode}`)}</span>
                </span>
                <span {...stylex.props(styles.excerpt)}>{note.excerpt ?? t("emptyExcerpt")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );

  return (
    <div style={{ display: "flex", flex: "1 1 auto", flexDirection: "column", minHeight: 0 }}>
      <OrphanedNotes />
      {inPanel ? <PanelPortal host={panelHost}>{list}</PanelPortal> : null}
      <div {...stylex.props(styles.split)}>
        {inPanel ? null : list}
        <div {...stylex.props(styles.main)}>
          {noteId === null ? (
            <div {...stylex.props(styles.emptyCanvas)}>
              <p {...stylex.props(styles.emptyTitle)}>{t("select")}</p>
              <div {...stylex.props(styles.emptyActions)}>
                <Button
                  type="button"
                  size="sm"
                  aria-label={t("newNote")}
                  aria-keyshortcuts={newNoteShortcut}
                  onClick={() => void create()}
                >
                  {t("newNote")}
                  <Keys keys={newNoteKeys} />
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={recordFromCanvas}>
                  {t("recordMeeting")}
                </Button>
              </div>
            </div>
          ) : (
            <NoteView
              key={noteId}
              workspaceId={workspaceId}
              noteId={noteId}
              notes={notes}
              focusOnOpen={noteId === createdId}
              onArchived={() => onNavigate(null)}
              onOpenNote={onNavigate}
              teams={teams}
              onOpenTeam={onOpenTeam}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** Offline note text of scopes the member lost: kept until exported or discarded by hand. */
function OrphanedNotes() {
  const t = useTranslations("notes");
  const orphans = useOrphanedNoteDrafts();
  const drafts = useOfflineNoteDraftActions();
  if (orphans === undefined || orphans.length === 0) return null;
  return (
    <OrphanedDraftsNotice
      copy={{
        region: t("orphanedRegion"),
        intro: t("orphanedIntro"),
        export: t("export"),
        discard: t("discard"),
      }}
      items={orphans.map((draft) => ({
        docId: draft.noteId,
        label: t("orphanedItem", { id: draft.noteId }),
      }))}
      onExport={(id) => {
        const draft = orphans.find((entry) => entry.noteId === id);
        if (draft === undefined) return;
        const file = noteDraftExport(draft);
        const url = URL.createObjectURL(new Blob([file.text], { type: file.mime }));
        const link = document.createElement("a");
        link.href = url;
        link.download = file.filename;
        link.click();
        // WebView2 and WebKit start the download after the click returns: revoking at once aborts it.
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }}
      onDiscard={(id) => void drafts.discard(id)}
    />
  );
}

function NoteView({
  workspaceId,
  noteId,
  notes,
  focusOnOpen,
  onArchived,
  onOpenNote,
  teams,
  onOpenTeam,
}: {
  workspaceId: string;
  noteId: string;
  notes: NoteRow[] | undefined;
  focusOnOpen: boolean;
  onArchived(): void;
  onOpenNote(noteId: string): void;
  teams: readonly NoteAiTeam[];
  onOpenTeam(teamId: string): void;
}) {
  const t = useTranslations("notes");
  const client = useConvexClient();
  const replicaKey = useReplicaKey();
  const server = useNoteServer(workspaceId);
  const actions = useNoteActions(workspaceId, server);
  const note = notes?.find((entry) => entry.id === noteId);
  const handle = useRef<DescriptionEditorHandle>(null);
  const isOnline = useSyncStatus().state !== "offline";
  const online = useSettledOnline(isOnline, handle);
  const body = useNoteBody(noteId, server, online);
  const [message, setMessage] = useState<string | null>(null);
  const [mergeEpoch, setMergeEpoch] = useState(0);
  const [conflictsOpen, setConflictsOpen] = useState(false);
  // The size of what was typed last: the stored body is older than the editor's text.
  const [typed, setTyped] = useState<NoteBodySize | null>(null);
  // The last body the server confirmed from this screen: the merge base of a later offline draft.
  const lastSaved = useRef<{ rev: number; content: unknown } | null>(null);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  // A note made to capture an idea (a shortcut, a link, New note) takes typing at once. The editor
  // mounts with the body, so the caret goes in on the next frame.
  const bodyReady = body.status === "ready";
  useEffect(() => {
    if (!focusOnOpen || !bodyReady) return;
    // The editor is created after the first paint, so retry for a few frames until it takes focus.
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      tries += 1;
      if (handle.current?.focus()) return;
      if (tries < 10) frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [focusOnOpen, bodyReady]);

  // While this note is on screen, dictated text lands in its editor (one paragraph per phrase).
  const dictation = useDictation();
  const registerSink = dictation.registerSink;
  useEffect(
    () =>
      registerSink(
        noteId,
        editorSink(() => handle.current),
      ),
    [registerSink, noteId],
  );

  const registry = useTabDirtyRegistry();
  useEffect(
    () =>
      registry?.register({
        isDirty: () => handle.current?.isDirty() ?? false,
        flush: async () => (await handle.current?.flush()) ?? "clean",
      }),
    [registry],
  );

  const merge = useOfflineNoteMerge({
    noteId,
    online,
    codec: MERGE_CODEC,
    onPublished: () => {
      lastSaved.current = null;
      setTyped(null);
      setMergeEpoch((epoch) => epoch + 1);
      setMessage(null);
    },
    deps: {
      loadBody: async (id) =>
        (await client.query(api.notes.getNoteBody, { workspaceId, noteId: id })) as {
          rev: number;
          content: unknown;
        } | null,
      saveBody: async ({ noteId: id, baseRev, content }) => {
        const saved = await client.mutation(api.notes.saveNoteBody, {
          workspaceId,
          operationId: newLogicalId(),
          noteId: id,
          baseRev,
          content,
        });
        return { rev: (saved as { rev: number }).rev };
      },
      isConflict: (error) => errorData(error)?.code === "CONFLICT",
    },
  });
  const review = merge.reviewing ? mergeReviewCopy(merge) : null;

  const [title, setTitle] = useState(note?.title ?? "");
  const [lastTitle, setLastTitle] = useState(note?.title ?? "");
  if (note !== undefined && note.title !== lastTitle) {
    setLastTitle(note.title);
    setTitle(note.title);
  }
  // A keyboard tab shortcut unmounts the view without blurring the focused title input, and the tab
  // dirty registry only knows the body. Save an unsaved title when the view goes away.
  const titleDraft = useRef({ noteId, title, saved: note?.title });
  titleDraft.current = { noteId, title, saved: note?.title };
  const saveTitle = useRef(actions.updateNote);
  saveTitle.current = actions.updateNote;
  useEffect(
    () => () => {
      const { noteId: id, title: typedTitle, saved } = titleDraft.current;
      if (saved === undefined || typedTitle === saved) return;
      void saveTitle.current(id, { title: typedTitle }).catch(() => undefined);
    },
    [],
  );
  const placeholder = t("titlePlaceholder", {
    date: formatNoteDate(note?.createdAt ?? Date.now()),
  });

  if (notes === undefined)
    return <Skeleton aria-label={t("loadingBody")} style={styles.skeletonShort} />;
  if (note === undefined) return <p {...stylex.props(styles.note)}>{t("notFound")}</p>;

  const size: NoteBodySize | null = typed ?? (body.status === "ready" ? body : null);
  const mergePending = merge.hasDraft && online;

  if (conflictsOpen && merge.reviewing) {
    return (
      <OfflineConflictView
        hunks={merge.hunks}
        resolutions={merge.resolutions}
        errors={merge.errors}
        resolver={undefined}
        onResolve={merge.resolve}
        onClearResolution={merge.clearResolution}
        publishing={merge.publishing}
        publishError={merge.publishError}
        onPublish={() => void merge.publish()}
        intro={review?.intro}
        mineTitle={review?.mineTitle}
        discardLabel={review?.discardLabel}
        onDiscardDraft={() => {
          setConflictsOpen(false);
          void merge.discardDraft().then(() => setMergeEpoch((epoch) => epoch + 1));
        }}
      />
    );
  }

  return (
    <div {...stylex.props(styles.canvas)}>
      <input
        aria-label={t("titleLabel")}
        placeholder={placeholder}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={() => {
          if (title === note.title) return;
          void actions
            .updateNote(noteId, { title })
            .catch((error: unknown) => setMessage(errorMessage(error)));
        }}
        {...stylex.props(styles.title)}
      />
      <div {...stylex.props(styles.meta)}>
        <span {...stylex.props(styles.pill)}>{t(`modes.${note.mode}`)}</span>
        <span {...stylex.props(styles.badge)}>{t("private")}</span>
        <span {...stylex.props(styles.spacer)} />
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={t("moreActions")} {...stylex.props(styles.menuButton)}>
            …
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onClick={() =>
                void actions
                  .archiveNote(noteId)
                  .then(onArchived, (error: unknown) => setMessage(errorMessage(error)))
              }
            >
              {t("archive")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {size?.overLimit === true ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {t("overLimit")}
        </p>
      ) : size?.nearLimit === true ? (
        <p role="status" {...stylex.props(styles.warning)}>
          {t("nearLimit", {
            size: `${Math.round(size.bodyBytes / 1024)} KiB`,
            limit: `${NOTE_BODY_LIMIT_BYTES / 1024} KiB`,
          })}
        </p>
      ) : null}
      <DictationNoteStatus noteId={noteId} onOpenNote={onOpenNote} />
      <MeetingControls noteId={noteId} />
      <NoteAudio noteId={noteId} profileKey={replicaKey} />
      <NoteAiPanel
        noteId={noteId}
        profileKey={replicaKey}
        online={online}
        readOnly={online && mergePending}
        teams={teams}
        getEditor={() => handle.current}
        createDoc={(input) => createDocFromNote(client, { workspaceId, ...input })}
        onOpenTeam={onOpenTeam}
      />
      {online ? null : <p {...stylex.props(styles.note)}>{t("offlineNotice")}</p>}
      {online && review !== null ? (
        <p {...stylex.props(styles.note)}>
          {review.banner}{" "}
          <button type="button" onClick={() => setConflictsOpen(true)}>
            {review.action}
          </button>
        </p>
      ) : online && mergePending ? (
        <p {...stylex.props(styles.note)}>
          {merge.publishError ?? merge.reconcileError ?? t("merging")}{" "}
          {merge.publishError !== undefined || merge.reconcileError !== undefined ? (
            <button type="button" onClick={() => void merge.reconcile()}>
              {t("tryAgain")}
            </button>
          ) : null}
        </p>
      ) : null}
      {message === null ? null : (
        <p role="status" {...stylex.props(styles.note)}>
          {message}
        </p>
      )}
      {body.status === "loading" ? (
        <Skeleton aria-label={t("loadingBody")} style={styles.skeletonBody} />
      ) : body.status === "unavailable" ? (
        <p role="status" {...stylex.props(styles.note)}>
          {t("unavailable")}
        </p>
      ) : (
        <DescriptionEditorView
          key={`${noteId}|${mergeEpoch}`}
          editorHandleRef={handle}
          presentation="page"
          heading={null}
          ariaLabel={t("bodyLabel")}
          noun="note"
          body={{ rev: body.baseRev, content: body.content }}
          readOnly={online && mergePending}
          onDirtyChange={() => registry?.notify()}
          onNotify={(text) => setMessage(text)}
          onSave={async ({ content, baseRev }) => {
            setTyped(noteBodySize(content));
            const current = bodyRef.current;
            const baseContent =
              lastSaved.current !== null && lastSaved.current.rev === baseRev
                ? lastSaved.current.content
                : current.status === "ready"
                  ? current.baseContent
                  : content;
            try {
              const result = await actions.saveNoteBody({
                noteId,
                content,
                baseRev,
                baseContent,
              });
              if (result.mode === "saved") {
                lastSaved.current = { rev: result.rev, content };
                return { status: "saved", rev: result.rev };
              }
              // Kept as the offline draft: the reconnect merge publishes it, nothing is dropped.
              setTyped({
                bodyBytes: result.bodyBytes,
                nearLimit: result.nearLimit,
                overLimit: result.overLimit,
              });
              return { status: "saved", rev: baseRev };
            } catch (error) {
              setMessage(t("saveFailed", { reason: errorMessage(error) }));
              return { status: "failed" };
            }
          }}
          onReload={async () => {
            try {
              const fresh = await server.getNoteBody(noteId);
              return fresh === null ? null : { rev: fresh.rev, content: fresh.content };
            } catch {
              return undefined;
            }
          }}
        />
      )}
    </div>
  );
}
