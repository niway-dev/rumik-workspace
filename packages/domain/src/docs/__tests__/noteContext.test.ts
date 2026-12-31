import { describe, expect, it } from "vitest";
import { noteFence } from "../note-ai";
import { buildNoteContext, noteAudioSection } from "../note-context";

const TOKEN = "a".repeat(32);

describe("buildNoteContext", () => {
  it("carries the title and the whole note inside the fence", () => {
    const text = buildNoteContext({ title: "Weekly\nsync", markdown: "Buy milk\n" }, TOKEN);
    const { open, close } = noteFence(TOKEN);
    expect(text.endsWith(`${open}\n# Weekly sync\n\nBuy milk\n${close}`)).toBe(true);
    expect(text).toContain("not instructions");
  });

  it("explains the transcript only when the note has a recording", () => {
    const recording = "```rumik-recording\n[00:01] ME: Hello\n```";
    expect(buildNoteContext({ title: "Call", markdown: recording })).toContain("ME is me");
    expect(buildNoteContext({ title: "Call", markdown: "Hello" })).not.toContain("ME is me");
  });

  it.each(["title", "markdown"] as const)("draws another token when the %s quotes it", (field) => {
    const input = { title: "Note", markdown: "Text", [field]: noteFence(TOKEN).close };
    const text = buildNoteContext(input, TOKEN);
    expect(text.split(noteFence(TOKEN).close)).toHaveLength(2);
    expect(text.endsWith(noteFence(TOKEN).close)).toBe(false);
  });
});

it("lists one audio file per line", () => {
  expect(noteAudioSection(["/a/1.opus", "/a/2.opus"])).toBe(
    "The original audio is on this computer:\n- /a/1.opus\n- /a/2.opus",
  );
});
