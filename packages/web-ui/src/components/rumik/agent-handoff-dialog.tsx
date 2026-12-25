import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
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
  input: {
    backgroundColor: "transparent",
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: typeScale.ui,
    padding: "6px 8px",
  },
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
});

export type AgentHandoffLabels = {
  title: string;
  description: string;
  textLabel: string;
  copy: string;
  copied: string;
  close: string;
  keyLabel: string;
  keyHint: string;
  keyInvalid: string;
  audioOption: string;
};

export type AgentHandoffDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  labels: AgentHandoffLabels;
  /** The editable command or prompt shown in the preview. */
  text: string;
  onTextChange(text: string): void;
  /** Called once with the shown text when Copy is pressed; the only way the text leaves the dialog. */
  onCopy(text: string): Promise<void>;
  /** A ticket key the member types when it is not known yet (`keyEditable`). */
  keyField?: { value: string; onChange(value: string): void; valid: boolean };
  /** The local audio path, behind a checkbox that starts off. Left out when there is no recording. */
  audioOption?: { path: string; checked: boolean; onCheckedChange(checked: boolean): void };
};

/**
 * The preview of a copy-only handoff to an agent. It shows exactly the text that will be copied,
 * lets the member edit it, and offers one Copy button. It starts no process and writes nothing:
 * running the command is the member's own act, in their own terminal.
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
}: AgentHandoffDialogProps) {
  const [copied, setCopied] = useState(false);
  const blocked = keyField !== undefined && !keyField.valid;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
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
              <input
                id="handoff-key"
                value={keyField.value}
                maxLength={20}
                aria-invalid={keyField.value !== "" && !keyField.valid}
                onChange={(event) => {
                  setCopied(false);
                  keyField.onChange(event.target.value);
                }}
                {...stylex.props(styles.input)}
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
              value={text}
              onChange={(event) => {
                setCopied(false);
                onTextChange(event.target.value);
              }}
            />
          </div>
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
