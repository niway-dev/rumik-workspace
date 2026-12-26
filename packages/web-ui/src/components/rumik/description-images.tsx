import { Extension, type Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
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
import { FILE_BLOCK_NAME, attachmentIdOf, attachmentSrc } from "@rumik/markdown";
import { Button } from "../ui/button";
import { EDITOR_COPY } from "../../lib/copy/editor";
import type { Localized } from "../../lib/copy/messages";
import { useUiCopy } from "../../lib/copy/context";

/** The image types the server accepts (it checks the bytes; this only filters what is offered). */
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const IMAGE_ACCEPT = IMAGE_TYPES.join(",");
/** The video and document types a `fileBlock` holds. */
export const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"] as const;
export const PDF_TYPE = "application/pdf";
/** Everything the server accepts: images, MP4, MOV, WebM and PDF. */
export const ATTACHMENT_TYPES = [...IMAGE_TYPES, ...VIDEO_TYPES, PDF_TYPE] as const;
export const ATTACHMENT_ACCEPT = ATTACHMENT_TYPES.join(",");
const MiB = 1024 * 1024;
/** The server's limit per image; checked here first so a big file is refused before it is sent. */
export const MAX_IMAGE_BYTES = 10 * MiB;
/**
 * The most a video may be on any store. A Convex-stored video is capped lower (20 MiB); only the
 * server knows the store, so it refuses the rest with its own message.
 */
export const MAX_VIDEO_BYTES = 100 * MiB;
export const MAX_PDF_BYTES = 20 * MiB;

/** What the view needs of an attachment's row next to its URL (`attachments.resolveUrls`). */
export type AttachmentFileInfo = { contentType: string; size: number; fileName?: string };

/**
 * What a description editor needs to hold images and files. The app supplies the Convex calls; the
 * editor owns the placeholder, the node views and the file handling.
 */
export type DescriptionImages = {
  /**
   * Why a file cannot be added right now (offline, a private draft), or `null`. A paste, a drop
   * or the attach button shows it as a notice and adds nothing; text editing goes on.
   */
  unavailable: string | null;
  /**
   * Uploads one file and resolves to its attachment id. `onProgress` is called with the share of
   * the bytes sent, from 0 to 1. A failure throws an `Error` whose message is fit for the member
   * (the editor shows it as a notice).
   */
  upload(file: File, onProgress?: (fraction: number) => void): Promise<string>;
  /** The signed URL of each attached file (`attachments.resolveUrls`); `undefined` while loading. */
  urls: Record<string, string> | undefined;
  /** The type, size and name of each file in `urls`; a file block picks its player from it. */
  files?: Record<string, AttachmentFileInfo> | undefined;
  /**
   * True while the device cannot reach the server: a file block then says it "Needs a connection"
   * instead of "Loading…", since no URL will arrive.
   */
  offline?: boolean;
  /** Shows the member a one-line notice (a refusal or a failed upload). */
  notify(message: string): void;
};

/**
 * The hooks an editor has into its images: shown for the editor's whole life, so the extension
 * reads the latest values through this object rather than closing over them.
 */
export type ImageController = {
  unavailable(): string | null;
  upload(file: File, onProgress?: (fraction: number) => void): Promise<string>;
  notify(message: string): void;
  /** An image or file node was inserted: the host may save. */
  inserted(): void;
  /** `+n` as `n` uploads start, `-1` as each one ends: overlapping batches add up. */
  busy(delta: number): void;
  /** True for an attachment id that belongs to this editor's issue or doc (it has, or had, a URL). */
  knows(attachmentId: string): boolean;
  /** What this editor says about files; English when absent. */
  words?: FileWords;
};

type FileWords = Localized<typeof EDITOR_COPY.file>;

/** Where a node view finds the URL and the row facts of an attachment. */
export type UrlResolver = {
  urlFor(attachmentId: string): string | undefined;
  fileFor(attachmentId: string): AttachmentFileInfo | undefined;
  /** No URL will arrive: the device is offline, or this editor has no upload pipeline at all. */
  offline: boolean;
  /** The URLs have not arrived yet (and the device is online). */
  loading: boolean;
};
const NO_URLS: UrlResolver = {
  urlFor: () => undefined,
  fileFor: () => undefined,
  offline: true,
  loading: false,
};
export const ImageUrlsContext = createContext<UrlResolver>(NO_URLS);

export type ImageType = (typeof IMAGE_TYPES)[number];
export type AttachmentType = (typeof ATTACHMENT_TYPES)[number];

// Legacy names some platforms still report for the same formats.
const TYPE_ALIASES: Record<string, AttachmentType> = {
  "image/x-png": "image/png",
  "image/pjpeg": "image/jpeg",
  "video/x-m4v": "video/mp4",
  "video/x-quicktime": "video/quicktime",
  "application/x-pdf": "application/pdf",
};

const EXTENSION_TYPES: Record<string, AttachmentType> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  pdf: "application/pdf",
};

