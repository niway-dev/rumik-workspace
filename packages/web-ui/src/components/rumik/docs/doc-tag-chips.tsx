import * as stylex from "@stylexjs/stylex";
import { Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { isPlainEnter, isPlainEscape } from "../../../hooks/use-keyboard-layer";
import { tagKey } from "./doc-tags";
import { useUiCopy } from "../../../lib/copy/context";

const styles = stylex.create({
  // The chips and the "+" share one wrapping line group: never a full-width block.
  list: { alignItems: "center", display: "inline-flex", flexWrap: "wrap", gap: "4px", minWidth: 0 },
  chip: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    gap: "2px",
    height: "22px",
    paddingInlineEnd: "3px",
    paddingInlineStart: "7px",
  },
  chipReadOnly: { paddingInlineEnd: "7px" },
  remove: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: radii.chip,
    borderWidth: 0,
    color: { default: v5.ink3, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    height: "16px",
    justifyContent: "center",
    padding: 0,
    width: "16px",
  },
  add: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    height: "22px",
    justifyContent: "center",
    padding: 0,
    width: "22px",
  },
  input: {
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    height: "22px",
    outline: "none",
    paddingInline: "7px",
    width: "112px",
  },
  none: { color: v5.ink3, fontSize: typeScale.label },
});

/** The tags a typed entry stands for: comma separated, `#` and blanks dropped. */
export function parseTagEntry(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim().replace(/^#+/u, "").trim())
    .filter((part) => part !== "");
}

export type DocTagChipsProps = {
  tags: readonly string[];
  onTagsChange(tags: string[]): void;
  readOnly?: boolean;
};

/**
 * The manual tags of a doc as chips, each with a remove button, then a "+" that opens a small
 * input (Enter adds, Esc cancels). Everything flows on one wrapping line group.
 */
export function DocTagChips({ tags, onTagsChange, readOnly = false }: DocTagChipsProps) {
  const copy = useUiCopy().docs.tags;
  const [adding, setAdding] = useState(false);
  const [entry, setEntry] = useState("");
  // Set once Enter or Esc has settled the entry, so the blur the input fires when it unmounts
  // neither saves a cancelled tag nor writes the same tags twice.
  const settled = useRef(false);
  const close = () => {
    settled.current = true;
    setAdding(false);
    setEntry("");
  };
  const commit = () => {
    if (settled.current) return;
    const known = new Set(tags.map((tag) => tagKey(tag)));
    const added: string[] = [];
    for (const tag of parseTagEntry(entry)) {
      const key = tagKey(tag);
      if (key === "" || known.has(key)) continue;
      known.add(key);
      added.push(tag);
    }
    if (added.length > 0) onTagsChange([...tags, ...added]);
    close();
  };
  return (
    <span
      role="group"
      aria-label={copy.group}
      data-testid="doc-tags"
      {...stylex.props(styles.list)}
    >
      {tags.length === 0 && readOnly ? (
        <span {...stylex.props(styles.none)}>{copy.none}</span>
      ) : null}
      {tags.map((tag) => (
        <span key={tag} {...stylex.props(styles.chip, readOnly && styles.chipReadOnly)}>
          {tag}
          {readOnly ? null : (
            <button
              type="button"
              aria-label={copy.remove({ tag })}
              onClick={() => onTagsChange(tags.filter((entryTag) => entryTag !== tag))}
              {...stylex.props(styles.remove)}
            >
              <X size={10} aria-hidden />
            </button>
          )}
        </span>
      ))}
      {readOnly ? null : adding ? (
        <input
          autoFocus
          aria-label={copy.newTag}
          placeholder={copy.placeholder}
          value={entry}
          onChange={(event) => setEntry(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (isPlainEnter(event)) {
              event.preventDefault();
              commit();
            } else if (isPlainEscape(event)) {
              event.preventDefault();
              close();
            }
          }}
          {...stylex.props(styles.input)}
        />
      ) : (
        <button
          type="button"
          aria-label={copy.addTag}
          onClick={() => {
            settled.current = false;
            setAdding(true);
          }}
          {...stylex.props(styles.add)}
        >
          <Plus size={12} aria-hidden />
        </button>
      )}
    </span>
  );
}
