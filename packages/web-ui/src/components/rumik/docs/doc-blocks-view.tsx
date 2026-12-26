import * as stylex from "@stylexjs/stylex";
import { Mic } from "lucide-react";
import { Fragment, memo, type ReactNode } from "react";
import type { Block } from "@rumik/domain/docs";
import { attachmentIdOf } from "@rumik/markdown";
import { isMentionHref } from "@rumik/markdown/mentions";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { AttachmentFileInfo } from "../description-images";
import { CodeBlockHeader } from "./editor-code-block";
import { codeHighlightRuns } from "./editor-code-highlight";
import { codeBlockStyles } from "./code-block-styles";
import { FileBlockPresentation } from "../file-block-view";
import { useUiCopy } from "../../../lib/copy/context";
import type { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";

const styles = stylex.create({
  callout: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderLeftColor: v5.dink,
    borderLeftWidth: "3px",
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    marginBlock: "8px",
    paddingBlock: "8px",
    paddingInline: "12px",
  },
  calloutHeader: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.small,
    fontWeight: 600,
    gap: "6px",
    marginBottom: "4px",
  },
  calloutKind: {
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
  },
  hr: {
    borderBottomWidth: 0,
    borderLeftWidth: 0,
    borderRightWidth: 0,
    borderTopColor: v5.line2,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    marginBlock: "14px",
  },
  wikiLink: {
    backgroundColor: v5.chip,
    borderRadius: radii.chip,
    color: v5.ink,
    fontWeight: 500,
    paddingBlock: "1px",
    paddingInline: "5px",
  },
  wikiGhost: {
    opacity: 0.65,
    textDecorationLine: "underline",
    textDecorationStyle: "dotted",
  },
  mention: {
    backgroundColor: v5.chip,
    borderRadius: radii.chip,
    color: v5.ink,
    paddingBlock: "1px",
    paddingInline: "5px",
  },
  diffMark: {
    backgroundColor: v5.dbadge,
    borderRadius: "3px",
    color: v5.dink,
    paddingBlock: 0,
    paddingInline: "2px",
  },
  recording: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingBlock: "10px",
    paddingInline: "12px",
  },
  recordingHeader: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.ui,
    fontWeight: 600,
    gap: "6px",
  },
  recordingMeta: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontWeight: 400,
    marginLeft: "auto",
  },
  recordingLine: {
    color: v5.ink2,
    fontSize: typeScale.ui,
    margin: 0,
  },
  recordingSpeaker: {
    color: v5.ink,
    fontWeight: 500,
    marginRight: "4px",
  },
  recordingTime: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    marginRight: "6px",
  },
  unknownBlock: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.ink3,
    fontSize: typeScale.label,
    fontStyle: "italic",
    marginBlock: "6px",
    paddingBlock: "6px",
    paddingInline: "10px",
  },
  unknownInline: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.ink3,
    fontSize: typeScale.small,
    fontStyle: "italic",
    paddingBlock: "1px",
    paddingInline: "5px",
  },
  unknownMark: {
    borderBottomColor: v5.line2,
    borderBottomStyle: "dashed",
    borderBottomWidth: "1px",
  },
});

export type DocBlocksAttachments = {
  urls?: Record<string, string> | undefined;
  files?: Record<string, AttachmentFileInfo> | undefined;
  offline?: boolean;
  loading?: boolean;
};

export type DocBlocksViewProps = {
  blocks: readonly Block[];
  attachments?: DocBlocksAttachments;
  highlightAgainst?: readonly Block[];
};

type PmMark = { type: string; attrs?: Record<string, unknown> };
type PmNode = {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: PmMark[];
  content?: PmNode[];
};

const SAFE_HREF = /^(https?:|mailto:)/i;
const SAFE_IMAGE = /^https?:\/\//i;

function plainParagraphText(blocks: readonly Block[]): string | null {
  if (blocks.length !== 1) return null;
  const first = blocks[0] as PmNode;
  if (first.type !== "paragraph") return null;
  const children = first.content ?? [];
  if (children.length === 0) return "";
  let out = "";
  for (const child of children) {
    if (child.type !== "text" || (child.marks !== undefined && child.marks.length > 0)) return null;
    out += child.text ?? "";
  }
  return out;
}

