/**
 * A long description of the kind that was migrated from Claude: headings, paragraphs, nested
 * lists, inline code, a code block and very long URLs. Used by the `reading-*` harness routes.
 */
type Node = Record<string, unknown>;
const t = (text: string, marks?: Node[]): Node => ({
  type: "text",
  text,
  ...(marks ? { marks } : {}),
});
const link = (text: string, href: string): Node => t(text, [{ type: "link", attrs: { href } }]);
const code = (text: string): Node => t(text, [{ type: "code" }]);
const p = (...content: Node[]): Node => ({ type: "paragraph", content });
const h = (level: number, text: string): Node => ({
  type: "heading",
  attrs: { level },
  content: [t(text)],
});
const li = (...content: Node[]): Node => ({ type: "listItem", content });
const ul = (...items: Node[]): Node => ({ type: "bulletList", content: items });
const ol = (...items: Node[]): Node => ({ type: "orderedList", content: items });

const LONG_URL =
  "https://linear.app/niway/issue/NIW2-982/rumik-one-reading-typography-for-issue-descriptions-and-doc-bodies?utm_source=migration&utm_medium=claude&utm_campaign=long-descriptions-with-very-long-links";

export const LONG_DOC: Node = {
  type: "doc",
  content: [
    h(1, "Sync engine: tiered replication"),
    p(
      t(
        "The replica downloads the scopes a member can read, and the server stays the authority. This note explains how a write travels from the webview to Convex and back, so that anyone reviewing the sync code can follow the same path. See ",
      ),
      link("the sync design", LONG_URL),
      t(" for the full history, and "),
      code("docs/features/sync.md"),
      t(" for the current behavior."),
    ),
    h(2, "Why a second look at the queue"),
    p(
      t(
        "A write is first applied to the local SQLite replica, so the screen answers at once. It is then added to the outbox with the revision it was based on. When the server accepts it the row keeps its value; when the server refuses it, the row is rolled back and the member sees the reason. This is the same flow for issues, drafts and documents, which is why the engine is shared.",
      ),
    ),
    p(
      t("Long paths and tokens must not widen the page: "),
      code("packages/web-ui/src/components/rumik/description-editor-view.tsx"),
      t(
        " and https://example.com/a/very/long/path/that/keeps/going/and/going/with-query?token=abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz0123456789",
      ),
    ),
    h(3, "What the outbox keeps"),
    ul(
      li(
        p(t("The scope and the logical id of the row that changed.")),
        ul(li(p(t("A new row also keeps its fractional index.")))),
        li(p(t("A removal keeps only the id."))),
      ),
      li(p(t("The revision the write was based on, so a conflict is detected on the server."))),
      li(p(t("A client timestamp, used only to order two writes of the same row."))),
    ),
    h(3, "Steps to reproduce a stuck write"),
    ol(
      li(p(t("Turn the network off and edit the title of an issue."))),
      li(
        p(
          t("Turn it on and watch the sync badge move from "),
          code("pending"),
          t(" to "),
          code("synced"),
          t("."),
        ),
      ),
      li(p(t("If it stays pending for more than a minute, open the Offline conflict tab."))),
    ),
    h(4, "Notes"),
    p(
      t(
        "Anything that is not on this list is out of scope for the first release. The rejected alternatives and the signals that would reopen each decision are in the feature doc, next to the decision they belong to.",
      ),
    ),
    {
      type: "codeBlock",
      attrs: { language: "ts" },
      content: [t("const write = await outbox.enqueue({ scope, id, patch, baseRev });")],
    },
    p(
      t("Last, "),
      link("a short link", "https://example.com"),
      t(" next to plain text, so the link style can be judged against the body."),
    ),
  ],
};
