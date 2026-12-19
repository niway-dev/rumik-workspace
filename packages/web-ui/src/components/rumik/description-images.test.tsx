import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ComposerDescriptionEditor,
  type ComposerDescriptionHandle,
} from "./composer-description-editor";
import { DescriptionEditorView, type DescriptionEditorHandle } from "./description-editor-view";
import {
  ImageUploadError,
  checkAttachmentFile,
  imageTypeOf,
  uploadAttachmentFile,
  type DescriptionImages,
} from "./description-images";

beforeAll(() => {
  // jsdom's Blob has no `arrayBuffer`; every browser Rumik supports does.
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
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:local-preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

const png = (name = "shot.png", size = 8) =>
  new File([new Uint8Array(size)], name, { type: "image/png" });

type Deferred = { promise: Promise<string>; resolve(id: string): void; reject(error: Error): void };
function deferred(): Deferred {
  let resolve!: (id: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeImages(over: Partial<DescriptionImages> = {}) {
  const images: DescriptionImages = {
    unavailable: null,
    upload: vi.fn(async () => "att-1"),
    urls: undefined,
    notify: vi.fn(),
    ...over,
  };
  return images;
}

/** The images of a body; ProseMirror adds its own `img.ProseMirror-separator` next to inline nodes. */
const pictureIn = (editor: HTMLElement) => editor.querySelector(".rumik-md-image img");

const pasteFiles = (editor: HTMLElement, files: File[], text = "") =>
  fireEvent.paste(editor, {
    clipboardData: {
      files,
      types: files.length > 0 ? ["Files"] : [],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });

async function mountComposer(images: DescriptionImages) {
  const onChange = vi.fn();
  const onUploadingChange = vi.fn();
  const handleRef = createRef<ComposerDescriptionHandle>();
  render(
    <ComposerDescriptionEditor
      onChange={onChange}
      images={images}
      onUploadingChange={onUploadingChange}
      handleRef={handleRef}
    />,
  );
  const editor = await screen.findByRole("textbox", { name: "Description" });
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  return { editor, onChange, onUploadingChange, handleRef };
}

const lastDoc = (onChange: ReturnType<typeof vi.fn>) =>
  onChange.mock.calls.at(-1)?.[0] as {
    content: { content?: { type: string; attrs?: object }[] }[];
  };

describe("images in the composer description (AC16)", () => {
  it("pasting an image shows a placeholder, then the image from a local preview", async () => {
    const pending = deferred();
    const images = makeImages({ upload: vi.fn(() => pending.promise) });
    const { editor, onChange, onUploadingChange } = await mountComposer(images);

    pasteFiles(editor, [png("Screen Shot.png")]);
    expect(await screen.findByText("Uploading Screen Shot.png…")).toBeInTheDocument();
    expect(onUploadingChange).toHaveBeenLastCalledWith(true);
    expect(images.upload).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve("att-9"));
    await waitFor(() => expect(screen.queryByText(/^Uploading/)).not.toBeInTheDocument());
    const image = pictureIn(editor);
    expect(image).toHaveAttribute("src", "blob:local-preview");
    expect(image).toHaveAttribute("alt", "Screen Shot");
    expect(onUploadingChange).toHaveBeenLastCalledWith(false);
    expect(onChange).toHaveBeenLastCalledWith(expect.anything(), true);
    expect(JSON.stringify(lastDoc(onChange))).toContain('"src":"attachment:att-9"');
    // The document never holds the local preview.
    expect(JSON.stringify(lastDoc(onChange))).not.toContain("blob:");
  });

  it("uploads several pasted files in order", async () => {
    const order: string[] = [];
    const images = makeImages({
      upload: vi.fn(async (file: File) => {
        order.push(file.name);
        return `id-${file.name}`;
      }),
    });
    const { editor, onChange } = await mountComposer(images);
    pasteFiles(editor, [png("a.png"), png("b.png")]);
    await waitFor(() => expect(editor.querySelectorAll(".rumik-md-image img")).toHaveLength(2));
    expect(order).toEqual(["a.png", "b.png"]);
    const srcs = JSON.stringify(lastDoc(onChange)).match(/attachment:[^"]+/g);
    expect(srcs).toEqual(["attachment:id-a.png", "attachment:id-b.png"]);
  });

  it("the attach button path uploads picked files", async () => {
    const images = makeImages();
    const { handleRef, editor } = await mountComposer(images);
    act(() => handleRef.current?.attach([png("picked.png")]));
    await waitFor(() => expect(pictureIn(editor)).not.toBeNull());
    expect(images.upload).toHaveBeenCalledWith(
      expect.objectContaining({ name: "picked.png" }),
      expect.any(Function),
    );
  });

  it("drops a file as an upload", async () => {
    const images = makeImages();
    const { editor } = await mountComposer(images);
    // jsdom has no layout: point ProseMirror's coordinate lookup at the first paragraph.
    document.elementFromPoint = () => editor;
    (document as unknown as { caretRangeFromPoint: () => Range }).caretRangeFromPoint = () => {
      const range = document.createRange();
      range.setStart(editor.querySelector("p")!, 0);
      return range;
    };
    fireEvent.drop(editor, {
      dataTransfer: { files: [png("dropped.png")], types: ["Files"], getData: () => "" },
    });
    await waitFor(() => expect(pictureIn(editor)).not.toBeNull());
    expect(images.upload).toHaveBeenCalledTimes(1);
  });

  it("drops a picture that arrives with an empty type, by its extension", async () => {
    const images = makeImages();
    const { editor } = await mountComposer(images);
    document.elementFromPoint = () => editor;
    (document as unknown as { caretRangeFromPoint: () => Range }).caretRangeFromPoint = () => {
      const range = document.createRange();
      range.setStart(editor.querySelector("p")!, 0);
      return range;
    };
    // A webview can give a dragged Finder file no type at all.
    const untyped = new File([new Uint8Array(8)], "Screen Shot.png", { type: "" });
    fireEvent.drop(editor, {
      dataTransfer: { files: [untyped], types: ["Files"], getData: () => "" },
    });
    await waitFor(() => expect(images.upload).toHaveBeenCalledTimes(1));
    expect(images.upload).toHaveBeenCalledWith(untyped, expect.any(Function));
    expect(screen.queryByText(/Only PNG, JPEG, GIF and WebP/)).toBeNull();
  });

  it("ignores a dropped file with an empty type that is not an attachment type", async () => {
    const images = makeImages();
    const { editor } = await mountComposer(images);
    document.elementFromPoint = () => editor;
    fireEvent.drop(editor, {
      dataTransfer: {
        files: [new File(["hello"], "notes.txt", { type: "" })],
        types: ["Files"],
        getData: () => "",
      },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(images.upload).not.toHaveBeenCalled();
  });

  it("keeps pasted text when the clipboard also carries a picture", async () => {
    const images = makeImages();
    const { editor, onChange } = await mountComposer(images);
    pasteFiles(editor, [png()], "cells");
    // The upload never starts; ProseMirror takes the text path.
    expect(images.upload).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalledWith(expect.anything(), true);
  });

  it("shows a failed upload as a notice and leaves the text alone", async () => {
    const images = makeImages({
      upload: vi.fn(async () => {
        throw new Error("An image is at most 10 MB");
      }),
    });
    const { editor } = await mountComposer(images);
    pasteFiles(editor, [png()]);
    await waitFor(() => expect(images.notify).toHaveBeenCalledWith("An image is at most 10 MB"));
    expect(screen.queryByText(/^Uploading/)).not.toBeInTheDocument();
    expect(pictureIn(editor)).toBeNull();
  });

  it("refuses a file that is not a supported image before sending it", async () => {
    const images = makeImages();
    const { handleRef } = await mountComposer(images);
    act(() => handleRef.current?.attach([new File(["x"], "doc.svg", { type: "image/svg+xml" })]));
    expect(images.upload).not.toHaveBeenCalled();
    expect(images.notify).toHaveBeenCalledWith(
      "Only PNG, JPEG, GIF and WebP images, MP4, MOV and WebM videos, and PDFs can be added.",
    );
  });
});

describe("pasted HTML", () => {
  const pasteHtml = (editor: HTMLElement, html: string) =>
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        types: ["text/html"],
        getData: (type: string) => (type === "text/html" ? html : ""),
      },
    });

  it("drops images an issue body would refuse, in any letter case, and keeps its own", async () => {
    const { editor, onChange } = await mountComposer(
      makeImages({ urls: { mine: "https://site.test/files/v1/mine?exp=1&sig=s" } }),
    );
    pasteHtml(
      editor,
      '<p>x <IMG SRC="data:image/png;base64,AAAA"> <img src="attachment:other-issue"> ' +
        '<img src="attachment:mine" alt="m"> <img src="https://remote.test/a.png" alt="r"></p>',
    );
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const doc = JSON.stringify(lastDoc(onChange));
    expect(doc).not.toContain("data:");
    expect(doc).not.toContain("other-issue");
    expect(doc).toContain("attachment:mine");
    expect(doc).toContain("https://remote.test/a.png");
  });

  it("drops a pasted file block this body does not hold and keeps its own", async () => {
    const { editor, onChange } = await mountComposer(
      makeImages({ urls: { mine: "https://site.test/files/v1/mine?exp=1&sig=s" } }),
    );
    pasteHtml(
      editor,
      '<p>x</p><div data-file-block data-src="attachment:other-issue" data-name="a.pdf"></div>' +
        '<div data-file-block data-src="attachment:mine" data-name="m.pdf"></div>',
    );
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const doc = JSON.stringify(lastDoc(onChange));
    expect(doc).not.toContain("other-issue");
    expect(doc).toContain("attachment:mine");
  });
});

describe("overlapping uploads", () => {
  it("stay busy until the last one ends", async () => {
    const slow = deferred();
    const fast = deferred();
    const queue = [slow, fast];
    const images = makeImages({ upload: vi.fn(() => queue.shift()!.promise) });
    const { editor, onUploadingChange } = await mountComposer(images);
    pasteFiles(editor, [png("a.png")]);
    pasteFiles(editor, [png("b.png")]);
    await waitFor(() => expect(images.upload).toHaveBeenCalledTimes(2));
    await act(async () => fast.resolve("b"));
    await waitFor(() => expect(editor.querySelectorAll(".rumik-md-image img")).toHaveLength(1));
    expect(onUploadingChange).not.toHaveBeenCalledWith(false);
    await act(async () => slow.resolve("a"));
    await waitFor(() => expect(onUploadingChange).toHaveBeenLastCalledWith(false));
  });

  it("make no local preview once the editor is gone", async () => {
    const pending = deferred();
    const images = makeImages({ upload: vi.fn(() => pending.promise) });
    const { editor } = await mountComposer(images);
    pasteFiles(editor, [png()]);
    await waitFor(() => expect(images.upload).toHaveBeenCalled());
    cleanup();
    await act(async () => pending.resolve("late"));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});

describe("refusals (AC17)", () => {
  it("offline or in a draft, an image paste is refused with the reason and text still works", async () => {
    const reason = "You're offline. Images need a connection.";
    const images = makeImages({ unavailable: reason });
    const { editor, onChange } = await mountComposer(images);
    pasteFiles(editor, [png()]);
    expect(images.notify).toHaveBeenCalledWith(reason);
    expect(images.upload).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Uploading/)).not.toBeInTheDocument();
    // Typing is untouched.
    fireEvent.paste(editor, {
      clipboardData: {
        files: [],
        types: ["text/plain"],
        getData: (type: string) => (type === "text/plain" ? "plain text" : ""),
      },
    });
    editor.focus();
    await waitFor(() => expect(onChange).not.toHaveBeenCalledWith(expect.anything(), true));
  });
});

describe("the image node view", () => {
  const body = (src: string, alt = "pic") => ({
    rev: 1,
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "image", attrs: { src, alt } }] }],
    },
  });
  const view = (src: string, images: DescriptionImages) =>
    render(
      <DescriptionEditorView
        body={body(src)}
        onSave={async () => ({ status: "saved", rev: 2 })}
        onReload={async () => undefined}
        onNotify={() => {}}
        images={images}
      />,
    );

  it("shows an attached image from its signed URL", async () => {
    view(
      "attachment:a1",
      makeImages({ urls: { a1: "https://site.test/files/v1/a1?exp=1&sig=s" } }),
    );
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() =>
      expect(pictureIn(editor)).toHaveAttribute("src", "https://site.test/files/v1/a1?exp=1&sig=s"),
    );
  });

  it("makes the image draggable as a node, so it can move within the text (AC16)", async () => {
    view(
      "attachment:a1",
      makeImages({ urls: { a1: "https://site.test/files/v1/a1?exp=1&sig=s" } }),
    );
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(pictureIn(editor)).not.toBeNull());
    expect(
      editor.querySelector("[draggable='true']")?.querySelector(".rumik-md-image"),
    ).not.toBeNull();
    // The picture itself never starts a browser image drag: the node's wrapper does.
    expect(pictureIn(editor)).toHaveAttribute("draggable", "false");
  });

  it("shows the alt text while there is no URL (loading, or offline)", async () => {
    view("attachment:a1", makeImages({ urls: undefined }));
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(screen.getByRole("img", { name: "pic" })).toBeInTheDocument());
    expect(pictureIn(editor)).toBeNull();
  });

  it("falls back to the alt text when the image fails to load", async () => {
    view("attachment:a1", makeImages({ urls: { a1: "https://site.test/x.png" } }));
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(pictureIn(editor)).not.toBeNull());
    fireEvent.error(pictureIn(editor)!);
    await waitFor(() => expect(pictureIn(editor)).toBeNull());
    expect(screen.getByRole("img", { name: "pic" })).toBeInTheDocument();
  });

  it("keeps a remote https image as a link and never fetches it", async () => {
    view("https://third-party.test/a.png", makeImages());
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(screen.getByRole("link", { name: "pic" })).toBeInTheDocument());
    expect(screen.getByRole("link", { name: "pic" })).toHaveAttribute(
      "href",
      "https://third-party.test/a.png",
    );
    expect(pictureIn(editor)).toBeNull();
  });

  it("refuses to replace the whole text while an upload is still in flight", async () => {
    const pending = deferred();
    const handle = createRef<DescriptionEditorHandle>();
    render(
      <DescriptionEditorView
        body={{ rev: 1, content: { type: "doc", content: [{ type: "paragraph" }] } }}
        onSave={async () => ({ status: "saved", rev: 2 })}
        onReload={async () => undefined}
        onNotify={() => {}}
        images={makeImages({ upload: vi.fn(() => pending.promise) })}
        editorHandleRef={handle}
      />,
    );
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pasteFiles(editor, [png("Slow.png")]);
    await screen.findByText("Uploading Slow.png…");
    const next = { type: "doc", content: [{ type: "paragraph" }] };
    expect(handle.current!.replaceContent(next)).toBe(false);
    expect(screen.getByText("Uploading Slow.png…")).toBeInTheDocument();
    await act(async () => pending.resolve("att-2"));
    await waitFor(() => expect(screen.queryByText(/^Uploading/)).not.toBeInTheDocument());
    expect(handle.current!.replaceContent(next)).toBe(true);
  });

  it("a peek image upload saves the body once the image is in", async () => {
    const onSave = vi.fn(async () => ({ status: "saved" as const, rev: 2 }));
    render(
      <DescriptionEditorView
        body={{ rev: 1, content: { type: "doc", content: [{ type: "paragraph" }] } }}
        onSave={onSave}
        onReload={async () => undefined}
        onNotify={() => {}}
        images={makeImages()}
      />,
    );
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    pasteFiles(editor, [png()]);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    expect(JSON.stringify(onSave.mock.calls[0])).toContain("attachment:att-1");
  });

  it("a body without image support still shows a remote image as a link, never an <img>", async () => {
    render(
      <DescriptionEditorView
        body={body("https://third-party.test/pixel.png")}
        onSave={async () => ({ status: "saved", rev: 2 })}
        onReload={async () => undefined}
        onNotify={() => {}}
      />,
    );
    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(screen.getByRole("link", { name: "pic" })).toBeInTheDocument());
    expect(editor.querySelector(".rumik-md-image img")).toBeNull();
  });

  it("has no attach button without images, and one with", async () => {
    const { unmount } = render(
      <DescriptionEditorView
        body={{ rev: 1, content: { type: "doc", content: [{ type: "paragraph" }] } }}
        onSave={async () => ({ status: "saved", rev: 2 })}
        onReload={async () => undefined}
        onNotify={() => {}}
      />,
    );
    await screen.findByRole("textbox", { name: "Description" });
    expect(screen.queryByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
    unmount();
    view("attachment:a1", makeImages());
    expect(await screen.findByRole("button", { name: "Attach files" })).toBeInTheDocument();
  });
});