/**
 * The attachment type of a picked, dropped or pasted file, or `null` when it is none of the eight.
 * A webview can hand over a file with an empty `type` (or the generic `application/octet-stream`),
 * so then the extension decides. The server checks the bytes either way.
 */
export function attachmentTypeOf(file: File): AttachmentType | null {
  const declared = TYPE_ALIASES[file.type] ?? file.type;
  if ((ATTACHMENT_TYPES as readonly string[]).includes(declared)) return declared as AttachmentType;
  if (declared !== "" && declared !== "application/octet-stream") return null;
  return attachmentTypeOfName(file.name);
}

/** The attachment type a file name's extension says, or `null`. */
export function attachmentTypeOfName(name: string): AttachmentType | null {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  return EXTENSION_TYPES[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** True for the four image types: an image goes in the text, any other file is a block. */
export const isImageType = (type: string): boolean =>
  (IMAGE_TYPES as readonly string[]).includes(type);

/** The image type of a file, or `null` when it is not one of the four. */
export function imageTypeOf(file: File): ImageType | null {
  const type = attachmentTypeOf(file);
  return type !== null && isImageType(type) ? (type as ImageType) : null;
}

/** The refusal shown for a file of another type or over the limit of its kind. */
export function checkAttachmentFile(
  file: File,
  words: FileWords = EDITOR_COPY.file,
): string | null {
  const type = attachmentTypeOf(file);
  if (type === null) return words.typeRefused;
  if (isImageType(type)) return file.size > MAX_IMAGE_BYTES ? words.imageTooBig : null;
  if (type === PDF_TYPE) return file.size > MAX_PDF_BYTES ? words.pdfTooBig : null;
  return file.size > MAX_VIDEO_BYTES ? words.videoTooBig : null;
}

/** What `generateUploadUrl` is told: the file's type, size, SHA-256 (base64) and name. */
export type UploadDeclaration = {
  size: number;
  contentType: string;
  sha256: string;
  fileName?: string;
};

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

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  signature.every((byte, i) => bytes[offset + i] === byte);

/**
 * The attachment type the first bytes show, or `null`. The server decides the type the same way,
 * so a PNG saved as `photo.jpg` (the browser reports `image/jpeg`) is declared as the PNG it is.
 * A video is told by its `ftyp` box (MP4 or MOV) or its EBML header (WebM); the server tells the
 * brands (a HEIC picture is an `ftyp` file too) and refuses what is not video.
 */
export function sniffAttachmentType(bytes: Uint8Array): AttachmentType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return PDF_TYPE;
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) {
    return startsWith(bytes, [0x71, 0x74, 0x20, 0x20], 8) ? "video/quicktime" : "video/mp4";
  }
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return "video/webm";
  return null;
}

/** The image type the first bytes show, or `null`. */
export function sniffImageType(bytes: Uint8Array): ImageType | null {
  const type = sniffAttachmentType(bytes);
  return type !== null && isImageType(type) ? (type as ImageType) : null;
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

type SendResult = { ok: boolean; json(): Promise<unknown> };

/**
 * Sends the bytes. `fetch` cannot report how much of a body left, so with a progress callback (and
 * an `XMLHttpRequest`) the send goes through one; every failure rejects.
 */
function sendBytes(
  method: "POST" | "PUT",
  url: string,
  headers: Record<string, string>,
  file: File,
  onProgress: ((fraction: number) => void) | undefined,
): Promise<SendResult> {
  if (onProgress === undefined || typeof XMLHttpRequest === "undefined") {
    return fetch(url, { method, headers, body: file });
  }
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onerror = () => reject(new Error("network"));
    request.onabort = () => reject(new Error("aborted"));
    request.onload = () =>
      resolve({
        ok: request.status >= 200 && request.status < 300,
        json: async () => JSON.parse(request.responseText) as unknown,
      });
    request.send(file);
  });
}

