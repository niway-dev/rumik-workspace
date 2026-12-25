/**
 * The form dialog of a settings page: a title, the fields, Cancel and one submit button. The
 * fields and what they send belong to the page that opens it.
 */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";

const styles = stylex.create({
  form: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  refusal: { color: v5.danger, fontSize: typeScale.label, margin: 0 },
});

type Refusal = { message: string | null; onDismiss(): void };

const RefusalContext = createContext<Refusal>({ message: null, onDismiss: () => {} });

/**
 * What refused the page's last write. A dialog opened inside says it too, because the page that
 * shows it is behind the dialog. Opening or closing a dialog dismisses it, so a dialog never
 * shows an older refusal and a cancelled one does not stay on the page.
 */
export function SettingsDialogRefusal({
  message,
  onDismiss,
  children,
}: Refusal & { children: ReactNode }) {
  return (
    <RefusalContext.Provider value={{ message, onDismiss }}>{children}</RefusalContext.Provider>
  );
}

export type SettingsDialogCopy = {
  cancel: string;
  close: string;
  saving: string;
};

export const DEFAULT_SETTINGS_DIALOG_COPY: SettingsDialogCopy = {
  cancel: "Cancel",
  close: "Close",
  saving: "Saving…",
};

export type SettingsDialogProps = {
  title: string;
  submitLabel: string;
  /** Off while what was typed cannot be sent. */
  canSubmit?: boolean;
  /** Resolves `true` once stored, which closes the dialog. */
  onSubmit(): Promise<boolean>;
  onClose(): void;
  copy?: Partial<SettingsDialogCopy>;
  children: ReactNode;
};

export function SettingsDialog({
  title,
  submitLabel,
  canSubmit = true,
  onSubmit,
  onClose,
  copy: given,
  children,
}: SettingsDialogProps) {
  const copy = { ...DEFAULT_SETTINGS_DIALOG_COPY, ...given };
  const [saving, setSaving] = useState(false);
  const { message: refusal, onDismiss } = useContext(RefusalContext);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    dismiss.current();
    return () => dismiss.current();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !canSubmit) return;
    setSaving(true);
    if (await onSubmit()) return onClose();
    setSaving(false);
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent closeLabel={copy.close}>
        <form noValidate onSubmit={(event) => void submit(event)} {...stylex.props(styles.form)}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          {children}
          {refusal !== null ? (
            <p role="alert" {...stylex.props(styles.refusal)}>
              {refusal}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              {copy.cancel}
            </Button>
            <Button type="submit" size="sm" disabled={saving || !canSubmit}>
              {saving ? copy.saving : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
