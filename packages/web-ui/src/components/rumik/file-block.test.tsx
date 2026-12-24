import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DescriptionEditorView } from "./description-editor-view";
import type { DescriptionImages } from "./description-images";

beforeAll(() => {
  if (typeof Blob.prototype.arrayBuffer !== "function") {
    Blob.prototype.arrayBuffer = function (this: Blob) {
      return new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    };
  }
  // ProseMirror resolves a position from a point with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:local-preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const URL_OF = "https://site.test/files/v1/f1?exp=1&sig=s";

function makeImages(over: Partial<DescriptionImages> = {}): DescriptionImages {
  return {
    unavailable: null,
    upload: vi.fn(async () => "att-new"),
    urls: undefined,
    notify: vi.fn(),
    ...over,
  };
}

const fileBlockBody = (name: string, src = "attachment:f1") => ({
  rev: 1,
  content: {
    type: "doc",
    content: [{ type: "fileBlock", attrs: { src, name } }, { type: "paragraph" }],
  },
});

const mount = (body: object, images?: DescriptionImages, onSave = vi.fn()) => {
  onSave.mockImplementation(async () => ({ status: "saved", rev: 2 }));
  render(
    <DescriptionEditorView
      body={body as never}
      onSave={onSave}
      onReload={async () => undefined}
      onNotify={() => {}}
      {...(images === undefined ? {} : { images })}
    />,
  );
  return onSave;
};

describe("the file block node view (AC16)", () => {
  it("plays a video in a native player that loads its metadata only", async () => {
    mount(
      fileBlockBody("demo.mp4"),
      makeImages({
        urls: { f1: URL_OF },
        files: { f1: { contentType: "video/mp4", size: 5_000_000, fileName: "demo.mp4" } },
      }),
    );
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor.querySelector("video")).not.toBeNull());
    const video = editor.querySelector("video")!;
    expect(video).toHaveAttribute("controls");
    expect(video).toHaveAttribute("preload", "metadata");
    expect(video).toHaveAttribute("src", URL_OF);
  });

  it("shows a PDF as a card with its name, size, Open and Download", async () => {
    mount(
      fileBlockBody("brief.pdf"),
      makeImages({
        urls: { f1: URL_OF },
        files: { f1: { contentType: "application/pdf", size: 1_572_864, fileName: "brief.pdf" } },
      }),
    );
    const card = await screen.findByRole("group", { name: "brief.pdf" });
    expect(card).toHaveTextContent("brief.pdf");
    expect(card).toHaveTextContent("1.5 MB");
    const open = screen.getByRole("link", { name: "Open" });
    expect(open).toHaveAttribute("href", URL_OF);
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveAttribute("rel", expect.stringContaining("noopener"));
    const download = screen.getByRole("link", { name: "Download" });
    expect(download).toHaveAttribute("href", URL_OF);
    expect(download).toHaveAttribute("download", "brief.pdf");
    // Both leave the editor in a new tab, so a link click never navigates away from unsaved text.
    expect(download).toHaveAttribute("target", "_blank");
    expect(download).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(document.querySelector("video")).toBeNull();
  });

  it("falls back to the card when the video cannot play", async () => {
    mount(
      fileBlockBody("demo.mov"),
      makeImages({
        urls: { f1: URL_OF },
        files: { f1: { contentType: "video/quicktime", size: 2048 } },
      }),
    );
    await waitFor(() => expect(document.querySelector("video")).not.toBeNull());
    fireEvent.error(document.querySelector("video")!);
    const card = await screen.findByRole("group", { name: "demo.mov" });
    expect(card).toHaveTextContent("2 KB");
    expect(card).toHaveTextContent("This video cannot be played here");
    expect(document.querySelector("video")).toBeNull();
    expect(screen.getByRole("link", { name: "Open" })).toHaveAttribute("href", URL_OF);
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute("href", URL_OF);
    const block = card.closest(".rumik-md-file");
    expect(block).toHaveClass("rumik-md-file--card");
    expect(block).toHaveAttribute("data-drag-handle");
  });

  it("drags a video by its caption only, so the player's own controls keep their drag", async () => {
    mount(
      fileBlockBody("demo.mp4"),
      makeImages({
        urls: { f1: URL_OF },
        files: { f1: { contentType: "video/mp4", size: 2048 } },
      }),
    );
    await waitFor(() => expect(document.querySelector("video")).not.toBeNull());
    const handles = document.querySelectorAll("[data-drag-handle]");
    expect(handles).toHaveLength(1);
    expect(handles[0]).toHaveClass("rumik-md-file__caption");
  });

  it("is a draggable block, so it can move between blocks", async () => {
    mount(
      fileBlockBody("brief.pdf"),
      makeImages({
        urls: { f1: URL_OF },
        files: { f1: { contentType: "application/pdf", size: 10 } },
      }),
    );
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await screen.findByRole("group", { name: "brief.pdf" });
    expect(editor.querySelector("[draggable='true'] .rumik-md-file")).not.toBeNull();
  });
});