function renderWordDiff(text: string, other: string): ReactNode {
  const a = text.split(/(\s+)/);
  const b = other.split(/(\s+)/);
  if (a.length * b.length > 25_000) return text;
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const dp = new Int32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] =
        a[i] === b[j]
          ? (dp[(i + 1) * width + j + 1] as number) + 1
          : Math.max(dp[(i + 1) * width + j] as number, dp[i * width + j + 1] as number);
    }
  }
  const common = Array.from({ length: n }, () => false);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      common[i] = true;
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * width + j] as number) >= (dp[i * width + j + 1] as number)) {
      i += 1;
    } else {
      j += 1;
    }
  }
  const isDiff = a.map((token, idx) => !common[idx] && token.trim() !== "");
  for (let idx = 1; idx < n - 1; idx += 1) {
    if (a[idx]!.trim() === "" && isDiff[idx - 1] && isDiff[idx + 1]) {
      isDiff[idx] = true;
    }
  }
  const runs: { diff: boolean; text: string }[] = [];
  for (let idx = 0; idx < n; idx += 1) {
    const token = a[idx] ?? "";
    const diff = isDiff[idx] === true;
    const prev = runs[runs.length - 1];
    if (prev !== undefined && prev.diff === diff) prev.text += token;
    else runs.push({ diff, text: token });
  }
  return runs.map((run, idx) =>
    run.diff ? (
      <mark key={idx} {...stylex.props(styles.diffMark)}>
        {run.text}
      </mark>
    ) : (
      <Fragment key={idx}>{run.text}</Fragment>
    ),
  );
}

function formatDurationMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/** The render functions below are not components: this reads the words for them. */
function BlockWords({
  children,
}: {
  children(words: Localized<typeof DOCS_COPY.blocks>): ReactNode;
}) {
  return children(useUiCopy().docs.blocks);
}

function renderMarks(content: ReactNode, marks: readonly PmMark[] | undefined): ReactNode {
  if (marks === undefined || marks.length === 0) return content;
  let result = content;
  for (let i = marks.length - 1; i >= 0; i -= 1) {
    const mark = marks[i]!;
    switch (mark.type) {
      case "bold":
        result = <strong>{result}</strong>;
        break;
      case "italic":
        result = <em>{result}</em>;
        break;
      case "strike":
        result = <s>{result}</s>;
        break;
      case "code":
        result = <code>{result}</code>;
        break;
      case "link": {
        const href = typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
        if (isMentionHref(href)) {
          result = (
            <span data-mention="person" {...stylex.props(styles.mention)}>
              {result}
            </span>
          );
        } else if (SAFE_HREF.test(href)) {
          const title = typeof mark.attrs?.title === "string" ? mark.attrs.title : undefined;
          result = (
            <a href={href} title={title} target="_blank" rel="noopener noreferrer">
              {result}
            </a>
          );
        }
        break;
      }
      default:
        {
          const inner = result;
          result = (
            <BlockWords>
              {(words) => (
                <span
                  data-unknown-mark={mark.type}
                  title={words.formatting}
                  {...stylex.props(styles.unknownMark)}
                >
                  {inner}
                </span>
              )}
            </BlockWords>
          );
        }
        break;
    }
  }
  return result;
}

function renderImageNode(node: PmNode, attachments: DocBlocksAttachments | undefined): ReactNode {
  const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
  const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "";
  const title = typeof node.attrs?.title === "string" ? node.attrs.title : undefined;
  const id = attachmentIdOf(src);

  if (id !== null) {
    const url = attachments?.urls?.[id];
    if (url !== undefined) {
      return (
        <span className="rumik-md-image rumik-md-image--loaded">
          <img src={url} alt={alt} title={title} draggable={false} />
        </span>
      );
    }
    return (
      <span className="rumik-md-image rumik-md-image--missing">
        <BlockWords>
          {(words) => (
            <span role="img" aria-label={alt === "" ? words.image : alt}>
              {alt === "" ? words.image : alt}
            </span>
          )}
        </BlockWords>
      </span>
    );
  }
  if (SAFE_IMAGE.test(src)) {
    return (
      <span className="rumik-md-image rumik-md-image--loaded">
        <img src={src} alt={alt} title={title} draggable={false} />
      </span>
    );
  }
  return (
    <span className="rumik-md-image rumik-md-image--remote">
      <BlockWords>{(words) => <span>{alt === "" ? words.image : alt}</span>}</BlockWords>
    </span>
  );
}

