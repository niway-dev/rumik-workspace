// Repairs the syntax tree, never the author dialect: docs/features/linear-importer.md
import {
  CALLOUT_KINDS,
  mdastToProsemirrorBlocks,
  parseMarkdownTree,
  UnsupportedMarkdownError,
  type CalloutMdastNode,
} from "@rumik/markdown";
import type {
  Code,
  FootnoteDefinition,
  Heading,
  Html,
  Image,
  ImageReference,
  Link,
  LinkReference,
  List,
  Nodes,
  Paragraph,
  PhrasingContent,
  Root,
  RootContent,
  Table,
} from "mdast";

export type Repair = { line: number; construct: string; action: string; reason?: string };

export const KEPT_AS_CODE = "kept as a code block";
export const LEFT_AS_TEXT = "left as text, over the size limit";

type Block = ReturnType<typeof mdastToProsemirrorBlocks>[number];
export type ProseDoc = { type: "doc"; content?: unknown[] };

const HTML_ELEMENTS = new Set(
  (
    "a abbr address article aside audio b bdi bdo blockquote body br button canvas caption cite code " +
    "col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption " +
    "figure footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label " +
    "legend li link main map mark menu meta meter nav noscript object ol optgroup option output p " +
    "param picture pre progress q rp rt ruby s samp script section select slot small source span " +
    "strong style sub summary sup svg table tbody td template textarea tfoot th thead time title " +
    "tr track u ul var video wbr"
  ).split(" "),
);
const REPAIRED_TAGS = new Set(["br", "kbd", "img", "details", "summary"]);
const TAG = /<(\/?)([A-Za-z][A-Za-z0-9-]*)((?:\s[^<>]*)?)\/?>/g;
const ONE_TAG = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)((?:\s[\s\S]*?)?)\s*\/?>$/;
const COMMENT = /<!--[\s\S]*?-->/g;
const SUMMARY = /<summary[^<>]*>[\s\S]*?<\/summary>/gi;
const URL_ATTRIBUTE = /(?:^|\s)(?:href|src|srcset|cite|data|action|poster)\s*=/i;
const ENTITY = /&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi;
const SAFE_SCHEMES = new Set(["http", "https", "mailto"]);
// See docs/features/linear-importer.md#markdown-repairs
const SPARE_BUDGET = 10_000;
const ADDED_CELL_COST = 10;

// Keep the space and the single pass: docs/features/linear-importer.md#markdown-repairs, or words are lost.
const withoutComments = (html: string): string => html.replace(COMMENT, " ");

type Tags = { opens: Set<string>; closes: Set<string> };
type Tag = { name: string; closing: boolean; attributes: string };

type Masked = { offset: number; raw: string; html: string | null; comments: number };

type Context = {
  lines: string[];
  tags: Tags;
  definitions: Map<string, RootContent>;
  footnotes: Map<string, FootnoteDefinition>;
  used: Set<RootContent>;
  consumed: RootContent[];
  printed: Set<RootContent>;
  budget: number;
  sizes: Map<FootnoteDefinition, number>;
  marker: string;
  masked: Masked[];
  pulledOut: WeakSet<object>;
  inlining: Set<string>;
  repairs: Repair[];
};

const lineOf = (node: { position?: Nodes["position"] }, fallback = 1): number =>
  node.position === undefined ? fallback : node.position.start.line - 1;

function record(context: Context, line: number, construct: string, action: string): void {
  context.repairs.push({ line, construct, action });
}

function walk(node: Nodes, visit: (node: Nodes, parent: Nodes | undefined) => void): void {
  const stack: [Nodes, Nodes | undefined][] = [[node, undefined]];
  while (stack.length > 0) {
    const [current, parent] = stack.pop()!;
    visit(current, parent);
    if ("children" in current) {
      const children = current.children as Nodes[];
      for (let i = children.length - 1; i >= 0; i--) stack.push([children[i]!, current]);
    }
  }
}

const FLOW_PARENTS = new Set(["root", "blockquote", "listItem", "callout", "footnoteDefinition"]);

const toTag = (match: RegExpMatchArray): Tag => ({
  closing: match[1] === "/",
  name: match[2]!.toLowerCase(),
  attributes: match[3] ?? "",
});

function parseTag(html: string): Tag | null {
  const match = ONE_TAG.exec(html);
  return match === null ? null : toTag(match);
}