describe("a file block with no URL (AC17)", () => {
  it("offline shows the name from its link and 'Needs a connection', with no size", async () => {
    mount(fileBlockBody("brief.pdf"), makeImages({ offline: true, urls: undefined }));
    const card = await screen.findByRole("group", { name: "brief.pdf" });
    expect(card).toHaveTextContent("brief.pdf");
    expect(card).toHaveTextContent("Needs a connection");
    expect(card).not.toHaveTextContent(/\b(KB|MB|B)\b/);
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Download" })).toBeNull();
  });

  it("says it is loading while the links have not arrived", async () => {
    mount(fileBlockBody("brief.pdf"), makeImages({ urls: undefined }));
    expect(await screen.findByRole("group", { name: "brief.pdf" })).toHaveTextContent("Loading…");
  });

  it("says the file is not available once the links arrived without it", async () => {
    mount(fileBlockBody("brief.pdf"), makeImages({ urls: {} }));
    expect(await screen.findByRole("group", { name: "brief.pdf" })).toHaveTextContent(
      "This file is not available",
    );
  });

  it("an upload while offline shows the existing notice and adds nothing", async () => {
    const images = makeImages({ unavailable: "You're offline. Images need a connection." });
    mount(
      {
        rev: 1,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "abcdefgh" }] }],
        },
      },
      images,
    );
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    document.elementFromPoint = () => editor;
    (document as unknown as { caretRangeFromPoint: () => Range }).caretRangeFromPoint = () => {
      const range = document.createRange();
      range.setStart(editor.querySelector("p")!.firstChild!, 3);
      return range;
    };
    const pdf = new File(["%PDF-1.7"], "brief.pdf", { type: "application/pdf" });
    fireEvent.drop(editor, {
      dataTransfer: { files: [pdf], types: ["Files"], getData: () => "" },
    });
    await waitFor(() =>
      expect(images.notify).toHaveBeenCalledWith("You're offline. Images need a connection."),
    );
    expect(images.upload).not.toHaveBeenCalled();
    expect(editor.querySelector(".rumik-md-file")).toBeNull();
  });
});