describe("upload helpers", () => {
  it("checks the type and the 10 MiB limit", () => {
    expect(checkAttachmentFile(png())).toBeNull();
    expect(checkAttachmentFile(new File(["x"], "a.svg", { type: "image/svg+xml" }))).toMatch(
      /Only PNG/,
    );
    const big = new File([new Uint8Array(1)], "big.png", { type: "image/png" });
    Object.defineProperty(big, "size", { value: 10 * 1024 * 1024 + 1 });
    expect(checkAttachmentFile(big)).toBe("An image is at most 10 MB.");
  });

  it("takes the image type from the extension when the file has none", () => {
    const named = (name: string, type: string) => new File(["x"], name, { type });
    expect(imageTypeOf(named("Shot.PNG", ""))).toBe("image/png");
    expect(imageTypeOf(named("photo.jpg", ""))).toBe("image/jpeg");
    expect(imageTypeOf(named("photo.jpeg", "application/octet-stream"))).toBe("image/jpeg");
    expect(imageTypeOf(named("anim.gif", ""))).toBe("image/gif");
    expect(imageTypeOf(named("card.webp", ""))).toBe("image/webp");
    expect(checkAttachmentFile(named("Shot.png", ""))).toBeNull();
    // Refused: no known extension, or a declared type that is not one of the four.
    expect(imageTypeOf(named("notes.pdf", ""))).toBeNull();
    expect(imageTypeOf(named("README", ""))).toBeNull();
    expect(imageTypeOf(named("vector.png", "image/svg+xml"))).toBeNull();
    expect(checkAttachmentFile(named("notes.txt", ""))).toMatch(/Only PNG/);
    expect(checkAttachmentFile(named("notes.pdf", ""))).toBeNull();
  });

  it("uploads an untyped picture with the type its extension names", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ storageId: "st-2" })));
    vi.stubGlobal("fetch", fetchSpy);
    await uploadAttachmentFile(new File([new Uint8Array(8)], "Screen Shot.png", { type: "" }), {
      generateUploadUrl: async () => ({
        store: "convex" as const,
        attachmentId: "att-c",
        uploadUrl: "https://up.test/upload",
      }),
      finalize: async () => ({ attachmentId: "att-6" }),
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://up.test/upload",
      expect.objectContaining({ headers: { "Content-Type": "image/png" } }),
    );
    vi.unstubAllGlobals();
  });

  it("uploads in three steps and returns the attachment id", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ storageId: "st-1" })));
    vi.stubGlobal("fetch", fetchSpy);
    const finalize = vi.fn(async () => ({ attachmentId: "att-5" }));
    const id = await uploadAttachmentFile(png(), {
      generateUploadUrl: async () => ({
        store: "convex" as const,
        attachmentId: "att-c",
        uploadUrl: "https://up.test/upload?token=t",
      }),
      finalize,
    });
    expect(id).toBe("att-5");
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://up.test/upload?token=t",
      expect.objectContaining({ method: "POST", headers: { "Content-Type": "image/png" } }),
    );
    expect(finalize).toHaveBeenCalledWith({ attachmentId: "att-c", storageId: "st-1" });
    vi.unstubAllGlobals();
  });

  it("declares the size, type and SHA-256, then PUTs to an R2 ticket and finalizes by attachment id", async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const generateUploadUrl = vi.fn(async () => ({
      store: "r2" as const,
      attachmentId: "att-9",
      url: "https://acct.r2.cloudflarestorage.com/b/files/att-9?X-Amz-Signature=s",
      headers: { "content-type": "image/png", "if-none-match": "*" },
    }));
    const finalize = vi.fn(async () => ({ attachmentId: "att-9" }));
    expect(await uploadAttachmentFile(png("a.png", 8), { generateUploadUrl, finalize })).toBe(
      "att-9",
    );
    // SHA-256 of eight zero bytes, base64.
    expect(generateUploadUrl).toHaveBeenCalledWith({
      size: 8,
      contentType: "image/png",
      sha256: "r1Vw9aGBC3r3jK9LxwpmDw31HkK6+R1N5bIyjeDoPfw=",
      fileName: "a.png",
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining("/files/att-9"),
      expect.objectContaining({
        method: "PUT",
        headers: { "content-type": "image/png", "if-none-match": "*" },
      }),
    );
    expect(finalize).toHaveBeenCalledWith({ attachmentId: "att-9" });
    vi.unstubAllGlobals();
  });

  it("declares the type the bytes show, not the one the file name suggests", async () => {
    const png8 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const renamed = new File([png8], "photo.jpg", { type: "image/jpeg" });
    const generateUploadUrl = vi.fn(async () => ({
      store: "r2" as const,
      attachmentId: "att-1",
      url: "https://r2.test/files/att-1",
      headers: {},
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 })),
    );
    await uploadAttachmentFile(renamed, {
      generateUploadUrl,
      finalize: async () => ({ attachmentId: "att-1" }),
    });
    expect(generateUploadUrl).toHaveBeenCalledWith(
      expect.objectContaining({ contentType: "image/png" }),
    );
    vi.unstubAllGlobals();
  });

  it("releases the reserved R2 row when the PUT fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 403 })),
    );
    const finalize = vi.fn(async () => {
      throw new Error("missing");
    });
    await expect(
      uploadAttachmentFile(png(), {
        generateUploadUrl: async () => ({
          store: "r2" as const,
          attachmentId: "att-2",
          url: "https://r2.test/files/att-2",
          headers: {},
        }),
        finalize,
      }),
    ).rejects.toBeInstanceOf(ImageUploadError);
    expect(finalize).toHaveBeenCalledWith({ attachmentId: "att-2" });
    vi.unstubAllGlobals();
  });

  it("does not ask for an upload URL for a refused file", async () => {
    const generateUploadUrl = vi.fn(async () => ({
      store: "convex" as const,
      attachmentId: "att-c",
      uploadUrl: "x",
    }));
    await expect(
      uploadAttachmentFile(new File(["x"], "a.svg", { type: "image/svg+xml" }), {
        generateUploadUrl,
        finalize: async () => ({ attachmentId: "x" }),
      }),
    ).rejects.toThrow(/Only PNG/);
    expect(generateUploadUrl).not.toHaveBeenCalled();
  });

  it("a network failure is an ImageUploadError, not a raw TypeError", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("Failed to fetch");
    });
    const failure = uploadAttachmentFile(png(), {
      generateUploadUrl: async () => ({
        store: "convex" as const,
        attachmentId: "att-c",
        uploadUrl: "https://up.test/u",
      }),
      finalize: async () => ({ attachmentId: "x" }),
    });
    await expect(failure).rejects.toBeInstanceOf(ImageUploadError);
    vi.unstubAllGlobals();
  });

  it("releases the reservation of a Convex upload whose POST failed", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    const finalize = vi.fn(async () => ({ attachmentId: "x" }));
    await expect(
      uploadAttachmentFile(png(), {
        generateUploadUrl: async () => ({
          store: "convex" as const,
          attachmentId: "att-c",
          uploadUrl: "https://up.test/u",
        }),
        finalize,
      }),
    ).rejects.toBeInstanceOf(ImageUploadError);
    // No file was named: the server frees the reserved bytes at once.
    expect(finalize).toHaveBeenCalledWith({ attachmentId: "att-c" });
    vi.unstubAllGlobals();
  });

  it("a failed byte upload is a message, not a raw error", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    await expect(
      uploadAttachmentFile(png(), {
        generateUploadUrl: async () => ({
          store: "convex" as const,
          attachmentId: "att-c",
          uploadUrl: "https://up.test/u",
        }),
        finalize: async () => ({ attachmentId: "x" }),
      }),
    ).rejects.toThrow("The file could not be uploaded. Try again.");
    vi.unstubAllGlobals();
  });
});