const tagOf = (node: PhrasingContent): Tag | null =>
  node.type === "html" ? parseTag(node.value) : null;

const decodeEntities = (value: string): string =>
  value.replace(ENTITY, (entity) => {
    const block = parseMarkdownTree(entity).children[0];
    return block?.type === "paragraph" ? plainText(block.children) : "";
  });

function attribute(tag: Tag, name: string): string | undefined {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "i",
  ).exec(tag.attributes);
  return match === null ? undefined : decodeEntities(match[1] ?? match[2] ?? match[3]!);
}

function isMarkup(tag: Tag, tags: Tags): boolean {
  if (tag.name === "br") return true;
  if (!HTML_ELEMENTS.has(tag.name)) return false;
  if (tag.name === "img") return !!attribute(tag, "src")?.trim();
  if (tag.name === "hr" || tag.name === "wbr") return true;
  if (tags.opens.has(tag.name) && tags.closes.has(tag.name)) return true;
  return !REPAIRED_TAGS.has(tag.name) && /[A-Za-z-]\s*=/.test(tag.attributes);
}

function collectTags(tree: Root): Tags {
  const tags: Tags = { opens: new Set(), closes: new Set() };
  walk(tree, (node) => {
    if (node.type !== "html") return;
    for (const match of withoutComments(node.value).matchAll(TAG)) {
      const tag = toTag(match);
      (tag.closing ? tags.closes : tags.opens).add(tag.name);
    }
  });
  return tags;
}

