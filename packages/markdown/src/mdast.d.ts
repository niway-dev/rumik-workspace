import type { BlockContent, Break, Parent } from "mdast";

/** The custom mdast nodes: a GitHub-alert callout and an issue wiki link. */
export interface Callout extends Parent {
  type: "callout";
  kind: string;
  title: string | null;
  children: BlockContent[];
}

export interface WikiLink extends Omit<Break, "type"> {
  type: "wikiLink";
  key: string;
  label: string | null;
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
