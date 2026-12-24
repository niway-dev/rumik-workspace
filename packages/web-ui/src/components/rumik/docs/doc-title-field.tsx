import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, type KeyboardEvent, type Ref } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { isPlainEnter } from "../../../hooks/use-keyboard-layer";

const styles = stylex.create({
  // A textarea, not an input: a native input keeps a long title on one line and clips it. The
  // field grows to the title's height instead, so the title wraps like an issue title does.
  field: {
    backgroundColor: "transparent",
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    display: "block",
    fontFamily: "inherit",
    fontSize: "32px",
    fontWeight: 600,
    lineHeight: 1.25,
    margin: 0,
    outline: "none",
    overflow: "hidden",
    overflowWrap: "anywhere",
    paddingBlock: "4px",
    paddingInline: 0,
    resize: "none",
    width: "100%",
  },
});

export type DocTitleFieldProps = {
  ref?: Ref<HTMLTextAreaElement>;
  value: string;
  readOnly?: boolean;
  placeholder?: string;
  "aria-label": string;
  onChange(value: string): void;
  onBlur(): void;
};

function fitHeight(node: HTMLTextAreaElement): void {
  node.style.height = "auto";
  node.style.height = `${node.scrollHeight}px`;
}

/**
 * The doc title. Enter leaves the field (a title is one paragraph), so the blur saves it. The
 * height follows the text: a long title takes as many lines as it needs.
 */
export function DocTitleField({
  ref,
  value,
  readOnly,
  placeholder,
  "aria-label": ariaLabel,
  onChange,
  onBlur,
}: DocTitleFieldProps) {
  const element = useRef<HTMLTextAreaElement | null>(null);
  // Runs before paint, so the field never flashes at one line's height.
  useLayoutEffect(() => {
    if (element.current !== null) fitHeight(element.current);
  }, [value]);
  // A narrower window wraps the same title onto more lines, so the height is fitted again.
  useLayoutEffect(() => {
    const node = element.current;
    if (node === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fitHeight(node));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <textarea
      ref={(node) => {
        element.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) (ref as { current: HTMLTextAreaElement | null }).current = node;
      }}
      rows={1}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={value}
      readOnly={readOnly}
      onChange={(event) => onChange(event.target.value)}
      onBlur={onBlur}
      onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (isPlainEnter(event)) {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
      {...stylex.props(styles.field)}
    />
  );
}
