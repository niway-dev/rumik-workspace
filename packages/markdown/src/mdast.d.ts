import type { BlockContent, Break, Parent } from "mdast";

/** The custom mdast nodes: a GitHub-alert callout and an issue wiki link. */
export interface Callout extends Parent {
  type: "callout";
  kind: string;
  title: string | null;
  markupLine?: number; // set when the marker line holds markup, which a title cannot
  children: (BlockContent | Callout)[]; // a quote nested in a callout is already a callout here
}

export interface WikiLink extends Omit<Break, "type"> {
  type: "wikiLink";
  key: string;
  label: string | null;
  /** `ghost`: `key` is the title of a document that does not exist yet. */
  kind: "key" | "ghost";
}

declare module "mdast" {
  interface RootContentMap {
    callout: Callout;
    wikiLink: WikiLink;
  }

  interface PhrasingContentMap {
    wikiLink: WikiLink;
  }
}