function isForeignBlock(value: string, tags: Tags): boolean {
  const rest = withoutComments(value).replace(SUMMARY, "").trimStart();
  if (/^<(?:\?|![A-Za-z[])/.test(rest)) return true;
  return [...rest.matchAll(TAG)].some((match) => {
    const tag = toTag(match);
    return !REPAIRED_TAGS.has(tag.name) && isMarkup(tag, tags);
  });
}

const unusedMarker = (source: string): string => {
  let code = 0xe000;
  while (source.includes(String.fromCharCode(code))) code += 1;
  return String.fromCharCode(code);
};

// Keep every line where it was: docs/features/linear-importer.md
function maskBlocks(source: string, blocks: Html[], context: Context): string {
  const out: string[] = [];
  let copied = 0;
  let length = 0;
  for (const node of blocks) {
    const start = node.position!.start.offset!;
    const end = node.position!.end.offset!;
    const comments = node.value.match(COMMENT)?.length ?? 0;
    const onlyComments = comments > 0 && withoutComments(node.value).trim() === "";
    if (!onlyComments && !isForeignBlock(node.value, context.tags)) continue;

    const raw = source.slice(start, end);
    const prefix = source
      .slice(source.lastIndexOf("\n", start - 1) + 1, start)
      .replace(/[^>]/g, " ");
    const before = source.slice(copied, start);
    const offset = length + before.length;
    const html = onlyComments ? null : node.value;
    const id = context.masked.push({ offset, raw, html, comments }) - 1;
    const token = `# ${context.marker}${id}${context.marker}`;
    const padding = `\n${prefix}`.repeat(raw.split("\n").length - 1);
    out.push(before, token, padding);
    length = offset + token.length + padding.length;
    copied = end;
  }
  out.push(source.slice(copied));
  return out.join("");
}

// Without this a code fence can swallow a placeholder and its text: docs/features/linear-importer.md
function restoreTokens(tree: Root, context: Context): void {
  const leaked = new RegExp(`# ${context.marker}(\\d+)${context.marker}`, "g");
  walk(tree, (node) => {
    if ("value" in node && node.value.includes(context.marker)) {
      node.value = node.value.replace(
        leaked,
        (token, id) => context.masked[Number(id)]?.raw ?? token,
      );
    }
  });
}

const text = (value: string): PhrasingContent => ({ type: "text", value });

function plainText(nodes: readonly PhrasingContent[]): string {
  return nodes
    .map((node) => {
      if ("value" in node) return node.value;
      if ("children" in node) return plainText(node.children);
      return node.type === "break" ? " " : "";
    })
    .join("");
}

function pairsOf(nodes: readonly PhrasingContent[], name: string): Map<number, number> {
  const open: number[] = [];
  const pairs = new Map<number, number>();
  nodes.forEach((node, index) => {
    const tag = tagOf(node);
    if (tag?.name !== name) return;
    if (!tag.closing) open.push(index);
    else if (open.length > 0) pairs.set(open.pop()!, index);
  });
  return pairs;
}

type Marked = Extract<PhrasingContent, { type: "emphasis" | "strong" | "delete" | "link" }>;

function pullCodeOut(mark: Marked, context: Context): PhrasingContent[] {
  const codes = mark.children.filter((child) => child.type === "inlineCode");
  if (codes.length === 0) return [mark];
  for (const code of codes) {
    if (!context.pulledOut.has(code)) {
      record(context, lineOf(code, lineOf(mark)), "codeWithMarks", "moved the mark off the code");
    }
    context.pulledOut.add(code);
  }

  const out: PhrasingContent[] = [];
  let run: PhrasingContent[] = [];
  let kept = false;
  const flush = () => {
    if (run.length === 0) return;
    if (run.every((node) => node.type === "text" && node.value.trim() === "")) out.push(...run);
    else {
      out.push({ ...mark, children: run });
      kept = true;
    }
    run = [];
  };
  for (const child of mark.children) {
    if (child.type !== "inlineCode") {
      run.push(child);
      continue;
    }
    flush();
    out.push(child);
  }
  flush();
  if (mark.type === "link" && !kept) {
    out.push(text(" ("), { ...mark, children: [text(mark.url)] }, text(")"));
  }
  return out;
}

// Only these reach a stored document: docs/features/linear-importer.md
function unsafeScheme(url: string): string | null {
  const read = url.replace(/[\t\n\r]/g, "").replace(/^[\p{Cc}\s]+/u, "");
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(read)?.[1]?.toLowerCase();
  return scheme === undefined || SAFE_SCHEMES.has(scheme) ? null : scheme;
}

const hasUnsafeUrl = (tree: Root): boolean => {
  let found = false;
  walk(tree, (node) => {
    if ((node.type === "link" || node.type === "image") && unsafeScheme(node.url) !== null) {
      found = true;
    }
  });
  return found;
};

function withoutUnsafeUrl(node: Link | Image, context: Context): PhrasingContent[] | null {
  const scheme = unsafeScheme(node.url);
  if (scheme === null) return null;
  const kind = node.type === "link" ? "removed the link" : "removed the image";
  record(context, lineOf(node), `url:${scheme}`, kind);
  if (node.type === "link") return node.children;
  return node.alt ? [text(node.alt)] : [];
}

function spend(context: Context, cost: number): boolean {
  if (cost > context.budget) return false;
  context.budget -= cost;
  return true;
}

function sizeOf(definition: FootnoteDefinition, context: Context): number {
  const known = context.sizes.get(definition);
  if (known !== undefined) return known;
  let size = 0;
  walk(definition, (node) => {
    size += 1;
    if ("value" in node) size += node.value.length;
    if ("url" in node) size += node.url.length + (node.title?.length ?? 0);
    if ("alt" in node) size += node.alt?.length ?? 0;
  });
  context.sizes.set(definition, size);
  return size;
}

function leavesOf(node: Nodes): number {
  let leaves = 0;
  walk(node, (inner) => {
    if (!("children" in inner)) leaves += 1;
  });
  return Math.max(1, leaves);
}

function referenceAsText(
  node: LinkReference | ImageReference,
  context: Context,
  inCell: boolean,
): PhrasingContent[] {
  const name = node.label ?? node.identifier;
  const suffix =
    node.referenceType === "full" ? `[${name}]` : node.referenceType === "collapsed" ? "[]" : "";
  if (node.type === "imageReference") return [text(`![${node.alt ?? ""}]${suffix}`)];
  return [text("["), ...repairInline(node.children, context, inCell), text(`]${suffix}`)];
}

function inlineFootnote(
  node: Extract<PhrasingContent, { type: "footnoteReference" }>,
  context: Context,
  inCell: boolean,
): PhrasingContent[] {
  const definition = context.footnotes.get(node.identifier);
  const label = `[^${node.label ?? node.identifier}]`;
  if (
    definition === undefined ||
    context.inlining.has(node.identifier) ||
    !definition.children.every((child) => child.type === "paragraph")
  ) {
    record(context, lineOf(node), "footnoteReference", "written as text");
    return [text(label)];
  }
  if (!spend(context, sizeOf(definition, context))) {
    record(context, lineOf(node), "footnoteReference", LEFT_AS_TEXT);
    return [text(label)];
  }
  record(context, lineOf(node), "footnoteReference", "written inline");
  context.consumed.push(definition);
  const content = definition.children.flatMap((child, index) => {
    const copy = structuredClone((child as Paragraph).children);
    walk({ type: "paragraph", children: copy }, (inner) => {
      if (inner.type === "text") inner.value = inner.value.replace(/\s*\n\s*/g, " ");
    });
    return index === 0 ? copy : [text(" "), ...copy];
  });
  context.inlining.add(node.identifier);
  const repaired = repairInline(content, context, inCell);
  context.inlining.delete(node.identifier);
  return [text(" ("), ...repaired, text(")")];
}

function repairInline(
  nodes: readonly PhrasingContent[],
  context: Context,
  inCell: boolean,
): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  let keyPairs: Map<number, number> | undefined;
  for (let i = 0; i < nodes.length; i++) {
    let node = nodes[i]!;

    if (node.type === "linkReference" || node.type === "imageReference") {
      const definition = context.definitions.get(node.identifier);
      if (definition?.type === "definition") {
        context.used.add(definition);
        const { url, title } = definition;
        const copies = node.type === "linkReference" ? leavesOf(node) : 1;
        const cost = (url.length + (title?.length ?? 0)) * copies;
        if (unsafeScheme(url) === null && !spend(context, cost)) {
          record(context, lineOf(node), node.type, LEFT_AS_TEXT);
          out.push(...referenceAsText(node, context, inCell));
          continue;
        }
        context.consumed.push(definition);
        record(context, lineOf(node), node.type, "written inline");
        node =
          node.type === "linkReference"
            ? { type: "link", url, title, children: node.children, position: node.position }
            : { type: "image", url, title, alt: node.alt, position: node.position };
      }
    }

    switch (node.type) {
      case "emphasis":
      case "strong":
      case "delete":
      case "link":
        node.children = repairInline(node.children, context, inCell);
        if (node.type === "link") {
          const refused = withoutUnsafeUrl(node, context);
          if (refused !== null) {
            out.push(...refused);
            break;
          }
        }
        out.push(...pullCodeOut(node, context));
        break;
      case "image":
        out.push(...(withoutUnsafeUrl(node, context) ?? [node]));
        break;
      case "footnoteReference":
        out.push(...inlineFootnote(node, context, inCell));
        break;
      case "html": {
        const line = lineOf(node);
        if (node.value.startsWith("<!--")) {
          record(context, line, "htmlComment", "removed");
          break;
        }
        const tag = parseTag(node.value);
        if (tag === null) {
          out.push(node);
        } else if (!isMarkup(tag, context.tags)) {
          record(context, line, "html", "escaped as text");
          out.push(text(node.value));
        } else if (tag.name === "br") {
          record(context, line, "html:br", inCell ? "made a space" : "made a line break");
          const previous = out[out.length - 1];
          if (previous?.type === "text") {
            out[out.length - 1] = { ...previous, value: previous.value.replace(/\n$/, "") };
          }
          out.push(inCell ? text(" ") : { type: "break" });
        } else if (tag.name === "img") {
          const image: Image = {
            type: "image",
            url: attribute(tag, "src")!,
            alt: attribute(tag, "alt") ?? "",
            title: attribute(tag, "title") ?? null,
            position: node.position,
          };
          const refused = withoutUnsafeUrl(image, context);
          if (refused === null) record(context, line, "html:img", "made an image");
          out.push(...(refused ?? [image]));
        } else if (tag.name === "kbd") {
          keyPairs ??= pairsOf(nodes, "kbd");
          const end = keyPairs.get(i);
          if (end === undefined) {
            out.push(node);
            break;
          }
          const inner = repairInline(nodes.slice(i + 1, end), context, inCell);
          if (inner.every((child) => child.type === "text" || child.type === "inlineCode")) {
            const value = plainText(inner)
              .replace(/\s*\n\s*/g, " ")
              .trim();
            record(context, line, "html:kbd", value ? "made inline code" : "removed the tags");
            if (value) out.push({ type: "inlineCode", value, position: node.position });
          } else {
            record(context, line, "html:kbd", "removed the tags");
            out.push(...inner);
          }
          i = end;
        } else {
          out.push(node);
        }
        break;
      }
      case "text":
        out.push(
          out[out.length - 1]?.type === "break"
            ? { ...node, value: node.value.replace(/^\n/, "") }
            : node,
        );
        break;
      default:
        out.push(node);
    }
  }
  return out;
}

