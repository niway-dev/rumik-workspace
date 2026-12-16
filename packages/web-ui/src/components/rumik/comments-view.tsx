import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { CommentComposer } from "./comment-composer";
import { CommentMarkdown } from "./comment-markdown";
import type { CommentSuggestion } from "./comment-suggest";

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
  text: { color: v5.ink, fontSize: "13px", margin: "2px 0 0" },
  deleted: { color: v5.ink3, fontStyle: "italic" },
  readOnlyNote: { color: v5.ink3, fontSize: "11.5px", margin: 0 },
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
  readOnly: string;
};

const DEFAULT_LABELS: CommentsViewLabels = {
  title: "Comments",
  placeholder: "Add a comment",
  hint: "Ctrl/⌘ + Enter to send",
  send: "Comment",
  deleted: "This comment was deleted.",
  edited: "edited",
  readOnly: "You can read comments here but not add one.",
};

export type CommentsViewProps = {
  comments: CommentViewItem[];
  /** Rejects when the send failed; the view then keeps the typed text and the caller shows the error. */
  onSend(text: string, operationId: string): Promise<void>;
  /** A new logical id (UUIDv7), one per send attempt. */
  newId(): string;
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
  people,
  documents,
  tags,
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
              <div {...stylex.props(styles.text)}>
                <CommentMarkdown body={comment.body} people={people} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {readOnly ? (
        <p {...stylex.props(styles.readOnlyNote)}>{text.readOnly}</p>
      ) : (
        <CommentComposer
          value={draft}
          onChange={setDraft}
          onSubmit={() => void send()}
          ariaLabel={text.placeholder}
          placeholder={text.placeholder}
          hint={text.hint}
          submitLabel={text.send}
          submitDisabled={disabled || draft.trim() === "" || sending}
          reason={disabled ? (disabledReason ?? null) : null}
          suggestions={{ person: people, document: documents, tag: tags }}
        />
      )}
    </section>
  );
}
