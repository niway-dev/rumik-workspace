import { captureMoveIntent, planBlockMove, resolveMoveIntent } from "./block-move";
import type { SoloBlockMovePlanner } from "./block-move-solo";

/**
 * The block controls' planner for a note. A note has one author and no live session, so a move is
 * always an ordinary local edit, offline included (the reconnect merge carries it like typing).
 * It refuses only while `isReadOnly` says the body is locked, which a pending merge does.
 */
export function createNoteBlockMovePlanner(isReadOnly: () => boolean): SoloBlockMovePlanner {
  const gate = () =>
    isReadOnly()
      ? ({ enabled: false, reason: "read-only" } as const)
      : ({ enabled: true } as const);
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
