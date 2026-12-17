import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { ChoiceMenu } from "../choice-menu";
import { mergeDocTags } from "./doc-tags";

const styles = stylex.create({
  strip: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px 18px",
    paddingBlock: "8px",
  },
  field: { alignItems: "center", display: "flex", gap: "6px", minWidth: 0 },
  name: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.06em",
    textTransform: "uppercase",
  },
  value: { color: v5.ink, fontSize: "12.5px" },
  muted: { color: v5.ink3, fontSize: "12.5px" },
  tags: {
    backgroundColor: "transparent",
    borderColor: { ":focus": v5.line2, default: "transparent" },
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "12.5px",
    minWidth: "120px",
    paddingBlock: "2px",
    paddingInline: "4px",
  },
  derivedList: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  derivedTag: {
    backgroundColor: { default: v5.chip, ":hover": v5.hov },
    borderColor: v5.line,
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    lineHeight: 1.3,
    padding: "1px 6px",
  },
  derivedTagStatic: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    lineHeight: 1.3,
    padding: "1px 6px",
  },
});

export const DOC_STATUSES = ["draft", "in_review", "published", "deprecated"] as const;
const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  in_review: "In review",
  published: "Published",
  deprecated: "Deprecated",
};

/** The label of a doc status (`in_review` is `In review`); an unknown status shows as it is. */
export const docStatusLabel = (status: string): string => STATUS_LABEL[status] ?? status;

export type DocPropertiesStripProps = {
  status: string;
  onStatusChange(status: string): void;
  ownerName: string;
  /** The linked issue key (`RMK-12`) or `null` when no issue points here. */
  linkedTicket: { key: string; title: string } | null;
  scopeLabel: string;
  tags: string[];
  onTagsChange(tags: string[]): void;
  /** Derived `#tags` from the document body; displayed separately from manual properties. */
  inlineTags?: string[];
  /** Optional click handler for a derived inline tag chip (filters readable docs). */
  onInlineTagClick?(tag: string): void;
  /** The `.md` mirror state: `null` hides the field (Layer 7.2 has no mirror yet). */
  mirrored?: boolean | null;
  /** The viewer may not edit (a view grant, or offline for a granted doc). */
  readOnly?: boolean;
};

/** The one editable metadata strip below the title. */
export function DocPropertiesStrip({
  status,
  onStatusChange,
  ownerName,
  linkedTicket,
  scopeLabel,
  tags,
  onTagsChange,
  inlineTags,
  onInlineTagClick,
  mirrored = null,
  readOnly = false,
}: DocPropertiesStripProps) {
  const derivedTags = mergeDocTags(tags, inlineTags ?? []).filter((entry) => entry.inline);
  const [draft, setDraft] = useState(tags.join(", "));
  useEffect(() => setDraft(tags.join(", ")), [tags]);
  const commitTags = () => {
    const next = [
      ...new Set(
        draft
          .split(",")
          .map((tag) => tag.trim())
          .filter((tag) => tag !== ""),
      ),
    ];
    if (next.join("\u0000") !== tags.join("\u0000")) onTagsChange(next);
    else setDraft(tags.join(", "));
  };
  return (
    <div role="group" aria-label="Properties" {...stylex.props(styles.strip)}>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>Status</span>
        <ChoiceMenu
          label="Status"
          value={status}
          options={DOC_STATUSES.map((entry) => ({
            value: entry,
            label: STATUS_LABEL[entry] ?? entry,
          }))}
          disabled={readOnly}
          onChange={onStatusChange}
        />
      </div>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>Owner</span>
        <span {...stylex.props(styles.value)}>{ownerName}</span>
      </div>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>Linked ticket</span>
        {linkedTicket === null ? (
          <span {...stylex.props(styles.muted)}>None</span>
        ) : (
          <span {...stylex.props(styles.value)} title={linkedTicket.title}>
            {linkedTicket.key}
          </span>
        )}
      </div>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>Scope</span>
        <span {...stylex.props(styles.value)}>{scopeLabel}</span>
      </div>
      <label {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>Tags</span>
        <input
          aria-label="Tags"
          placeholder="Add tags"
          value={draft}
          readOnly={readOnly}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commitTags}
          onKeyDown={(event) => {
            if (event.key === "Enter") (event.target as HTMLElement).blur();
          }}
          {...stylex.props(styles.tags)}
        />
      </label>
      {derivedTags.length > 0 ? (
        <div {...stylex.props(styles.field)} data-testid="derived-inline-tags">
          <span {...stylex.props(styles.name)}>In text</span>
          <div {...stylex.props(styles.derivedList)}>
            {derivedTags.map((entry) =>
              onInlineTagClick !== undefined ? (
                <button
                  key={entry.key}
                  type="button"
                  title={
                    entry.manual && entry.inline
                      ? `#${entry.tag} (in properties and text)`
                      : `#${entry.tag} (from text)`
                  }
                  onClick={() => onInlineTagClick(entry.tag)}
                  {...stylex.props(styles.derivedTag)}
                >
                  #{entry.tag}
                </button>
              ) : (
                <span
                  key={entry.key}
                  title={
                    entry.manual && entry.inline
                      ? `#${entry.tag} (in properties and text)`
                      : `#${entry.tag} (from text)`
                  }
                  {...stylex.props(styles.derivedTagStatic)}
                >
                  #{entry.tag}
                </span>
              ),
            )}
          </div>
        </div>
      ) : null}
      {mirrored === null ? null : (
        <div {...stylex.props(styles.field)}>
          <span {...stylex.props(styles.name)}>.md mirrored</span>
          <span {...stylex.props(styles.value)}>{mirrored ? "Yes" : "No"}</span>
        </div>
      )}
    </div>
  );
}
