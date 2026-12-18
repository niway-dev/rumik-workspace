// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import type { StorageActionWriter, StorageWriter } from "convex/server";
import type { Id } from "../_generated/dataModel";
import { ConvexFileStorage } from "./convexFileStorage";
import { appError } from "./errors";
import { CloudflareR2FileStorage, readR2Config } from "./r2FileStorage";

/** The two stores a row can live in. A legacy row has no `store` and reads as `convex`. */
export type StoreName = "convex" | "r2";

/** What the port needs of an `attachments` row to find its bytes. */
export type StoredFile = {
  /** The attachment's logical id: the HMAC route and the R2 key are both built from it. */
  id: string;
  store?: StoreName | undefined;
  storageId?: Id<"_storage"> | undefined;
  key?: string | undefined;
  /** The member's file name, for `Content-Disposition` on a read. */
  fileName?: string | undefined;
};

/** The store a row lives in: no `store` means a row written before the port existed. */
export const storeOf = (row: Pick<StoredFile, "store">): StoreName => row.store ?? "convex";

/** What the client declares for an upload, after the server checked it against the type's limit. */
export type UploadRequest = {
  attachmentId: string;
  contentType: string;
  size: number;
  /** Base64 SHA-256 of the whole file. */
  sha256: string;
};

/** How the client sends the bytes: Convex takes a one-time POST, R2 a signed PUT. */
export type UploadTicket =
  | { store: "convex"; uploadUrl: string }
  | {
      store: "r2";
      /** The presigned PUT URL; valid for 5 minutes. */
      url: string;
      /** Headers the PUT must carry (the browser adds `Content-Length` itself). */
      headers: Record<string, string>;
      expiresAt: number;
    };

/** What a store knows about a stored file, without reading it. */
export type FileHead = { size: number; sha256: string | null; contentType: string | null };

/** The runtime pieces a store may use; each method names the part it needs. */
export type WriteCtx = { storage: Pick<StorageWriter, "generateUploadUrl" | "delete"> };
export type ReadCtx = { storage: Pick<StorageActionWriter, "get"> };

/**
 * Where attachment bytes live. Every method works on a row's `StoredFile`, so the caller never
 * branches on the store. Which Convex function may call which method follows the runtime:
 * `createUpload` and `readUrl` sign without a network call (a mutation or a query); `head`,
 * `readPrefix`, `delete` and `listKeys` call the store (an action, or a mutation for Convex
 * storage). A third store is one new class here and one case in `fileStorageFor`.
 */
export interface FileStorage {
  readonly store: StoreName;
  /** The ticket for the client's upload. Mutation. */
  createUpload(ctx: Pick<WriteCtx, "storage">, request: UploadRequest): Promise<UploadTicket>;
  /** Size, checksum and type as the store recorded them, or `null` when the file is not there. */
  head(ctx: ReadCtx, file: StoredFile): Promise<FileHead | null>;
  /** The first `length` bytes, or `null` when the file is not there. */
  readPrefix(ctx: ReadCtx, file: StoredFile, length: number): Promise<Uint8Array | null>;
  /** Deletes the bytes; a file that is already gone counts as deleted. */
  delete(ctx: Pick<WriteCtx, "storage">, file: StoredFile): Promise<void>;
  /** A URL a reader can GET until the end of the next hour after `now`. Pure signing. */
  readUrl(file: StoredFile, now: number): Promise<string>;
  /**
   * One page of the object keys under `prefix`, for the sweep of objects that hold no row. A store
   * whose garbage collection scans its own tables (Convex) leaves it out. Action.
   */
  listKeys?(
    prefix: string,
    cursor?: string,
  ): Promise<{ keys: string[]; nextCursor: string | null }>;
}

/** `ATTACHMENT_STORE`: `convex` (the default) or `r2`; the store of new uploads only. */
export function configuredStore(): StoreName {
  const raw = process.env.ATTACHMENT_STORE?.trim().toLowerCase();
  if (raw === undefined || raw === "" || raw === "convex") return "convex";
  if (raw === "r2") return "r2";
  throw appError("INTERNAL", `ATTACHMENT_STORE must be "convex" or "r2", not "${raw}"`, {
    field: "ATTACHMENT_STORE",
  });
}

/** The adapter for a store. `r2` throws a configuration error when its variables are missing. */
export function fileStorageFor(store: StoreName): FileStorage {
  return store === "r2" ? new CloudflareR2FileStorage(readR2Config()) : new ConvexFileStorage();
}

/** The adapter for new uploads. */
export const uploadStorage = (): FileStorage => fileStorageFor(configuredStore());
