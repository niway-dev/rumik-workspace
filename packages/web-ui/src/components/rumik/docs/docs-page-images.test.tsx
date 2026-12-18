/**
 * Images on a Docs page: paste, drop and the attach button upload through the host's `images`
 * (the same pipeline an issue description uses), an `attachment:` image shows from the host's
 * signed URLs, and where an image cannot be added (offline) the page says so and keeps typing.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DescriptionImages } from "../description-images";
import { DocsPageEditor, type DocsPageEditorProps } from "./docs-page-editor";

beforeAll(() => {
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = vi.fn(() => "blob:local-preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 40));
});

const png = (name = "shot.png") => new File([new Uint8Array(8)], name, { type: "image/png" });

const makeImages = (over: Partial<DescriptionImages> = {}): DescriptionImages => ({
  unavailable: null,
  upload: vi.fn(async () => "att-1"),
  urls: undefined,
  notify: vi.fn(),
  ...over,
});

const emptyBody = { rev: 1, content: { type: "doc", content: [{ type: "paragraph" }] } };
const imageBody = (src: string, alt = "pic") => ({
  rev: 1,
  content: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "image", attrs: { src, alt } }] }],
  },
});

async function mount(over: Partial<DocsPageEditorProps> = {}) {
  const onSave = vi.fn(async (_input: { content: unknown }) => ({
    status: "saved" as const,
    rev: 2,
  }));
  render(
    <DocsPageEditor
      body={emptyBody}
      onSave={onSave}
      onReload={async () => null}
      onNotify={() => {}}
      menus={{ editorMenus: {}, onTagClick: vi.fn() }}
      members={[]}
      {...over}
    />,
  );
  const editor = await screen.findByRole("textbox", { name: "Doc body" });
  await waitFor(() =>
    expect(editor).toHaveAttribute("contenteditable", over.readOnly === true ? "false" : "true"),
  );
  return { editor, onSave };
}

const pictureIn = (editor: HTMLElement) => editor.querySelector(".rumik-md-image img");
const pasteFiles = (editor: HTMLElement, files: File[], text = "") =>
  fireEvent.paste(editor, {
    clipboardData: {
      files,
      types: files.length > 0 ? ["Files"] : ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });

describe("images on a Docs page", () => {
  it("uploads a pasted image, inserts it as an attachment and saves the page", async () => {
    const images = makeImages();
    const { editor, onSave } = await mount({ images });

    pasteFiles(editor, [png("Screen Shot.png")]);

    await waitFor(() => expect(pictureIn(editor)).not.toBeNull());
    expect(images.upload).toHaveBeenCalledTimes(1);
    expect(pictureIn(editor)).toHaveAttribute("src", "blob:local-preview");
    // The save runs once the image is in (the attach button's picker took the focus).
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const saved = onSave.mock.calls.at(-1)![0];
    expect(JSON.stringify(saved.content)).toContain('"src":"attachment:att-1"');
    expect(JSON.stringify(saved.content)).not.toContain("blob:");
  });

  it("uploads a dropped image", async () => {
    const images = makeImages();
    const { editor } = await mount({ images });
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

  it("uploads what the attach button picks", async () => {
    const images = makeImages();
    const { editor } = await mount({ images });

    fireEvent.change(screen.getByTestId("attach-file-input"), {
      target: { files: [png("a.png")] },
    });

    await waitFor(() => expect(pictureIn(editor)).not.toBeNull());
    expect(images.upload).toHaveBeenCalledTimes(1);
  });

  it("offline: says why, inserts nothing and leaves typing alone", async () => {
    const reason = "You're offline. Images need a connection.";
    const images = makeImages({ unavailable: reason });
    const { editor, onSave } = await mount({ images });

    pasteFiles(editor, [png()]);
    expect(images.notify).toHaveBeenCalledWith(reason);
    expect(images.upload).not.toHaveBeenCalled();
    expect(pictureIn(editor)).toBeNull();
    expect(screen.queryByText(/^Uploading/)).not.toBeInTheDocument();
    // The attach button gives the same notice instead of opening the picker.
    fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
    expect(images.notify).toHaveBeenCalledTimes(2);

    // Text editing goes on: a text paste still reaches the page.
    pasteFiles(editor, [], "plain text");
    expect(images.upload).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows an attachment from its signed URL and its alt text while there is none", async () => {
    const url = "https://site.test/files/v1/a1?exp=1&sig=s";
    const { editor } = await mount({
      body: imageBody("attachment:a1"),
      images: makeImages({ urls: { a1: url } }),
    });
    await waitFor(() => expect(pictureIn(editor)).toHaveAttribute("src", url));
    cleanup();

    const again = await mount({
      body: imageBody("attachment:a1"),
      images: makeImages({ urls: undefined }),
    });
    await waitFor(() => expect(screen.getByRole("img", { name: "pic" })).toBeInTheDocument());
    expect(pictureIn(again.editor)).toBeNull();
  });

  it("has no attach button for a reader, and still shows the images", async () => {
    const url = "https://site.test/files/v1/a1?exp=1&sig=s";
    const { editor } = await mount({
      readOnly: true,
      body: imageBody("attachment:a1"),
      images: makeImages({ urls: { a1: url } }),
    });
    await waitFor(() => expect(pictureIn(editor)).toHaveAttribute("src", url));
    expect(screen.queryByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
    // A reader's paste uploads nothing.
    pasteFiles(editor, [png()]);
    expect(screen.queryByText(/^Uploading/)).not.toBeInTheDocument();
  });

  it("keeps a web image as a picture, as the page always showed it", async () => {
    const { editor } = await mount({
      body: imageBody("https://example.com/a.png"),
      images: makeImages(),
    });
    await waitFor(() =>
      expect(pictureIn(editor)).toHaveAttribute("src", "https://example.com/a.png"),
    );
  });

  it("without images the page has no attach button and the hint is unchanged", async () => {
    await mount();
    expect(screen.queryByRole("button", { name: "Attach files" })).not.toBeInTheDocument();
    expect(await screen.findByTestId("empty-page-hint")).toHaveTextContent(
      /^Type \/ for commands$/,
    );
  });

  it("with images the empty-page hint mentions pasting one", async () => {
    await mount({ images: makeImages() });
    expect(await screen.findByTestId("empty-page-hint")).toHaveTextContent(
      /^Type \/ for commands, or paste an image$/,
    );
  });
});
