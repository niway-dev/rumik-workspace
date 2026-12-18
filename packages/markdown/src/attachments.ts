/** The scheme an uploaded file has in a body: `![alt](attachment:<id>)` or `[name](attachment:<id>)`. */
export const ATTACHMENT_SCHEME = "attachment:";

/** The attachment id an image `src` or a file block link names, or `null` for any other source. */
export function attachmentIdOf(src: string): string | null {
  const trimmed = src.trim();
  if (!trimmed.toLowerCase().startsWith(ATTACHMENT_SCHEME)) return null;
  const id = trimmed.slice(ATTACHMENT_SCHEME.length);
  return id === "" ? null : id;
}

/** The `src` of an uploaded image or file block. */
export const attachmentSrc = (attachmentId: string): string =>
  `${ATTACHMENT_SCHEME}${attachmentId}`;

/**
 * A node of a ProseMirror document that points at a file: an `image` or a `fileBlock`. `src` is the
 * node's `src` trimmed (`""` when it has none), so the caller decides what it accepts.
 */
export type AttachmentReference = { kind: "image" | "fileBlock"; src: string };

/**
 * The single place that knows which nodes hold a file. Claims, orphaning, the private draft and
 * changeset refusal, OT reconciliation and the composer all read a body through it, so an image and
 * a `fileBlock` are treated alike everywhere. Order is not meaningful.
 */
export function collectAttachmentReferences(doc: unknown): AttachmentReference[] {
  const found: AttachmentReference[] = [];
  const stack: unknown[] = [doc];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node !== "object" || node === null) continue;
    const { type, attrs, content } = node as {
      type?: unknown;
      attrs?: { src?: unknown };
      content?: unknown;
    };
    if (type === "image" || type === "fileBlock") {
      found.push({ kind: type, src: typeof attrs?.src === "string" ? attrs.src.trim() : "" });
    }
    // One push at a time: spreading a very large flat array overflows the call stack.
    if (Array.isArray(content)) for (const child of content) stack.push(child);
  }
  return found;
}

/** True when the document holds an image or a file block that names an uploaded attachment. */
export function containsAttachment(doc: unknown): boolean {
  return collectAttachmentReferences(doc).some(({ src }) => attachmentIdOf(src) !== null);
}
