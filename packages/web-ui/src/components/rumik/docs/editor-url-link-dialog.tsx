import { useId, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import {
  DEFAULT_URL_LINK_MESSAGES,
  parseExternalUrl,
  type UrlLinkMessages,
  type UrlLinkValues,
} from "./editor-url-link";

type Props = {
  open: boolean;
  /** The writer dismissed the dialog (Cancel, Escape or the close button). */
  onCancel(): void;
  /**
   * The writer confirmed a valid address. Returns the message to show when the link could not be
   * added (the place changed, the editor went read-only), or null when it was added.
   */
  onSubmit(values: UrlLinkValues): string | null;
  /** Shown as an alert and disables Add: the place for the link is gone. */
  blockedMessage?: string | null;
  /** Initial values when linking selected text or editing an existing web link. */
  initialUrl?: string;
  initialText?: string;
  messages?: Partial<UrlLinkMessages>;
};

/**
 * Asks for the address and the text of a `/link`. The address is checked as the writer submits
 * (never while typing) and the message sits next to the field, linked with `aria-describedby`.
 * Enter submits, Escape cancels, and the address field has focus when the dialog opens.
 */
export function EditorUrlLinkDialog({
  open,
  onCancel,
  onSubmit,
  blockedMessage = null,
  initialUrl = "",
  initialText = "",
  messages,
}: Props) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onCancel())}>
      <DialogContent>
        {open ? (
          <LinkForm
            onCancel={onCancel}
            onSubmit={onSubmit}
            blockedMessage={blockedMessage}
            initialUrl={initialUrl}
            initialText={initialText}
            messages={{ ...DEFAULT_URL_LINK_MESSAGES, ...messages }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function LinkForm({
  onCancel,
  onSubmit,
  blockedMessage,
  initialUrl,
  initialText,
  messages,
}: {
  onCancel(): void;
  onSubmit(values: UrlLinkValues): string | null;
  blockedMessage: string | null;
  initialUrl: string;
  initialText: string;
  messages: UrlLinkMessages;
}) {
  const ids = useId();
  const [url, setUrl] = useState(initialUrl);
  const [text, setText] = useState(initialText);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const alert = blockedMessage ?? failure;

  const submit = () => {
    if (blockedMessage !== null) return;
    const parsed = parseExternalUrl(url);
    if (!parsed.ok) {
      setUrlError(messages[parsed.issue]);
      setFailure(null);
      return;
    }
    setUrlError(null);
    setFailure(onSubmit({ url, text }));
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      noValidate
    >
      <DialogHeader>
        <DialogTitle>{messages.title}</DialogTitle>
        <DialogDescription>{messages.description}</DialogDescription>
      </DialogHeader>
      <label htmlFor={`${ids}-url`} style={{ display: "block", margin: "8px 0 4px" }}>
        {messages.urlLabel}
      </label>
      <input
        id={`${ids}-url`}
        autoFocus
        type="text"
        inputMode="url"
        autoComplete="off"
        spellCheck={false}
        placeholder={messages.urlPlaceholder}
        value={url}
        aria-invalid={urlError !== null}
        aria-describedby={urlError === null ? undefined : `${ids}-url-error`}
        onChange={(event) => {
          setUrl(event.target.value);
          setUrlError(null);
        }}
        style={{ boxSizing: "border-box", font: "inherit", padding: "6px 8px", width: "100%" }}
      />
      {urlError === null ? null : (
        <p id={`${ids}-url-error`} role="alert" style={{ margin: "4px 0 0" }}>
          {urlError}
        </p>
      )}
      <label htmlFor={`${ids}-text`} style={{ display: "block", margin: "12px 0 4px" }}>
        {messages.textLabel}
      </label>
      <input
        id={`${ids}-text`}
        type="text"
        autoComplete="off"
        value={text}
        aria-describedby={`${ids}-text-hint`}
        onChange={(event) => setText(event.target.value)}
        style={{ boxSizing: "border-box", font: "inherit", padding: "6px 8px", width: "100%" }}
      />
      <small id={`${ids}-text-hint`} style={{ display: "block", margin: "4px 0 0" }}>
        {messages.textHint}
      </small>
      {alert === null ? null : (
        <p role="alert" style={{ margin: "8px 0 0" }}>
          {alert}
        </p>
      )}
      <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "12px" }}>
        <button type="button" onClick={onCancel}>
          {messages.cancel}
        </button>
        <button type="submit" disabled={blockedMessage !== null}>
          {messages.submit}
        </button>
      </div>
    </form>
  );
}
