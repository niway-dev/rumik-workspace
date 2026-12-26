import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Textarea } from "../../ui/textarea";

const styles = stylex.create({
  form: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "flex-end",
  },
  box: (width: string) => ({ maxWidth: "100%", width }),
  area: { resize: "vertical" },
  mono: { fontFamily: v5.fontMono, fontSize: typeScale.label },
  error: {
    color: v5.danger,
    flexBasis: "100%",
    fontSize: typeScale.label,
    margin: 0,
    textAlign: "end",
  },
});

/**
 * How a field's save ended: `null` once stored, the field's refusal to show under it, or `false`
 * for a failure the app already reported.
 */
export type FieldSaveResult = string | null | false;

/**
 * One text value edited apart from the others. The draft remembers the stored value it started
 * from, so a change someone else makes to a field you have not touched is never written back.
 */
export function useDraft(stored: string) {
  const [draft, setDraft] = useState<{ value: string; base: string } | null>(null);
  return {
    value: draft?.value ?? stored,
    dirty: draft !== null,
    change: (value: string) =>
      setDraft((current) => {
        const base = current?.base ?? stored;
        return value === base ? null : { value, base };
      }),
    restore: () => setDraft(null),
    /** Drops the draft once `value` is stored, unless more was typed in the meantime. */
    saved: (value: string) => setDraft((current) => (current?.value === value ? null : current)),
  };
}

export type TextSettingProps = {
  id: string;
  draft: ReturnType<typeof useDraft>;
  /** Refuses the save and is shown; a server refusal goes here too. */
  error: string | null;
  saving: boolean;
  onSave(): void;
  onEdit?(): void;
  width?: string;
  mono?: boolean;
  maxLength?: number;
  placeholder?: string;
  /** Several lines: Enter still saves, Shift+Enter starts a new line. */
  multiline?: boolean;
  /** The Save button's words, for a screen in another language. */
  saveLabel?: string;
  savingLabel?: string;
  /** Buttons after the field. */
  children?: ReactNode;
};

/** A field that shows Save only while dirty. Enter saves and Escape restores the stored value. */
export function TextSetting({
  id,
  draft,
  error,
  saving,
  onSave,
  onEdit,
  width = "260px",
  mono,
  maxLength,
  placeholder,
  multiline,
  saveLabel = "Save",
  savingLabel = "Saving…",
  children,
}: TextSettingProps) {
  const submit = (event: FormEvent | KeyboardEvent) => {
    event.preventDefault();
    if (draft.dirty && !saving) onSave();
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (multiline === true && event.key === "Enter" && !event.shiftKey) {
      submit(event);
      return;
    }
    if (event.key !== "Escape" || !draft.dirty) return;
    event.preventDefault();
    draft.restore();
    onEdit?.();
  };
  const field = {
    id,
    value: draft.value,
    maxLength,
    placeholder,
    spellCheck: false,
    "aria-invalid": error !== null || undefined,
    "aria-describedby": error === null ? undefined : `${id}-error`,
    onChange: (event: { target: { value: string } }) => {
      draft.change(event.target.value);
      onEdit?.();
    },
    onKeyDown: keyDown,
  };
  return (
    <form noValidate onSubmit={submit} {...stylex.props(styles.form)}>
      {draft.dirty ? (
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? savingLabel : saveLabel}
        </Button>
      ) : null}
      <span {...stylex.props(styles.box(width))}>
        {multiline === true ? (
          <Textarea {...field} rows={3} style={styles.area} />
        ) : (
          <Input {...field} style={mono === true ? styles.mono : undefined} />
        )}
      </span>
      {children}
      {error === null ? null : (
        <p id={`${id}-error`} role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
    </form>
  );
}
