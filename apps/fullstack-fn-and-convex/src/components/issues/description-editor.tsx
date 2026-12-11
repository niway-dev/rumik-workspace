import * as stylex from "@stylexjs/stylex";
import { EditorContent, useEditor } from "@tiptap/react";
import { useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { editorExtensions } from "@rumik/markdown";
import { Button } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";

import { useIssueBody } from "@/hooks/use-issue-body";
import { errorData, errorMessage } from "@/lib/convex-errors";

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  title: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  editor: {
    borderColor: { ":focus-within": v5.line2, default: v5.line },
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontSize: "13.5px",
    minHeight: "96px",
    padding: "8px 10px",
  },
  notice: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
    margin: 0,
  },
  saving: { color: v5.ink3, fontSize: "11.5px", margin: 0 },
});

/** The empty document a body that was never saved starts from. */
const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

const CONFLICT_COPY = "Someone changed this description. Reload it to see their version.";

type Props = {
  workspaceId: string;
  issueId: string;
  /** The issue is in a team the member is in: its body comes from the sync engine. */
  warm: boolean;
  /** An admin outside the team: the body is shown, never edited. */
  readOnly?: boolean;
};

/**
 * The issue description: a Tiptap editor over the issue's body. It reads the body only while the
 * peek is open, saves on blur with the revision it loaded, and on a conflict keeps the typed text
 * until the member chooses to reload. Writes are live mutations, never outbox items.
 */
export function DescriptionEditor({ workspaceId, issueId, warm, readOnly = false }: Props) {
  const body = useIssueBody({ workspaceId, issueId, warm });
  const saveBody = useMutation(api.bodies.saveBody);

  // The revision and content the editor started from; a save is skipped when nothing changed.
  const loaded = useRef<{ rev: number; json: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  // A blur that arrives while a save is running: the text typed since needs its own save.
  const again = useRef(false);
  // While a conflict is shown, a blur must not send a second doomed save.
  const blocked = useRef(false);
  blocked.current = conflict;

  const editor = useEditor({
    extensions: editorExtensions,
    // The editor renders in the browser only; server rendering would mismatch on hydration.
    immediatelyRender: false,
    content: EMPTY_DOC,
    // Read-only until the stored body arrived: text typed before it would be replaced by it.
    editable: false,
    editorProps: { attributes: { "aria-label": "Description" } },
  });

  const setFrom = (rev: number, content: unknown) => {
    if (editor === null) return;
    // `emitUpdate: false`: loading a version is not an edit.
    editor.commands.setContent(content as Parameters<typeof editor.commands.setContent>[0], {
      emitUpdate: false,
    });
    loaded.current = { rev, json: JSON.stringify(editor.getJSON()) };
  };

  // Load once, when both the editor and the first answer exist. Later answers (another member's
  // save) never overwrite typed text: the next save reports the conflict.
  useEffect(() => {
    if (editor === null || body.data === undefined || loaded.current !== null) return;
    if (body.data === null) setFrom(0, EMPTY_DOC);
    else setFrom(body.data.rev, body.data.content);
    editor.setEditable(!readOnly);
    setReady(true);
    // `setFrom` only closes over `editor`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, body.data, readOnly]);

  const save = async () => {
    if (readOnly || editor === null || loaded.current === null || blocked.current) return;
    if (inFlight.current) {
      again.current = true;
      return;
    }
    const content = editor.getJSON();
    const json = JSON.stringify(content);
    if (json === loaded.current.json) return;
    inFlight.current = true;
    setSaving(true);
    let failed = false;
    try {
      const result = await saveBody({
        workspaceId,
        operationId: newLogicalId(),
        rootKind: "issue",
        rootId: issueId,
        baseRev: loaded.current.rev,
        content,
      });
      loaded.current = { rev: result.rev, json };
      setConflict(false);
      await body.forget().catch(() => {});
    } catch (error) {
      failed = true;
      if (errorData(error)?.code === "CONFLICT") setConflict(true);
      else toast.error(errorMessage(error));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
    if (again.current) {
      again.current = false;
      if (!failed) await save();
    }
  };

  const reload = async () => {
    if (inFlight.current) return;
    const fresh = await body.refetch();
    // A failed refetch keeps the previous (stale) data: loading it would discard the edits for nothing.
    if (fresh.isError || fresh.data === undefined) {
      toast.error("Could not reload the description. Try again.");
      return;
    }
    if (fresh.data === null) setFrom(0, EMPTY_DOC);
    else setFrom(fresh.data.rev, fresh.data.content);
    setConflict(false);
    toast("Your edits were discarded.");
  };

  return (
    <section {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.title)}>Description</h2>
      <div
        {...stylex.props(styles.editor)}
        aria-busy={!ready}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          // Esc leaves the field (which saves) instead of closing the peek over unsaved text.
          if (event.key !== "Escape") return;
          event.preventDefault();
          (event.target as HTMLElement).blur();
        }}
      >
        <EditorContent editor={editor} />
      </div>
      {conflict ? (
        <p role="alert" {...stylex.props(styles.notice)}>
          {CONFLICT_COPY}
          <Button size="sm" variant="outline" disabled={saving} onClick={() => void reload()}>
            Reload
          </Button>
        </p>
      ) : saving ? (
        <p {...stylex.props(styles.saving)}>Saving…</p>
      ) : null}
    </section>
  );
}
