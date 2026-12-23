import { useReplicaRows } from "@rumik/sync-react";

/**
 * Holds the whole-table reads that screens mount with, so a screen reached by navigating starts
 * from the rows instead of a loading frame. It is a leaf that draws nothing: a change to these
 * tables re-renders only this.
 */
export function KeepReplicaWarm() {
  useReplicaRows("issues");
  useReplicaRows("statuses");
  return null;
}
