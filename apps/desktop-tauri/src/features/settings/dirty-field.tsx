import * as stylex from "@stylexjs/stylex";
import { useState, type KeyboardEvent } from "react";
import { Button, Input } from "@rumik/web-ui";

const styles = stylex.create({
  root: { alignItems: "center", display: "flex", gap: "8px", minWidth: 0 },
  input: { minWidth: 0, width: "260px" },
});

/**
 * A text field of a settings row: Save shows only while what is typed differs from what is stored,
 * Enter saves and Escape restores.
 */
export function DirtyField({
  id,
  stored,
  placeholder,
  saveLabel,
  onSave,
}: {
  id: string;
  stored: string;
  placeholder?: string;
  saveLabel: string;
  /** Resolves to `false` when the value was refused, so what was typed stays in the field. */
  onSave(value: string): Promise<boolean>;
}) {
  // `null`: the field shows the stored value, so a change from outside reaches it.
  const [draft, setDraft] = useState<string | null>(null);
  // A new stored value (saved, turned off) replaces whatever was still typed.
  const [seen, setSeen] = useState(stored);
  if (seen !== stored) {
    setSeen(stored);
    setDraft(null);
  }
  const value = draft ?? stored;
  const dirty = draft !== null && draft.trim() !== stored && draft.trim() !== "";

  const save = async () => {
    if (!dirty) return;
    if (await onSave(value.trim())) setDraft(null);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void save();
    } else if (event.key === "Escape" && draft !== null) {
      event.preventDefault();
      event.stopPropagation();
      setDraft(null);
    }
  };

  return (
    <div {...stylex.props(styles.root)}>
      <Input
        id={id}
        style={styles.input}
        value={value}
        placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {dirty ? (
        <Button type="button" size="sm" onClick={() => void save()}>
          {saveLabel}
        </Button>
      ) : null}
    </div>
  );
}
