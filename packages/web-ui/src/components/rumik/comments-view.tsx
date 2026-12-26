import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { isPlainEscape } from "../../hooks/use-keyboard-layer";
import { Button } from "../ui/button";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Avatar } from "./avatar";
import { CommentComposer, type CommentSuggestions } from "./comment-composer";
import { CommentMarkdown } from "./comment-markdown";
import type { CommentSuggestion } from "./comment-suggest";

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  title: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  meta: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
  author: { color: v5.ink, fontWeight: 500, marginRight: "6px" },
  text: { color: v5.ink, fontSize: typeScale.ui, margin: "2px 0 0" },
  deleted: { color: v5.ink3, fontStyle: "italic" },
  row: { display: "flex", gap: "10px", outlineStyle: "none" },
  box: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    flex: "1 1 auto",
    minWidth: 0,
    padding: "10px 12px",
  },
  boxDeleted: { borderStyle: "dashed" },
  rowActions: { alignItems: "center", display: "flex", gap: "4px", marginTop: "2px" },
  confirm: { color: v5.ink2, fontSize: typeScale.small, marginRight: "4px" },
  readOnlyNote: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
});

/** One comment as the view shows it; the caller formats the author and the time. */
export type CommentViewItem = {
  id: string;
  authorName: string;
  createdLabel: string;
  edited: boolean;
  deleted: boolean;
  body: string;
  /** The signed-in member wrote it: Edit and Delete show (when the view has the handlers). */
  mine?: boolean;
};

export type CommentsViewLabels = {
  title: string;
  placeholder: string;
  hint: string;
  send: string;
  deleted: string;
  edited: string;
  readOnly: string;
  edit: string;
  editPlaceholder: string;
  editHint: string;
  save: string;
  cancel: string;
  delete: string;
  deleteConfirm: string;
};

const DEFAULT_LABELS: CommentsViewLabels = {
  title: "Comments",
  placeholder: "Add a comment",
  hint: "Ctrl/⌘ + Enter to send",
  send: "Comment",
  deleted: "This comment was deleted.",
  edited: "edited",
  readOnly: "You can read comments here but not add one.",
  edit: "Edit",
  editPlaceholder: "Edit comment",
  editHint: "Ctrl/⌘ + Enter to save, Esc to cancel",
  save: "Save",
  cancel: "Cancel",
  delete: "Delete",
  deleteConfirm: "Delete this comment?",
};

export type CommentsViewProps = {
  comments: CommentViewItem[];
  /** Rejects when the send failed; the view then keeps the typed text and the caller shows the error. */
  onSend(text: string, operationId: string): Promise<void>;
  /** A new logical id (UUIDv7), one per send attempt. */
  newId(): string;
  /** Saves an edit of your own comment. Rejects on failure; the view keeps the editor open. */
  onEdit?(commentId: string, text: string, operationId: string): Promise<void>;
  /** Deletes your own comment. Rejects on failure; the view keeps the confirm open. */
  onDelete?(commentId: string, operationId: string): Promise<void>;
  /** An admin outside the team reads the comments and cannot add one. */
  readOnly?: boolean;
  /** When set, Send is off and this reason shows under the box and is announced (the desktop offline). The typed text stays. */
  disabledReason?: string | null;
  /** `@` offers these people; a mention in a body shows the current name. Omit to turn `@` off. */
  people?: readonly CommentSuggestion[];
  /** `[[` offers these documents. Omit to turn `[[` off. */
  documents?: readonly CommentSuggestion[];
  /** `#` offers these tags. Omit to turn `#` off. */
  tags?: readonly CommentSuggestion[];
  labels?: Partial<CommentsViewLabels>;
};

type RowProps = {
  comment: CommentViewItem;
  text: CommentsViewLabels;
  people?: readonly CommentSuggestion[];
  suggestions: CommentSuggestions;
  /** Edit and Delete are off (offline). */
  disabled: boolean;
  /** Why they are off; shown under an open editor. */
  reason: string | null;
  newId(): string;
  onEdit?: CommentsViewProps["onEdit"];
  onDelete?: CommentsViewProps["onDelete"];
};

