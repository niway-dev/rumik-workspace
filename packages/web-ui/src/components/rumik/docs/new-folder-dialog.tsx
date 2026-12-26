import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { isPlainEnter } from "../../../hooks/use-keyboard-layer";
import { useUiCopy } from "../../../lib/copy/context";

export type NewFolderDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Called with the trimmed, non-empty name. The dialog closes itself first. */
  onCreate(name: string): void;
};

const styles = stylex.create({
  label: { display: "block", fontSize: typeScale.ui },
  // The shared web-ui input: it follows the theme (dark or light). A bare `<input>` keeps the
  // browser's white field, which is why the dialog looked wrong in the dark theme.
  input: { marginTop: "6px" },
});

/**
 * The in-app "New folder" dialog both Docs clients use (the webview has no `prompt`, and a browser
 * `prompt` is not part of the app). Enter confirms, Esc cancels, and an empty name does nothing.
 */
export function NewFolderDialog({ open, onOpenChange, onCreate }: NewFolderDialogProps) {
  const copy = useUiCopy().docs.folder;
  const [name, setName] = useState("");
  // Each opening starts empty: a cancelled name never comes back.
  useEffect(() => {
    if (open) setName("");
  }, [open]);

  const confirm = () => {
    const trimmed = name.trim();
    if (trimmed === "") return;
    onOpenChange(false);
    onCreate(trimmed);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
        </DialogHeader>
        <label {...stylex.props(styles.label)}>
          {copy.name}
          <Input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              // Esc is the dialog's own close; Enter must not also submit an enclosing form.
              if (isPlainEnter(event)) {
                event.preventDefault();
                confirm();
              }
            }}
            style={styles.input}
          />
        </label>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {copy.cancel}
          </Button>
          <Button size="sm" disabled={name.trim() === ""} onClick={confirm}>
            {copy.create}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