function trimSegment(nodes: PhrasingContent[]): PhrasingContent[] {
  const blank = (node: PhrasingContent | undefined) =>
    node?.type === "break" || (node?.type === "text" && node.value.trim() === "");
  let start = 0;
  let end = nodes.length;
  while (start < end && blank(nodes[start])) start++;
  while (end > start && blank(nodes[end - 1])) end--;
  const kept = nodes.slice(start, end);
  const first = kept[0];
  if (first?.type === "text") kept[0] = { ...first, value: first.value.trimStart() };
  const last = kept[kept.length - 1];
  if (last?.type === "text") kept[kept.length - 1] = { ...last, value: last.value.trimEnd() };
  return kept;
}

function summaryContent(nodes: readonly PhrasingContent[], context: Context): PhrasingContent[] {
  const links = pairsOf(nodes, "a");
  const out: PhrasingContent[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const tag = tagOf(node);
    const end = links.get(i);
    const url = tag && end !== undefined ? attribute(tag, "href") : undefined;
    if (url) {
      const inner = summaryContent(nodes.slice(i + 1, end), context);
      const link: Link = {
        type: "link",
        url,
        title: attribute(tag!, "title") ?? null,
        children: inner.length > 0 ? inner : [text(url)],
        position: node.position,
      };
      out.push(...(withoutUnsafeUrl(link, context) ?? pullCodeOut(link, context)));
      i = end!;
    } else if (
      node.type !== "html" ||
      (!tag?.closing && URL_ATTRIBUTE.test(tag?.attributes ?? ""))
    ) {
      out.push(node);
    }
  }
  return out;
}

