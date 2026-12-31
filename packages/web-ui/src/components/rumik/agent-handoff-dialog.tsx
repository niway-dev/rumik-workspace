import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";

const styles = stylex.create({
  body: { display: "flex", flexDirection: "column", gap: "10px" },
  field: { display: "flex", flexDirection: "column", gap: "4px" },
  label: { color: v5.ink2, fontSize: typeScale.label, fontWeight: 500 },
  input: { fontFamily: v5.fontMono },
  error: { color: v5.danger, fontSize: typeScale.label, margin: 0 },
  hint: { color: v5.ink3, fontSize: typeScale.label, margin: 0 },
  check: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.ui,
    gap: "8px",
  },
  mono: { fontFamily: v5.fontMono, wordBreak: "break-all" },
  // A whole note goes in here: it scrolls inside the field, and in a short window the field is what
  // gives up height (27.5rem is the rest of the dialog at its fullest), so the buttons stay visible.
  text: { maxHeight: "clamp(6rem, calc(100dvh - 27.5rem), 40dvh)" },
  wide: {
    maxWidth: { "@media (min-width: 640px)": "36rem", default: "calc(100% - 2rem)" },
  },
  apps: { display: "flex", flexWrap: "wrap", gap: "6px" },
});

export type AgentHandoffLabels = {
  title: string;
  description: string;
  textLabel: string;
  copy: string;
  copied: string;
  close: string;
  /** Only for a dialog with a `keyField`. */
  keyLabel?: string;
  keyHint?: string;
  keyInvalid?: string;
  audioOption: string;
};

export type AgentHandoffDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  labels: AgentHandoffLabels;
  /** The editable command or prompt shown in the preview. */
  text: string;
  onTextChange(text: string): void;
  /** Called once with the shown text when Copy is pressed. */
  onCopy(text: string): Promise<void>;
  /** A ticket key the member types when it is not known yet (`keyEditable`). */
  keyField?: { value: string; onChange(value: string): void; valid: boolean };
  /** The local audio path, behind a checkbox that starts off. Left out when there is no recording. */
  audioOption?: { path: string; checked: boolean; onCheckedChange(checked: boolean): void };
  /** Apps that open with the shown text in their composer. Without it the dialog is copy-only. */
  openIn?: {
    label: string;
    apps: readonly { id: string; name: string }[];
    onOpen(id: string): void;
    /** What to know before pressing, such as an app the text is too long for. */
    hint: string | null;
    /** What happened after pressing. */
    status: { text: string; failed: boolean } | null;
  };
};

/**
 * The preview of a text for an agent. It shows exactly the text that will leave, lets the member
 * edit it, and offers Copy and, when the host gives `openIn`, apps to open with it. It starts no
 * process and writes nothing: running or sending the text is the member's own act, in their tool.
 */
export function AgentHandoffDialog({
  open,
  onOpenChange,
  labels,
  text,
  onTextChange,
  onCopy,
  keyField,
  audioOption,
  openIn,
}: AgentHandoffDialogProps) {
  const [copied, setCopied] = useState(false);
  const blocked = keyField !== undefined && !keyField.valid;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent {...(openIn === undefined ? {} : { style: styles.wide })}>
        <DialogHeader>
          <DialogTitle>{labels.title}</DialogTitle>
          <DialogDescription>{labels.description}</DialogDescription>
        </DialogHeader>
        <div {...stylex.props(styles.body)}>
          {keyField === undefined ? null : (
            <div {...stylex.props(styles.field)}>
              <label htmlFor="handoff-key" {...stylex.props(styles.label)}>
                {labels.keyLabel}
              </label>
              <Input
                id="handoff-key"
                value={keyField.value}
                maxLength={20}
                aria-invalid={keyField.value !== "" && !keyField.valid}
                onChange={(event) => {
                  setCopied(false);
                  keyField.onChange(event.target.value);
                }}
                style={styles.input}
              />
              {keyField.value !== "" && !keyField.valid ? (
                <p role="alert" {...stylex.props(styles.error)}>
                  {labels.keyInvalid}
                </p>
              ) : (
                <p {...stylex.props(styles.hint)}>{labels.keyHint}</p>
              )}
            </div>
          )}
          {audioOption === undefined ? null : (
            <label {...stylex.props(styles.check)}>
              <input
                type="checkbox"
                checked={audioOption.checked}
                onChange={(event) => {
                  setCopied(false);
                  audioOption.onCheckedChange(event.target.checked);
                }}
              />
              <span>
                {labels.audioOption} <span {...stylex.props(styles.mono)}>{audioOption.path}</span>
              </span>
            </label>
          )}
          <div {...stylex.props(styles.field)}>
            <label htmlFor="handoff-text" {...stylex.props(styles.label)}>
              {labels.textLabel}
            </label>
            <Textarea
              id="handoff-text"
              rows={7}
              style={styles.text}
              value={text}
              onChange={(event) => {
                setCopied(false);
                onTextChange(event.target.value);
              }}
            />
          </div>
          {openIn === undefined ? null : (
            <div role="group" aria-label={openIn.label} {...stylex.props(styles.field)}>
              <span aria-hidden="true" {...stylex.props(styles.label)}>
                {openIn.label}
              </span>
              <div {...stylex.props(styles.apps)}>
                {openIn.apps.map((app) => (
                  <Button
                    key={app.id}
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={blocked || text.trim() === ""}
                    onClick={() => openIn.onOpen(app.id)}
                  >
                    {app.name}
                  </Button>
                ))}
              </div>
              {openIn.hint === null ? null : <p {...stylex.props(styles.hint)}>{openIn.hint}</p>}
              {openIn.status === null ? null : (
                <p
                  role={openIn.status.failed ? "alert" : "status"}
                  {...stylex.props(openIn.status.failed ? styles.error : styles.hint)}
                >
                  {openIn.status.text}
                </p>
              )}
            </div>
          )}
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>{labels.close}</DialogClose>
          <Button
            type="button"
            disabled={blocked || text.trim() === ""}
            onClick={() =>
              void onCopy(text).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? labels.copied : labels.copy}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
