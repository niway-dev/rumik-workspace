// The Inbox on the replica: the member's notifications from their `user:<memberId>` scope, the
// unread slices Home draws, and the read/unread/archive writers. Nothing here asks the server:
// `notifications` is a synced table, so the rows are already on the device.
import { useCallback, useMemo } from "react";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import {
  NOTIFICATION_KINDS,
  type NotificationBucket,
  type NotificationKind,
} from "@rumik/domain/sync";
import { useReplicaSnapshot, useSyncEngine } from "./hooks";

export type { NotificationBucket, NotificationKind };

export type InboxItem = {
  id: string;
  recipientMemberId: string;
  actorMemberId: string | null;
  actorAgentName: string | null;
  /** The agent's name when an agent acted, else the actor member's display name. */
  actorName: string | null;
  kind: NotificationKind;
  bucket: NotificationBucket;
  issueId: string;
  teamId: string;
  teamKey: string | null;
  issueKey: string | null;
  issueTitle: string;
  preview: string | null;
  readAt: number | null;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
  rev: number;
  scopeKey: string;
};

export type Inbox = {
  /** The `user:` scope has a cursor: an empty Inbox is empty, not still downloading. */
  ready: boolean;
  /** Live (non-archived) notifications, newest first. */
  items: InboxItem[];
  /** Live unread notifications. */
  unreadCount: number;
  /** Unread notifications of the `waiting` bucket, newest first. */
  waitingOnYou: InboxItem[];
  /** Unread notifications of the `subscribed` bucket, newest first. */
  subscribed: InboxItem[];
};

type InboxSnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
      workspaceId: string;
      userScope: string;
      memberId: string;
      items: InboxItem[];
      rows: LocalRow[];
    };

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const optStr = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const numOr = (value: unknown, fallback: number): number =>
  typeof value === "number" ? value : fallback;
const optNum = (value: unknown): number | null => (typeof value === "number" ? value : null);

const isKind = (value: unknown): value is NotificationKind =>
  typeof value === "string" && (NOTIFICATION_KINDS as readonly string[]).includes(value);

function itemOf(
  row: LocalRow,
  names: ReadonlyMap<string, string>,
  teamKeys: ReadonlyMap<string, string>,
): InboxItem | null {
  const { data } = row;
  if (!isKind(data.kind)) return null;
  const bucket =
    data.bucket === "waiting" ? "waiting" : data.bucket === "subscribed" ? "subscribed" : null;
  if (bucket === null) return null;
  const actorAgentName = optStr(data.actorAgentName);
  const actorMemberId = optStr(data.actorMemberId);
  return {
    id: row.id,
    recipientMemberId: str(data.recipientMemberId),
    actorMemberId,
    actorAgentName,
    actorName:
      actorAgentName ?? (actorMemberId === null ? null : (names.get(actorMemberId) ?? null)),
    kind: data.kind,
    bucket,
    issueId: str(data.issueId),
    teamId: str(data.teamId),
    teamKey: teamKeys.get(str(data.teamId)) ?? null,
    issueKey: optStr(data.issueKey),
    issueTitle: str(data.issueTitle),
    preview: optStr(data.preview),
    readAt: optNum(data.readAt),
    archivedAt: optNum(data.archivedAt),
    createdAt: numOr(data.createdAt, 0),
    updatedAt: numOr(data.updatedAt, 0),
    rev: row.rev,
    scopeKey: row.scopeKey,
  };
}

const byNewest = (a: InboxItem, b: InboxItem) =>
  b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1);

async function readInboxSnapshot(store: ILocalStore): Promise<InboxSnapshot> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return { state: "syncing" };
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  if (userScope === undefined || cursors[userScope] === undefined || cursors["ws"] === undefined) {
    return { state: "syncing" };
  }
  const memberId = userScope.slice("user:".length);
  const [rows, members, teams, workspaces] = await Promise.all([
    store.listRows("notifications", { scopeKey: userScope }),
    store.listRows("members", { scopeKey: "ws" }),
    store.listRows("teams", { scopeKey: "ws" }),
    store.listRows("workspaces", { scopeKey: "ws" }),
  ]);
  const workspace = workspaces[0];
  const workspaceId = optStr(workspace?.data.id) ?? optStr(workspace?.id) ?? "";
  const names = new Map<string, string>();
  for (const row of members) {
    if (typeof row.data.archivedAt === "number") continue;
    names.set(row.id, str(row.data.displayName));
  }
  const self = members.find((row) => row.id === memberId);
  const isAdmin = self?.data.role === "owner" || self?.data.role === "admin";
  const readableTeamIds = new Set(
    access.scopes
      .filter((scope) => scope.startsWith("team:"))
      .map((scope) => scope.slice("team:".length)),
  );
  const teamKeys = new Map<string, string>();
  for (const row of teams) {
    if (typeof row.data.archivedAt === "number") continue;
    const key = optStr(row.data.key);
    if (key !== null) teamKeys.set(row.id, key);
  }
  const mine = rows.filter(
    (row) => row.data.recipientMemberId === undefined || row.data.recipientMemberId === memberId,
  );
  const items = mine
    .map((row) => itemOf(row, names, teamKeys))
    .filter(
      (item): item is InboxItem =>
        item !== null &&
        item.archivedAt === null &&
        teamKeys.has(item.teamId) &&
        (isAdmin || readableTeamIds.has(item.teamId)),
    )
    .sort(byNewest);
  return { state: "ready", workspaceId, userScope, memberId, items, rows: mine };
}

