import type { Node } from "@tiptap/pm/model";
import type { EditorState, Plugin } from "@tiptap/pm/state";
import type { Mapping, Step } from "@tiptap/pm/transform";
import {
  blockMoveAvailability,
  captureMoveIntent,
  planBlockMove,
  resolveMoveIntent,
  type CancelReason,
  type MoveIntent,
} from "./block-move";

/**
 * The solo-only move planner behind the block controls (docs editor spec, Layer 5).
 *
 * A move is applied to the local editor as ONE ordinary transaction and travels with the body like
 * typing: a solo save, or, when the doc goes live later, the handover's three-way merge. That is
 * only safe while nobody else writes. Collaborative moves are not proven safe
 * (`COLLABORATIVE_BLOCK_MOVE_PROVEN_SAFE`), so this planner refuses them *whatever that constant
 * says*: applying a move locally to a live editor would skip the guarded commit that the proof
 * would require. The gate fails closed: an unknown context, a throwing supplier, a collab plugin
 * in the editor, an offline tab, a read-only editor and a live or requested session all refuse.
 *
 * It does not read presence. Presence can be late, missing or stale, and the controls must never
 * turn on because nobody was seen. Presence may only make a host report `collaboration: "live"`.
 *
 * The shape matches `BlockMovePlanner` of `@rumik/web-ui` structurally; this package does not
 * import it and web-ui does not import this package.
 */

export type SoloMoveContext = {
  /** The editor's current state; a collab plugin in it means the editor is attached to OT. */
  state: EditorState;
  readOnly: boolean;
  /** The tab can reach the server. A move made offline reconciles later, so offline refuses. */
  online: boolean;
  /**
   * `solo` only when the host knows that the server has no live session for this doc and that no
   * attach was requested or is still starting or leaving. Anything else is `live`.
   */
  collaboration: "solo" | "live";
};

export type SoloMoveRefusal =
  | "read-only"
  | "offline"
  | "collaboration-unproven"
  /** The context could not be read: safety is not proven, so the controls stay off. */
  | "unproven";

export type SoloMoveGate = { enabled: true } | { enabled: false; reason: SoloMoveRefusal };

/**
 * The collab plugin of `prosemirror-collab` is keyed `collab$`; it is not exported by the lib.
 * `prosemirror-state` numbers a second key of the same name (`collab$1`, as a duplicate copy of the
 * library or a hot reload creates), and the gate must still see that plugin: it fails closed.
 */
export function isCollabPlugin(plugin: Plugin): boolean {
  const key = (plugin as unknown as { key: unknown }).key;
  return typeof key === "string" && /^collab\$\d*$/.test(key);
}

export function hasCollabPlugin(state: EditorState): boolean {
  return state.plugins.some(isCollabPlugin);
}

export function soloMoveGate(context: SoloMoveContext | null | undefined): SoloMoveGate {
  if (context === null || context === undefined) return { enabled: false, reason: "unproven" };
  if (context.readOnly) return { enabled: false, reason: "read-only" };
  // Live first: an editor that is both live and offline is a collaboration question.
  if (context.collaboration !== "solo" || hasCollabPlugin(context.state)) {
    return { enabled: false, reason: "collaboration-unproven" };
  }
  if (!context.online) return { enabled: false, reason: "offline" };
  // The shared rule still applies: it never says yes to a state this module said no to.
  const shared = blockMoveAvailability({ readOnly: context.readOnly, otAttached: false });
  return shared.enabled ? { enabled: true } : { enabled: false, reason: "read-only" };
}

/** A move anchored on the document the person saw, opaque to the controls. */
export type SoloMoveTicket = { readonly intent: MoveIntent };

export type SoloMoveResolution =
  | { ok: true; steps: Step[]; from: number; to: number }
  | { ok: false; reason: SoloMoveRefusal | CancelReason | "same-position" | "out-of-range" };

export type SoloBlockMovePlanner = {
  /** Evaluated before a menu opens, at every action and again at the drop. */
  availability(): SoloMoveGate;
  /** Anchors a move by position (never by text); `null` when `from` and `to` are not a move. */
  capture(doc: Node, from: number, to: number): SoloMoveTicket | null;
  /**
   * Re-checks the gate, follows the ticket through the steps applied since it was captured
   * (`mapping`, from the captured document to `doc`) and plans the move on `doc`. A source that
   * was deleted stays deleted; a destination that was deleted cancels. Nothing is guessed.
   */
  resolve(doc: Node, ticket: SoloMoveTicket, mapping?: Mapping): SoloMoveResolution;
};

export function createSoloBlockMovePlanner(
  getContext: () => SoloMoveContext | null | undefined,
): SoloBlockMovePlanner {
  const gate = (): SoloMoveGate => {
    try {
      return soloMoveGate(getContext());
    } catch {
      return { enabled: false, reason: "unproven" };
    }
  };
  return {
    availability: gate,
    capture(doc, from, to) {
      const intent = captureMoveIntent(doc, from, to);
      return intent === null ? null : { intent };
    },
    resolve(doc, ticket, mapping) {
      const allowed = gate();
      if (!allowed.enabled) return { ok: false, reason: allowed.reason };
      const resolution = resolveMoveIntent(doc, ticket.intent, mapping);
      if (resolution.status === "cancelled") return { ok: false, reason: resolution.reason };
      const plan = planBlockMove(doc, resolution.from, resolution.to);
      if (!plan.ok) return { ok: false, reason: plan.reason };
      return { ok: true, steps: plan.steps, from: plan.from, to: plan.to };
    },
  };
}
