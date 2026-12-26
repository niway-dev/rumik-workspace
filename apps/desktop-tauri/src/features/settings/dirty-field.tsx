import * as stylex from "@stylexjs/stylex";
import { useRef, useState, type KeyboardEvent } from "react";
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
  const saving = useRef(false);
  // What the last save was given, until something is typed after it has ended.
  const [sent, setSent] = useState<string | null>(null);
  // A new stored value (saved, turned off) replaces what was typed, except what was typed while the
  // save that produced it was on its way. That does not depend on whether the new value or the end
  // of the save is rendered first.
  const [seen, setSeen] = useState(stored);
  if (seen !== stored) {
    setSeen(stored);
    setSent(null);
    if (sent === null || draft === sent) setDraft(null);
  }
  const value = draft ?? stored;
  const dirty = draft !== null && draft.trim() !== stored && draft.trim() !== "";

  const save = async () => {
    if (!dirty || saving.current) return;
    saving.current = true;
    const submitted = draft;
    setSent(submitted);
    try {
      if (await onSave(submitted.trim())) {
        setDraft((current) => (current === submitted ? null : current));
      } else {
        setSent(null);
      }
    } finally {
      saving.current = false;
    }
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
        onChange={(event) => {
          if (!saving.current) setSent(null);
          setDraft(event.target.value);
        }}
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
