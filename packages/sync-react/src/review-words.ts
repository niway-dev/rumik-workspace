import { createContext, createElement, useContext, type ReactNode } from "react";

type Count = { count: number };
type Next = { next: string };

/**
 * The words of the draft review screens (merge view, unpublished list, doc banners), in English.
 * A host shows them in another language with `ReviewWordsProvider`.
 */
export const REVIEW_WORDS = {
  common: {
    publishedVersion: "Published version",
    fromYou: "From you",
    fromTeam: "From your team",
    changedBoth: "Changed by both",
    deletedByYou: "Deleted by you",
    deletedByTeam: "Deleted by your team",
    deletedByBoth: "Deleted by both",
    yourDraft: "Your draft",
    reviewDraft: "Review draft",
    discardDraft: "Discard draft",
    chooseNext: "Choose what stays, then publish the merged doc.",
    nothingOverlaps: "Nothing overlaps: check the changes, then publish.",
  },
  offline: {
    originLabel: "Edited offline",
    tab: ({ count }: Count) => `Offline Conflict (${count})`,
    banner: "Your offline edits conflict with changes from your team.",
    action: "Review conflicts",
    mineTitle: "Your offline edits",
    discardLabel: "Discard my draft",
    discardConfirm:
      "Discard your offline edits? Your unsaved changes on this device will be removed.",
    intro: "You edited this offline while someone else saved it. Choose what stays, then publish.",
  },
  file: {
    originLabel: "Edited in a file",
    tab: ({ count }: Count) => `File draft (${count})`,
    tabNone: "File draft",
    banner: "You edited this doc in a Markdown file.",
    discardConfirm: "Discard this draft? The Markdown file on your computer keeps your text.",
    intro: ({ next }: Next) => `You edited this doc in a Markdown file. ${next}`,
  },
  app: {
    originLabel: "Edited here",
    tab: ({ count }: Count) => `Doc draft (${count})`,
    tabNone: "Doc draft",
    banner: "You have unpublished draft edits for this doc.",
    discardConfirm: "Discard this draft? Your unpublished edits will be removed.",
    intro: ({ next }: Next) => `You drafted changes to this doc. ${next}`,
  },
  agent: {
    originLabel: "Proposed by an agent",
    tab: ({ count }: Count) => `Agent proposal (${count})`,
    tabNone: "Agent proposal",
    mineTitle: "Agent proposal",
    banner: "An agent proposed changes to this doc.",
    bannerNamed: ({ name }: { name: string }) => `An agent proposed changes to this doc (${name}).`,
    action: "Review proposal",
    fromAgent: "From agent",
    deletedByAgent: "Deleted by agent",
    discardLabel: "Reject proposal",
    discardConfirm: "Reject this proposal? The agent's changes will be discarded.",
    intro: ({ next }: Next) =>
      `An agent proposed this change from an earlier copy of the doc. ${next}`,
    also: ({ properties }: { properties: string }) =>
      `It also proposes a change to the ${properties}, which publishing here does not apply.`,
  },
  reasons: {
    modifyModify: "Both of you edited this section",
    deleteModify: "One side deleted what the other edited",
    insertInsert: "Both of you added different text here",
    ambiguous: "Repeated blocks could not be matched automatically",
  },
  agentReasons: {
    modifyModify: "The agent and your team edited this section",
    insertInsert: "The agent and your team added different text here",
  },
  properties: { title: "title", tags: "tags", icon: "icon", status: "status" },
  banner: {
    newerVersion:
      "A newer version was published. Your draft is safe and will be merged when you publish.",
    archived: "This doc is archived, so these changes can't be published.",
    noAccess: "You no longer have edit access to this doc, so these changes can't be published.",
    syncing: "Your changes are still syncing.",
    merging: "Merging your offline edits…",
    offlineKept: "Your edits stay on this device and merge when you reconnect.",
    offlineNeeds: "You're offline. Publishing or discarding needs a connection.",
    alsoAgent: "An agent also proposed changes to this document.",
    reviewAgent: "Review agent proposal",
    keeps: ({ changes }: { changes: string }) => `This doc keeps its other changes: ${changes}.`,
  },
  failures: {
    publishDraft: "Could not publish the draft.",
    openDraft: "Could not open the draft.",
    discardDraft: "Could not discard the draft.",
    publishOffline: "Could not publish your offline edits.",
    discardOffline: "Could not discard your offline edits.",
  },
  unavailableTitle: "Unavailable document",
  untitled: "Untitled",
};

export type ReviewWords = typeof REVIEW_WORDS;

const ReviewWordsContext = createContext<ReviewWords>(REVIEW_WORDS);

export function ReviewWordsProvider({
  words,
  children,
}: {
  words: ReviewWords;
  children: ReactNode;
}) {
  return createElement(ReviewWordsContext.Provider, { value: words }, children);
}

export const useReviewWords = (): ReviewWords => useContext(ReviewWordsContext);
