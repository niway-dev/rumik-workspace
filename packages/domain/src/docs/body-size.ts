/** The hard cap of one stored body (`MAX_BODY_BYTES` on the server), counted on its JSON text. */
export const BODY_LIMIT_BYTES = 512 * 1024;
/** From this share of the cap the UI warns and asks the member to split the document or note. */
export const BODY_WARN_RATIO = 0.9;
/**
 * Transaction meta allowing a local handover merge (solo typing replayed onto a live OT session)
 * to exceed the cap instead of dropping text; keeps the transaction undoable.
 */
export const ALLOW_OVERSIZED_DOC_META = "rumik:allowOversizedDoc";

const utf8 = new TextEncoder();

export type BodySize = {
  bodyBytes: number;
  /** At or past the warning threshold: show the warning, keep accepting text. */
  nearLimit: boolean;
  /** Past the cap: the server refuses a save. */
  overLimit: boolean;
};

/** UTF-8 byte length of a ProseMirror JSON body, measured the same way the server does. */
export function bodyBytesOf(content: unknown): number {
  return utf8.encode(JSON.stringify(content ?? null)).byteLength;
}

/** Whole percent of the cap, rounded down (90 at the warning line, 100 at the cap). */
export function bodySizePercent(bodyBytes: number, limitBytes: number = BODY_LIMIT_BYTES): number {
  if (limitBytes <= 0) return 0;
  return Math.floor((bodyBytes / limitBytes) * 100);
}

/** The size signal of a body, measured like the server does. Pure: it never trims anything. */
export function bodySize(content: unknown, limitBytes: number = BODY_LIMIT_BYTES): BodySize {
  const bodyBytes = bodyBytesOf(content);
  return {
    bodyBytes,
    nearLimit: bodyBytes >= limitBytes * BODY_WARN_RATIO,
    overLimit: bodyBytes > limitBytes,
  };
}
