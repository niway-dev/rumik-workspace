import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../ui/dialog";
import { parseExternalUrl, type UrlLinkMessages, type UrlLinkValues } from "./editor-url-link";
import { useUiCopy } from "../../../lib/copy/context";
import { urlLinkMessagesFrom } from "./editor-copy";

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

const styles = stylex.create({
  urlLabel: { display: "block", marginBlockEnd: "4px", marginBlockStart: "8px" },
  textLabel: { display: "block", marginBlockEnd: "4px", marginBlockStart: "12px" },
  error: { color: v5.danger, marginBlockEnd: 0, marginBlockStart: "4px" },
  hint: {
    color: v5.ink3,
    display: "block",
    fontSize: typeScale.small,
    marginBlockStart: "4px",
  },
  alert: { marginBlockEnd: 0, marginBlockStart: "8px" },
  actions: { display: "flex", gap: "8px", justifyContent: "flex-end", marginBlockStart: "12px" },
});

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
  const copy = useUiCopy().editor;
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
            messages={{ ...urlLinkMessagesFrom(copy), ...messages }}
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
      <label htmlFor={`${ids}-url`} {...stylex.props(styles.urlLabel)}>
        {messages.urlLabel}
      </label>
      <Input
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
      />
      {urlError === null ? null : (
        <p id={`${ids}-url-error`} role="alert" {...stylex.props(styles.error)}>
          {urlError}
        </p>
      )}
      <label htmlFor={`${ids}-text`} {...stylex.props(styles.textLabel)}>
        {messages.textLabel}
      </label>
      <Input
        id={`${ids}-text`}
        type="text"
        autoComplete="off"
        value={text}
        aria-describedby={`${ids}-text-hint`}
        onChange={(event) => setText(event.target.value)}
      />
      <small id={`${ids}-text-hint`} {...stylex.props(styles.hint)}>
        {messages.textHint}
      </small>
      {alert === null ? null : (
        <p role="alert" {...stylex.props(styles.alert)}>
          {alert}
        </p>
      )}
      <div {...stylex.props(styles.actions)}>
        <Button type="button" variant="outline" onClick={onCancel}>
          {messages.cancel}
        </Button>
        <Button type="submit" disabled={blockedMessage !== null}>
          {messages.submit}
        </Button>
      </div>
    </form>
  );
}
