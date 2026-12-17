import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { Paperclip } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { attachmentIdOf, attachmentSrc } from "@rumik/markdown";
import { Button } from "../ui/button";

/** The image types the server accepts (it checks the bytes; this only filters what is offered). */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const IMAGE_ACCEPT = IMAGE_TYPES.join(",");
/** The server's limit per image; checked here first so a big file is refused before it is sent. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * What a description editor needs to hold images. The app supplies the Convex calls; the editor
 * owns the placeholder, the node view and the file handling.
 */
export type DescriptionImages = {
  /**
   * Why an image cannot be added right now (offline, a private draft), or `null`. A paste, a drop
   * or the attach button shows it as a notice and adds nothing; text editing goes on.
   */
  unavailable: string | null;
  /**
   * Uploads one image and resolves to its attachment id. A failure throws an `Error` whose message
   * is fit for the member (the editor shows it as a notice).
   */
  upload(file: File): Promise<string>;
  /** The signed URL of each attached image (`attachments.resolveUrls`); `undefined` while loading. */
  urls: Record<string, string> | undefined;
  /** Shows the member a one-line notice (a refusal or a failed upload). */
  notify(message: string): void;
};

/**
 * The hooks an editor has into its images: shown for the editor's whole life, so the extension
 * reads the latest values through this object rather than closing over them.
 */
export type ImageController = {
  unavailable(): string | null;
  upload(file: File): Promise<string>;
  notify(message: string): void;
  /** An image node was inserted: the host may save. */
  inserted(): void;
  /** `+n` as `n` uploads start, `-1` as each one ends: overlapping batches add up. */
  busy(delta: number): void;
  /** True for an attachment id that belongs to this editor's issue or doc (it has, or had, a URL). */
  knows(attachmentId: string): boolean;
};

type UrlResolver = { urlFor(attachmentId: string): string | undefined };
const NO_URLS: UrlResolver = { urlFor: () => undefined };
const ImageUrlsContext = createContext<UrlResolver>(NO_URLS);

export type ImageType = (typeof IMAGE_TYPES)[number];

const TYPE_REFUSAL = "Only PNG, JPEG, GIF and WebP images can be added.";

// Legacy names some platforms still report for the same formats.
const TYPE_ALIASES: Record<string, ImageType> = {
  "image/x-png": "image/png",
  "image/pjpeg": "image/jpeg",
};

const EXTENSION_TYPES: Record<string, ImageType> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * The image type of a picked, dropped or pasted file, or `null` when it is not one of the four.
 * A webview can hand over a file with an empty `type` (or the generic `application/octet-stream`),
 * so then the extension decides. The server checks the bytes either way.
 */
export function imageTypeOf(file: File): ImageType | null {
  const declared = TYPE_ALIASES[file.type] ?? file.type;
  if ((IMAGE_TYPES as readonly string[]).includes(declared)) return declared as ImageType;
  if (declared !== "" && declared !== "application/octet-stream") return null;
  const dot = file.name.lastIndexOf(".");
  if (dot < 0) return null;
  return EXTENSION_TYPES[file.name.slice(dot + 1).toLowerCase()] ?? null;
}

/** The refusal shown for a file that is not one of the four image types or is over the limit. */
export function checkImageFile(file: File): string | null {
  if (imageTypeOf(file) === null) return TYPE_REFUSAL;
  if (file.size > MAX_IMAGE_BYTES) return "An image is at most 10 MB.";
  return null;
}

/** What `generateUploadUrl` is told: the file's size and type, and its SHA-256 (base64). */
export type UploadDeclaration = { size: number; contentType: string; sha256: string };

/**
 * How to send the bytes: a one-time POST on Convex, a signed PUT on R2. Both name the `pending`
 * row that already reserved the bytes on the workspace's quota.
 */
export type UploadStart =
  | { store: "convex"; attachmentId: string; uploadUrl: string }
  | { store: "r2"; attachmentId: string; url: string; headers: Record<string, string> };

