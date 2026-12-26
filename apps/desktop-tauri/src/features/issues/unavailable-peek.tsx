import * as stylex from "@stylexjs/stylex";
import { matchesShortcut } from "@rumik/domain/shortcuts";
import { useTranslations } from "@rumik/i18n";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { Button, useUiCopy } from "@rumik/web-ui";

const styles = stylex.create({
  // It floats over the board or list like the issue peek, so it paints its own background.
  drawer: {
    backgroundColor: v5.bg,
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minWidth: 0,
    overflowY: "auto",
    // Peek pointer contract: see "The peek floats over the board" in docs/features/issues.md.
    pointerEvents: "auto",
  },
  head: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexShrink: 0,
    height: "44px",
    justifyContent: "flex-end",
    paddingInline: "16px",
  },
  body: { display: "flex", flexDirection: "column", gap: "12px", padding: "20px" },
  banner: { fontSize: typeScale.ui, margin: 0 },
  label: { color: v5.ink3, fontSize: typeScale.label, margin: 0 },
  text: {
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    margin: 0,
    overflowWrap: "anywhere",
    userSelect: "text",
    whiteSpace: "pre-wrap",
  },
});

/**
 * What the peek shows when its issue disappeared (archived, deleted, or the team's scope lost)
 * while the member had unsaved description text. Only that text and a banner: the issue's own data
 * is not shown (a lost scope must not expose rows the member can no longer read), and nothing is
 * saved (a write could race a revoked scope). Closing is an explicit action and discards the text.
 */
export function UnavailablePeek({ text, onClose }: { text: string; onClose(): void }) {
  const t = useTranslations("issuePeek");
  const ui = useUiCopy();
  return (
    <aside
      aria-label={ui.issues.peekUi.region}
      onKeyDown={(event) => {
        if (
          matchesShortcut(
            "close",
            {
              key: event.nativeEvent.key,
              code: event.nativeEvent.code,
              shiftKey: false,
              metaKey: false,
              ctrlKey: false,
              altKey: false,
              isComposing: event.nativeEvent.isComposing,
            },
            { app: "desktop", os: "other" },
          ) &&
          !event.defaultPrevented
        ) {
          onClose();
        }
      }}
      {...stylex.props(styles.drawer)}
    >
      <header {...stylex.props(styles.head)}>
        <Button variant="ghost" size="icon-sm" aria-label={t("close")} onClick={onClose}>
          ×
        </Button>
      </header>
      <div {...stylex.props(styles.body)}>
        <p role="alert" {...stylex.props(styles.banner)}>
          {t("unavailableBanner")}
        </p>
        <h3 {...stylex.props(styles.label)}>{t("unsavedDescription")}</h3>
        <pre {...stylex.props(styles.text)}>{text}</pre>
      </div>
    </aside>
  );
}
