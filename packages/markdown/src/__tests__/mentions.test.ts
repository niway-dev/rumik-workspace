import { describe, expect, it } from "vitest";
import { editorSchema, markdownToProsemirror, prosemirrorToMarkdown } from "../index";
import {
  classifyMentionHref,
  extractMentions,
  isMentionHref,
  MENTION_HOST,
  mentionHref,
  mentionLabel,
  mentionTextNode,
  NEUTRAL_MENTION_LABEL,
  neutralizeMentionLabels,
  resolveMention,
  rewriteMentionLabels,
  UNAVAILABLE_MENTION_NAME,
  type MentionDirectory,
} from "../mentions";

type Json = {
  type?: string;
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: Json[];
  attrs?: Record<string, unknown>;
};

const ANA_1 = "m_ana_one";
const ANA_2 = "m_ana_two";

function mentionNode(memberId: string, name: string): Json {
  return {
    type: "text",
    text: mentionLabel(name),
    marks: [{ type: "link", attrs: { href: mentionHref(memberId), title: null } }],
  };
}

const para = (...content: Json[]): Json => ({ type: "paragraph", content });
const docOf = (...blocks: Json[]) => ({ type: "doc", content: blocks });
const toMarkdown = (doc: Json) => prosemirrorToMarkdown({ frontmatter: null, content: doc });
const fromMarkdown = (md: string) => markdownToProsemirror(md).content as Json;

const directoryOf =
  (members: Record<string, string>): MentionDirectory =>
  (id) =>
    members[id] === undefined ? undefined : { name: members[id]! };

describe("the mention link format", () => {
  it("is an https link under a reserved host that never resolves", () => {
    expect(mentionHref(ANA_1)).toBe(`https://${MENTION_HOST}/v1/member/m_ana_one`);
    expect(MENTION_HOST.endsWith(".invalid")).toBe(true);
    expect(classifyMentionHref(mentionHref(ANA_1))).toEqual({
      kind: "mention",
      version: 1,
      memberId: ANA_1,
    });
  });

  it("refuses an id the format cannot carry", () => {
    for (const id of ["", "a/b", "a b", "a?x", "ana@x", "é", "x".repeat(65)]) {
      expect(() => mentionHref(id)).toThrow(RangeError);
    }
  });

  it("is strict about what counts as version 1", () => {
    const base = mentionHref(ANA_1);
    for (const href of [
      `${base}?x=1`,
      `${base}#top`,
      `${base}/`,
      `${base}/extra`,
      "https://mention.rumik.invalid:8443/v1/member/m1",
      "https://user@mention.rumik.invalid/v1/member/m1",
      "https://mention.rumik.invalid/v2/member/m1",
      "https://mention.rumik.invalid/v1/team/m1",
      "https://mention.rumik.invalid/v1/member/",
    ]) {
      expect(classifyMentionHref(href).kind, href).toBe("unsupported");
    }
    for (const href of [
      "http://mention.rumik.invalid/v1/member/m1",
      "https://rumik.invalid/v1/member/m1",
      "https://example.com/v1/member/m1",
      "not a url",
      "mailto:ana@example.com",
    ]) {
      expect(classifyMentionHref(href).kind, href).toBe("none");
    }
    expect(isMentionHref("https://mention.rumik.invalid/v9/anything")).toBe(true);
    expect(isMentionHref("https://example.com/")).toBe(false);
  });

  it("makes a label from a name without control, bidi or empty content", () => {
    expect(mentionLabel("Ana")).toBe("@Ana");
    expect(mentionLabel("  Ana\n  María ‮gnp.exe ")).toBe("@Ana María gnp.exe");
    expect(mentionLabel("@@Ana")).toBe("@Ana");
    expect(mentionLabel("   ")).toBe("@member");
    expect(Array.from(mentionLabel("x".repeat(500))).length).toBe(81);
  });
});

