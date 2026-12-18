import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { SNIFF_BYTES, detectFileType, maxBytesFor } from "../convex/lib/attachmentFiles";
import type { AttachmentType } from "../convex/lib/attachmentFiles";
import type { TestConvex } from "./helpers";

type Who = ReturnType<TestConvex["withIdentity"]>;

/** What a test says about the reservation `generateUploadUrl` makes ahead of `finalize`. */
export type Declared = { contentType?: AttachmentType; size?: number };

/**
 * The client's first call for a file already in `_storage`: `generateUploadUrl` with the file's own
 * size and the type its bytes show (at most the Convex limit of that type), so `finalize` finds the
 * reservation it needs. Returns the reservation's `attachmentId`. Declare another size or type to
 * test a client that under-declares or lies.
 */
export async function reserve(
  t: TestConvex,
  who: Who,
  root: Record<string, unknown>,
  storageId: Id<"_storage">,
  declared: Declared = {},
): Promise<string> {
  // A Blob cannot leave `t.run`: bring out its size and first bytes.
  const file = await t.run(async (ctx) => {
    const blob = await ctx.storage.get(storageId);
    return {
      size: blob?.size ?? 1,
      head: (await blob?.slice(0, SNIFF_BYTES).arrayBuffer()) ?? new ArrayBuffer(0),
    };
  });
  const head = new Uint8Array(file.head);
  const contentType = declared.contentType ?? detectFileType(head) ?? "image/png";
  const size = declared.size ?? Math.min(file.size, maxBytesFor(contentType, "convex"));
  const start = await who.mutation(api.attachments.generateUploadUrl, {
    ...(root as { workspaceId: string; rootKind: "issue" | "doc"; rootId: string }),
    contentType,
    size,
  });
  return start.attachmentId;
}
