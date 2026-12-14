import { Presence } from "@convex-dev/presence";
import { v } from "convex/values";
import { components } from "./_generated/api";
import { requireSpikeEnabled, spikeDocKey } from "./lib/docOtSpike";
import { guardedMutation, guardedQuery } from "./lib/guard";

// Layer 7.0 spike of the Layer 7.4 presence surface. The stock `usePresence` hook is not usable:
// it calls `api.presence.*` without `workspaceId`, takes the `userId` from the client, and sends an
// unauthenticated `sendBeacon` disconnect. Here the room is `${workspaceId}:${docId}` built on the
// server, the `userId` is the verified member id, and the only goodbye is the guarded `leave`
// (a crashed tab is dropped by the component's heartbeat timeout, 2.5 x the interval).

const presence = new Presence(components.presence);

/** 30 s: the heartbeat interval the spec budgets, validated by the spike's call count. */
export const HEARTBEAT_INTERVAL_MS = 30_000;

export const heartbeat = guardedMutation({
  args: { docId: v.string(), sessionId: v.string() },
  handler: async (ctx, { docId, sessionId }) => {
    requireSpikeEnabled(ctx.access);
    const roomId = spikeDocKey(ctx.access, docId);
    return await presence.heartbeat(
      ctx,
      roomId,
      ctx.access.member.id,
      sessionId,
      HEARTBEAT_INTERVAL_MS,
    );
  },
});

export const leave = guardedMutation({
  args: { sessionToken: v.string() },
  handler: async (ctx, { sessionToken }) => {
    requireSpikeEnabled(ctx.access);
    return await presence.disconnect(ctx, sessionToken);
  },
});

/** Who is online in the document's room: the room id is derived here, never taken from the client. */
export const list = guardedQuery({
  args: { docId: v.string() },
  handler: async (ctx, { docId }) => {
    requireSpikeEnabled(ctx.access);
    return await presence.listRoom(ctx, spikeDocKey(ctx.access, docId), true);
  },
});