function renderFileBlock(node: PmNode, attachments: DocBlocksAttachments | undefined): ReactNode {
  const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
  const id = attachmentIdOf(src);
  const url = id === null ? undefined : attachments?.urls?.[id];
  const info = id === null ? undefined : attachments?.files?.[id];
  const rawName = typeof node.attrs?.name === "string" ? node.attrs.name : "";
  const name = rawName || info?.fileName;

  return (
    <BlockWords>
      {(words) => (
        <FileBlockPresentation
          name={name || words.file}
          url={url}
          info={info}
          offline={attachments?.offline ?? false}
          loading={attachments?.loading ?? false}
        >
          {(kind, body) => <div className={`rumik-md-file rumik-md-file--${kind}`}>{body}</div>}
        </FileBlockPresentation>
      )}
    </BlockWords>
  );
}

function renderRecordingBlock(node: PmNode): ReactNode {
  const attrs = node.attrs ?? {};
  const title = typeof attrs.title === "string" && attrs.title !== "" ? attrs.title : null;
  const durationMs = typeof attrs.durationMs === "number" ? attrs.durationMs : 0;
  const lines = Array.isArray(attrs.lines)
    ? (attrs.lines as { timeMs?: number; speaker?: string; text?: string }[])
    : [];
  return (
    <div {...stylex.props(styles.recording)}>
      <div {...stylex.props(styles.recordingHeader)}>
        <Mic size={14} aria-hidden="true" />
        <span>{title ?? <BlockWords>{(words) => words.recording}</BlockWords>}</span>
        {durationMs > 0 ? (
          <span {...stylex.props(styles.recordingMeta)}>{formatDurationMs(durationMs)}</span>
        ) : null}
      </div>
      {lines.map((line, idx) => (
        <p key={idx} {...stylex.props(styles.recordingLine)}>
          {typeof line.timeMs === "number" ? (
            <span {...stylex.props(styles.recordingTime)}>[{formatDurationMs(line.timeMs)}]</span>
          ) : null}
          {line.speaker ? (
            <span {...stylex.props(styles.recordingSpeaker)}>{line.speaker}:</span>
          ) : null}
          {line.text ?? ""}
        </p>
      ))}
    </div>
  );
}

function renderInline(
  nodes: readonly PmNode[] | undefined,
  attachments: DocBlocksAttachments | undefined,
): ReactNode {
  if (nodes === undefined || nodes.length === 0) return null;
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
        return <Fragment key={index}>{renderMarks(node.text ?? "", node.marks)}</Fragment>;
      case "hardBreak":
        return <br key={index} />;
      case "image":
        return <Fragment key={index}>{renderImageNode(node, attachments)}</Fragment>;
      case "wikiLink": {
        const key = typeof node.attrs?.key === "string" ? node.attrs.key : "";
        const label = typeof node.attrs?.label === "string" ? node.attrs.label : null;
        const ghost = node.attrs?.kind === "ghost";
        return (
          <span
            key={index}
            data-wiki-link={key}
            data-kind={ghost ? "ghost" : undefined}
            {...stylex.props(styles.wikiLink, ghost && styles.wikiGhost)}
          >
            {label ?? key}
          </span>
        );
      }
      default:
        return (
          <span
            key={index}
            data-unknown-inline={node.type ?? "unknown"}
            {...stylex.props(styles.unknownInline)}
          >
            <BlockWords>{(words) => words.unknownItem}</BlockWords>
          </span>
        );
    }
  });
}