const INBOX_TABLES = [
  "$access",
  "$cursors",
  "workspaces",
  "members",
  "teams",
  "notifications",
] as const;

const EMPTY: readonly InboxItem[] = [];

/** The member's Inbox from the replica: live notifications, unread count and the two Home slices. */
export function useInbox(): Inbox {
  const snapshot = useReplicaSnapshot("inbox", readInboxSnapshot, INBOX_TABLES);
  const ready = snapshot?.state === "ready" ? snapshot : null;
  const items = ready?.items ?? EMPTY;
  const unreadCount = useMemo(
    () => items.reduce((count, item) => count + (item.readAt === null ? 1 : 0), 0),
    [items],
  );
  const waitingOnYou = useMemo(
    () => items.filter((item) => item.readAt === null && item.bucket === "waiting"),
    [items],
  );
  const subscribed = useMemo(
    () => items.filter((item) => item.readAt === null && item.bucket === "subscribed"),
    [items],
  );
  return {
    ready: ready !== null,
    items: items as InboxItem[],
    unreadCount,
    waitingOnYou,
    subscribed,
  };
}

export type NotificationActions = {
  markRead(notificationId: string): Promise<void>;
  markUnread(notificationId: string): Promise<void>;
  markAllRead(): Promise<void>;
  archiveNotification(notificationId: string): Promise<void>;
};

/** The server caps one `notifications:markAllRead` mutation at this many ids. */
export const MARK_ALL_READ_CHUNK = 100;

/** The four Inbox writes, each one queued mutation with its optimistic row shown at once. */
export function useNotificationActions(): NotificationActions {
  const { engine, store, reader } = useSyncEngine();
  const snapshot = useReplicaSnapshot("inbox", readInboxSnapshot, INBOX_TABLES);

  const requireReady = useCallback(() => {
    if (snapshot === undefined || snapshot.state !== "ready" || snapshot.workspaceId === "") {
      throw new Error("Your Inbox is still loading. Try again in a moment.");
    }
    return snapshot;
  }, [snapshot]);

  const existing = useCallback(
    async (notificationId: string): Promise<LocalRow> => {
      requireReady();
      const row = await store.getRow("notifications", notificationId);
      if (row === null || row.data.archivedAt !== undefined) {
        throw new Error("This notification is no longer available.");
      }
      return row;
    },
    [requireReady, store],
  );

  const markRead = useCallback(
    async (notificationId: string) => {
      const { workspaceId } = requireReady();
      const row = await existing(notificationId);
      const now = Date.now();
      await engine.write({
        fn: "notifications:markRead",
        args: { workspaceId, notificationId },
        scopeKey: row.scopeKey,
        optimistic: { ...row, data: { ...row.data, readAt: now, updatedAt: now } },
      });
    },
    [engine, existing, requireReady],
  );

  const markUnread = useCallback(
    async (notificationId: string) => {
      const { workspaceId } = requireReady();
      const row = await existing(notificationId);
      const now = Date.now();
      await engine.write({
        fn: "notifications:markUnread",
        args: { workspaceId, notificationId },
        scopeKey: row.scopeKey,
        optimistic: { ...row, data: { ...row.data, readAt: undefined, updatedAt: now } },
      });
    },
    [engine, existing, requireReady],
  );

  const archiveNotification = useCallback(
    async (notificationId: string) => {
      const { workspaceId } = requireReady();
      const row = await existing(notificationId);
      const now = Date.now();
      await engine.write({
        fn: "notifications:archiveNotification",
        args: { workspaceId, notificationId },
        scopeKey: row.scopeKey,
        optimistic: { ...row, data: { ...row.data, archivedAt: now, updatedAt: now } },
      });
    },
    [engine, existing, requireReady],
  );

  const markAllRead = useCallback(async () => {
    const { workspaceId, userScope } = requireReady();
    const rows = await store.listRows("notifications", { scopeKey: userScope });
    const unread = rows.filter(
      (row) =>
        row.data.archivedAt === undefined &&
        typeof row.data.readAt !== "number" &&
        row.data.recipientMemberId !== undefined,
    );
    if (unread.length === 0) return;
    for (let start = 0; start < unread.length; start += MARK_ALL_READ_CHUNK) {
      const chunk = unread.slice(start, start + MARK_ALL_READ_CHUNK);
      // Enqueue first: the optimistic rows only follow once the outbox holds the mutation, so a
      // crash between them cannot leave locally read rows with nothing to push. Chunks keep each
      // mutation bounded on the server and let a huge backlog be marked in several safe writes.
      await engine.write({
        fn: "notifications:markAllRead",
        args: { workspaceId, notificationIds: chunk.map((row) => row.id) },
        scopeKey: userScope,
      });
      const now = Date.now();
      await store.applyBatch({
        upserts: chunk.map((row) => ({
          ...row,
          data: { ...row.data, readAt: now, updatedAt: now },
        })),
        deletes: [],
      });
      reader.touch(["notifications"]);
    }
  }, [engine, reader, requireReady, store]);

  return { markRead, markUnread, markAllRead, archiveNotification };
}
