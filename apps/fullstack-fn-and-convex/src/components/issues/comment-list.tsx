import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import * as stylex from "@stylexjs/stylex";
import { useMutation } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { Button, Textarea } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";

import { errorMessage } from "@/lib/convex-errors";
import { formatRelative } from "@/lib/format-relative";
import { memberName, type MemberRow } from "@/lib/issue-board";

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
});

type Props = {
  workspaceId: string;
  issueId: string;
  members: MemberRow[];
  /** An admin outside the team reads the comments and cannot add one. */
  readOnly?: boolean;
};

/** A member by display name; an agent, the integration or the system by what it is. */
function authorName(author: { kind: string; id: string }, members: MemberRow[]): string {
  if (author.kind === "member") return memberName(members, author.id) ?? "Former member";
  return author.kind === "agent" ? "Agent" : author.kind === "integration" ? "GitHub" : "System";
}

/**
 * The comments of an issue, oldest first, and the box that adds one. Comments are live mutations:
 * when the send fails (offline included) the typed text stays in the box.
 */
export function CommentList({ workspaceId, issueId, members, readOnly = false }: Props) {
  const comments = useQuery(
    convexQuery(api.comments.listComments, { workspaceId, rootKind: "issue", rootId: issueId }),
  );
  const addComment = useMutation(api.comments.addComment);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  // One operation id per attempt, kept across retries so a resend of the same text is a replay.
  const attempt = useRef<{ text: string; operationId: string } | null>(null);

  const send = async () => {
    const text = draft.trim();
    if (text === "" || sending) return;
    if (attempt.current?.text !== text) attempt.current = { text, operationId: newLogicalId() };
    setSending(true);
    try {
      await addComment({
        workspaceId,
        operationId: attempt.current.operationId,
        rootKind: "issue",
        rootId: issueId,
        body: text,
      });
      attempt.current = null;
      setDraft("");
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSending(false);
    }
  };

  // One document listener for the life of the list; it always calls the latest `send`.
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

  const now = Date.now();
  return (
    <section {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.title)}>Comments</h2>
      <ul {...stylex.props(styles.list)}>
        {(comments.data ?? []).map((comment) => (
          <li key={comment.id}>
            <p {...stylex.props(styles.meta)}>
              <span {...stylex.props(styles.author)}>{authorName(comment.author, members)}</span>
              {formatRelative(comment.createdAt, now)}
              {comment.editedAt !== undefined && comment.deletedAt === undefined ? " · edited" : ""}
            </p>
            {comment.deletedAt !== undefined ? (
              <p {...stylex.props(styles.text, styles.deleted)}>This comment was deleted.</p>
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
            aria-label="Add a comment"
            placeholder="Add a comment"
            rows={3}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // Esc leaves the box instead of closing the peek over an unsent comment.
              if (event.key !== "Escape") return;
              event.preventDefault();
              event.currentTarget.blur();
            }}
          />
          <div {...stylex.props(styles.actions)}>
            <span {...stylex.props(styles.hint)}>Ctrl/⌘ + Enter to send</span>
            <Button size="sm" disabled={draft.trim() === "" || sending} onClick={() => void send()}>
              Comment
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