function renderBlock(
  node: PmNode,
  key: number,
  attachments: DocBlocksAttachments | undefined,
): ReactNode {
  switch (node.type) {
    case "paragraph": {
      const inner = renderInline(node.content, attachments);
      return <p key={key}>{inner ?? <br />}</p>;
    }
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 2)));
      const inner = renderInline(node.content, attachments);
      if (level === 1) return <h1 key={key}>{inner}</h1>;
      if (level === 2) return <h2 key={key}>{inner}</h2>;
      if (level === 3) return <h3 key={key}>{inner}</h3>;
      if (level === 4) return <h4 key={key}>{inner}</h4>;
      if (level === 5) return <h5 key={key}>{inner}</h5>;
      return <h6 key={key}>{inner}</h6>;
    }
    case "bulletList":
      return (
        <ul key={key}>
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </ul>
      );
    case "orderedList": {
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : undefined;
      return (
        <ol key={key} start={start}>
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </ol>
      );
    }
    case "listItem":
      return (
        <li key={key}>
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </li>
      );
    case "taskList":
      return (
        <ul key={key} data-type="taskList">
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </ul>
      );
    case "taskItem": {
      const checked = node.attrs?.checked === true;
      return (
        <li key={key} data-type="taskItem" data-checked={checked ? "true" : "false"}>
          <label>
            <BlockWords>
              {(words) => (
                <input
                  type="checkbox"
                  checked={checked}
                  disabled
                  readOnly
                  aria-label={words.taskItem}
                />
              )}
            </BlockWords>
          </label>
          <div>
            {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
          </div>
        </li>
      );
    }
    case "blockquote":
      return (
        <blockquote key={key}>
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </blockquote>
      );
    case "callout": {
      const kind = typeof node.attrs?.kind === "string" ? node.attrs.kind : "note";
      const title = typeof node.attrs?.title === "string" ? node.attrs.title : null;
      return (
        <div
          key={key}
          data-callout={kind}
          data-title={title ?? undefined}
          {...stylex.props(styles.callout)}
        >
          <div {...stylex.props(styles.calloutHeader)}>
            <span {...stylex.props(styles.calloutKind)}>{kind}</span>
            {title ? <span>{title}</span> : null}
          </div>
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </div>
      );
    }
    case "codeBlock": {
      const language =
        typeof node.attrs?.language === "string" && node.attrs.language !== ""
          ? node.attrs.language
          : null;
      const text = (node.content ?? []).map((child) => child.text ?? "").join("");
      return (
        <div
          key={key}
          className={`rumik-md-code ${stylex.props(codeBlockStyles.block).className ?? ""}`.trim()}
          data-code-block=""
        >
          <CodeBlockHeader language={language} code={text} />
          <pre>
            <code className={language === null ? undefined : `language-${language}`}>
              {codeHighlightRuns(language, text).map((run, index) =>
                run.className === "" ? (
                  <Fragment key={index}>{run.text}</Fragment>
                ) : (
                  <span key={index} className={run.className}>
                    {run.text}
                  </span>
                ),
              )}
            </code>
          </pre>
        </div>
      );
    }
    case "horizontalRule":
      return <hr key={key} {...stylex.props(styles.hr)} />;
    case "table":
      return (
        <div key={key} className="tableWrapper">
          <table>
            <tbody>
              {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
            </tbody>
          </table>
        </div>
      );
    case "tableRow":
      return (
        <tr key={key}>
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </tr>
      );
    case "tableHeader": {
      const colSpan = typeof node.attrs?.colspan === "number" ? node.attrs.colspan : undefined;
      const rowSpan = typeof node.attrs?.rowspan === "number" ? node.attrs.rowspan : undefined;
      return (
        <th key={key} colSpan={colSpan} rowSpan={rowSpan}>
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </th>
      );
    }
    case "tableCell": {
      const colSpan = typeof node.attrs?.colspan === "number" ? node.attrs.colspan : undefined;
      const rowSpan = typeof node.attrs?.rowspan === "number" ? node.attrs.rowspan : undefined;
      return (
        <td key={key} colSpan={colSpan} rowSpan={rowSpan}>
          {(node.content ?? []).map((child, idx) => renderBlock(child, idx, attachments))}
        </td>
      );
    }
    case "fileBlock":
      return <Fragment key={key}>{renderFileBlock(node, attachments)}</Fragment>;
    case "recordingBlock":
      return <Fragment key={key}>{renderRecordingBlock(node)}</Fragment>;
    default:
      return (
        <div
          key={key}
          data-unknown-block={node.type ?? "unknown"}
          {...stylex.props(styles.unknownBlock)}
        >
          <BlockWords>{(words) => words.unknownBlock}</BlockWords>
        </div>
      );
  }
}

/**
 * Stateless read-only renderer for ProseMirror top-level blocks. Uses the shared `.rumik-md`
 * reading styles with zero ProseMirror editors mounted so 500+ block documents render fast.
 */
function DocBlocksViewInner({ blocks, attachments, highlightAgainst }: DocBlocksViewProps) {
  if (blocks.length === 0) return null;
  if (highlightAgainst !== undefined) {
    const mineText = plainParagraphText(blocks);
    const otherText = plainParagraphText(highlightAgainst);
    if (mineText !== null && otherText !== null && mineText !== otherText) {
      return (
        <div className="rumik-md">
          <p>{renderWordDiff(mineText, otherText)}</p>
        </div>
      );
    }
  }
  return (
    <div className="rumik-md">
      {blocks.map((block, index) => renderBlock(block as PmNode, index, attachments))}
    </div>
  );
}

export const DocBlocksView = memo(DocBlocksViewInner);