/**
 * How `finalize` names the upload: always the reservation's `attachmentId`, and on Convex also the
 * file the POST returned.
 */
export type UploadRef = { attachmentId: string; storageId?: string };

/**
 * The image type the first bytes show, or `null`. The server decides the type the same way, so
 * a PNG saved as `photo.jpg` (the browser reports `image/jpeg`) is declared as the PNG it is.
 */
export function sniffImageType(bytes: Uint8Array): (typeof IMAGE_TYPES)[number] | null {
  const at = (i: number) => bytes[i] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image/png";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return "image/gif";
  if (
    at(0) === 0x52 &&
    at(1) === 0x49 &&
    at(2) === 0x46 &&
    at(3) === 0x46 &&
    at(8) === 0x57 &&
    at(9) === 0x45 &&
    at(10) === 0x42 &&
    at(11) === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/** The base64 SHA-256 of the bytes of a file, which R2 verifies on write. */
async function sha256Base64(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * A refusal or failure whose message is fit to show the member as it is. Any other error from a
 * network or a server call is shown as a generic copy instead of its raw text.
 */
export class ImageUploadError extends Error {
  override name = "ImageUploadError";
}

/**
 * Uploads one image in the server's three steps: declare it and get a ticket, send the bytes,
 * `finalize`. Resolves to the attachment id. The app passes its own Convex calls; both may throw.
 */
export async function uploadImageFile(
  file: File,
  io: {
    generateUploadUrl(declared: UploadDeclaration): Promise<UploadStart>;
    finalize(ref: UploadRef): Promise<{ attachmentId: string }>;
  },
): Promise<string> {
  const type = imageTypeOf(file);
  const refusal = checkImageFile(file);
  if (type === null || refusal !== null) throw new ImageUploadError(refusal ?? TYPE_REFUSAL);
  const buffer = await file.arrayBuffer();
  const start = await io.generateUploadUrl({
    size: file.size,
    contentType: sniffImageType(new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength))) ?? type,
    sha256: await sha256Base64(buffer),
  });
  const failed = () => new ImageUploadError("The image could not be uploaded. Try again.");
  // A failed send leaves the reserved row and its quota until garbage collection; `finalize` with
  // no file answers `missing` and releases both at once.
  const release = () => io.finalize({ attachmentId: start.attachmentId }).catch(() => undefined);
  if (start.store === "r2") {
    const response = await fetch(start.url, {
      method: "PUT",
      headers: start.headers,
      body: file,
    }).catch(async () => {
      await release();
      throw failed();
    });
    if (!response.ok) {
      await release();
      throw failed();
    }
    return (await io.finalize({ attachmentId: start.attachmentId })).attachmentId;
  }
  const response = await fetch(start.uploadUrl, {
    method: "POST",
    // The type the bytes are, even when the file arrived without one.
    headers: { "Content-Type": type },
    body: file,
  }).catch(async () => {
    await release();
    throw failed();
  });
  if (!response.ok) {
    await release();
    throw failed();
  }
  const { storageId } = (await response.json().catch(() => ({}))) as { storageId?: unknown };
  if (typeof storageId !== "string") {
    await release();
    throw failed();
  }
  return (await io.finalize({ attachmentId: start.attachmentId, storageId })).attachmentId;
}

/** `floor(now / 1 h)`, refreshed on each hour boundary: the cache key `resolveUrls` asks for. */
export function useHourWindow(): number {
  const hour = 60 * 60 * 1000;
  const [window, setWindow] = useState(() => Math.floor(Date.now() / hour));
  useEffect(() => {
    const timer = setTimeout(
      () => setWindow(Math.floor(Date.now() / hour)),
      hour - (Date.now() % hour) + 1000,
    );
    return () => clearTimeout(timer);
  }, [window, hour]);
  return window;
}

/**
 * Wires one editor to its images: the controller the extension calls, and the provider value for
 * the node views. An image uploaded in this editor shows from a local `blob:` URL at once (the
 * modal has no issue to ask a signed URL of yet); every other image comes from `images.urls`.
 */
export function useDescriptionImages(
  images: DescriptionImages | undefined,
  hooks: { onInserted?: () => void; onBusyChange?: (busy: boolean) => void } = {},
) {
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const [locals, setLocals] = useState<Record<string, string>>({});
  const localsRef = useRef(locals);
  const running = useRef(0);
  const urlsRef = useRef<Record<string, string> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const url of Object.values(localsRef.current)) URL.revokeObjectURL?.(url);
      // The uploads still running report to nobody: the host's busy flag must not stay set.
      if (running.current > 0) hooksRef.current.onBusyChange?.(false);
      running.current = 0;
    };
  }, []);

  const controller = useMemo<ImageController>(
    () => ({
      unavailable: () =>
        imagesRef.current === undefined
          ? "Images are not available here."
          : imagesRef.current.unavailable,
      notify: (message) => imagesRef.current?.notify(message),
      inserted: () => hooksRef.current.onInserted?.(),
      busy: (delta) => {
        if (!mounted.current) return;
        const was = running.current > 0;
        running.current = Math.max(0, running.current + delta);
        if (was !== running.current > 0) hooksRef.current.onBusyChange?.(running.current > 0);
      },
      knows: (id) => localsRef.current[id] !== undefined || urlsRef.current?.[id] !== undefined,
      upload: async (file) => {
        const current = imagesRef.current;
        if (current === undefined) throw new Error("Images are not available here.");
        const id = await current.upload(file);
        // A preview made after the editor left would never be revoked.
        if (mounted.current && typeof URL.createObjectURL === "function") {
          const url = URL.createObjectURL(file);
          localsRef.current = { ...localsRef.current, [id]: url };
          setLocals(localsRef.current);
        }
        return id;
      },
    }),
    [],
  );

  const urls = images?.urls;
  urlsRef.current = urls;
  const resolver = useMemo<UrlResolver>(
    () => ({ urlFor: (id) => locals[id] ?? urls?.[id] }),
    [locals, urls],
  );
  return { controller, resolver };
}

