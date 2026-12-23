import { makeFunctionReference } from "convex/server";
import type { ConvexSyncClient } from "@rumik/infra-sync";
import type { ClientId, SubmitResult } from "./ot-sync-controller";

/**
 * The Convex calls of one doc's live collaboration (Layer 7.4): the guarded wrappers of
 * `docsCollab`, the presence room of `docsPresence`, and the two live reads (`latestVersion`,
 * `list`). Both apps build it over their own client; the references are by name, the way
 * `@rumik/infra-sync` reaches the sync functions, so this package needs no `convex-api` import.
 */
export type DocPresence = { sessions: number; members: string[] };

export type DocCollabApi = {
  enterOt(): Promise<{ otEpoch: number; baseBodyRev: number }>;
  getSnapshot(otEpoch: number): Promise<{ content: string | null; version?: number }>;
  getSteps(
    otEpoch: number,
    version: number,
  ): Promise<{ steps: string[]; clientIds: ClientId[]; version: number }>;
  submitSteps(
    otEpoch: number,
    args: { version: number; clientId: ClientId; steps: string[] },
  ): Promise<SubmitResult>;
  submitSnapshot(otEpoch: number, args: { version: number; content: string }): Promise<unknown>;
  /** A whole-body write over a live session: three-way merged on the server (7.3 reconnect, publish). */
  mergeIncoming(args: {
    baseBodyRev: number;
    content: unknown;
    baseContent?: unknown;
  }): Promise<{ content: unknown }>;
  heartbeat(sessionId: string): Promise<{ sessionToken: string }>;
  leave(sessionToken: string): Promise<unknown>;
  /**
   * The `latestVersion` subscription of one OT epoch; `null` until the first answer. A failed query
   * (the session closed, access lost, a server fault) goes to `onError`, not to `onValue`.
   */
  watchLatestVersion(
    otEpoch: number,
    onValue: (version: number | null) => void,
    onError: (error: unknown) => void,
  ): () => void;
  /**
   * The presence room of the doc; `undefined` until the first answer, and again after a failed
   * query, whose error goes to `onError`.
   */
  watchPresence(
    onValue: (presence: DocPresence | undefined) => void,
    onError: (error: unknown) => void,
  ): () => void;
};

type Base = { workspaceId: string; docId: string };
type Epoch = Base & { otEpoch: number };

const ref = {
  enterOt: makeFunctionReference<"mutation", Base, { otEpoch: number; baseBodyRev: number }>(
    "docsCollab:enterOt",
  ),
  getSnapshot: makeFunctionReference<
    "query",
    Epoch & { version?: number },
    { content: string | null; version?: number }
  >("docsCollab:getSnapshot"),
  latestVersion: makeFunctionReference<"query", Epoch, number | null>("docsCollab:latestVersion"),
  getSteps: makeFunctionReference<
    "query",
    Epoch & { version: number },
    { steps: string[]; clientIds: ClientId[]; version: number }
  >("docsCollab:getSteps"),
  submitSteps: makeFunctionReference<
    "mutation",
    Epoch & { version: number; clientId: ClientId; steps: string[] },
    SubmitResult
  >("docsCollab:submitSteps"),
  submitSnapshot: makeFunctionReference<
    "mutation",
    Epoch & { version: number; content: string },
    unknown
  >("docsCollab:submitSnapshot"),
  mergeIncoming: makeFunctionReference<
    "mutation",
    Base & { baseBodyRev: number; content: unknown; baseContent?: unknown },
    { content: unknown }
  >("docsCollab:mergeIncoming"),
  heartbeat: makeFunctionReference<
    "mutation",
    Base & { sessionId: string },
    { sessionToken: string }
  >("docsPresence:heartbeat"),
  leave: makeFunctionReference<"mutation", { workspaceId: string; sessionToken: string }, unknown>(
    "docsPresence:leave",
  ),
  list: makeFunctionReference<"query", Base, DocPresence>("docsPresence:list"),
};

export type DocCollabClient = Pick<ConvexSyncClient, "query" | "mutation" | "watchQuery">;

export function createConvexDocCollabApi(
  client: DocCollabClient,
  scope: { workspaceId: string; docId: string },
): DocCollabApi {
  const base: Base = { workspaceId: scope.workspaceId, docId: scope.docId };
  const watch = <T>(
    watched: { onUpdate(cb: () => void): () => void; localQueryResult(): T | undefined },
    onValue: (value: T | undefined) => void,
    onError: (error: unknown) => void,
  ) => {
    const read = () => {
      let value: T | undefined;
      try {
        value = watched.localQueryResult();
      } catch (error) {
        onError(error);
        return;
      }
      onValue(value);
    };
    const stop = watched.onUpdate(read);
    read();
    return stop;
  };
  return {
    enterOt: () => client.mutation(ref.enterOt, base),
    getSnapshot: (otEpoch) => client.query(ref.getSnapshot, { ...base, otEpoch }),
    getSteps: (otEpoch, version) => client.query(ref.getSteps, { ...base, otEpoch, version }),
    submitSteps: (otEpoch, args) => client.mutation(ref.submitSteps, { ...base, otEpoch, ...args }),
    submitSnapshot: (otEpoch, args) =>
      client.mutation(ref.submitSnapshot, { ...base, otEpoch, ...args }),
    mergeIncoming: (args) => client.mutation(ref.mergeIncoming, { ...base, ...args }),
    heartbeat: (sessionId) => client.mutation(ref.heartbeat, { ...base, sessionId }),
    leave: (sessionToken) =>
      client.mutation(ref.leave, { workspaceId: scope.workspaceId, sessionToken }),
    watchLatestVersion: (otEpoch, onValue, onError) =>
      watch(
        client.watchQuery(ref.latestVersion, { ...base, otEpoch }),
        (value) => onValue(value ?? null),
        onError,
      ),
    watchPresence: (onValue, onError) =>
      watch(client.watchQuery(ref.list, base), onValue, (error) => {
        // Nobody can be said to be here any more.
        onValue(undefined);
        onError(error);
      }),
  };
}
