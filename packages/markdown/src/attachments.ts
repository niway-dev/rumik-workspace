/** The scheme an uploaded image has in a body: `![alt](attachment:<attachmentId>)`. */
export const ATTACHMENT_SCHEME = "attachment:";

/** The attachment id an image `src` names, or `null` for any other source. */
export function attachmentIdOf(src: string): string | null {
  const trimmed = src.trim();
  if (!trimmed.toLowerCase().startsWith(ATTACHMENT_SCHEME)) return null;
  const id = trimmed.slice(ATTACHMENT_SCHEME.length);
  return id === "" ? null : id;
}

/** The `src` of an uploaded image. */
export const attachmentSrc = (attachmentId: string): string =>
  `${ATTACHMENT_SCHEME}${attachmentId}`;

/** True when an image node of the ProseMirror document names an uploaded image. */
export function containsAttachmentImage(doc: unknown): boolean {
  const stack: unknown[] = [doc];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node !== "object" || node === null) continue;
    const { type, attrs, content } = node as {
      type?: unknown;
      attrs?: { src?: unknown };
      content?: unknown;
    };
    if (type === "image" && typeof attrs?.src === "string" && attachmentIdOf(attrs.src) !== null) {
      return true;
    }
    if (Array.isArray(content)) stack.push(...content);
  }
  return false;
}
