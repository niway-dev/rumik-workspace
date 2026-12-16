import { getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import type { EditorState } from "@tiptap/pm/state";
import { Mapping, Step } from "@tiptap/pm/transform";
import {
  inverseMoveIntent,
  planBlockMove,
  resolveMoveIntent,
  type CancelReason,
  type MoveIntent,
} from "./block-move";
import { isCollabPlugin } from "./block-move-solo";
import type { ClientId, OtHost, OtTransport } from "./ot-sync-controller";

/**
 * Commits one top-level block move over the OT log (docs editor spec, execution order step 4).
 *
 * The move is not applied to the editor until the server accepts it, and it is submitted at the
 * exact version the editor validated it against. The server compares versions inside one mutation,
 * so no confirmed edit can slip between the check and the commit; a stale answer re-validates the
 * intent over the steps it brings, or cancels visibly. This protects every edit that has reached
 * the log. It cannot protect an edit that is still unconfirmed on another client: that client
 * rebases it over the accepted move with `prosemirror-collab`, which keeps an edit inside the moved
 * block and drops one inside a block the move crossed. See `COLLABORATIVE_BLOCK_MOVE_PROVEN_SAFE`.
 *
 * Call order for the host: flush the controller (`flushNow`), capture the intent on the editor's
 * current document, then commit. The controller must not sync while the commit is in flight.
 */
export type MoveResult =
  | {
      status: "moved";
      from: number;
      to: number;
      /** A forward move that restores the old order and keeps every edit made meanwhile. */
      undo: MoveIntent | null;
      /** Local steps typed during the round trip that the rebase over the move dropped. */
      droppedLocalSteps: number;
      /**
       * The server accepted the move but this editor could not read it back (offline, or a step it
       * could not apply). The log holds the move and the next pull brings it in, so the host must
       * not call it cancelled or retry it.
       */
      pendingSync?: true;
    }
  | { status: "cancelled"; reason: CancelReason | "pending-local-edits" | "busy" | "unavailable" };

export type CommitMoveOptions = {
  host: OtHost;
  transport: Pick<OtTransport, "submitSteps" | "getSteps">;
  intent: MoveIntent;
  /** The id of the collab plugin (`getCollabClientId`), sent with the move. */
  clientId: ClientId;
  /** How many stale answers to re-validate over before giving up as `busy`. Default 3. */
  maxAttempts?: number;
};

/** The client id of the state's collab plugin, which `prosemirror-collab` does not export. */
export function getCollabClientId(state: EditorState): ClientId | null {
  const plugin = state.plugins.find(isCollabPlugin);
  const id = (plugin?.spec as { config?: { clientID?: ClientId } } | undefined)?.config?.clientID;
  return id ?? null;
}

export async function commitBlockMove(options: CommitMoveOptions): Promise<MoveResult> {
  try {
    return await commit(options);
  } catch {
    // A failure before the server answered "synced" (offline, a refused call, a malformed step):
    // the move was not accepted and nothing changed. Once it answered, `commit` reports the
    // failure itself as `pendingSync`, so this catch never describes an accepted move.
    return { status: "cancelled", reason: "unavailable" };
  }
}

async function commit(options: CommitMoveOptions): Promise<MoveResult> {
  const { host, transport, intent, clientId } = options;
  if (sendableSteps(host.getState()) !== null) {
    return { status: "cancelled", reason: "pending-local-edits" };
  }
  // A distinct id: the editor must never read the accepted move as a confirmation of its own steps.
  const moveClientId = `${String(clientId)}:move`;
  const parse = (raw: string[]) =>
    raw.map((step) => Step.fromJSON(host.getState().schema, JSON.parse(step)));
  // From the document the intent was captured on to the document being checked.
  const mapping = new Mapping();
  const receive = (raw: string[], ids: ClientId[]) => {
    const tr = receiveTransaction(host.getState(), parse(raw), ids);
    mapping.appendMapping(tr.mapping);
    host.dispatch(tr);
  };

  for (let attempt = 0; attempt < (options.maxAttempts ?? 3); attempt += 1) {
    const caught = await transport.getSteps(getVersion(host.getState()));
    if (caught.steps.length > 0) receive(caught.steps, caught.clientIds);

    const resolution = resolveMoveIntent(host.getState().doc, intent, mapping);
    if (resolution.status === "cancelled") return resolution;
    const plan = planBlockMove(host.getState().doc, resolution.from, resolution.to);
    if (!plan.ok) return { status: "cancelled", reason: "destination-invalid" };

    const version = getVersion(host.getState());
    const answer = await transport.submitSteps({
      version,
      clientId: moveClientId,
      steps: plan.steps.map((step) => JSON.stringify(step.toJSON())),
    });
    if (answer.status === "needs-rebase") {
      receive(answer.steps, answer.clientIds);
      continue;
    }

    // Accepted at `version`. The move enters the editor as another writer's steps, so whatever was
    // typed during the round trip rebases over it exactly as it would on a second client, and a
    // controller that already pulled the steps cannot mistake them for confirmations of its own.
    const before = sendableSteps(host.getState())?.steps.length ?? 0;
    const acceptedSteps = plan.steps.map((step) => JSON.stringify(step.toJSON()));
    const accepted = {
      status: "moved" as const,
      from: plan.from,
      to: plan.to,
      undo: inverseMoveIntent(plan.transform.doc, plan.from, plan.to),
    };
    try {
      if (getVersion(host.getState()) === version) {
        receive(
          acceptedSteps,
          acceptedSteps.map(() => moveClientId),
        );
      } else {
        const late = await transport.getSteps(getVersion(host.getState()));
        if (late.steps.length > 0) receive(late.steps, late.clientIds);
      }
    } catch {
      // The log already holds the move: it is not cancelled, and the next pull brings it in.
      return { ...accepted, droppedLocalSteps: 0, pendingSync: true };
    }
    const after = sendableSteps(host.getState())?.steps.length ?? 0;
    return { ...accepted, droppedLocalSteps: Math.max(0, before - after) };
  }
  return { status: "cancelled", reason: "busy" };
}
