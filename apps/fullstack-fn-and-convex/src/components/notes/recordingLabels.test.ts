import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The body of `recordingLabels`, from its translator types on, as written in a source file. */
const bodyOf = (path: string): string => {
  const source = readFileSync(resolve(__dirname, path), "utf8");
  return source.slice(source.indexOf("type Translate = "));
};

describe("recordingLabels", () => {
  it("asks the catalog for the same words as the desktop's labels", () => {
    expect(bodyOf("./recording-labels.ts")).toBe(
      bodyOf("../../../../desktop-tauri/src/features/notes/note-recording.ts"),
    );
  });
});
