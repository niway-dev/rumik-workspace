import { mergeDocuments } from "@rumik/domain/docs";
import { editorSchema, markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import { docDiffTransform } from "@rumik/markdown/schema";
import { undo as historyUndo } from "@tiptap/pm/history";
import { Node } from "@tiptap/pm/model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planBlockMove } from "./block-move";
import {
  convergedTexts,
  createClient,
  createServer,
  createSoloPort,
  markdownOf,
  quiesce,
  serverApi,
  textsOf,
  type Json,
} from "./block-move-harness";
import { attachDocCollab } from "./doc-collab-session";

/**
 * Execution order step 1 (the regression baseline) and the solo -> live half of step 4. The
 * fixture holds what the spec lists: duplicate one-line paragraphs, nested tasks, links, headings
 * and a table. Nothing here moves a block except the last two groups: the rest records what the
 * editor does today, so a later change that alters it fails here first.
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

export const FIXTURE_MARKDOWN = `# Release notes

Same line

Same line

Same line

## Checklist

- [ ] first
  - [x] nested done
    - [ ] deeper

See [the spec](https://example.com/spec) and [[Plan]].

| Name | Role   |
| ---- | ------ |
| Ana  | Admin  |
| Bo   | Member |
`;

/** The JSON the editor stores: the parsed Markdown with every schema default written out. */
const fixtureJson = (): Json =>
  Node.fromJSON(editorSchema, markdownToProsemirror(FIXTURE_MARKDOWN).content).toJSON() as Json;
const fixtureNode = () => Node.fromJSON(editorSchema, fixtureJson());

describe("the fixture as the editor holds it today", () => {
  it("has the blocks the spec asks for, in this order", () => {
    const doc = fixtureNode();
    expect(Array.from({ length: doc.childCount }, (_, i) => doc.child(i).type.name)).toEqual([
      "heading",
      "paragraph",
      "paragraph",
      "paragraph",
      "heading",
      "taskList",
      "paragraph",
      "table",
    ]);
    // Three paragraphs read the same: only their position tells them apart.
    expect(textsOf(doc).slice(1, 4)).toEqual(["Same line", "Same line", "Same line"]);
  });

  it("writes canonical Markdown, and writing it twice changes nothing", () => {
    const once = markdownOf(fixtureNode());
    expect(once).toBe(FIXTURE_MARKDOWN);
    const again = markdownOf(Node.fromJSON(editorSchema, markdownToProsemirror(once).content));
    expect(again).toBe(once);
  });

  it("is not migrated by loading it: JSON -> node -> JSON is the same JSON", () => {
    const json = fixtureJson();
    const node = Node.fromJSON(editorSchema, json);
    node.check();
    expect(node.toJSON()).toEqual(json);
    expect(docDiffTransform(node, Node.fromJSON(editorSchema, node.toJSON()))).toBeNull();
  });
});

describe("open and close without editing", () => {
  it("sends no step, no snapshot and no merge, and leaves the document untouched", async () => {
    const server = createServer(fixtureJson());
    const api = serverApi(server);
    const submitSnapshot = vi.spyOn(api, "submitSnapshot");
    const submitSteps = vi.spyOn(api, "submitSteps");
    const mergeIncoming = vi.spyOn(api, "mergeIncoming");
    const solo = createSoloPort({ local: fixtureJson(), loaded: fixtureJson() });
    const onDiverged = vi.fn();
    const session = await attachDocCollab({
      api,
      port: solo.port,
      onDiverged,
      onFailure: (error) => {
        throw error as Error;
      },
    });
    expect(session.hasUnsynced()).toBe(false);
    expect(await session.flush()).toBe("clean");
    await vi.advanceTimersByTimeAsync(30_000);
    session.detach();

    expect(solo.state().doc.toJSON()).toEqual(fixtureJson());
    expect(server.log).toHaveLength(0); // zero new revisions: the log never grew
    expect(submitSteps).not.toHaveBeenCalled();
    expect(submitSnapshot).not.toHaveBeenCalled();
    expect(mergeIncoming).not.toHaveBeenCalled();
    expect(onDiverged).not.toHaveBeenCalled();
    expect(server.markdown()).toBe(FIXTURE_MARKDOWN);
  });

  it("opening two collaborating clients on it changes nothing either", async () => {
    const server = createServer(fixtureJson());
    const a = createClient(server, "a");
    const b = createClient(server, "b");
    await quiesce(a, b);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.log).toHaveLength(0);
    expect(a.net.submits + b.net.submits).toBe(0);
    expect(server.markdown()).toBe(FIXTURE_MARKDOWN);
    a.dispose();
    b.dispose();
  });
});