/**
 * Uploads one file in the server's three steps: declare it and get a ticket, send the bytes,
 * `finalize`. Resolves to the attachment id. The app passes its own Convex calls; both may throw.
 * `onProgress` gets the share of the bytes sent, from 0 to 1.
 */
export async function uploadAttachmentFile(
  file: File,
  io: {
    generateUploadUrl(declared: UploadDeclaration): Promise<UploadStart>;
    finalize(ref: UploadRef): Promise<{ attachmentId: string }>;
  },
  onProgress?: (fraction: number) => void,
  words: FileWords = EDITOR_COPY.file,
): Promise<string> {
  const type = attachmentTypeOf(file);
  const refusal = checkAttachmentFile(file, words);
  if (type === null || refusal !== null) {
    throw new ImageUploadError(refusal ?? words.typeRefused);
  }
  const buffer = await file.arrayBuffer();
  const contentType =
    sniffAttachmentType(new Uint8Array(buffer, 0, Math.min(12, buffer.byteLength))) ?? type;
  const start = await io.generateUploadUrl({
    size: file.size,
    contentType,
    sha256: await sha256Base64(buffer),
    ...(file.name === "" ? {} : { fileName: file.name }),
  });
  const failed = () => new ImageUploadError(words.uploadFailed);
  // A failed send leaves the reserved row and its quota until garbage collection; `finalize` with
  // no file answers `missing` and releases both at once.
  const release = () => io.finalize({ attachmentId: start.attachmentId }).catch(() => undefined);
  const send =
    start.store === "r2"
      ? sendBytes("PUT", start.url, start.headers, file, onProgress)
      : // The type the bytes are, even when the file arrived without one.
        sendBytes("POST", start.uploadUrl, { "Content-Type": contentType }, file, onProgress);
  const response = await send.catch(async () => {
    await release();
    throw failed();
  });
  if (!response.ok) {
    await release();
    throw failed();
  }
  if (start.store === "r2") {
    return (await io.finalize({ attachmentId: start.attachmentId })).attachmentId;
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
  type Local = { url: string; info: AttachmentFileInfo };
  const [locals, setLocals] = useState<Record<string, Local>>({});
  const localsRef = useRef(locals);
  const running = useRef(0);
  const urlsRef = useRef<Record<string, string> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const { url } of Object.values(localsRef.current)) URL.revokeObjectURL?.(url);
      // The uploads still running report to nobody: the host's busy flag must not stay set.
      if (running.current > 0) hooksRef.current.onBusyChange?.(false);
      running.current = 0;
    };
  }, []);

  const words = useUiCopy().editor.file;
  const wordsRef = useRef(words);
  wordsRef.current = words;

  const controller = useMemo<ImageController>(
    () => ({
      get words() {
        return wordsRef.current;
      },
      unavailable: () =>
        imagesRef.current === undefined
          ? wordsRef.current.unavailableHere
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
      upload: async (file, onProgress) => {
        const current = imagesRef.current;
        if (current === undefined) throw new Error(wordsRef.current.unavailableHere);
        const id = await current.upload(file, onProgress);
        // A preview made after the editor left would never be revoked.
        if (mounted.current && typeof URL.createObjectURL === "function") {
          const url = URL.createObjectURL(file);
          const info = {
            contentType: attachmentTypeOf(file) ?? file.type,
            size: file.size,
            ...(file.name === "" ? {} : { fileName: file.name }),
          };
          localsRef.current = { ...localsRef.current, [id]: { url, info } };
          setLocals(localsRef.current);
        }
        return id;
      },
    }),
    [],
  );

  const urls = images?.urls;
  const files = images?.files;
  const offline = images === undefined || images.offline === true;
  urlsRef.current = urls;
  const resolver = useMemo<UrlResolver>(
    () => ({
      urlFor: (id) => locals[id]?.url ?? urls?.[id],
      fileFor: (id) => locals[id]?.info ?? files?.[id],
      offline,
      loading: !offline && urls === undefined,
    }),
    [locals, urls, files, offline],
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
  const imageName = useUiCopy().editor.file.image;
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
          <span contentEditable={false}>{alt === "" ? imageName : alt}</span>
        )}
      </NodeViewWrapper>
    );
  }
  const url = urlFor(id);
  if (url === undefined || url === broken) {
    return (
      <NodeViewWrapper as="span" className={className("rumik-md-image--missing")}>
        <span contentEditable={false} role="img" aria-label={alt === "" ? imageName : alt}>
          {alt === "" ? imageName : alt}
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

type Placeholder = { id: string; label: string; block: boolean; words: FileWords };
type UploadMeta = { add?: { pos: number } & Placeholder; remove?: string };
const uploadKey = new PluginKey<DecorationSet>("rumikImageUpload");

// The placeholder elements by upload id, so the progress of a send can reach its element without a
// transaction per event.
const placeholders = new Map<string, { element: HTMLElement; words: FileWords }>();

function placeholderElement({ id, label, block, words }: Placeholder): HTMLElement {
  const element = document.createElement(block ? "div" : "span");
  element.className = block ? "rumik-md-upload rumik-md-upload--block" : "rumik-md-upload";
  element.contentEditable = "false";
  element.setAttribute("role", "status");
  element.dataset.uploadLabel = label;
  element.textContent = words.uploading({ label });
  placeholders.set(id, { element, words });
  return element;
}

/** Shows how much of an upload has been sent in its placeholder, as a percentage. */
function showProgress(id: string, fraction: number) {
  const placeholder = placeholders.get(id);
  if (placeholder === undefined) return;
  const { element, words } = placeholder;
  const percent = Math.min(100, Math.max(0, Math.round(fraction * 100)));
  element.textContent = words.uploadingPercent({
    label: element.dataset.uploadLabel ?? words.genericFile,
    percent,
  });
  element.style.setProperty("--upload-progress", `${percent}%`);
}

/** True while an upload placeholder sits in the document: replacing the whole text would drop it. */
export function hasUploadInFlight(editor: Editor): boolean {
  const set = uploadKey.getState(editor.state);
  return set !== undefined && set.find().length > 0;
}

function findPlaceholder(editor: Editor, id: string): number | null {
  const set = uploadKey.getState(editor.state);
  const found = set?.find(undefined, undefined, (spec) => (spec as Placeholder).id === id)[0];
  return found === undefined ? null : found.from;
}

// A supported attachment by its declared type, or by its name when the webview left the type empty.
// A file of any other type is ignored, as before.
const attachmentFilesOf = (files: FileList | null | undefined): File[] =>
  Array.from(files ?? []).filter(
    (file) => file.type.startsWith("image/") || attachmentTypeOf(file) !== null,
  );

/**
 * The block boundary a file block lands on for a drop or a paste at `pos`: a `fileBlock` is a
 * top-level block (the Markdown dialect only reads `[name](attachment:<id>)` alone in a paragraph
 * of the body as one), so a position inside any block moves to the nearer edge of the top-level
 * block that holds it.
 */
export function blockBoundary(doc: ProseMirrorNode, pos: number): number {
  const at = Math.min(Math.max(pos, 0), doc.content.size);
  const $pos = doc.resolve(at);
  if ($pos.depth === 0) return at;
  const start = $pos.before(1);
  const end = $pos.after(1);
  return at - start <= end - at ? start : end;
}

/** The first bytes of a file, enough for `sniffAttachmentType`, without reading the whole of it. */
function readHead(file: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file.slice(0, 12));
  });
}

