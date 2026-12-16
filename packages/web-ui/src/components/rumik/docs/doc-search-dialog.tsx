import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../ui/dialog";

export type DocSearchHit = { id: string; key: string; title: string };

type Props = {
  open: boolean;
  onOpenChange(open: boolean): void;
  text: string;
  onTextChange(text: string): void;
  hits: DocSearchHit[];
  onSelect(docId: string): void;
};

/**
 * The title search dialog (the command menu's "Search documents"). The host owns the query and the hits (the replica's `doc_search`
 * index, prefix match, works offline); this only renders them and reports the chosen doc.
 */
export function DocSearchDialog({ open, onOpenChange, text, onTextChange, hits, onSelect }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Search docs</DialogTitle>
        </DialogHeader>
        <input
          autoFocus
          type="search"
          aria-label="Search doc titles"
          placeholder="Type a title"
          value={text}
          onChange={(event) => onTextChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && hits[0] !== undefined) onSelect(hits[0].id);
          }}
          style={{ boxSizing: "border-box", font: "inherit", padding: "6px 8px", width: "100%" }}
        />
        {text.trim() === "" ? null : hits.length === 0 ? (
          <p role="status">No doc matches.</p>
        ) : (
          <ul aria-label="Matches" style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {hits.map((hit) => (
              <li key={hit.id}>
                <button
                  type="button"
                  onClick={() => onSelect(hit.id)}
                  style={{
                    background: "none",
                    border: 0,
                    cursor: "pointer",
                    font: "inherit",
                    padding: "4px 0",
                    textAlign: "left",
                    width: "100%",
                  }}
                >
                  {hit.key} · {hit.title === "" ? "Untitled" : hit.title}
                </button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