describe("undo, offline recovery and collaboration on the fixture", () => {
  it("undo with nothing typed does nothing; undo after typing restores the fixture", () => {
    const server = createServer(fixtureJson());
    const client = createClient(server, "a", { history: true });
    expect(historyUndo(client.state, () => {})).toBe(false);
    client.append(1, "!");
    expect(client.texts()[1]).toBe("Same line!");
    client.undo();
    expect(client.doc().toJSON()).toEqual(fixtureJson());
    client.dispose();
  });

  it("an offline draft with no edits merges to the same document, not a migrated one", () => {
    const result = mergeDocuments(fixtureJson(), fixtureJson(), fixtureJson());
    expect(result).toEqual({ status: "clean", content: fixtureJson() });
  });

  it("an offline edit of the second duplicate merges into the right one", () => {
    const edited = Node.fromJSON(editorSchema, fixtureJson()).toJSON() as {
      content: Array<{ content?: Array<{ text: string }> }>;
    };
    const target = edited.content[2]?.content?.[0];
    if (!target) throw new Error("fixture paragraph has no text");
    target.text = "Same line, edited offline";
    const result = mergeDocuments(fixtureJson(), edited, fixtureJson());
    expect(result.status).toBe("clean");
    if (result.status !== "clean") return;
    expect(textsOf(Node.fromJSON(editorSchema, result.content)).slice(1, 4)).toEqual([
      "Same line",
      "Same line, edited offline",
      "Same line",
    ]);
    expect(fixtureNode().childCount).toBe(8);
  });

  it("two writers on different blocks converge and the export keeps the canonical form", async () => {
    const server = createServer(fixtureJson());
    const a = createClient(server, "a");
    const b = createClient(server, "b");
    a.append(2, "!");
    b.append(6, " Thanks.");
    await quiesce(a, b);
    convergedTexts(server, a, b);
    expect(server.markdown()).toBe(
      FIXTURE_MARKDOWN.replace(
        "Same line\n\nSame line\n\nSame line",
        "Same line\n\nSame line!\n\nSame line",
      ).replace("[[Plan]].", "[[Plan]]. Thanks."),
    );
    a.dispose();
    b.dispose();
  });
});

describe("step 4: a solo move meeting live editing", () => {
  // The member moved the paragraph with the links (index 6) above the three identical lines, alone,
  // then the document went live. The three identical paragraphs sit in the blocks the move crosses.
  const MOVED_FROM = 6;
  const MOVED_TO = 1;
  const movedLocally = () => {
    const plan = planBlockMove(fixtureNode(), MOVED_FROM, MOVED_TO);
    if (!plan.ok) throw new Error(plan.reason);
    return { base: fixtureJson(), moved: plan.transform.doc.toJSON() as Json };
  };

  async function handover(headEdit: (peer: ReturnType<typeof createClient>) => Promise<void>) {
    const { base, moved } = movedLocally();
    const server = createServer(base);
    const peer = createClient(server, "peer");
    await headEdit(peer);
    peer.dispose();
    const solo = createSoloPort({ local: moved, loaded: base });
    const diverged = vi.fn();
    const session = await attachDocCollab({
      api: serverApi(server),
      port: solo.port,
      onDiverged: diverged,
      onFailure: (error) => {
        throw error as Error;
      },
    });
    const flushed = await session.flush();
    session.detach();
    return { server, solo, diverged, flushed };
  }

  const heads = (doc: Node) => textsOf(doc).map((text) => text.slice(0, 8));

  it("merges when the others edited a block the move does not touch: move and edit both survive", async () => {
    const { server, diverged, flushed } = await handover(async (peer) => {
      peer.append(0, " 2027");
      await peer.send();
    });
    expect(diverged).not.toHaveBeenCalled();
    expect(flushed).toBe("saved");
    const persisted = server.persisted();
    expect(textsOf(persisted)[0]).toBe("Release notes 2027");
    expect(heads(persisted).slice(1, 5)).toEqual(["See the ", "Same lin", "Same lin", "Same lin"]);
    expect(server.markdown()).toContain("# Release notes 2027\n\nSee [the spec]");
  });

  it("keeps the moved version as a draft when the others edited the moved block itself", async () => {
    const { server, solo, diverged } = await handover(async (peer) => {
      peer.append(MOVED_FROM, " Thanks.");
      await peer.send();
    });
    // Not silent: the member's reordered text goes to the offline-draft flow; the editor shows live text.
    expect(diverged).toHaveBeenCalledTimes(1);
    expect(heads(solo.state().doc)[MOVED_FROM]).toBe("See the ");
    expect(textsOf(server.persisted())[MOVED_FROM]).toContain("Thanks.");
  });

  it("keeps the moved version as a draft when the others deleted a block it crosses", async () => {
    const { diverged, solo } = await handover(async (peer) => {
      peer.remove(2);
      await peer.send();
    });
    expect(diverged).toHaveBeenCalledTimes(1);
    // The deleted duplicate stays deleted in the live document.
    expect(textsOf(solo.state().doc).filter((text) => text === "Same line")).toHaveLength(2);
  });

  it("round-trips the moved fixture through Markdown without migration", () => {
    const { moved } = movedLocally();
    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: moved as never });
    const reread = Node.fromJSON(editorSchema, markdownToProsemirror(markdown).content);
    expect(reread.toJSON()).toEqual(moved);
  });
});
