import * as stylex from "@stylexjs/stylex";
import { useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorMessage } from "@rumik/convex-api/convex/lib/errors";
import { newLogicalId } from "@rumik/domain/scope";
import { useFormatter, useTranslations } from "@rumik/i18n";
import { useSyncStatus } from "@rumik/sync-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { CommentsView } from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

const styles = stylex.create({
  error: { color: v5.danger, fontSize: "12.5px", margin: 0 },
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
}: {
  workspaceId: string | null;
  issueId: string;
  members: { memberId: string; displayName: string }[];
  /** The labels `#` offers. */
  labels: { id: string; name: string }[];
  /** The documents `[[` offers: the ones the issue's whole team can read. */
  documents: { id: string; title: string }[];
}) {
  const t = useTranslations("comments");
  const format = useFormatter();
  const client = useConvexClient();
  const online = useSyncStatus().state !== "offline";
  const [error, setError] = useState<string | null>(null);
  const comments = useQuery(
    api.comments.listComments,
    workspaceId === null ? "skip" : { workspaceId, rootKind: "issue", rootId: issueId },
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
        }))}
        newId={newLogicalId}
        people={members.map((member) => ({ id: member.memberId, label: member.displayName }))}
        documents={documents.map((doc) => ({ id: doc.id, label: doc.title }))}
        tags={labels.map((label) => ({ id: label.id, label: label.name }))}
        disabledReason={!online ? t("offline") : workspaceId === null ? t("noWorkspace") : null}
        labels={{
          title: t("title"),
          placeholder: t("placeholder"),
          hint: t("hint"),
          send: t("send"),
          deleted: t("deleted"),
          edited: t("edited"),
        }}
        onSend={async (body, operationId) => {
          if (workspaceId === null) throw new Error(t("noWorkspace"));
          setError(null);
          try {
            await client.mutation(api.comments.addComment, {
              workspaceId,
              operationId,
              rootKind: "issue",
              rootId: issueId,
              body,
            });
          } catch (failure) {
            setError(errorMessage(failure));
            throw failure;
          }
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