function splitDetails(paragraph: Paragraph, context: Context): RootContent[] {
  const nodes = paragraph.children;
  const out: RootContent[] = [];
  let segment: PhrasingContent[] = [];
  let split = false;
  const summaries = pairsOf(nodes, "summary");
  const flush = () => {
    const children = trimSegment(segment);
    if (children.length > 0) {
      out.push({ type: "paragraph", children, position: paragraph.position });
    }
    segment = [];
  };

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const tag = tagOf(node);
    if (tag?.name !== "details" && tag?.name !== "summary") {
      segment.push(node);
      continue;
    }
    split = true;
    flush();
    if (tag.name === "details") {
      if (!tag.closing) record(context, lineOf(node), "html:details", "removed the tags");
      continue;
    }
    const end = summaries.get(i);
    if (end === undefined) continue;
    const title = trimSegment(summaryContent(nodes.slice(i + 1, end), context));
    const oneLine = title.map((child) =>
      child.type === "break"
        ? text(" ")
        : child.type === "text"
          ? { ...child, value: child.value.replace(/\s*\n\s*/g, " ") }
          : child,
    );
    const empty = oneLine.length === 0;
    record(context, lineOf(node), "html:summary", empty ? "removed the tags" : "made a heading");
    if (!empty) {
      out.push({ type: "heading", depth: 3, children: oneLine, position: paragraph.position });
    }
    i = end;
  }
  if (!split) return [paragraph];
  flush();
  return out;
}

function repairTable(table: Table, context: Context): Table {
  if (table.align?.some((align) => align !== null)) {
    record(context, lineOf(table), "tableAlign", "dropped the alignment");
    table.align = table.align.map(() => null);
  }
  for (const row of table.children) {
    for (const cell of row.children) cell.children = repairInline(cell.children, context, true);
  }
  const header = table.children[0]!.children;
  const widest = table.children.reduce((max, row) => Math.max(max, row.children.length), 0);
  const added = (widest - header.length) * table.children.length;
  if (added > 0 && spend(context, added * ADDED_CELL_COST)) {
    const row = table.children.find((candidate) => candidate.children.length > header.length)!;
    record(context, lineOf(row), "tableExtraCell", "added header cells");
    while (header.length < widest) header.push({ type: "tableCell", children: [] });
  }
  return table;
}

