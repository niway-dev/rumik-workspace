import { useState } from "react";
import { DocSearchDialog as DocSearchView, type DocSearchHit } from "@rumik/web-ui";
import { useDocSearch } from "@rumik/sync-react";

type Props = {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Listed while the query is empty. */
  recentDocs: DocSearchHit[];
  onSelect(docId: string): void;
};

/** "Search documents" in the command menu: key and title search over the replica (works offline). */
export function DocSearchDialog({ open, onOpenChange, recentDocs, onSelect }: Props) {
  const [text, setText] = useState("");
  const { hits, loading } = useDocSearch(text);
  return (
    <DocSearchView
      open={open}
      onOpenChange={onOpenChange}
      text={text}
      onTextChange={setText}
      hits={hits ?? []}
      loading={loading}
      recentDocs={recentDocs}
      onSelect={onSelect}
    />
  );
}
