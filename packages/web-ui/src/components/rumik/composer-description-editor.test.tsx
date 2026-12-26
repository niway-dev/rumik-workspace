import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ComposerDescriptionEditor, isBlankDoc } from "./composer-description-editor";

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

async function typeInto(text: string) {
  const onChange = vi.fn();
  render(<ComposerDescriptionEditor onChange={onChange} />);
  const user = userEvent.setup();
  const editor = await screen.findByRole("textbox", { name: "Description" });
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  await user.click(editor);
  await user.keyboard(text);
  const last = onChange.mock.calls.at(-1)?.[0] as
    | { content: { type: string; attrs?: Record<string, unknown>; content?: unknown[] }[] }
    | null
    | undefined;
  return { user, editor, onChange, doc: last ?? null };
}

const flat = (value: unknown) => JSON.stringify(value);

describe("ComposerDescriptionEditor live Markdown", () => {
  it("# and ## make headings", async () => {
    const { doc } = await typeInto("# One{Enter}## Two{Enter}text");
    expect(doc!.content.slice(0, 3).map((node) => [node.type, node.attrs?.level])).toEqual([
      ["heading", 1],
      ["heading", 2],
      ["paragraph", undefined],
    ]);
  });

  it("- makes a bullet list", async () => {
    const bullets = await typeInto("- a{Enter}b");
    expect(bullets.doc!.content[0]!.type).toBe("bulletList");
  });

  it("- [ ] makes a task list", async () => {
    const tasks = await typeInto("- [[ ] todo");
    const first = tasks.doc!.content[0]!;
    expect(first.type).toBe("taskList");
    expect(flat(first)).toContain('"checked":false');
  });

  it("typing [ ] in a later bullet leaves the earlier bullets alone", async () => {
    const { doc } = await typeInto("- one{Enter}[[ ] two");
    expect(doc!.content[0]!.type).toBe("bulletList");
    expect(flat(doc!)).not.toContain("taskItem");
  });

  it("**bold**, _italic_ and `code` make marks", async () => {
    const { doc } = await typeInto("**b** _i_ `c` ");
    const text = flat(doc);
    expect(text).toContain('"type":"bold"');
    expect(text).toContain('"type":"italic"');
    expect(text).toContain('"type":"code"');
  });

  it("a fence with a language opens a code block of that language", async () => {
    const { doc } = await typeInto("```bash ls -la");
    expect(doc!.content[0]).toMatchObject({ type: "codeBlock", attrs: { language: "bash" } });
    expect(flat(doc)).toContain("ls -la");
  });

  it("[text](https://…) becomes a link", async () => {
    const { doc } = await typeInto("see [[docs](https://example.com/a) ");
    expect(flat(doc)).toContain('"type":"link"');
    expect(flat(doc)).toContain('"href":"https://example.com/a"');
    expect(flat(doc)).toContain('"text":"docs"');
    expect(flat(doc)).not.toContain("](");
  });

  it("does not link a script URL", async () => {
    const { doc } = await typeInto("[[x](javascript:alert(1)) ");
    expect(flat(doc)).not.toContain('"type":"link"');
  });
});

describe("ComposerDescriptionEditor code block header", () => {
  it("shows the language picker, changes the language and copies the code", async () => {
    const { user, doc } = await typeInto("```bash echo hi");
    expect(doc!.content[0]).toMatchObject({ type: "codeBlock", attrs: { language: "bash" } });
    const picker = await screen.findByRole("combobox", { name: /^Code language:/ });
    expect(picker).toHaveTextContent("Bash");
    await user.click(picker);
    await waitFor(() =>
      expect(document.querySelectorAll<HTMLElement>('[role="option"]')).toHaveLength(19),
    );
    const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).map(
      (option) => option.textContent,
    );
    expect(options.slice(0, 3)).toEqual(["Bash", "CSS", "Diff"]);
    expect(options.at(-1)).toBe("Plain text");

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith("echo hi");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();

    await user.click(picker);
    await user.click(await screen.findByRole("option", { name: "Shell" }));
    await waitFor(() => expect(picker).toHaveTextContent("Shell"));
  });
});

describe("ComposerDescriptionEditor", () => {
  it("reports null while the text is blank", async () => {
    const { onChange, user } = await typeInto("a");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ type: "doc" }), false);
    await user.keyboard("{Backspace}");
    expect(onChange).toHaveBeenLastCalledWith(null, false);
  });

  it("isBlankDoc ignores empty paragraphs and spaces only", () => {
    const p = (...content: unknown[]) => ({ type: "paragraph", content });
    expect(isBlankDoc({ type: "doc", content: [{ type: "paragraph" }] })).toBe(true);
    expect(isBlankDoc({ type: "doc", content: [p({ type: "text", text: "  " })] })).toBe(true);
    expect(isBlankDoc({ type: "doc", content: [p({ type: "text", text: "a" })] })).toBe(false);
    expect(isBlankDoc({ type: "doc", content: [{ type: "codeBlock" }] })).toBe(false);
  });
});
