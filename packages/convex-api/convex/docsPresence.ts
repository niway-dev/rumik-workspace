import { Presence } from "@convex-dev/presence";
import { v } from "convex/values";
import { components } from "./_generated/api";
import { extendOtSession } from "./docsCollab";
import {
  MAX_PRESENCE_SESSIONS_PER_MEMBER,
  memberOfPresenceUser,
  presenceRoomId,
  presenceUserId,
  requireMember,
} from "./lib/docOt";
import { appError } from "./lib/errors";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { loadDoc } from "./model/docs";

// Layer 7.4 presence of a doc. The stock `usePresence` hook is not usable: it calls
// `api.presence.*` without `workspaceId`, takes the `userId` from the client, and sends an
// unauthenticated `sendBeacon` disconnect. Here the room is `${workspaceId}:${docId}` built on the
// server, the `userId` is `<verified member id>:<session id>` (so two tabs of one member are two
// editors), and the only goodbye is the guarded `leave`; a crashed tab is dropped by the
// component's heartbeat timeout (2.5 x the interval). Only members who can edit a doc appear: the
// room answers "who is typing", which is what decides whether the doc enters OT.

const presence = new Presence(components.presence);

/** 30 s: the heartbeat interval the spec budgets, so a live session also stays open without typing. */
export const HEARTBEAT_INTERVAL_MS = 30_000;

/** Offline room entries opportunistically removed by one authorized heartbeat. */
const MAX_OFFLINE_PRUNE = 10;

export const heartbeat = guardedMutation({
  args: { docId: v.string(), sessionId: v.string() },
  handler: async (ctx, { docId, sessionId }) => {
    requireMember(ctx.access);
    const doc = await loadDoc(ctx, ctx.access, docId);
    if (!(await ctx.sys.canWriteDoc(doc.id)) || doc.archivedAt !== undefined) {
      throw appError("FORBIDDEN", "No write access to this document");
    }
    // An open tab with a live session keeps it open: an idle editor never sees `OT_INACTIVE`.
    if (doc.otSession !== undefined)
      await extendOtSession(ctx, { ...doc, otSession: doc.otSession }, { writer: false });
    // The component indexes sessions by `sessionId` across every room, so the id it sees is scoped
    // by the verified member and doc: a client-chosen id can never collide with another room's.
    const roomId = presenceRoomId(ctx.access.workspaceId, doc.id);
    const userId = presenceUserId(ctx.access.member.id, sessionId);
    const result = await presence.heartbeat(
      ctx,
      roomId,
      userId,
      `${ctx.access.member.id}:${doc.id}:${sessionId}`,
      HEARTBEAT_INTERVAL_MS,
    );
    // A disconnected session's presence row is never deleted by the component itself; clear a
    // bounded number of explicitly offline entries while the caller is authorized. Which online
    // rows may go: docs/features/docs-bank.md
    const room = await presence.listRoom(ctx, roomId, false);
    const ownOthers = room.filter(
      (entry) =>
        entry.online &&
        entry.userId !== userId &&
        memberOfPresenceUser(entry.userId) === ctx.access.member.id,
    );
    const excess = Math.max(0, ownOthers.length + 1 - MAX_PRESENCE_SESSIONS_PER_MEMBER);
    for (const entry of ownOthers.slice(0, excess))
      await presence.removeRoomUser(ctx, roomId, entry.userId);
    let pruned = 0;
    for (const entry of room) {
      if (pruned >= MAX_OFFLINE_PRUNE) break;
      if (entry.online || entry.userId === userId) continue;
      await presence.removeRoomUser(ctx, roomId, entry.userId);
      pruned++;
    }
    return result;
  },
});

export const leave = guardedMutation({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    requireMember(ctx.access);
    return await presence.disconnect(ctx, sessionToken);
  },
});

/** Who is online in the doc's room, one entry per member (the tabs of one member are folded). */
export const list = guardedQuery({
  args: { docId: v.string() },
  handler: async (ctx, { docId }) => {
    requireMember(ctx.access);
    const doc = await loadDoc(ctx, ctx.access, docId);
    const rows = await presence.listRoom(ctx, presenceRoomId(ctx.access.workspaceId, doc.id), true);
    const sessions = rows.length;
    const members = [...new Set(rows.map((row) => memberOfPresenceUser(row.userId)))];
    return { sessions, members };
  },
});
