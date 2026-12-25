import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData, errorMessage } from "@rumik/convex-api/convex/lib/errors";
import { newLogicalId } from "@rumik/domain/scope";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import {
  DescriptionEditorView,
  type DescriptionBody,
  type DescriptionEditorHandle,
} from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useTabDirtyRegistry } from "@/features/tabs/desktop-tabs-provider";
import { useImageUpload, useIssueImageUrls } from "./use-issue-images";

const styles = stylex.create({
  muted: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
});

/** `undefined` while the body is being read, `"unavailable"` when it is not on this device. */
type Loaded = DescriptionBody | null | undefined | "unavailable";

const isShown = (body: Loaded): boolean => body !== undefined && body !== "unavailable";

type LoadedBody = { id: string; body: Loaded; stale: boolean };

/**
 * The body of one issue as an engine session: the local row when fresh; when it is stale and the
 * connection is up, the fetch gets 150 ms to replace it before the stale copy is shown (`stale`,
 * read-only, until the fresh one arrives). A body that is known to exist but was never stored is
 * `"unavailable"`, never `null`: an editor started from an empty document would let a save
 * overwrite the real one.
 */
function useIssueBody(issueId: string, online: boolean): { body: Loaded; stale: boolean } {
  const { engine } = useSyncEngine();
  const [state, setState] = useState<LoadedBody>({ id: issueId, body: undefined, stale: false });
  useEffect(() => {
    const session = engine.openBodySession(issueId, {
      onData: ({ body, stale }) =>
        // A body already on screen is only replaced by a fresh one: a stale answer (the connection
        // dropped and the session reopened) must not turn the editor read-only under typed text.
        setState((previous) =>
          stale && previous.id === issueId && isShown(previous.body)
            ? previous
            : { id: issueId, body, stale },
        ),
      // A body already on screen stays: a later read that fails (the connection dropped, and a
      // save dropped the stored copy) must not unmount the editor and the text typed in it.
      onError: () =>
        setState((previous) =>
          previous.id === issueId && isShown(previous.body)
            ? previous
            : { id: issueId, body: "unavailable", stale: false },
        ),
    });
    return () => session.close();
    // A body that was not on this device is asked for again when the connection returns; the
    // session also restarts on a drop, where a body already shown is kept (above).
  }, [engine, issueId, online]);
  return state.id === issueId
    ? { body: state.body, stale: state.stale }
    : { body: undefined, stale: false };
}

const OFFLINE_NOTICE = "You're offline. The description is read-only until you reconnect.";
const STALE_NOTICE = "Updating the description. It is read-only until it is current.";
const NO_WORKSPACE_NOTICE =
  "The workspace is not available right now. The description is read-only until it is back.";

/**
 * The description of one synced issue in the peek. Online it is editable and saved on blur with
 * `bodies:saveBody` and the revision it loaded, as on the web; offline it is read-only with a
 * notice, because a body save needs the server's conflict check (never an outbox item).
 */
export function DescriptionSection({
  workspaceId,
  issueId,
  teamId,
  onLeave,
}: {
  workspaceId: string | null;
  issueId: string;
  /** The issue's team: an upload is checked against it. */
  teamId: string;
  /**
   * Called as the section unmounts with the unsaved typed text, or `null` when the editor was
   * clean. It never saves: the host decides whether the text can still be shown to the member.
   */
  onLeave?: (text: string | null) => void;
}) {
  const client = useConvexClient();
  const { engine, store } = useSyncEngine();
  const online = useSyncStatus().state !== "offline";
  const { body, stale } = useIssueBody(issueId, online);
  const [message, setMessage] = useState<{ text: string; kind: "info" | "error" } | null>(null);
  const uploadImage = useImageUpload(workspaceId, teamId);
  const resolved = useIssueImageUrls(workspaceId, issueId, !online);
  // Files need the connection (an upload, a signed URL): offline an image shows its alt text and a
  // file block its name with "Needs a connection".
  const images = useMemo(
    () => ({
      unavailable: online ? null : "You're offline. Images need a connection.",
      upload: (file: File, onProgress?: (fraction: number) => void) =>
        uploadImage(file, issueId, onProgress),
      urls: resolved?.urls,
      files: resolved?.files,
      offline: !online,
      notify: (text: string) => setMessage({ text, kind: "error" }),
    }),
    [online, uploadImage, issueId, resolved],
  );
  // The tabs ask this editor before they unmount it: a switch, a close or a history step must not
  // drop typed text. It reports clean until the editor itself is mounted (the body is loading).
  const registry = useTabDirtyRegistry();
  const handle = useRef<DescriptionEditorHandle>(null);
  useEffect(
    () =>
      registry?.register({
        isDirty: () => handle.current?.isDirty() ?? false,
        flush: async () => (await handle.current?.flush()) ?? "clean",
      }),
    [registry],
  );

  const onLeaveRef = useRef(onLeave);
  onLeaveRef.current = onLeave;
  // A layout cleanup of this parent runs before the editor's handle is detached, so the text can
  // still be read here.
  useLayoutEffect(
    () => () => {
      const editor = handle.current;
      onLeaveRef.current?.(editor?.isDirty() ? editor.getText() : null);
    },
    [],
  );

  if (body === undefined) return <p {...stylex.props(styles.muted)}>Loading description…</p>;
  if (body === "unavailable")
    return <p {...stylex.props(styles.muted)}>Description not downloaded yet.</p>;

  return (
    <>
      <DescriptionEditorView
        // The editor loads one body for its whole life: a stale copy is shown read-only, and the
        // fresh one mounts a new editor instead of being ignored.
        key={stale ? "stale" : "fresh"}
        // The peek's `IssuePeekDescription` already titles the section.
        heading={null}
        editorHandleRef={handle}
        onDirtyChange={() => registry?.notify()}
        body={body}
        images={images}
        // Without the workspace row there is nothing to save to, and unmounting the editor would
        // drop typed text unasked: it stays, read-only, and reports dirty so a tab change asks.
        readOnly={!online || workspaceId === null || stale}
        readOnlyNotice={
          !online ? OFFLINE_NOTICE : workspaceId === null ? NO_WORKSPACE_NOTICE : STALE_NOTICE
        }
        onNotify={(text, kind) => setMessage({ text, kind })}
        onSave={async ({ content, baseRev }) => {
          if (workspaceId === null) return { status: "failed" };
          setMessage(null);
          try {
            const result = await client.mutation(api.bodies.saveBody, {
              workspaceId,
              operationId: newLogicalId(),
              rootKind: "issue",
              rootId: issueId,
              baseRev,
              content: content as never,
            });
            // The stored copy is now older than the server's: drop it so the next open fetches.
            await store
              .applyBatch({ upserts: [], deletes: [{ table: "bodies", id: issueId }] })
              .catch(() => {});
            return { status: "saved", rev: result.rev };
          } catch (error) {
            if (errorData(error)?.code === "CONFLICT") return { status: "conflict" };
            setMessage({ text: errorMessage(error), kind: "error" });
            return { status: "failed" };
          }
        }}
        onReload={async () => {
          setMessage(null);
          try {
            // Reload asks the server: a stored copy must never stand in for it, because the
            // caller discards the typed text when this succeeds. Offline it is an error.
            await engine.syncOnce().catch(() => {});
            return await engine.openBody(issueId, { force: true });
          } catch {
            return undefined;
          }
        }}
      />
      {message === null ? null : (
        <p role={message.kind === "error" ? "alert" : "status"} {...stylex.props(styles.muted)}>
          {message.text}
        </p>
      )}
    </>
  );
}
