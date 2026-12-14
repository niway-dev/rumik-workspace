import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@rumik/web-ui";
import { useDocSearch } from "@rumik/sync-react";

type Props = {
  open: boolean;
  onOpenChange(open: boolean): void;
  onSelect(docId: string): void;
};

/** `⌘K`: title search over the replica's `doc_search` index (works offline, prefix match). */
export function DocSearchDialog({ open, onOpenChange, onSelect }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DocSearchBody onSelect={onSelect} />
      </DialogContent>
    </Dialog>
  );
}

function DocSearchBody({ onSelect }: { onSelect(docId: string): void }) {
  const [text, setText] = useState("");
  const hits = useDocSearch(text);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Search docs</DialogTitle>
      </DialogHeader>
      <input
        autoFocus
        type="search"
        aria-label="Search doc titles"
        placeholder="Type a title"
        value={text}
        onChange={(event) => setText(event.target.value)}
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
    </>
  );
}
