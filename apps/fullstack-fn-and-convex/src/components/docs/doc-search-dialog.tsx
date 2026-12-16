import { useState } from "react";
import { DocSearchDialog as DocSearchView } from "@rumik/web-ui";
import { useDocSearch } from "@rumik/sync-react";

type Props = {
  open: boolean;
  onOpenChange(open: boolean): void;
  onSelect(docId: string): void;
};

/** "Search documents" in the command menu: title search over the replica's `doc_search` index (works offline, prefix match). */
export function DocSearchDialog({ open, onOpenChange, onSelect }: Props) {
  const [text, setText] = useState("");
  const hits = useDocSearch(text);
  return (
    <DocSearchView
      open={open}
      onOpenChange={onOpenChange}
      text={text}
      onTextChange={setText}
      hits={hits}
      onSelect={onSelect}
    />
  );
}