describe("uploading a file (AC15)", () => {
  const twoParagraphs = {
    rev: 1,
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "abcdefgh" }] },
        { type: "paragraph", content: [{ type: "text", text: "second" }] },
      ],
    },
  };

  /** Points ProseMirror's coordinate lookup at `offset` characters into the first paragraph. */
  const pointAt = (editor: HTMLElement, offset: number) => {
    document.elementFromPoint = () => editor;
    // jsdom has no layout, so the drop cursor has no offset parent to hang from.
    Object.defineProperty(editor, "offsetParent", { value: document.body, configurable: true });
    (document as unknown as { caretRangeFromPoint: () => Range }).caretRangeFromPoint = () => {
      const range = document.createRange();
      range.setStart(editor.querySelector("p")!.firstChild!, offset);
      return range;
    };
  };

  const dragOver = (editor: HTMLElement, items: { kind: string; type: string }[]) =>
    fireEvent.dragOver(editor, {
      dataTransfer: { types: ["Files"], items, files: [] },
    });

  it("shows a drop indicator on the block boundary the file will land on", async () => {
    mount(twoParagraphs, makeImages());
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    expect(editor.querySelector(".rumik-file-drop")).toBeNull();
    expect(editor).not.toHaveAttribute("data-file-drag");

    // Near the end of the first paragraph: the boundary after it, before the second paragraph.
    pointAt(editor, 7);
    dragOver(editor, [{ kind: "file", type: "application/pdf" }]);
    await waitFor(() => expect(editor.querySelector(".rumik-file-drop")).not.toBeNull());
    // The stylesheet hides the drop cursor while this is set: the indicator is the only one.
    expect(editor).toHaveAttribute("data-file-drag");
    const [first, indicator, second] = Array.from(
      editor.querySelector(".ProseMirror")?.children ?? editor.children,
    );
    expect(first?.tagName).toBe("P");
    expect(indicator).toHaveClass("rumik-file-drop");
    expect(second?.textContent).toBe("second");

    // Near the start of the first paragraph: the boundary before it.
    pointAt(editor, 1);
    dragOver(editor, [{ kind: "file", type: "application/pdf" }]);
    await waitFor(() => expect(editor.firstElementChild).toHaveClass("rumik-file-drop"));
    expect(editor.querySelectorAll(".rumik-file-drop")).toHaveLength(1);

    // Some engines report no related target: the pointer's place decides. Still over the editor
    // (jsdom's box is empty at the origin) the line stays; outside it, the line goes.
    // (jsdom has no DragEvent, so a MouseEvent of the same name carries the coordinates.)
    const leave = (init: MouseEventInit) =>
      fireEvent(editor, new MouseEvent("dragleave", { bubbles: true, ...init }));
    leave({ clientX: 0, clientY: 0 });
    expect(editor.querySelector(".rumik-file-drop")).not.toBeNull();
    leave({ clientX: -20, clientY: -20 });
    await waitFor(() => expect(editor.querySelector(".rumik-file-drop")).toBeNull());
    expect(editor).not.toHaveAttribute("data-file-drag");
  });

  it("shows no indicator for a drag of files of a type that is refused", async () => {
    mount(twoParagraphs, makeImages());
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pointAt(editor, 3);
    dragOver(editor, [{ kind: "file", type: "application/zip" }]);
    expect(editor.querySelector(".rumik-file-drop")).toBeNull();
    expect(editor).not.toHaveAttribute("data-file-drag");
  });

  it("shows no indicator for a drag of pictures alone: they land in the text", async () => {
    mount(twoParagraphs, makeImages());
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pointAt(editor, 3);
    dragOver(editor, [{ kind: "file", type: "image/png" }]);
    expect(editor.querySelector(".rumik-file-drop")).toBeNull();
    // The drop cursor keeps its place for it.
    expect(editor).not.toHaveAttribute("data-file-drag");
  });

  it("lands a dropped PDF between blocks, never inside a paragraph", async () => {
    const images = makeImages({ upload: vi.fn(async () => "att-pdf") });
    const onSave = mount(twoParagraphs, images);
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    // Dropped in the middle of the word, nearer the end of the first paragraph.
    pointAt(editor, 6);
    const pdf = new File(["%PDF-1.7"], "brief.pdf", { type: "application/pdf" });
    fireEvent.drop(editor, { dataTransfer: { files: [pdf], types: ["Files"], getData: () => "" } });
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const content = onSave.mock.calls[0]![0].content.content as {
      type: string;
      attrs?: Record<string, string>;
      content?: { text: string }[];
    }[];
    expect(content.map((node) => node.type)).toEqual(["paragraph", "fileBlock", "paragraph"]);
    expect(content[0]?.content?.[0]?.text).toBe("abcdefgh");
    expect(content[1]?.attrs).toEqual({ src: "attachment:att-pdf", name: "brief.pdf" });
    expect(content[2]?.content?.[0]?.text).toBe("second");
  });

  it("goes by the bytes: a PDF named like a picture still lands as a block", async () => {
    const images = makeImages({ upload: vi.fn(async () => "att-disguised") });
    const onSave = mount(twoParagraphs, images);
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pointAt(editor, 6);
    const file = new File(["%PDF-1.7 body"], "scan.png", { type: "image/png" });
    fireEvent.drop(editor, {
      dataTransfer: { files: [file], types: ["Files"], getData: () => "" },
    });
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const types = (onSave.mock.calls[0]![0].content.content as { type: string }[]).map(
      (node) => node.type,
    );
    expect(types).toEqual(["paragraph", "fileBlock", "paragraph"]);
  });

  it("reports a file that cannot be read and goes on with the next one", async () => {
    const upload = vi
      .fn()
      .mockRejectedValueOnce(new Error("The file could not be read."))
      .mockResolvedValueOnce("att-ok");
    const images = makeImages({ upload });
    const onSave = mount(twoParagraphs, images);
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pointAt(editor, 6);
    const unreadable = new File(["%PDF-1.7"], "gone.pdf", { type: "application/pdf" });
    const readable = new File(["%PDF-1.7"], "ok.pdf", { type: "application/pdf" });
    const original = FileReader.prototype.readAsArrayBuffer;
    let first = true;
    vi.spyOn(FileReader.prototype, "readAsArrayBuffer").mockImplementation(function (
      this: FileReader,
      blob: Blob,
    ) {
      if (first) {
        first = false;
        queueMicrotask(() => this.onerror?.(new ProgressEvent("error") as never));
        return;
      }
      original.call(this, blob);
    });
    fireEvent.drop(editor, {
      dataTransfer: { files: [unreadable, readable], types: ["Files"], getData: () => "" },
    });
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(images.notify).toHaveBeenCalledWith("The file could not be read.");
    expect(upload).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });

  it("shows how much of the file has been sent while it uploads", async () => {
    let report: ((fraction: number) => void) | undefined;
    let finish: ((id: string) => void) | undefined;
    const images = makeImages({
      upload: vi.fn(
        (_file: File, onProgress?: (fraction: number) => void) =>
          new Promise<string>((resolve) => {
            report = onProgress;
            finish = resolve;
          }),
      ),
    });
    mount(twoParagraphs, images);
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pointAt(editor, 7);
    const video = new File([new Uint8Array(8)], "demo.mp4", { type: "video/mp4" });
    fireEvent.drop(editor, {
      dataTransfer: { files: [video], types: ["Files"], getData: () => "" },
    });
    const placeholder = await screen.findByText("Uploading demo.mp4…");
    // A file's placeholder is a block of its own, between the paragraphs.
    expect(placeholder.tagName).toBe("DIV");
    act(() => report?.(0.42));
    expect(screen.getByText("Uploading demo.mp4… 42%")).toBeInTheDocument();
    act(() => finish?.("att-video"));
    await waitFor(() => expect(screen.queryByText(/^Uploading/)).toBeNull());
    expect(editor.querySelector(".rumik-md-file")).not.toBeNull();
  });

  it("refuses a video over the limit before sending it", async () => {
    const images = makeImages();
    mount(twoParagraphs, images);
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pointAt(editor, 3);
    const big = new File([new Uint8Array(1)], "big.mp4", { type: "video/mp4" });
    Object.defineProperty(big, "size", { value: 100 * 1024 * 1024 + 1 });
    fireEvent.drop(editor, { dataTransfer: { files: [big], types: ["Files"], getData: () => "" } });
    await waitFor(() => expect(images.notify).toHaveBeenCalledWith("A video is at most 100 MB."));
    expect(images.upload).not.toHaveBeenCalled();
  });
});
