import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { useMemo } from "react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { CommentsView } from "@rumik/web-ui";

import { useCanReachServer } from "@/hooks/use-online";
import { errorMessage } from "@/lib/convex-errors";
import { formatRelative } from "@/lib/format-relative";
import { memberName, type LabelRow, type MemberRow } from "@/lib/issue-board";

type Props = {
  workspaceId: string;
  issueId: string;
  members: MemberRow[];
  /** The labels `#` offers. */
  labels?: LabelRow[];
  /** An admin outside the team reads the comments and cannot add one. */
  readOnly?: boolean;
  /** The documents `[[` offers: the ones the issue's whole team can read. */
  documents?: { id: string; title: string }[];
  /** The signed-in member: Edit and Delete show on their comments. `null` until it is known. */
  memberId?: string | null;
};

/** A member by display name; an agent, the integration or the system by what it is. */
function authorName(author: { kind: string; id: string }, members: MemberRow[]): string {
  if (author.kind === "member") return memberName(members, author.id) ?? "Former member";
  return author.kind === "agent" ? "Agent" : author.kind === "integration" ? "GitHub" : "System";
}

/**
 * The comments of an issue, oldest first, and the box that adds one. A thin wrapper over the shared
 * `CommentsView`: it reads the live query and sends through `addComment`. Comments are live
 * mutations, so when the send fails (offline included) the typed text stays in the box.
 */
export function CommentList({
  workspaceId,
  issueId,
  members,
  labels = [],
  readOnly = false,
  documents = [],
  memberId = null,
}: Props) {
  const comments = useQuery(
    convexQuery(api.comments.listComments, { workspaceId, rootKind: "issue", rootId: issueId }),
  );
  const addComment = useMutation(api.comments.addComment);
  const editComment = useMutation(api.comments.editComment);
  const deleteComment = useMutation(api.comments.deleteComment);
  // Stable while the member rows do not change, so `React.memo(CommentMarkdown)` holds.
  const people = useMemo(
    () =>
      members
        .filter((member) => member.status === "active")
        .map((member) => ({ id: member.memberId, label: member.displayName })),
    [members],
  );
  const online = useCanReachServer();

  const now = Date.now();
  return (
    <CommentsView
      comments={(comments.data ?? []).map((comment) => ({
        id: comment.id,
        authorName: authorName(comment.author, members),
        createdLabel: formatRelative(comment.createdAt, now),
        edited: comment.editedAt !== undefined,
        deleted: comment.deletedAt !== undefined,
        body: comment.body,
        mine:
          memberId !== null && comment.author.kind === "member" && comment.author.id === memberId,
      }))}
      readOnly={readOnly}
      disabledReason={online ? null : "You're offline. Comments need a connection."}
      people={people}
      documents={documents.map((doc) => ({
        id: doc.id,
        label: doc.title === "" ? "Untitled" : doc.title,
      }))}
      tags={labels.map((label) => ({ id: label.id, label: label.name }))}
      newId={newLogicalId}
      onEdit={async (commentId, body, operationId) => {
        try {
          await editComment({ workspaceId, operationId, commentId, body });
        } catch (error) {
          toast.error(errorMessage(error));
          throw error;
        }
      }}
      onDelete={async (commentId, operationId) => {
        try {
          await deleteComment({ workspaceId, operationId, commentId });
        } catch (error) {
          toast.error(errorMessage(error));
          throw error;
        }
      }}
      onSend={async (body, operationId) => {
        try {
          await addComment({
            workspaceId,
            operationId,
            rootKind: "issue",
            rootId: issueId,
            body,
          });
        } catch (error) {
          toast.error(errorMessage(error));
          throw error;
        }
      }}
    />
  );
}
