import { urlExpiry } from "../lib/attachmentFiles";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { rowSigner } from "./attachments";
import type { ReadCtx } from "./shared";
import { requireLogicalId } from "./shared";

/** What `attachments.get` returns: the file's facts and the URL a member would get for it. */
export type AgentAttachment = {
  id: string;
  rootKind: "issue" | "doc";
  rootId: string;
  state: "attached" | "orphaned";
  contentType: string;
  size: number;
  fileName?: string;
  /** The signed route (Convex) or an hour-signed R2 GET; it stops working at `expiresAt`. */
  url: string;
  expiresAt: number;
};

/**
 * `attachments.get`: one attachment by id, for a key that can read its root. The row is read through
 * the guarded reader, so the attachment rule decides (a `pending` row is its uploader's, and an
 * agent never uploads; an `attached` or `orphaned` row follows its root's read rule, cut down by the
 * key's `teamIds` and `personalScope`). Whatever the caller cannot see is `NOT_FOUND`, the same
 * answer for a missing id, a pending row, another workspace, another team and a private draft, so
 * an id reveals nothing. The URL is the one `resolveUrls` gives a member for the same row and hour.
 */
export async function getAttachmentForAgent(
  ctx: ReadCtx,
  _access: Access,
  input: { attachmentId: string },
): Promise<{ attachment: AgentAttachment }> {
  requireLogicalId(input.attachmentId, "attachmentId");
  const row = await ctx.db
    .query("attachments")
    .withIndex("by_logical_id", (q) => q.eq("id", input.attachmentId))
    .first();
  // The policy hides unreadable rows already; a pending row is checked again because agents never
  // see one, whatever a future policy change says about uploaders.
  if (row === null || row.state === "pending") throw notFound();
  const now = Date.now();
  const signed = await rowSigner()(row, now);
  if (signed === null) throw notFound();
  return {
    attachment: {
      id: row.id,
      rootKind: row.rootKind,
      rootId: row.rootId,
      state: row.state,
      ...signed.file,
      url: signed.url,
      expiresAt: urlExpiry(now),
    },
  };
}

const notFound = () => appError("NOT_FOUND", "Attachment not found");
