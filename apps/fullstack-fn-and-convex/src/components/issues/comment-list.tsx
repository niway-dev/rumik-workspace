import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { CommentsView } from "@rumik/web-ui";

import { errorMessage } from "@/lib/convex-errors";
import { formatRelative } from "@/lib/format-relative";
import { memberName, type MemberRow } from "@/lib/issue-board";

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
 * The comments of an issue, oldest first, and the box that adds one. A thin wrapper over the shared
 * `CommentsView`: it reads the live query and sends through `addComment`. Comments are live
 * mutations, so when the send fails (offline included) the typed text stays in the box.
 */
export function CommentList({ workspaceId, issueId, members, readOnly = false }: Props) {
  const comments = useQuery(
    convexQuery(api.comments.listComments, { workspaceId, rootKind: "issue", rootId: issueId }),
  );
  const addComment = useMutation(api.comments.addComment);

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
      }))}
      readOnly={readOnly}
      newId={newLogicalId}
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
