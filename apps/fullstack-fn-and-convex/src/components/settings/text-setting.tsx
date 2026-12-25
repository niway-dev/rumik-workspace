import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, Input } from "@rumik/web-ui";

const styles = stylex.create({
  form: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "flex-end",
  },
  box: (width: string) => ({ maxWidth: "100%", width }),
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
  children,
}: TextSettingProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.dirty && !saving) onSave();
  };
  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !draft.dirty) return;
    event.preventDefault();
    draft.restore();
    onEdit?.();
  };
  return (
    <form noValidate onSubmit={submit} {...stylex.props(styles.form)}>
      {draft.dirty ? (
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      ) : null}
      <span {...stylex.props(styles.box(width))}>
        <Input
          id={id}
          value={draft.value}
          maxLength={maxLength}
          placeholder={placeholder}
          spellCheck={false}
          aria-invalid={error !== null || undefined}
          aria-describedby={error === null ? undefined : `${id}-error`}
          style={mono === true ? styles.mono : undefined}
          onChange={(event) => {
            draft.change(event.target.value);
            onEdit?.();
          }}
          onKeyDown={keyDown}
        />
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