let nextUpload = 0;

/**
 * Uploads `files` in order, one placeholder at a time, and inserts each where its placeholder stands
 * (the text may have moved meanwhile): an image in the text, any other file as a block at the
 * nearest block boundary. A refusal or a failed file is shown as a notice and the rest go on.
 * Nothing is inserted for a placeholder the member deleted.
 */
export async function uploadFiles(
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
    const words = controller.words ?? EDITOR_COPY.file;
    const invalid = checkAttachmentFile(file, words);
    const type = attachmentTypeOf(file);
    // The bytes decide what the file is, as at upload: a `.png` that holds a PDF is a block.
    // A file that cannot be read here falls back to its name; the upload then reports it.
    const sniffed =
      invalid === null
        ? await readHead(file).then(
            (head) => sniffAttachmentType(new Uint8Array(head)),
            () => null,
          )
        : null;
    const block = (sniffed ?? type) !== null && !isImageType((sniffed ?? type) as string);
    if (invalid !== null) {
      controller.notify(invalid);
    } else {
      try {
        at = Math.min(at, editor.state.doc.content.size);
        if (block) at = blockBoundary(editor.state.doc, at);
        editor.view.dispatch(
          editor.state.tr.setMeta(uploadKey, {
            add: {
              id,
              label: file.name || (block ? words.genericFile : words.genericImage),
              pos: at,
              block,
              words,
            },
          } satisfies UploadMeta),
        );
        const attachmentId = await controller.upload(file, (fraction) =>
          showProgress(id, fraction),
        );
        const where = findPlaceholder(editor, id);
        if (where !== null && !editor.isDestroyed) {
          const { state } = editor;
          const name = file.name || (block ? words.genericFile : words.genericImage);
          const node = block
            ? state.schema.nodes[FILE_BLOCK_NAME]?.create({
                src: attachmentSrc(attachmentId),
                name,
              })
            : state.schema.nodes.image?.create({
                src: attachmentSrc(attachmentId),
                alt: name.replace(/\.[^.]+$/, "").slice(0, 100),
              });
          if (node !== undefined) {
            const tr = state.tr.setMeta(uploadKey, { remove: id } satisfies UploadMeta);
            // The placeholder's edge may have become the inside of a block (a paste in the text).
            const target = block ? blockBoundary(tr.doc, where) : where;
            tr.insert(target, node);
            editor.view.dispatch(tr);
            // The next file goes after this one, even where the insert had to open a paragraph.
            at = tr.mapping.map(target, 1);
            controller.inserted();
          }
        }
      } catch (error) {
        controller.notify(
          error instanceof Error && error.message !== "" ? error.message : words.uploadFailed,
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
 * A file block (`[data-file-block]`) stays only when it names a file this body holds.
 */
function stripUnsafeImages(html: string, knows: (attachmentId: string) => boolean): string {
  if (!/<img\b|data-file-block/i.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const image of Array.from(template.content.querySelectorAll("img"))) {
    const src = image.getAttribute("src") ?? "";
    const id = attachmentIdOf(src);
    // An `attachment:` image of another issue (copied from its page) would be refused on save.
    if (id === null ? !SAFE_LINK.test(src) : !knows(id)) image.remove();
  }
  for (const block of Array.from(template.content.querySelectorAll("[data-file-block]"))) {
    const id = attachmentIdOf(block.getAttribute("data-src") ?? "");
    if (id === null || !knows(id)) block.remove();
  }
  return template.innerHTML;
}

type DropMeta = { at: number | null };
const dropKey = new PluginKey<number | null>("rumikFileDrop");

function dropIndicatorElement(): HTMLElement {
  const element = document.createElement("div");
  element.className = "rumik-file-drop";
  element.contentEditable = "false";
  element.setAttribute("aria-hidden", "true");
  return element;
}

/**
 * The drop indicator for a file dragged in from the desktop. ProseMirror's own drop cursor snaps to
 * block boundaries only for a drag that started in the editor; a file from outside would show it
 * inside a line of text, though a video or a PDF lands between blocks. So this plugin draws a line
 * at the boundary the file will land on (the same `blockBoundary` the drop uses) and marks the
 * editor `data-file-drag`, which the stylesheet uses to hide the drop cursor for that drag (the
 * drop cursor listens on the editor itself, so a plugin cannot stop it). A drag of images alone is
 * left to the drop cursor: an image lands in the text.
 */
function createFileDropPlugin(getController: () => ImageController | null) {
  const clear = (view: EditorView) => {
    if (dropKey.getState(view.state) !== null) {
      view.dispatch(view.state.tr.setMeta(dropKey, { at: null } satisfies DropMeta));
    }
  };
  return new Plugin<number | null>({
    key: dropKey,
    state: {
      init: () => null,
      apply(tr, at) {
        const meta = tr.getMeta(dropKey) as DropMeta | undefined;
        if (meta !== undefined) return meta.at;
        return tr.docChanged ? null : at;
      },
    },
    props: {
      attributes(state): Record<string, string> {
        return dropKey.getState(state) === null ? {} : { "data-file-drag": "" };
      },
      decorations(state) {
        const at = dropKey.getState(state);
        return at === null || at === undefined
          ? null
          : DecorationSet.create(state.doc, [
              Decoration.widget(at, dropIndicatorElement, { key: "rumik-file-drop", side: -1 }),
            ]);
      },
      handleDOMEvents: {
        dragover(view, event) {
          const transfer = event.dataTransfer;
          if (
            getController() === null ||
            !view.editable ||
            view.dragging !== null ||
            transfer === null ||
            !Array.from(transfer.types).includes("Files")
          ) {
            return false;
          }
          const items = Array.from(transfer.items ?? []).filter((item) => item.kind === "file");
          const unsupported = (type: string) =>
            type !== "" && !(ATTACHMENT_TYPES as readonly string[]).includes(type);
          if (
            items.length > 0 &&
            items.every((item) => item.type.startsWith("image/") || unsupported(item.type))
          ) {
            // Pictures land in the text, and a file of another type is refused: no boundary line.
            clear(view);
            return false;
          }
          const where = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (where === null) return false;
          event.preventDefault();
          const at = blockBoundary(view.state.doc, where.pos);
          if (dropKey.getState(view.state) !== at) {
            view.dispatch(view.state.tr.setMeta(dropKey, { at } satisfies DropMeta));
          }
          return false;
        },
        dragleave(view, event) {
          const to = event.relatedTarget;
          // WebKit reports no `relatedTarget` as the pointer crosses a child: then the pointer's
          // place decides, so the line does not flicker inside the editor.
          const outside =
            to instanceof Node
              ? !view.dom.contains(to)
              : (() => {
                  const box = view.dom.getBoundingClientRect();
                  return (
                    event.clientX < box.left ||
                    event.clientX > box.right ||
                    event.clientY < box.top ||
                    event.clientY > box.bottom
                  );
                })();
          if (outside) clear(view);
          return false;
        },
        drop(view) {
          clear(view);
          return false;
        },
        dragend(view) {
          clear(view);
          return false;
        },
      },
    },
  });
}

/**
 * Pasting or dropping files uploads them. A paste that also carries text keeps the text (a
 * spreadsheet copy brings a picture of its cells); `<img>` tags with sources an issue body refuses
 * are dropped from pasted HTML, so a saved description is never rejected for a stray `data:` image.
 */
export function createImageUploadExtension(getController: () => ImageController | null) {
  return Extension.create({
    name: "rumikImageUpload",
    addProseMirrorPlugins() {
      const editor = this.editor;
      return [
        createFileDropPlugin(getController),
        new Plugin({
          key: uploadKey,
          state: {
            init: () => DecorationSet.empty,
            apply(tr, set) {
              let next = set.map(tr.mapping, tr.doc);
              const meta = tr.getMeta(uploadKey) as UploadMeta | undefined;
              if (meta?.add !== undefined) {
                const { id, label, pos, block, words } = meta.add;
                next = next.add(tr.doc, [
                  Decoration.widget(pos, () => placeholderElement({ id, label, block, words }), {
                    id,
                    label,
                    block,
                    words,
                    side: 1,
                    destroy: () => placeholders.delete(id),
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
              const files = attachmentFilesOf(event.clipboardData?.files);
              if (controller === null || files.length === 0) return false;
              if ((event.clipboardData?.getData("text/plain") ?? "").trim() !== "") return false;
              event.preventDefault();
              void uploadFiles(editor, controller, files, view.state.selection.to);
              return true;
            },
            handleDrop: (view, event) => {
              const controller = getController();
              const files = attachmentFilesOf(event.dataTransfer?.files);
              if (controller === null || files.length === 0) return false;
              event.preventDefault();
              const at =
                view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
                view.state.selection.to;
              void uploadFiles(editor, controller, files, at);
              return true;
            },
          },
        }),
      ];
    },
  });
}

/**
 * The attach button: opens the file picker filtered to the types the server accepts (images, MP4,
 * MOV, WebM, PDF) and hands the chosen files on. While `refusal` is set it shows that notice instead of opening the picker.
 */
export function AttachFileButton({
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
  const words = useUiCopy().editor.file;
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept={ATTACHMENT_ACCEPT}
        hidden
        data-testid="attach-file-input"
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
        aria-label={words.attach}
        title={words.attach}
        {...(disabled === undefined ? {} : { disabled })}
        onClick={() => (refusal === null ? input.current?.click() : onRefused(refusal))}
      >
        <Paperclip size={15} />
      </Button>
    </>
  );
}
