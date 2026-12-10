/** Markdown that uses a construct outside the editor schema; nothing is imported. */
export class UnsupportedMarkdownError extends Error {
  /** 1-based, from the mdast node position. */
  readonly line: number;
  /** The mdast node type, or a specific reason such as "callout:INFO" or "tableAlign". */
  readonly construct: string;

  constructor(construct: string, line: number) {
    super(`Unsupported Markdown construct "${construct}" at line ${line}`);
    this.name = "UnsupportedMarkdownError";
    this.construct = construct;
    this.line = line;
  }
}
