import * as stylex from "@stylexjs/stylex";
import { Button, useKeyboardLayer, SHORTCUT_BLOCK_ATTRIBUTE, useUiCopy } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { useDesktopTabs } from "./desktop-tabs-provider";

const styles = stylex.create({
  bar: {
    alignItems: "center",
    backgroundColor: v5.bg,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.ui,
    gap: "12px",
    paddingBlock: "8px",
    paddingInline: "16px",
  },
  message: { flex: "1 1 auto", margin: 0 },
});

/**
 * Shown while a navigation is held back because the open description holds text that could not be
 * saved. "Stay" keeps the editor as it is; "Discard & leave" completes the navigation.
 */
export function LeaveBar() {
  const { pendingLeave } = useDesktopTabs();
  const words = useUiCopy().feedback.app;
  // Focus goes to Stay, so the question is read out and a stray Enter loses nothing; Escape stays.
  const layer = useKeyboardLayer<HTMLDivElement>({
    open: pendingLeave !== null,
    onEscape: () => pendingLeave?.cancel(),
  });
  if (pendingLeave === null) return null;
  return (
    <div
      role="group"
      aria-label={words.unsavedDescription}
      aria-describedby="leave-bar-message"
      {...layer}
      // Shortcuts stand down while the bar waits for Stay or Discard (the shortcut registry's guard).
      {...{ [SHORTCUT_BLOCK_ATTRIBUTE]: "" }}
      {...stylex.props(styles.bar)}
    >
      <p id="leave-bar-message" {...stylex.props(styles.message)}>
        Unsaved description changes could not be saved. Leaving now discards them.
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-layer-focus
        onClick={pendingLeave.cancel}
      >
        Stay
      </Button>
      <Button type="button" variant="destructive" size="sm" onClick={pendingLeave.confirm}>
        Discard &amp; leave
      </Button>
    </div>
  );
}