describe("real Markdown round trips", () => {
  const BODY = docOf(
    para(
      { type: "text", text: "Ask " },
      mentionNode(ANA_1, "Ana"),
      { type: "text", text: " or " },
      mentionNode(ANA_2, "Ana"),
      { type: "text", text: ", then @Ana." },
    ),
  );

  it("writes a plain Markdown link and keeps two Anas distinct through export and reimport", () => {
    const markdown = toMarkdown(BODY);
    expect(markdown).toContain(`[@Ana](${mentionHref(ANA_1)})`);
    expect(markdown).toContain(`[@Ana](${mentionHref(ANA_2)})`);

    const reimported = fromMarkdown(markdown);
    expect(extractMentions(reimported)).toEqual([
      { kind: "member", memberId: ANA_1, label: "@Ana", occurrences: 1 },
      { kind: "member", memberId: ANA_2, label: "@Ana", occurrences: 1 },
    ]);
    // Stable: a second export of the reimport is the same text.
    expect(toMarkdown(reimported)).toBe(markdown);
  });

  it("introduces no schema node: the reimported document is valid on the shared schema", () => {
    expect(Object.keys(editorSchema.nodes)).not.toContain("mention");
    const reimported = fromMarkdown(toMarkdown(BODY));
    expect(() => editorSchema.nodeFromJSON(reimported).check()).not.toThrow();
  });

  it("does not turn a plain @Ana into a mention", () => {
    const reimported = fromMarkdown("Ping @Ana about it.\n");
    expect(extractMentions(reimported)).toEqual([]);
    expect(toMarkdown(reimported)).toBe("Ping @Ana about it.\n");
  });

  it("round-trips names with Markdown syntax, accents and emoji", () => {
    const names = [
      "A*na_",
      "[Ana](x)",
      "Ana <b>",
      "`Ana`",
      "María-José O'Brien",
      "Ana 🌿",
      "~~Ana~~",
    ];
    names.forEach((name, i) => {
      const id = `m${i}`;
      const markdown = toMarkdown(docOf(para(mentionNode(id, name))));
      const found = extractMentions(fromMarkdown(markdown));
      expect(found, name).toEqual([
        { kind: "member", memberId: id, label: mentionLabel(name), occurrences: 1 },
      ]);
    });
  });

  it("keeps a mention inside bold, a list item, a table cell and a heading", () => {
    const md = [
      `# Owner [@Ana](${mentionHref(ANA_1)})`,
      "",
      `- **[@Ana](${mentionHref(ANA_2)})**`,
      "",
      "| who |",
      "| --- |",
      `| [@Ana](${mentionHref(ANA_1)}) |`,
      "",
    ].join("\n");
    const found = extractMentions(fromMarkdown(md));
    expect(found.map((m) => (m.kind === "member" ? m.memberId : "?"))).toEqual([ANA_1, ANA_2]);
    expect(found[0]).toMatchObject({ occurrences: 2 });
  });

  it("reads a mention typed by hand as the same thing, and ignores one in a code span", () => {
    const md = `[x](${mentionHref(ANA_1)}) and \`[@Ana](${mentionHref(ANA_2)})\`\n`;
    expect(extractMentions(fromMarkdown(md)).map((m) => m.kind === "member" && m.memberId)).toEqual(
      [ANA_1],
    );
  });
});

describe("what a reader sees", () => {
  const writer = directoryOf({ [ANA_1]: "Ana Ruiz", [ANA_2]: "Ana Torres" });

  it("shows the current name and ignores the stored label", () => {
    const stored = fromMarkdown(toMarkdown(docOf(para(mentionNode(ANA_1, "Ana Ruiz")))));
    const renamed = directoryOf({ [ANA_1]: "Ana Ruiz-Vega" });
    const view = rewriteMentionLabels(stored, renamed);
    expect(extractMentions(view)[0]).toMatchObject({ memberId: ANA_1, label: "@Ana Ruiz-Vega" });
    // Same member id after the rename: the link did not change, only its text.
    expect(toMarkdown(view)).toContain(`](${mentionHref(ANA_1)})`);
  });

  it("cannot be impersonated by a forged label", () => {
    const forged = fromMarkdown(`[@Ana Torres](${mentionHref(ANA_1)})\n`);
    const view = rewriteMentionLabels(forged, writer);
    expect(extractMentions(view)[0]).toMatchObject({ memberId: ANA_1, label: "@Ana Ruiz" });
  });

  it("gives a missing member and a member the reader may not see the very same neutral result", () => {
    const reader = directoryOf({ [ANA_2]: "Ana Torres" }); // ANA_1 is hidden or revoked
    const hidden = resolveMention(mentionHref(ANA_1), reader);
    const missing = resolveMention(mentionHref("never_existed"), reader);
    const unknownVersion = resolveMention("https://mention.rumik.invalid/v2/person/x", reader);
    const notAMention = resolveMention("https://example.com/", reader);
    expect(hidden).toEqual({ status: "unavailable", label: `@${UNAVAILABLE_MENTION_NAME}` });
    expect(missing).toEqual(hidden);
    expect(unknownVersion).toEqual(hidden);
    expect(notAMention).toEqual(hidden);
    expect(JSON.stringify(hidden)).not.toContain("Ana");
  });

  it("replaces a snapshot the reader may not see, in the document and in its export", () => {
    const stored = fromMarkdown(
      toMarkdown(docOf(para(mentionNode(ANA_1, "Private Person"), { type: "text", text: " hi" }))),
    );
    const view = rewriteMentionLabels(stored, directoryOf({}));
    const markdown = toMarkdown(view);
    expect(markdown).not.toContain("Private Person");
    expect(markdown).toContain(`[@${UNAVAILABLE_MENTION_NAME}](${mentionHref(ANA_1)})`);
    // Round trip of the projection is stable and still identifies the same id.
    expect(extractMentions(fromMarkdown(markdown))[0]).toMatchObject({ memberId: ANA_1 });
  });

  it("keeps a stored snapshot for the writer when asked to", () => {
    const stored = fromMarkdown(
      `[@Old Name](${mentionHref(ANA_1)}) [@Gone](${mentionHref("x")})\n`,
    );
    const view = rewriteMentionLabels(stored, directoryOf({ [ANA_1]: "New Name" }), {
      unavailable: "keep",
    });
    expect(toMarkdown(view)).toBe(
      `[@New Name](${mentionHref(ANA_1)}) [@Gone](${mentionHref("x")})\n`,
    );
  });

  it("collapses a mention the writer partly bolded into one label", () => {
    const stored = fromMarkdown(
      `[@A](${mentionHref(ANA_1)})[**na**](${mentionHref(ANA_1)}) text\n`,
    );
    const view = rewriteMentionLabels(stored, writer);
    expect(extractMentions(view)).toEqual([
      { kind: "member", memberId: ANA_1, label: "@Ana Ruiz", occurrences: 1 },
    ]);
  });

  it("leaves a document without mentions byte-identical", () => {
    const doc = fromMarkdown("# Title\n\nPlain [link](https://example.com) and @Ana.\n");
    expect(rewriteMentionLabels(doc, writer)).toEqual(doc);
  });
});

