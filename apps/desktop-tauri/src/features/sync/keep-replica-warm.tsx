import { useReplicaRows } from "@rumik/sync-react";

/**
 * Holds the whole-table reads that screens mount with, so a screen that remounts (a tab switch, a
 * change of area) starts from the rows instead of a loading frame that would drop its editor. It is
 * a leaf that draws nothing: a change to these tables re-renders only this.
 */
export function KeepReplicaWarm() {
  useReplicaRows("issues");
  useReplicaRows("statuses");
  useReplicaRows("docs");
  useReplicaRows("notes");
  return null;
}