function splitList(list: List, context: Context): List[] {
  for (const item of list.children) item.children = repairBlocks(item.children, context) as never;
  const checked = list.children.map((item) => typeof item.checked === "boolean");
  if (list.ordered || checked.every(Boolean) || !checked.some(Boolean)) return [list];
  const runs: List["children"][] = [];
  list.children.forEach((item, index) => {
    if (index === 0 || checked[index] !== checked[index - 1]) runs.push([]);
    runs[runs.length - 1]!.push(item);
  });
  record(context, lineOf(list), "taskListMixed", `split into ${runs.length} lists`);
  return runs.map((children) => ({ ...list, children }));
}

function repairCallout(callout: CalloutMdastNode, context: Context): RootContent[] {
  const children = repairBlocks(callout.children as RootContent[], context);
  if (callout.markupLine === undefined) {
    const upper = callout.kind.toUpperCase();
    const known = CALLOUT_KINDS.some((kind) => kind.toUpperCase() === upper);
    const kind = known ? upper : upper === "INFO" ? "NOTE" : callout.kind;
    if (kind !== callout.kind) {
      record(
        context,
        lineOf(callout),
        `callout:${callout.kind}`,
        known ? "upper-cased" : "changed to NOTE",
      );
      callout.kind = kind;
    }
  }
  const tables = children.filter((child) => child.type === "table");
  for (const table of tables) {
    record(context, lineOf(table), "tableInCallout", "moved below the callout");
  }
  callout.children = children.filter((child) => child.type !== "table") as never;
  return [callout, ...tables];
}

function repairHeading(heading: Heading, context: Context): RootContent[] {
  const [only] = heading.children;
  const value = only?.type === "text" ? only.value : "";
  const id = value.startsWith(context.marker) ? Number(value.slice(1, -1)) : Number.NaN;
  const masked = context.masked[id];
  if (masked === undefined || masked.offset !== heading.position?.start.offset) {
    heading.children = repairInline(heading.children, context, true);
    return [heading];
  }
  if (masked.html === null) {
    for (let i = 0; i < masked.comments; i++) {
      record(context, lineOf(heading), "htmlComment", "removed");
    }
    return [];
  }
  record(context, lineOf(heading), "html", KEPT_AS_CODE);
  return [codeBlock(masked.html)];
}

function repairNode(node: RootContent, context: Context): RootContent[] {
  switch (node.type) {
    case "paragraph": {
      const hadHtml = node.children.some((child) => child.type === "html");
      node.children = repairInline(node.children, context, false);
      if (hadHtml) node.children = trimSegment(node.children);
      return node.children.length === 0 ? [] : splitDetails(node, context);
    }
    case "heading":
      return repairHeading(node, context);
    case "table":
      return [repairTable(node, context)];
    case "list":
      return splitList(node, context);
    case "blockquote":
      node.children = repairBlocks(node.children, context) as never;
      return [node];
    case "callout":
      return repairCallout(node as CalloutMdastNode, context);
    default:
      return [node];
  }
}

const codeBlock = (value: string): Code => ({ type: "code", lang: null, value });

function originalText(node: Nodes, context: Context): string {
  const { start, end } = node.position!;
  const indent = start.column - 1;
  return context.lines
    .slice(start.line - 2, end.line - 1)
    .map((line, index) => {
      if (index === 0) return line.slice(indent);
      return /^[ \t>]*$/.test(line.slice(0, indent)) ? line.slice(indent) : line;
    })
    .join("\n");
}

function refusedConstruct(node: RootContent): string | null {
  try {
    mdastToProsemirrorBlocks([node]);
    return null;
  } catch (error) {
    if (error instanceof UnsupportedMarkdownError) return error.construct;
    throw error;
  }
}

function repairBlocks(nodes: readonly RootContent[], context: Context): RootContent[] {
  return nodes.flatMap((node) => {
    if (context.used.has(node)) return [];
    const recorded = context.repairs.length;
    const consumed = context.consumed.length;
    const printed = context.printed.size;
    const repaired = repairNode(node, context);
    const construct = repaired.map(refusedConstruct).find((refused) => refused !== null);
    if (construct === undefined) return repaired;
    context.repairs.length = recorded;
    record(context, lineOf(node), construct!, KEPT_AS_CODE);
    for (const inner of [...context.printed].slice(printed)) context.printed.delete(inner);
    const definitions = [...new Set(context.consumed.slice(consumed))].filter(
      (definition) => !context.printed.has(definition),
    );
    for (const definition of definitions) context.printed.add(definition);
    return [codeBlock(originalTexts([node, ...definitions], context))];
  });
}

