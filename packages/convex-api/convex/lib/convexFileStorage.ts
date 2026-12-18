import { appError } from "./errors";
import {
  readSigningSecret,
  signAttachment,
  signedPath,
  siteOrigin,
  urlExpiry,
} from "./attachmentFiles";
import type {
  FileHead,
  FileStorage,
  ReadCtx,
  StoredFile,
  UploadRequest,
  UploadTicket,
  WriteCtx,
} from "./fileStorage";

/**
 * The default store: Convex file storage, with zero setup. An upload is a one-time POST URL, and a
 * read is the signed `/files/v1/` route (`fileRoutes.ts`), because a `getUrl` link never expires.
 */
export class ConvexFileStorage implements FileStorage {
  readonly store = "convex" as const;

  async createUpload(
    ctx: Pick<WriteCtx, "storage">,
    _request: UploadRequest,
  ): Promise<UploadTicket> {
    return { store: "convex", uploadUrl: await ctx.storage.generateUploadUrl() };
  }

  async head(ctx: ReadCtx, file: StoredFile): Promise<FileHead | null> {
    if (file.storageId === undefined) return null;
    const blob = await ctx.storage.get(file.storageId);
    return blob === null
      ? null
      : { size: blob.size, sha256: null, contentType: blob.type === "" ? null : blob.type };
  }

  async readPrefix(ctx: ReadCtx, file: StoredFile, length: number): Promise<Uint8Array | null> {
    if (file.storageId === undefined) return null;
    const blob = await ctx.storage.get(file.storageId);
    return blob === null ? null : new Uint8Array(await blob.slice(0, length).arrayBuffer());
  }

  async delete(ctx: Pick<WriteCtx, "storage">, file: StoredFile): Promise<void> {
    if (file.storageId === undefined) {
      throw appError("INTERNAL", "A Convex-stored attachment has no storageId", {
        field: "storageId",
      });
    }
    await ctx.storage.delete(file.storageId);
  }

  async readUrl(file: StoredFile, now: number): Promise<string> {
    const exp = urlExpiry(now);
    const signature = await signAttachment(readSigningSecret(), file.id, exp);
    return `${siteOrigin()}${signedPath(file.id, exp, signature)}`;
  }
}
