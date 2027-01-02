import { mirrorSegment } from "@rumik/domain/docs";
import type { DocDetail, ProseMirrorDoc } from "@rumik/agent-sdk";
import {
  DOC_STATUSES,
  exportDocMarkdown,
  inspectMarkdownFile,
  type DocFrontmatterFields,
  type DocStatus,
  type MarkdownImportBlocked,
} from "@rumik/markdown";
import { assertKey, normalizeText } from "./paths";

/** `DOC-3-login-design.md`: the key keeps two documents titled alike apart, and the slug is a safe name. */
export function fileNameFor(doc: { key: string; title: string }): string {
  assertKey(doc.key, "a document");
  const slug = mirrorSegment(doc.title, "");
  return slug === "" ? `${doc.key}.md` : `${doc.key}-${slug}.md`;
}

/** The text a document is written as: typed frontmatter (id, key, title, tags...), then the body. */
export function exportText(detail: Pick<DocDetail, "doc" | "content">): string {
  const { doc } = detail;
  const status = DOC_STATUSES.includes(doc.status as DocStatus)
    ? (doc.status as DocStatus)
    : undefined;
  return normalizeText(
    exportDocMarkdown(
      {
        id: doc.id,
        key: doc.key,
        title: doc.title,
        ...(doc.icon === undefined ? {} : { icon: doc.icon }),
        ...(status === undefined ? {} : { status }),
        tags: doc.tags,
      },
      detail.content,
    ),
  );
}

export type ParsedDocFile = {
  content: ProseMirrorDoc;
  fields: DocFrontmatterFields;
  /** The frontmatter title, else the first heading, else the file name. */
  title: string;
};

/** A file checked against the Markdown dialect: the parsed document, or why it is refused (line and construct). */
export function parseDocFile(
  fileName: string,
  text: string,
): { ok: true; file: ParsedDocFile } | { ok: false; blocked: MarkdownImportBlocked } {
  const inspection = inspectMarkdownFile(fileName, text);
  if (inspection.status === "blocked") return { ok: false, blocked: inspection };
  return {
    ok: true,
    file: {
      content: inspection.content as ProseMirrorDoc,
      fields: inspection.frontmatter,
      title: inspection.title,
    },
  };
}