/** Gives the node views of an editor their image URLs. */
export function ImageUrlsProvider({
  value,
  children,
}: {
  value: UrlResolver;
  children: ReactNode;
}) {
  return <ImageUrlsContext.Provider value={value}>{children}</ImageUrlsContext.Provider>;
}

const SAFE_LINK = /^https?:\/\//i;

/**
 * An image of a body. `attachment:<id>` shows the signed or local URL, or its alt text while there
 * is none (offline, loading, expired). Any other source stays a link, never fetched, so opening an
 * issue pings no third-party host. The stored node is the plain `image`, so Markdown is unchanged.
 */
function AttachmentImageView({
  node,
  selected,
  remote = "link",
}: NodeViewProps & { remote?: "link" | "image" }) {
  const src = String(node.attrs.src ?? "");
  const alt = String(node.attrs.alt ?? "");
  const { urlFor } = useContext(ImageUrlsContext);
  const [broken, setBroken] = useState<string | null>(null);
  const id = attachmentIdOf(src);
  const className = (extra: string) =>
    `rumik-md-image ${extra}${selected ? " rumik-md-image--selected" : ""}`;

  if (id === null) {
    if (remote === "image" && SAFE_LINK.test(src)) {
      // A doc page has always shown its web images as pictures; only an issue never fetches them.
      return (
        <NodeViewWrapper as="span" className={className("rumik-md-image--loaded")}>
          <img src={src} alt={alt} draggable={false} />
        </NodeViewWrapper>
      );
    }
    return (
      <NodeViewWrapper as="span" className={className("rumik-md-image--remote")}>
        {SAFE_LINK.test(src) ? (
          <a href={src} target="_blank" rel="noreferrer noopener" contentEditable={false}>
            {alt === "" ? src : alt}
          </a>
        ) : (
          <span contentEditable={false}>{alt === "" ? "Image" : alt}</span>
        )}
      </NodeViewWrapper>
    );
  }
  const url = urlFor(id);
  if (url === undefined || url === broken) {
    return (
      <NodeViewWrapper as="span" className={className("rumik-md-image--missing")}>
        <span contentEditable={false} role="img" aria-label={alt === "" ? "Image" : alt}>
          {alt === "" ? "Image" : alt}
        </span>
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper as="span" className={className("rumik-md-image--loaded")}>
      <img src={url} alt={alt} draggable={false} onError={() => setBroken(url)} />
    </NodeViewWrapper>
  );
}

export const attachmentImageView = ReactNodeViewRenderer(AttachmentImageView, { as: "span" });

/**
 * The same node view for a Docs page: an uploaded image resolves as in an issue, and a web (`https:`)
 * image keeps showing as a picture, as the page did before it had uploads.
 */
export const docImageView = ReactNodeViewRenderer(
  (props: NodeViewProps) => <AttachmentImageView {...props} remote="image" />,
  { as: "span" },
);

type Placeholder = { id: string; label: string };
type UploadMeta = { add?: { pos: number } & Placeholder; remove?: string };
const uploadKey = new PluginKey<DecorationSet>("rumikImageUpload");

function placeholderElement(label: string): HTMLElement {
  const element = document.createElement("span");
  element.className = "rumik-md-upload";
  element.contentEditable = "false";
  element.setAttribute("role", "status");
  element.textContent = `Uploading ${label}…`;
  return element;
}

function findPlaceholder(editor: Editor, id: string): number | null {
  const set = uploadKey.getState(editor.state);
  const found = set?.find(undefined, undefined, (spec) => (spec as Placeholder).id === id)[0];
  return found === undefined ? null : found.from;
}

// An image by its declared type, or by its name when the webview left the type empty. A file that
// is neither (a PDF, say) is ignored, as before.
const imageFilesOf = (files: FileList | null | undefined): File[] =>
  Array.from(files ?? []).filter(
    (file) => file.type.startsWith("image/") || imageTypeOf(file) !== null,
  );

let nextUpload = 0;

/**
 * Uploads `files` in order, one placeholder at a time, and inserts each image where its placeholder
 * stands (the text may have moved meanwhile). A refusal or a failed file is shown as a notice and
 * the rest go on. Nothing is inserted for a placeholder the member deleted.
 */
export async function uploadImages(
  editor: Editor,
  controller: ImageController,
  files: File[],
  position: number,
): Promise<void> {
  if (files.length === 0 || !editor.isEditable) return;
  const refusal = controller.unavailable();
  if (refusal !== null) {
    controller.notify(refusal);
    return;
  }
  let at = Math.min(position, editor.state.doc.content.size);
  // An image cannot sit inside a code block: it goes after it.
  const $at = editor.state.doc.resolve(at);
  if ($at.parent.type.spec.code === true) at = $at.after();
  controller.busy(files.length);
  for (const file of files) {
    if (editor.isDestroyed) {
      controller.busy(-1);
      continue;
    }
    const id = `upload-${(nextUpload += 1)}`;
    const invalid = checkImageFile(file);
    if (invalid !== null) {
      controller.notify(invalid);
    } else {
      try {
        at = Math.min(at, editor.state.doc.content.size);
        editor.view.dispatch(
          editor.state.tr.setMeta(uploadKey, {
            add: { id, label: file.name || "image", pos: at },
          } satisfies UploadMeta),
        );
        const attachmentId = await controller.upload(file);
        const where = findPlaceholder(editor, id);
        if (where !== null && !editor.isDestroyed) {
          const alt = (file.name || "image").replace(/\.[^.]+$/, "").slice(0, 100);
          const { state } = editor;
          const node = state.schema.nodes.image?.create({ src: attachmentSrc(attachmentId), alt });
          if (node !== undefined) {
            const tr = state.tr.setMeta(uploadKey, { remove: id } satisfies UploadMeta);
            tr.insert(where, node);
            editor.view.dispatch(tr);
            // The next file goes after this one, even where the insert had to open a paragraph.
            at = tr.mapping.map(where, 1);
            controller.inserted();
          }
        }
      } catch (error) {
        controller.notify(
          error instanceof Error && error.message !== ""
            ? error.message
            : "The image could not be uploaded. Try again.",
        );
      } finally {
        if (!editor.isDestroyed && findPlaceholder(editor, id) !== null) {
          editor.view.dispatch(
            editor.state.tr.setMeta(uploadKey, { remove: id } satisfies UploadMeta),
          );
        }
      }
    }
    controller.busy(-1);
  }
}

/**
 * Drops from pasted HTML every `<img>` an issue body would refuse: `data:`, `blob:`, `file:`, and an
 * `attachment:` id this issue does not hold. `http(s):` images stay (shown as links, never fetched).
 */
function stripUnsafeImages(html: string, knows: (attachmentId: string) => boolean): string {
  if (!/<img\b/i.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const image of Array.from(template.content.querySelectorAll("img"))) {
    const src = image.getAttribute("src") ?? "";
    const id = attachmentIdOf(src);
    // An `attachment:` image of another issue (copied from its page) would be refused on save.
    if (id === null ? !SAFE_LINK.test(src) : !knows(id)) image.remove();
  }
  return template.innerHTML;
}

/**
 * Pasting or dropping image files uploads them. A paste that also carries text keeps the text (a
 * spreadsheet copy brings a picture of its cells); `<img>` tags with sources an issue body refuses
 * are dropped from pasted HTML, so a saved description is never rejected for a stray `data:` image.
 */
export function createImageUploadExtension(getController: () => ImageController | null) {
  return Extension.create({
    name: "rumikImageUpload",
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        new Plugin({
          key: uploadKey,
          state: {
            init: () => DecorationSet.empty,
            apply(tr, set) {
              let next = set.map(tr.mapping, tr.doc);
              const meta = tr.getMeta(uploadKey) as UploadMeta | undefined;
              if (meta?.add !== undefined) {
                const { id, label, pos } = meta.add;
                next = next.add(tr.doc, [
                  Decoration.widget(pos, () => placeholderElement(label), {
                    id,
                    label,
                    side: 1,
                  } as Placeholder),
                ]);
              }
              if (meta?.remove !== undefined) {
                const gone = next.find(
                  undefined,
                  undefined,
                  (spec) => (spec as Placeholder).id === meta.remove,
                );
                next = next.remove(gone);
              }
              return next;
            },
          },
          props: {
            decorations: (state) => uploadKey.getState(state) ?? null,
            transformPastedHTML: (html) =>
              stripUnsafeImages(html, (id) => getController()?.knows(id) ?? false),
            handlePaste: (view, event) => {
              const controller = getController();
              const files = imageFilesOf(event.clipboardData?.files);
              if (controller === null || files.length === 0) return false;
              if ((event.clipboardData?.getData("text/plain") ?? "").trim() !== "") return false;
              event.preventDefault();
              void uploadImages(editor, controller, files, view.state.selection.to);
              return true;
            },
            handleDrop: (view, event) => {
              const controller = getController();
              const files = imageFilesOf(event.dataTransfer?.files);
              if (controller === null || files.length === 0) return false;
              event.preventDefault();
              const at =
                view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
                view.state.selection.to;
              void uploadImages(editor, controller, files, at);
              return true;
            },
          },
        }),
      ];
    },
  });
}

/**
 * The attach button: opens the file picker filtered to the four image types and hands the chosen
 * files on. While `refusal` is set it shows that notice instead of opening the picker.
 */
export function ImageFileButton({
  onFiles,
  refusal,
  onRefused,
  disabled,
}: {
  onFiles(files: File[]): void;
  refusal: string | null;
  onRefused(message: string): void;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={IMAGE_ACCEPT}
        hidden
        data-testid="image-file-input"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Attach images"
        title="Attach images"
        {...(disabled === undefined ? {} : { disabled })}
        onClick={() => (refusal === null ? input.current?.click() : onRefused(refusal))}
      >
        <Paperclip size={15} />
      </Button>
    </>
  );
}
