import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useRef, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../../lib/copy/context";
import { Input } from "../../ui/input";

const styles = stylex.create({
  wrap: { display: "flex", flex: "1 1 auto", flexDirection: "column", gap: "2px", minWidth: 0 },
  input: { fontSize: typeScale.ui, height: "28px", width: "100%" },
  error: { color: v5.danger, fontSize: typeScale.small, margin: 0 },
});

/**
 * A name edited in place: Enter saves, Escape cancels, leaving the field saves, and an empty name
 * is refused. A refusal from the host stays next to the field.
 */
export function RenameField({
  initial,
  label,
  onRename,
  onDone,
}: {
  initial: string;
  label: string;
  /** Rejects with an `Error` whose message is shown here. */
  onRename(name: string): Promise<unknown>;
  /** The edit ended. `refocus` says the keyboard ended it, so the row takes focus back. */
  onDone(refocus: boolean): void;
}) {
  const copy = useUiCopy().docs.rows;
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const saving = useRef(false);
  const refused = useRef<string | null>(null);
  const errorId = useId();

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const finish = (refocus: boolean) => {
    done.current = true;
    onDone(refocus);
  };

  const save = async (byKey: boolean) => {
    if (done.current || saving.current) return;
    const name = value.trim();
    if (name === "") {
      if (byKey) setError(copy.nameRequired);
      else finish(false);
      return;
    }
    // See docs/features/docs-bank.md
    if (name === initial.trim() || (!byKey && name === refused.current)) return finish(byKey);
    saving.current = true;
    try {
      await onRename(name);
      finish(byKey);
    } catch (failure) {
      refused.current = name;
      setError(failure instanceof Error ? failure.message : copy.renameFailed);
    } finally {
      saving.current = false;
    }
  };

  return (
    <span {...stylex.props(styles.wrap)}>
      <Input
        ref={input}
        aria-label={label}
        aria-invalid={error !== null}
        aria-describedby={error === null ? undefined : errorId}
        value={value}
        style={styles.input}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
        onClick={(event) => event.stopPropagation()}
        onBlur={() => void save(false)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void save(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            finish(true);
          }
        }}
      />
      {error === null ? null : (
        <span id={errorId} role="alert" {...stylex.props(styles.error)}>
          {error}
        </span>
      )}
    </span>
  );
}
