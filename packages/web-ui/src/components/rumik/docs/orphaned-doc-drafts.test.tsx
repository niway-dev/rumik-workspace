import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OrphanedDocDrafts, exportOrphanedDocDraft } from "./orphaned-doc-drafts";

const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

function restoreUrlProperty(
  name: "createObjectURL" | "revokeObjectURL",
  descriptor: PropertyDescriptor | undefined,
) {
  if (descriptor === undefined) delete (URL as unknown as Record<string, unknown>)[name];
  else Object.defineProperty(URL, name, descriptor);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  restoreUrlProperty("createObjectURL", originalCreateObjectURL);
  restoreUrlProperty("revokeObjectURL", originalRevokeObjectURL);
});

const sampleContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello offline" }] }],
};

describe("OrphanedDocDrafts", () => {
  it("renders nothing when drafts are undefined or empty", () => {
    const first = render(<OrphanedDocDrafts drafts={undefined} onDiscard={vi.fn()} />);
    expect(first.container.innerHTML).toBe("");
    first.unmount();

    const second = render(<OrphanedDocDrafts drafts={[]} onDiscard={vi.fn()} />);
    expect(second.container.innerHTML).toBe("");
  });

  it("lists drafts with labels and invokes discard and custom export callbacks", () => {
    const onDiscard = vi.fn();
    const onExport = vi.fn();
    const draft = { docId: "doc-42", draftContent: sampleContent };

    render(<OrphanedDocDrafts drafts={[draft]} onDiscard={onDiscard} onExport={onExport} />);

    expect(screen.getByText("Offline edits of doc doc-42")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Export Markdown" }));
    expect(onExport).toHaveBeenCalledWith(draft);

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDiscard).toHaveBeenCalledWith("doc-42");
  });

  it("downloads Markdown and revokes the object URL after 1 second by default", async () => {
    vi.useFakeTimers();
    const createdBlobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      createdBlobs.push(blob);
      return "blob:doc-42";
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: revokeObjectURL,
    });

    const downloads: string[] = [];
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });

    exportOrphanedDocDraft({ docId: "doc-42", draftContent: sampleContent });

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(downloads).toEqual(["doc-42.md"]);
    expect(createdBlobs[0]?.type).toBe("text/markdown");

    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:doc-42");

    vi.useRealTimers();
    const markdown = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(createdBlobs[0]!);
    });
    expect(markdown).toContain("Hello offline");
  });
});
