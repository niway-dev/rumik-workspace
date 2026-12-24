/**
 * Serial queue for opening, closing and clearing replicas. The Rust core keeps one replica open at
 * a time and keys it by the profile's file name, so a close or another profile's open that lands
 * while a previous open is still running would drop the new connection. StrictMode (start, stop,
 * start), a quick sign-out then sign-in, the chooser scan and workspace removal all share this one
 * order.
 */
let lifecycle: Promise<unknown> = Promise.resolve();

export function inReplicaOrder<T>(task: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(task, task);
  lifecycle = run.catch(() => {});
  return run;
}

/** Files the marks kept outside a replica under it, so emptying one account leaves the others'. */
export function replicaOwnerOf(replica: {
  deploymentUrl: string;
  userId: string;
  workspaceId: string;
}): string {
  return `${replica.deploymentUrl}|${replica.userId}|${replica.workspaceId}`;
}
