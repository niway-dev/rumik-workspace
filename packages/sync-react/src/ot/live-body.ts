import { editorSchema } from "@rumik/markdown/schema";
import type { DocCollabApi } from "./doc-collab-api";
import { readOtHead } from "./doc-collab-session";

/**
 * The document a live editing session holds right now (its snapshot plus the log after it), or
 * `null` when there is no session (`otEpoch` undefined) or it closed meanwhile. The stored body
 * lags a live session by seconds, so a reconnect merge that collides with the session compares
 * against this text, not the stored one.
 */
export async function loadLiveOtBody(
  api: Pick<DocCollabApi, "getSnapshot" | "getSteps">,
  otEpoch: number | undefined,
): Promise<{ content: unknown } | null> {
  if (otEpoch === undefined) return null;
  try {
    const head = await readOtHead(api, otEpoch, editorSchema);
    return { content: head.doc.toJSON() as unknown };
  } catch {
    // A closed session or an empty one: the caller reports the original failure.
    return null;
  }
}