describe("the stored form is neutral", () => {
  it("builds a mention node with the neutral label and the versioned link, never a name", () => {
    const node = mentionTextNode(ANA_1);
    expect(node).toEqual({
      type: "text",
      text: "@member",
      marks: [{ type: "link", attrs: { href: mentionHref(ANA_1) } }],
    });
    expect(NEUTRAL_MENTION_LABEL).toBe("@member");
    expect(() => mentionTextNode("not an id")).toThrow(RangeError);
  });

  it("exports and reimports without any name, and keeps the id", () => {
    const markdown = toMarkdown(docOf(para({ type: "text", text: "Hi " }, mentionTextNode(ANA_1))));
    expect(markdown).toBe(`Hi [@member](${mentionHref(ANA_1)})\n`);
    expect(extractMentions(fromMarkdown(markdown))).toEqual([
      { kind: "member", memberId: ANA_1, label: "@member", occurrences: 1 },
    ]);
    expect(toMarkdown(fromMarkdown(markdown))).toBe(markdown);
  });

  it("clears a name stored by an older client or typed by hand, in every position", () => {
    const old = fromMarkdown(
      `**[@Private Person](${mentionHref(ANA_1)})** and [@A](${mentionHref(ANA_2)})[**na**](${mentionHref(ANA_2)}) and [@Ghost](https://mention.rumik.invalid/v9/x)\n`,
    );
    const clean = neutralizeMentionLabels(old);
    const markdown = toMarkdown(clean);
    expect(markdown).not.toMatch(/Private|Ghost|Ana/);
    expect(
      extractMentions(clean).map((m) => (m.kind === "member" ? m.memberId : "unsupported")),
    ).toEqual([ANA_1, ANA_2, "unsupported"]);
    expect(toMarkdown(neutralizeMentionLabels(clean))).toBe(markdown);
  });

  it("leaves a body with neutral mentions and no mentions equal, and does not touch code", () => {
    const body = fromMarkdown(
      `Plain @Ana [site](https://example.com) \`[@x](${mentionHref(ANA_1)})\` [@member](${mentionHref(ANA_1)})\n`,
    );
    expect(neutralizeMentionLabels(body)).toEqual(body);
  });

  it("passes a malformed body through instead of throwing", () => {
    const body = {
      type: "doc",
      content: [
        null,
        7,
        { type: "text", text: "x", marks: "link" },
        { type: "text", text: "y", marks: [null, { type: "link" }] },
        { type: "paragraph", content: [null, { type: "text", text: "z", marks: {} }] },
      ],
    };
    expect(() => neutralizeMentionLabels(body)).not.toThrow();
    expect(neutralizeMentionLabels(body)).toEqual(body);
  });

  it("does not mutate its input", () => {
    const old = fromMarkdown(`[@Private Person](${mentionHref(ANA_1)})\n`);
    const before = structuredClone(old);
    neutralizeMentionLabels(old);
    expect(old).toEqual(before);
  });
});
