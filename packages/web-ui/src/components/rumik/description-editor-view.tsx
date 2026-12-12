import * as stylex from "@stylexjs/stylex";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";
import { editorExtensions } from "@rumik/markdown";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";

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

/** The stored body of one issue. */
export type DescriptionBody = { rev: number; content: unknown };

/** What a save did. A `failed` save has already told the member why (the caller owns that copy). */
export type DescriptionSaveResult =
  | { status: "saved"; rev: number }
  | { status: "conflict" }
  | { status: "failed" };

export type DescriptionEditorViewProps = {
  /**
   * The stored body: `undefined` while it is being read (the editor stays read-only), `null` when
   * the issue has none yet. Only the first answer is loaded; later ones never replace typed text.
   */
  body: DescriptionBody | null | undefined;
  /** The body is shown, never edited. May change while the editor is open (the desktop going offline). */
  readOnly?: boolean;
  /** Why the body is read-only, shown under the editor. */
  readOnlyNotice?: string;
  /** Saves the typed content over the revision it was loaded from. */
  onSave(input: { content: unknown; baseRev: number }): Promise<DescriptionSaveResult>;
  /**
   * Asks the source for the newest body, bypassing any stored copy. `undefined` means it could not
   * be read: the typed text is then kept.
   */
  onReload(): Promise<DescriptionBody | null | undefined>;
  /** A one-line message for the member: a failed reload (`error`) or the edits discarded (`info`). */
  onNotify(message: string, kind: "info" | "error"): void;
};

/**
 * The issue description: a Tiptap editor over one body. It saves on blur with the revision it
 * loaded, and on a conflict keeps the typed text until the member chooses to reload. It does no I/O
 * itself: the app supplies the body and the save and reload callbacks.
 */
export function DescriptionEditorView({
  body,
  readOnly = false,
  readOnlyNotice,
  onSave,
  onReload,
  onNotify,
}: DescriptionEditorViewProps) {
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
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;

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
    if (editor === null || body === undefined || loaded.current !== null) return;
    if (body === null) setFrom(0, EMPTY_DOC);
    else setFrom(body.rev, body.content);
    setReady(true);
    // `setFrom` only closes over `editor`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, body]);

  // Editable follows `readOnly` for the editor's whole life, once the body is in. Going read-only
  // blurs the field while saves are refused, so text typed just before is saved when the editor is
  // editable again (a no-op when nothing changed).
  useEffect(() => {
    if (editor === null || !ready) return;
    editor.setEditable(!readOnly);
    if (!readOnly) void save();
    // `save` reads only refs and the stable `editor`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, ready, readOnly]);

  const save = async () => {
    if (readOnlyRef.current || editor === null || loaded.current === null || blocked.current) {
      return;
    }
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
      const result = await onSave({ content, baseRev: loaded.current.rev });
      if (result.status === "saved") {
        loaded.current = { rev: result.rev, json };
        setConflict(false);
      } else {
        failed = true;
        if (result.status === "conflict") setConflict(true);
      }
    } catch {
      // The contract is a `failed` result; a callback that throws is treated the same way.
      failed = true;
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
    const fresh = await onReload();
    // A failed reload keeps the typed text: discarding it for nothing would lose the member's work.
    if (fresh === undefined) {
      onNotify("Could not reload the description. Try again.", "error");
      return;
    }
    if (fresh === null) setFrom(0, EMPTY_DOC);
    else setFrom(fresh.rev, fresh.content);
    setConflict(false);
    onNotify("Your edits were discarded.", "info");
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
      ) : readOnly && readOnlyNotice !== undefined ? (
        <p {...stylex.props(styles.saving)}>{readOnlyNotice}</p>
      ) : null}
    </section>
  );
}
