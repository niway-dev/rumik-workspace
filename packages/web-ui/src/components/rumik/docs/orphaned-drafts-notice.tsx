import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";

const styles = stylex.create({
  root: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    marginBlock: "8px",
    marginInline: "24px",
    padding: "10px 12px",
  },
  text: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  row: { alignItems: "center", display: "flex", gap: "8px", justifyContent: "space-between" },
  label: { color: v5.ink, fontSize: typeScale.label },
  actions: { display: "flex", gap: "6px" },
});

export type OrphanedDraftItem = { docId: string; label: string };

/** The words of the notice; each app passes its translations. Missing ones stay as for docs. */
export type OrphanedDraftsCopy = {
  /** The accessible name of the region. */
  region: string;
  /** The sentence above the list. */
  intro: string;
  export: string;
  discard: string;
};

/**
 * Offline edits whose doc the member can no longer reach (they left the scope). The text exists
 * only on this device, so it is kept until the member exports or discards it.
 */
export function OrphanedDraftsNotice({
  items,
  onExport,
  onDiscard,
  copy,
}: {
  copy?: OrphanedDraftsCopy;
  items: OrphanedDraftItem[];
  onExport(docId: string): void;
  onDiscard(docId: string): void;
}) {
  if (items.length === 0) return null;
  return (
    <section
      aria-label={copy?.region ?? "Offline edits you can no longer publish"}
      {...stylex.props(styles.root)}
    >
      <p {...stylex.props(styles.text)}>
        {copy?.intro ??
          `You lost access to ${items.length === 1 ? "a doc" : "some docs"} you edited offline. The text is kept on this device until you export or discard it.`}
      </p>
      {items.map((item) => (
        <div key={item.docId} {...stylex.props(styles.row)}>
          <span {...stylex.props(styles.label)}>{item.label}</span>
          <span {...stylex.props(styles.actions)}>
            <Button size="sm" variant="outline" onClick={() => onExport(item.docId)}>
              {copy?.export ?? "Export Markdown"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onDiscard(item.docId)}>
              {copy?.discard ?? "Discard"}
            </Button>
          </span>
        </div>
      ))}
    </section>
  );
}
