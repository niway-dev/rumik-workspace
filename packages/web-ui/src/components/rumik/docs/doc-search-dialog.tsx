import * as stylex from "@stylexjs/stylex";
import { FileText } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Dialog } from "../../ui/dialog";
import { PaletteContent, paletteStyles, type PaletteSection } from "../command-palette";

const styles = stylex.create({
  hint: {
    color: v5.ink3,
    fontSize: "12.5px",
    lineHeight: 1.5,
    margin: 0,
    paddingBlock: "12px",
    paddingInline: "8px",
  },
});

export type DocSearchHit = { id: string; key: string; title: string };

type Props = {
  open: boolean;
  onOpenChange(open: boolean): void;
  text: string;
  onTextChange(text: string): void;
  hits: DocSearchHit[];
  /** The hits are not the typed text's yet: say nothing about matches, and Enter opens none. */
  loading?: boolean;
  /** Listed while the query is empty. */
  recentDocs?: DocSearchHit[];
  onSelect(docId: string): void;
};

/**
 * "Search docs": the command palette over docs only. The host owns the query and the hits (the
 * replica's key and title search, which works offline); this only renders them and reports the
 * chosen doc. Closing forgets the query.
 */
export function DocSearchDialog({
  open,
  onOpenChange,
  text,
  onTextChange,
  hits,
  loading = false,
  recentDocs = [],
  onSelect,
}: Props) {
  const changeOpen = (next: boolean) => {
    if (!next) onTextChange("");
    onOpenChange(next);
  };
  const query = text.trim();
  const rows = (docs: DocSearchHit[]) =>
    docs.map((doc) => ({
      key: doc.id,
      code: doc.key,
      label: doc.title === "" ? "Untitled" : doc.title,
      muted: doc.title === "",
      icon: <FileText size={14} />,
      run: () => onSelect(doc.id),
    }));
  const sections: PaletteSection[] =
    query === ""
      ? [{ id: "recent", label: "Recent", rows: rows(recentDocs) }]
      : [{ id: "docs", label: "Docs", rows: rows(hits) }];

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {open ? (
        <PaletteContent
          title="Search docs"
          inputLabel="Search docs"
          placeholder="Search docs by title or key…"
          query={text}
          onQueryChange={onTextChange}
          sections={sections.filter((section) => section.rows.length > 0)}
          pending={query !== "" && loading}
          empty={
            query === "" || loading ? null : (
              <p role="status" {...stylex.props(paletteStyles.empty)}>
                No doc matches “{query}”.
              </p>
            )
          }
          footer={
            query === "" ? (
              <p {...stylex.props(styles.hint)}>Find a doc by title or by key, such as DOC-3.</p>
            ) : null
          }
          onClose={() => changeOpen(false)}
        />
      ) : null}
    </Dialog>
  );
}
