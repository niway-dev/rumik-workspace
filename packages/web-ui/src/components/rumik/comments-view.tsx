import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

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
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  meta: { color: v5.ink3, fontSize: "11.5px", margin: 0 },
  author: { color: v5.ink, fontWeight: 500, marginRight: "6px" },
  text: { color: v5.ink, fontSize: "13px", margin: "2px 0 0", whiteSpace: "pre-wrap" },
  deleted: { color: v5.ink3, fontStyle: "italic" },
  composer: { display: "flex", flexDirection: "column", gap: "6px" },
  actions: { alignItems: "center", display: "flex", gap: "8px", justifyContent: "flex-end" },
  hint: { color: v5.ink3, fontSize: "11.5px", marginRight: "auto" },
  reason: { color: v5.ink3, fontSize: "11.5px", margin: 0 },
});

/** One comment as the view shows it; the caller formats the author and the time. */
export type CommentViewItem = {
  id: string;
  authorName: string;
  createdLabel: string;
  edited: boolean;
  deleted: boolean;
  body: string;
};

export type CommentsViewLabels = {
  title: string;
  placeholder: string;
  hint: string;
  send: string;
  deleted: string;
  edited: string;
};

const DEFAULT_LABELS: CommentsViewLabels = {
  title: "Comments",
  placeholder: "Add a comment",
  hint: "Ctrl/⌘ + Enter to send",
  send: "Comment",
  deleted: "This comment was deleted.",
  edited: "edited",
};

export type CommentsViewProps = {
  comments: CommentViewItem[];
  /** Rejects when the send failed; the view then keeps the typed text and the caller shows the error. */
  onSend(text: string, operationId: string): Promise<void>;
  /** A new logical id (UUIDv7), one per send attempt. */
  newId(): string;
  /** An admin outside the team reads the comments and cannot add one. */
  readOnly?: boolean;
  /** When set the composer is disabled and this reason shows under it (the desktop offline). */
  disabledReason?: string | null;
  labels?: Partial<CommentsViewLabels>;
};

/**
 * The comments of an issue, oldest first, and the box that adds one. When the send fails the
 * typed text stays in the box, and a resend of the same text reuses the operation id.
 */
export function CommentsView({
  comments,
  onSend,
  newId,
  readOnly = false,
  disabledReason = null,
  labels,
}: CommentsViewProps) {
  const text = { ...DEFAULT_LABELS, ...labels };
  const disabled = disabledReason !== null && disabledReason !== undefined;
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

  // One document listener for the life of the view; it always calls the latest `send`.
  const latestSend = useRef(send);
  latestSend.current = send;
  const composer = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
      if (event.target !== composer.current) return;
      event.preventDefault();
      void latestSend.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <section {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.title)}>{text.title}</h2>
      <ul {...stylex.props(styles.list)}>
        {comments.map((comment) => (
          <li key={comment.id}>
            <p {...stylex.props(styles.meta)}>
              <span {...stylex.props(styles.author)}>{comment.authorName}</span>
              {comment.createdLabel}
              {comment.edited && !comment.deleted ? ` · ${text.edited}` : ""}
            </p>
            {comment.deleted ? (
              <p {...stylex.props(styles.text, styles.deleted)}>{text.deleted}</p>
            ) : (
              <p {...stylex.props(styles.text)}>{comment.body}</p>
            )}
          </li>
        ))}
      </ul>
      {readOnly ? null : (
        <div {...stylex.props(styles.composer)}>
          <Textarea
            ref={composer}
            aria-label={text.placeholder}
            placeholder={text.placeholder}
            rows={3}
            value={draft}
            disabled={disabled}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // Esc leaves the box instead of closing the peek over an unsent comment.
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.currentTarget.blur();
            }}
          />
          <div {...stylex.props(styles.actions)}>
            <span {...stylex.props(styles.hint)}>{text.hint}</span>
            <Button
              size="sm"
              disabled={disabled || draft.trim() === "" || sending}
              onClick={() => void send()}
            >
              {text.send}
            </Button>
          </div>
          {disabled ? <p {...stylex.props(styles.reason)}>{disabledReason}</p> : null}
        </div>
      )}
    </section>
  );
}
