import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { FileText, Film } from "lucide-react";
import { useContext, useState, type ReactNode } from "react";
import { attachmentIdOf } from "@rumik/markdown";
import { Button } from "../ui/button";
import {
  ImageUrlsContext,
  attachmentTypeOfName,
  type AttachmentFileInfo,
} from "./description-images";
import { useUiCopy } from "../../lib/copy/context";

/** `1.4 MB`, `820 KB`: the size a file card shows. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${Math.round(kilobytes)} KB`;
  const megabytes = kilobytes / 1024;
  if (megabytes < 1024) return `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`;
  return `${(megabytes / 1024).toFixed(1)} GB`;
}

export type FileBlockPresentationProps = {
  name: string;
  url: string | undefined;
  info: AttachmentFileInfo | undefined;
  offline: boolean;
  loading: boolean;
  editable?: boolean;
  children: (kind: "video" | "card", body: ReactNode) => ReactNode;
};

export function FileBlockPresentation({
  name,
  url,
  info,
  offline,
  loading,
  editable = false,
  children,
}: FileBlockPresentationProps) {
  const copy = useUiCopy().editor.file;
  const [unplayable, setUnplayable] = useState<string | null>(null);
  const type = info?.contentType ?? attachmentTypeOfName(name) ?? "";
  const video = type.startsWith("video/");

  if (url !== undefined && video && unplayable !== url) {
    return children(
      "video",
      <>
        <video
          controls
          preload="metadata"
          src={url}
          aria-label={name}
          onError={() => setUnplayable(url)}
        />
        <div
          className="rumik-md-file__caption"
          contentEditable={editable ? false : undefined}
          data-drag-handle={editable ? "" : undefined}
        >
          {name}
        </div>
      </>,
    );
  }

  const status =
    url !== undefined
      ? null
      : offline
        ? copy.needsConnection
        : loading
          ? copy.loading
          : copy.unavailable;
  const details = [
    info === undefined ? null : formatFileSize(info.size),
    video && url !== undefined ? copy.cannotPlay : null,
    status,
  ].filter((part): part is string => part !== null);

  return children(
    "card",
    <div
      role="group"
      aria-label={name}
      className="rumik-md-file__card"
      contentEditable={editable ? false : undefined}
    >
      <span className="rumik-md-file__icon" aria-hidden="true">
        {video ? <Film size={18} /> : <FileText size={18} />}
      </span>
      <span className="rumik-md-file__text">
        <span className="rumik-md-file__name">{name}</span>
        {details.length === 0 ? null : (
          <span className="rumik-md-file__details">{details.join(" · ")}</span>
        )}
      </span>
      {url === undefined ? null : (
        <span className="rumik-md-file__actions">
          <Button
            variant="ghost"
            size="sm"
            render={<a href={url} target="_blank" rel="noreferrer noopener" />}
          >
            {copy.open}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            render={<a href={url} download={name} target="_blank" rel="noreferrer noopener" />}
          >
            {copy.download}
          </Button>
        </span>
      )}
    </div>,
  );
}

/**
 * A file of a body (`[name](attachment:<id>)` alone in its paragraph). A video that can play shows
 * in a native player; every other file, and a video the browser cannot play, shows as a card with
 * its name, its size, Open and Download. Without a URL the card says why: the device is offline
 * ("Needs a connection"), the links have not arrived, or the file is gone. The size lives in the
 * attachment's row, not in the body, so a card without a row shows the name alone.
 */
function FileBlockView({ node, selected }: NodeViewProps) {
  const copy = useUiCopy().editor.file;
  const src = String(node.attrs.src ?? "");
  const id = attachmentIdOf(src);
  const { urlFor, fileFor, offline, loading } = useContext(ImageUrlsContext);
  const url = id === null ? undefined : urlFor(id);
  const info = id === null ? undefined : fileFor(id);
  const name = String(node.attrs.name ?? "") || info?.fileName || copy.fileName;
  const wrapper = `rumik-md-file${selected ? " rumik-md-file--selected" : ""}`;

  return (
    <FileBlockPresentation
      name={name}
      url={url}
      info={info}
      offline={offline}
      loading={loading}
      editable
    >
      {(kind, body) => (
        <NodeViewWrapper
          className={`${wrapper} rumik-md-file--${kind}`}
          data-drag-handle={kind === "video" ? undefined : ""}
        >
          {body}
        </NodeViewWrapper>
      )}
    </FileBlockPresentation>
  );
}

export const fileBlockView = ReactNodeViewRenderer(FileBlockView);
