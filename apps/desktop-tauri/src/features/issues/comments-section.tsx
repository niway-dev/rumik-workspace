import * as stylex from "@stylexjs/stylex";
import { useQuery } from "convex/react";
import { useMemo, useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import { useFormatter, useTranslations } from "@rumik/i18n";
import { useIsSyncOffline } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { CommentsView } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { useErrorMessage } from "@rumik/i18n/ui";

const styles = stylex.create({
  error: { color: v5.danger, fontSize: typeScale.label, margin: 0 },
});

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

/**
 * The comments of one synced issue in the peek. They are not in the replica (the feed carries
 * only pointers), so the list is a live query and a send is a live mutation, never an outbox
 * item: offline, or without the workspace row, the composer is disabled with its reason.
 */
export function CommentsSection({
  workspaceId,
  issueId,
  members,
  labels,
  documents,
  memberId,
}: {
  workspaceId: string | null;
  issueId: string;
  members: { memberId: string; displayName: string; status?: string }[];
  /** The labels `#` offers. */
  labels: { id: string; name: string }[];
  /** The documents `[[` offers: the ones the issue's whole team can read. */
  documents: { id: string; title: string }[];
  /** The signed-in member: Edit and Delete show on their comments. `null` until the replica knows it. */
  memberId: string | null;
}) {
  const errorMessage = useErrorMessage();
  const t = useTranslations("comments");
  const format = useFormatter();
  const client = useConvexClient();
  const offline = useIsSyncOffline();
  const [error, setError] = useState<string | null>(null);
  const comments = useQuery(
    api.comments.listComments,
    workspaceId === null ? "skip" : { workspaceId, rootKind: "issue", rootId: issueId },
  );
  // Stable while the member rows do not change, so `React.memo(CommentMarkdown)` holds. Inactive
  // members stay for author names, but never enter `@` mention suggestions.
  const people = useMemo(
    () =>
      members
        .filter((member) => member.status === undefined || member.status === "active")
        .map((member) => ({ id: member.memberId, label: member.displayName })),
    [members],
  );

  const authorName = (author: { kind: string; id: string }): string => {
    if (author.kind === "member") {
      return (
        members.find((member) => member.memberId === author.id)?.displayName ?? t("formerMember")
      );
    }
    return author.kind === "agent"
      ? t("agent")
      : author.kind === "integration"
        ? t("integration")
        : t("system");
  };
  const now = Date.now();
  const age = (createdAt: number): string => {
    const elapsed = Math.max(0, now - createdAt);
    if (elapsed < MINUTE) return t("justNow");
    if (elapsed < WEEK) return format.relativeTime(createdAt, now);
    return format.dateTime(createdAt, { dateStyle: "medium" });
  };

  // One live write: clear the last error, run it, and on failure show the error and rethrow so the
  // view keeps the text, the editor or the confirm for a retry.
  const live = async (write: () => Promise<unknown>) => {
    setError(null);
    try {
      await write();
    } catch (failure) {
      setError(errorMessage(failure));
      throw failure;
    }
  };

  return (
    <>
      <CommentsView
        comments={(comments ?? []).map((comment) => ({
          id: comment.id,
          authorName: authorName(comment.author),
          createdLabel: age(comment.createdAt),
          edited: comment.editedAt !== undefined,
          deleted: comment.deletedAt !== undefined,
          body: comment.body,
          mine:
            memberId !== null && comment.author.kind === "member" && comment.author.id === memberId,
        }))}
        newId={newLogicalId}
        people={people}
        documents={documents.map((doc) => ({
          id: doc.id,
          label: doc.title === "" ? t("untitled") : doc.title,
        }))}
        tags={labels.map((label) => ({ id: label.id, label: label.name }))}
        disabledReason={offline ? t("offline") : workspaceId === null ? t("noWorkspace") : null}
        labels={{
          title: t("title"),
          placeholder: t("placeholder"),
          hint: t("hint"),
          send: t("send"),
          deleted: t("deleted"),
          edited: t("edited"),
          edit: t("edit"),
          editPlaceholder: t("editPlaceholder"),
          editHint: t("editHint"),
          save: t("save"),
          cancel: t("cancel"),
          delete: t("delete"),
          deleteConfirm: t("deleteConfirm"),
        }}
        onEdit={async (commentId, body, operationId) => {
          if (workspaceId === null) throw new Error(t("noWorkspace"));
          await live(() =>
            client.mutation(api.comments.editComment, {
              workspaceId,
              operationId,
              commentId,
              body,
            }),
          );
        }}
        onDelete={async (commentId, operationId) => {
          if (workspaceId === null) throw new Error(t("noWorkspace"));
          await live(() =>
            client.mutation(api.comments.deleteComment, { workspaceId, operationId, commentId }),
          );
        }}
        onSend={async (body, operationId) => {
          if (workspaceId === null) throw new Error(t("noWorkspace"));
          await live(() =>
            client.mutation(api.comments.addComment, {
              workspaceId,
              operationId,
              rootKind: "issue",
              rootId: issueId,
              body,
            }),
          );
        }}
      />
      {error === null ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
    </>
  );
}
