import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Avatar } from "../avatar";
import { propStyles } from "./doc-prop-styles";
import { DocScopeChip } from "./doc-scope-chip";
import type { DocScopeOption } from "./doc-scope";
import { DocStatusChip } from "./doc-status-chip";
import { DocTagChips } from "./doc-tag-chips";
import { mergeDocTags } from "./doc-tags";
import { useUiCopy } from "../../../lib/copy/context";

export { DOC_STATUSES, docStatusLabel } from "./doc-status-chip";

const styles = stylex.create({
  strip: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px 14px",
    paddingBlock: "8px",
  },
  field: {
    alignItems: "center",
    display: "inline-flex",
    gap: "6px",
    minHeight: "24px",
    minWidth: 0,
  },
  name: { color: v5.ink3, fontSize: typeScale.small },
  muted: { color: v5.ink3, fontSize: typeScale.label },
  value: { color: v5.ink, fontSize: typeScale.label },
  derivedList: {
    alignItems: "center",
    display: "inline-flex",
    flexWrap: "wrap",
    gap: "4px",
  },
  derivedTag: {
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "dashed",
    borderWidth: "1px",
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    height: "22px",
    padding: "0 7px",
  },
  derivedTagStatic: {
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    lineHeight: "20px",
    padding: "0 7px",
  },
});

export type DocPropertiesStripProps = {
  status: string;
  onStatusChange(status: string): void;
  ownerName: string;
  /** The linked issue key (`RMK-12`) or `null` when no issue points here. */
  linkedTicket: { key: string; title: string } | null;
  /** Opens the linked issue; without it the badge is not a link. */
  onOpenLinkedTicket?(): void;
  /** What the Scope chip says. */
  scopeLabel: string;
  /** The doc's scope (`ws`, `team:<id>` or `user:<memberId>`); the chip is read-only without it. */
  scopeKey?: string;
  /** The destinations of the Scope menu: see `buildDocScopeOptions`. */
  scopeOptions?: readonly DocScopeOption[];
  /**
   * A destination was chosen (and confirmed, when it publishes the doc or hides it). The app runs
   * the write: `docScopeMove` says which mutation. Without it the Scope chip is read-only.
   */
  onScopeChange?(toScopeKey: string): void;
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

/** The one editable properties row below the title (v7): chips on a wrapping line. */
export function DocPropertiesStrip({
  status,
  onStatusChange,
  ownerName,
  linkedTicket,
  onOpenLinkedTicket,
  scopeLabel,
  scopeKey,
  scopeOptions = [],
  onScopeChange,
  tags,
  onTagsChange,
  inlineTags,
  onInlineTagClick,
  mirrored = null,
  readOnly = false,
}: DocPropertiesStripProps) {
  const copy = useUiCopy().docs.properties;
  const derivedTags = mergeDocTags(tags, inlineTags ?? []).filter((entry) => entry.inline);
  return (
    <div role="group" aria-label={copy.group} {...stylex.props(styles.strip)}>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>{copy.statusName}</span>
        <DocStatusChip status={status} onChange={onStatusChange} disabled={readOnly} />
      </div>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>{copy.ownerName}</span>
        <span
          aria-label={copy.owner({ name: ownerName === "" ? copy.unknown : ownerName })}
          {...stylex.props(propStyles.chip, propStyles.chipStatic)}
        >
          <Avatar name={ownerName === "" ? null : ownerName} />
          {ownerName === "" ? (
            <span {...stylex.props(propStyles.muted)}>{copy.unknown}</span>
          ) : (
            ownerName
          )}
        </span>
      </div>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>{copy.linkedTicket}</span>
        {linkedTicket === null ? (
          <span {...stylex.props(styles.muted)}>{copy.none}</span>
        ) : onOpenLinkedTicket === undefined ? (
          <span
            title={linkedTicket.title}
            {...stylex.props(propStyles.chip, propStyles.chipStatic, propStyles.mono)}
          >
            {linkedTicket.key}
          </span>
        ) : (
          <button
            type="button"
            title={linkedTicket.title}
            aria-label={copy.openTicket({ key: linkedTicket.key, title: linkedTicket.title })}
            onClick={onOpenLinkedTicket}
            {...stylex.props(propStyles.chip, propStyles.mono)}
          >
            {linkedTicket.key}
          </button>
        )}
      </div>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>{copy.scopeName}</span>
        <DocScopeChip
          scopeKey={scopeKey ?? ""}
          label={scopeLabel}
          options={scopeOptions}
          {...(scopeKey === undefined || readOnly || onScopeChange === undefined
            ? {}
            : { onChange: onScopeChange })}
        />
      </div>
      <div {...stylex.props(styles.field)}>
        <span {...stylex.props(styles.name)}>{copy.tagsName}</span>
        <DocTagChips tags={tags} onTagsChange={onTagsChange} readOnly={readOnly} />
      </div>
      {derivedTags.length > 0 ? (
        <div {...stylex.props(styles.field)} data-testid="derived-inline-tags">
          <span {...stylex.props(styles.name)}>{copy.inText}</span>
          <div {...stylex.props(styles.derivedList)}>
            {derivedTags.map((entry) =>
              onInlineTagClick !== undefined ? (
                <button
                  key={entry.key}
                  type="button"
                  title={
                    entry.manual && entry.inline
                      ? copy.tagBoth({ tag: entry.tag })
                      : copy.tagText({ tag: entry.tag })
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
                      ? copy.tagBoth({ tag: entry.tag })
                      : copy.tagText({ tag: entry.tag })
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
          <span {...stylex.props(styles.name)}>{copy.mirrored}</span>
          <span {...stylex.props(styles.value)}>{mirrored ? copy.yes : copy.no}</span>
        </div>
      )}
    </div>
  );
}