const originalTexts = (nodes: readonly Nodes[], context: Context): string =>
  nodes.map((node) => originalText(node, context)).join("\n\n");

// Without this a definition cited only over the size limit is lost: docs/features/linear-importer.md
function unwrittenDefinitions(context: Context): RootContent[] {
  const written = new Set(context.consumed);
  const unwritten = [...context.used].filter((definition) => !written.has(definition));
  if (unwritten.length === 0) return [];
  unwritten.sort((a, b) => lineOf(a) - lineOf(b));
  return [codeBlock(originalTexts(unwritten, context))];
}

function markUsed(node: Nodes, context: Context): void {
  if (node.type === "footnoteDefinition" && !context.used.has(node)) return;
  if (node.type === "linkReference" || node.type === "imageReference") {
    const definition = context.definitions.get(node.identifier);
    if (definition !== undefined) context.used.add(definition);
  }
  if (node.type === "footnoteReference") {
    const footnote = context.footnotes.get(node.identifier);
    const simple = footnote?.children.every((child) => child.type === "paragraph");
    if (footnote && simple && !context.used.has(footnote)) {
      context.used.add(footnote);
      markUsed(footnote, context);
    }
  }
  if ("children" in node) {
    for (const child of node.children as Nodes[]) markUsed(child, context);
  }
}

const doc = (content: Block[]): ProseDoc => ({
  type: "doc",
  content: content.length > 0 ? content : [{ type: "paragraph" }],
});

function repairTree(tree: Root, source: string, lines: string[]): [ProseDoc, Repair[]] {
  const context: Context = {
    lines,
    consumed: [],
    printed: new Set(),
    budget: 2 * source.length + SPARE_BUDGET,
    sizes: new Map(),
    marker: unusedMarker(source),
    tags: collectTags(tree),
    definitions: new Map(),
    footnotes: new Map(),
    used: new Set(),
    masked: [],
    pulledOut: new WeakSet(),
    inlining: new Set(),
    repairs: [],
  };

  const htmlBlocks: Html[] = [];
  walk(tree, (node, parent) => {
    if (node.type === "html" && parent && FLOW_PARENTS.has(parent.type)) htmlBlocks.push(node);
  });
  const repairable =
    htmlBlocks.length === 0
      ? tree
      : parseMarkdownTree(maskBlocks(source, htmlBlocks, context), { htmlBlocks: false });

  restoreTokens(repairable, context);
  walk(repairable, (node) => {
    if (node.type === "definition" && !context.definitions.has(node.identifier)) {
      context.definitions.set(node.identifier, node);
    }
    if (node.type === "footnoteDefinition" && !context.footnotes.has(node.identifier)) {
      context.footnotes.set(node.identifier, node);
    }
  });
  markUsed(repairable, context);

  const blocks = repairBlocks(repairable.children, context);
  const content = [...blocks, ...unwrittenDefinitions(context)].flatMap((node) =>
    mdastToProsemirrorBlocks([node]),
  );
  return [doc(content), context.repairs.sort((a, b) => a.line - b.line)];
}

// Keep the message out: docs/features/linear-importer.md#markdown-repairs, it can quote the description.
function failureReason(error: unknown): string {
  if (error instanceof UnsupportedMarkdownError) {
    return `${error.name}: ${error.construct.split(":")[0]}`;
  }
  return error instanceof Error ? error.name : typeof error;
}

export function repairMarkdown(markdown: string): { content: ProseDoc; repairs: Repair[] } {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  // Keep the leading newline: docs/features/linear-importer.md
  const source = `\n${normalized}`;
  try {
    const tree = parseMarkdownTree(source);
    if (!hasUnsafeUrl(tree)) {
      try {
        return { content: doc(mdastToProsemirrorBlocks(tree.children)), repairs: [] };
      } catch (error) {
        if (!(error instanceof UnsupportedMarkdownError)) throw error;
      }
    }
    const [content, repairs] = repairTree(tree, source, normalized.split("\n"));
    return { content, repairs };
  } catch (error) {
    return {
      content: doc([{ type: "codeBlock", content: [{ type: "text", text: normalized }] }]),
      repairs: [
        {
          line: 1,
          construct: "conversionError",
          action: KEPT_AS_CODE,
          reason: failureReason(error),
        },
      ],
    };
  }
}