/** One comment: its text, and for your own the inline editor and the inline delete confirm. */
function CommentRow({
  comment,
  text,
  people,
  suggestions,
  disabled,
  reason,
  newId,
  onEdit,
  onDelete,
}: RowProps) {
  const [mode, setMode] = useState<"view" | "edit" | "confirm">("view");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const row = useRef<HTMLLIElement | null>(null);
  // Where the focus goes when the editor or the confirm closes: the button that opened it.
  const returnTo = useRef<"edit" | "delete" | null>(null);
  // One operation id per attempt, kept across retries so a resend of the same change is a replay.
  const attempt = useRef<{ key: string; operationId: string } | null>(null);

  // The focused editor or confirm unmounts on every exit; without this the focus falls to the page.
  useEffect(() => {
    const element = row.current;
    if (element === null) return;
    if (mode === "confirm") {
      element.querySelector<HTMLElement>('[data-action="cancel-delete"]')?.focus();
    } else if (mode === "view" && returnTo.current !== null) {
      const target = element.querySelector<HTMLElement>(`[data-action="${returnTo.current}"]`);
      // The comment may be gone (deleted): the row itself takes the focus then.
      (target ?? element).focus();
      returnTo.current = null;
    }
  }, [mode]);

  const operation = (key: string) => {
    if (attempt.current?.key !== key) attempt.current = { key, operationId: newId() };
    return attempt.current.operationId;
  };

  const run = async (work: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await work();
      attempt.current = null;
      returnTo.current = mode === "edit" ? "edit" : "delete";
      setMode("view");
    } catch {
      // The caller already showed the error; the editor or the confirm stays for a retry.
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const save = () => {
    const body = draft.trim();
    if (body === "" || onEdit === undefined || disabled) return;
    if (body === comment.body.trim()) {
      returnTo.current = "edit";
      setMode("view");
      return;
    }
    void run(() => onEdit(comment.id, body, operation(`edit:${body}`)));
  };

  const own = comment.mine === true && !comment.deleted;
  const canEdit = own && onEdit !== undefined;
  const canDelete = own && onDelete !== undefined;

  return (
    <li ref={row} tabIndex={-1} {...stylex.props(styles.row)}>
      <span aria-hidden>
        <Avatar name={comment.authorName} size="lg" />
      </span>
      <div {...stylex.props(styles.box, comment.deleted && styles.boxDeleted)}>
        <p {...stylex.props(styles.meta)}>
          <span {...stylex.props(styles.author)}>{comment.authorName}</span>
          {comment.createdLabel}
          {comment.edited && !comment.deleted ? ` · ${text.edited}` : ""}
        </p>
        {comment.deleted ? (
          <p {...stylex.props(styles.text, styles.deleted)}>{text.deleted}</p>
        ) : mode === "edit" ? (
          <CommentComposer
            value={draft}
            onChange={setDraft}
            onSubmit={save}
            onCancel={() => {
              attempt.current = null;
              returnTo.current = "edit";
              setMode("view");
            }}
            ariaLabel={text.editPlaceholder}
            hint={text.editHint}
            submitLabel={text.save}
            submitDisabled={disabled || draft.trim() === "" || busy}
            reason={disabled ? reason : null}
            autoFocus
            suggestions={suggestions}
            labels={{ cancel: text.cancel }}
          />
        ) : (
          <div {...stylex.props(styles.text)}>
            <CommentMarkdown body={comment.body} people={people} />
          </div>
        )}
        {mode === "view" && (canEdit || canDelete) ? (
          <div {...stylex.props(styles.rowActions)}>
            {canEdit ? (
              <Button
                size="xs"
                variant="ghost"
                data-action="edit"
                disabled={disabled}
                onClick={() => {
                  setDraft(comment.body);
                  setMode("edit");
                }}
              >
                {text.edit}
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                size="xs"
                variant="ghost"
                data-action="delete"
                disabled={disabled}
                onClick={() => setMode("confirm")}
              >
                {text.delete}
              </Button>
            ) : null}
          </div>
        ) : null}
        {mode === "confirm" && onDelete !== undefined ? (
          <div
            role="group"
            aria-label={text.deleteConfirm}
            onKeyDown={(event) => {
              if (!isPlainEscape(event)) return;
              // Esc backs out of the confirm, not out of the peek.
              event.preventDefault();
              returnTo.current = "delete";
              setMode("view");
            }}
            {...stylex.props(styles.rowActions)}
          >
            <span {...stylex.props(styles.confirm)}>{text.deleteConfirm}</span>
            <Button
              size="xs"
              variant="destructive"
              disabled={disabled || busy}
              onClick={() =>
                void run(() => onDelete(comment.id, operation(`delete:${comment.id}`)))
              }
            >
              {text.delete}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              data-action="cancel-delete"
              onClick={() => {
                returnTo.current = "delete";
                setMode("view");
              }}
            >
              {text.cancel}
            </Button>
          </div>
        ) : null}
      </div>
    </li>
  );
}

type CommentBoxProps = {
  onSend: CommentsViewProps["onSend"];
  newId(): string;
  /** Send is off (offline or no workspace); the box stays editable so text is not lost. */
  disabled: boolean;
  reason: string | null;
  text: CommentsViewLabels;
  suggestions: CommentSuggestions;
};

/**
 * The composer's own state: typing here re-renders only this box, never the comment list above.
 * When the send fails the typed text stays, and a retry of the same text reuses the operation id.
 */
function CommentBox({ onSend, newId, disabled, reason, text, suggestions }: CommentBoxProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  // State lags a render: two sends in the same tick would both read `sending` as false.
  const inFlight = useRef(false);
  // One operation id per attempt, kept across retries so a resend of the same text is a replay.
  const attempt = useRef<{ text: string; operationId: string } | null>(null);

  const send = async () => {
    const body = draft.trim();
    if (body === "" || inFlight.current || disabled) return;
    if (attempt.current?.text !== body) attempt.current = { text: body, operationId: newId() };
    inFlight.current = true;
    setSending(true);
    try {
      await onSend(body, attempt.current.operationId);
      attempt.current = null;
      // Text typed while the send was in flight is a new comment: keep it.
      setDraft((current) => (current.trim() === body ? "" : current));
    } catch {
      // The caller already showed the error; the text stays for a retry.
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <CommentComposer
      value={draft}
      onChange={setDraft}
      onSubmit={() => void send()}
      ariaLabel={text.placeholder}
      placeholder={text.placeholder}
      hint={text.hint}
      submitLabel={text.send}
      submitDisabled={disabled || draft.trim() === "" || sending}
      reason={disabled ? reason : null}
      suggestions={suggestions}
    />
  );
}

/**
 * The comments of an issue, oldest first, and the box that adds one. When the send fails the
 * typed text stays in the box, and a resend of the same text reuses the operation id.
 */
export function CommentsView({
  comments,
  onSend,
  newId,
  onEdit,
  onDelete,
  readOnly = false,
  disabledReason = null,
  people,
  documents,
  tags,
  labels,
}: CommentsViewProps) {
  const text = { ...DEFAULT_LABELS, ...labels };
  const disabled = disabledReason !== null && disabledReason !== undefined;
  const suggestions: CommentSuggestions = { person: people, document: documents, tag: tags };

  return (
    <section {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.title)}>{text.title}</h2>
      <ul {...stylex.props(styles.list)}>
        {comments.map((comment) => (
          <CommentRow
            key={comment.id}
            comment={comment}
            text={text}
            people={people}
            suggestions={suggestions}
            disabled={disabled}
            reason={disabledReason ?? null}
            newId={newId}
            onEdit={readOnly ? undefined : onEdit}
            onDelete={readOnly ? undefined : onDelete}
          />
        ))}
      </ul>
      {readOnly ? (
        <p {...stylex.props(styles.readOnlyNote)}>{text.readOnly}</p>
      ) : (
        <CommentBox
          onSend={onSend}
          newId={newId}
          disabled={disabled}
          reason={disabledReason ?? null}
          text={text}
          suggestions={suggestions}
        />
      )}
    </section>
  );
}
