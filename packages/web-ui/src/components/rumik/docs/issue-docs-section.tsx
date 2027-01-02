import { Asterisk, ExternalLink, FileText, Plus, X } from "lucide-react";
import { useState } from "react";
import * as stylex from "@stylexjs/stylex";
import {
  addIssueDocs,
  MAX_ISSUE_DOC_IDS,
  removeIssueDoc,
  setIssueDocAsSpec,
  stopUsingIssueDocAsSpec,
  type IssueDocsPatch,
  type SpecDocCandidate,
} from "@rumik/domain/docs";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { Button } from "../../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { useUiCopy } from "../../../lib/copy/context";
import { IssueSpecDocPicker } from "./issue-spec-doc-picker";
import { RowMenuButton, type MenuEntry } from "../row-menu";

const MAX_VISIBLE = 5;
const COLLAPSED = 4;
const ICON = 14;
const NARROW = "@container (max-width: 300px)";

const styles = stylex.create({
  section: {
    borderTopColor: v5.line,
    containerType: "inline-size",
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "16px",
  },
  header: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    justifyContent: "space-between",
    minHeight: "28px",
  },
  headingGroup: { alignItems: "baseline", display: "flex", gap: "8px", minWidth: 0 },
  heading: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  count: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontVariantNumeric: "tabular-nums",
  },
  empty: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
  list: {
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
  },
  row: {
    alignItems: "center",
    display: "flex",
    gap: "4px",
    minHeight: "42px",
    paddingInline: { default: "12px", [NARROW]: "8px" },
  },
  rowSeparator: { borderTopColor: v5.line, borderTopStyle: "solid", borderTopWidth: "1px" },
  rowMain: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    borderRadius: radii.chip,
    color: "inherit",
    cursor: "pointer",
    display: "flex",
    flex: "1 1 0",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: { default: "8px", [NARROW]: "6px" },
    minWidth: 0,
    padding: 0,
    textAlign: "left",
    textDecoration: "none",
  },
  docIcon: { color: v5.ink2, flexShrink: 0 },
  title: {
    color: v5.ink,
    fontWeight: 500,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  specBadge: {
    backgroundColor: v5Accent.accSoft,
    borderRadius: radii.chip,
    color: v5.ink,
    flexShrink: 0,
    fontSize: typeScale.small,
    fontWeight: 500,
    lineHeight: "18px",
    paddingInline: "7px",
  },
  location: {
    color: v5.ink3,
    flexShrink: 1000,
    fontSize: typeScale.label,
    marginInlineStart: "auto",
    minWidth: 0,
    overflow: "hidden",
    paddingInlineStart: "8px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    [NARROW]: { display: "none" },
  },
  arrowLink: { textDecoration: "none" },
  showMore: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    minHeight: "42px",
    paddingInline: "12px",
    textAlign: "left",
    width: "100%",
  },
  span: {
    fontWeight: 500,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  spacer: { flex: "1 1 0", [NARROW]: { display: "none" } },
});

export type IssueDocsSectionProps = {
  specDocId: string | null;
  docIds: readonly string[];
  candidates: readonly SpecDocCandidate[];
  teamNames?: Readonly<Record<string, string>>;
  readOnly?: boolean;
  /** The docs explorer has not answered yet: linked rows have no titles and editing is off. */
  loading?: boolean;
  docHref?: (docId: string) => string;
  onOpenDoc?: (docId: string, options: { newTab: boolean }) => void;
  onSave?: (patch: IssueDocsPatch) => void;
};

// See docs/features/issues.md (Documents on an issue).
export function IssueDocsSection({
  specDocId,
  docIds,
  candidates,
  teamNames = {},
  readOnly = false,
  loading = false,
  docHref,
  onOpenDoc,
  onSave,
}: IssueDocsSectionProps) {
  const uiCopy = useUiCopy();
  const docsCopy = uiCopy.docs;
  const copy = docsCopy.issueDocs;
  const loadingLabel = uiCopy.common.loading;
  const [expanded, setExpanded] = useState(false);
  const [adding, setAdding] = useState(false);
  const spec = specDocId ?? "";
  const attachments = [...new Set(docIds)].filter((id) => id !== spec);
  const ordered = [...(spec === "" ? [] : [spec]), ...attachments];
  const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const visible = expanded || ordered.length <= MAX_VISIBLE ? ordered : ordered.slice(0, COLLAPSED);
  const hidden = ordered.length - visible.length;
  const canEdit = onSave !== undefined && !readOnly && !loading;
  const canAddMore = attachments.length < MAX_ISSUE_DOC_IDS;
  const unattached = candidates.filter((candidate) => !ordered.includes(candidate.id));

  const titleOf = (docId: string) => {
    const candidate = byId.get(docId);
    if (candidate === undefined) return loading ? loadingLabel : copy.unknownDoc;
    return candidate.title === "" ? docsCopy.specPicker.untitled : candidate.title;
  };

  const locationOf = (docId: string): string | null => {
    const candidate = byId.get(docId);
    if (candidate === undefined) return null;
    if (candidate.source === "shared") {
      const team =
        (candidate.teamId === undefined ? undefined : teamNames[candidate.teamId]) ??
        copy.teamFallback;
      return copy.fromTeam({ team });
    }
    const scope =
      candidate.source === "workspace"
        ? copy.workspace
        : ((candidate.teamId === undefined ? undefined : teamNames[candidate.teamId]) ??
          copy.teamFallback);
    return [scope, ...candidate.folderPath].join(" / ");
  };

  const open = (docId: string, newTab: boolean) => {
    onOpenDoc?.(docId, { newTab });
  };

  const save = (patch: IssueDocsPatch | null) => {
    if (patch !== null && canEdit) onSave?.(patch);
  };

  const state = { specDocId: spec === "" ? null : spec, docIds: attachments };

  const entriesFor = (docId: string, isSpec: boolean): MenuEntry[] => {
    const changingDisabled = !canEdit;
    const specAtLimit = isSpec && attachments.length >= MAX_ISSUE_DOC_IDS;
    return [
      {
        kind: "item",
        id: "open",
        label: copy.open,
        icon: <FileText size={ICON} aria-hidden />,
        onSelect: () => open(docId, false),
      },
      {
        kind: "item",
        id: "open-new-tab",
        label: copy.openInNewTab,
        icon: <ExternalLink size={ICON} aria-hidden />,
        onSelect: () => open(docId, true),
      },
      {
        kind: "item",
        id: "spec",
        label: isSpec ? copy.stopUsingAsSpec : copy.useAsSpec,
        icon: <Asterisk size={ICON} aria-hidden />,
        disabled: changingDisabled || specAtLimit,
        onSelect: () =>
          save(isSpec ? stopUsingIssueDocAsSpec(state) : setIssueDocAsSpec(state, docId)),
      },
      {
        kind: "item",
        id: "remove",
        label: copy.remove,
        icon: <X size={ICON} aria-hidden />,
        disabled: changingDisabled,
        onSelect: () => save(removeIssueDoc(state, docId)),
      },
    ];
  };

  const mainContent = (docId: string, isSpec: boolean, name: string) => {
    const location = locationOf(docId);
    return (
      <>
        <FileText size={ICON} aria-hidden {...stylex.props(styles.docIcon)} />
        <span {...stylex.props(styles.title)}>{name}</span>
        {isSpec ? <span {...stylex.props(styles.specBadge)}>{copy.spec}</span> : null}
        <span {...stylex.props(styles.spacer)} />
        {location === null ? null : <span {...stylex.props(styles.location)}>{location}</span>}
      </>
    );
  };

  return (
    <section aria-label={copy.heading} aria-busy={loading} {...stylex.props(styles.section)}>
      <div {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.headingGroup)}>
          <h2 {...stylex.props(styles.heading)}>{copy.heading}</h2>
          {ordered.length > 0 ? (
            <span {...stylex.props(styles.count)}>{ordered.length}</span>
          ) : null}
        </div>
        <Popover
          open={adding && canEdit && canAddMore}
          onOpenChange={(next) => setAdding(next && canEdit && canAddMore)}
        >
          <PopoverTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                disabled={!canEdit || !canAddMore}
                aria-label={copy.add}
              />
            }
          >
            <Plus size={ICON} aria-hidden />
            <span {...stylex.props(styles.span)}>{copy.add}</span>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={6} aria-label={copy.addPicker}>
            <IssueSpecDocPicker
              value={null}
              candidates={unattached}
              label={copy.addPicker}
              includeNone={false}
              searchPlaceholder={copy.pickerSearch}
              onChange={(docId) => {
                if (docId === null) return;
                save(addIssueDocs(state, [docId]));
                setAdding(false);
              }}
            />
          </PopoverContent>
        </Popover>
      </div>

      {ordered.length === 0 ? (
        <p {...stylex.props(styles.empty)}>{copy.empty}</p>
      ) : (
        <>
          <div role="list" {...stylex.props(styles.list)}>
            {visible.map((docId, index) => {
              const isSpec = docId === spec;
              const name = titleOf(docId);
              const href = docHref?.(docId);
              const main =
                href === undefined ? (
                  <button
                    type="button"
                    onClick={(event) => open(docId, event.metaKey || event.ctrlKey)}
                    onAuxClick={(event) => {
                      if (event.button !== 1) return;
                      event.preventDefault();
                      open(docId, true);
                    }}
                    {...stylex.props(styles.rowMain)}
                  >
                    {mainContent(docId, isSpec, name)}
                  </button>
                ) : (
                  <a
                    href={href}
                    onClick={(event) => {
                      if (
                        event.button !== 0 ||
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey ||
                        onOpenDoc === undefined
                      ) {
                        return;
                      }
                      event.preventDefault();
                      open(docId, false);
                    }}
                    {...stylex.props(styles.rowMain)}
                  >
                    {mainContent(docId, isSpec, name)}
                  </a>
                );
              const arrowLabel = copy.openInNewTabFor({ name });
              const arrow =
                href === undefined ? (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={arrowLabel}
                    title={copy.openInNewTab}
                    onClick={() => open(docId, true)}
                  >
                    <ExternalLink size={ICON} aria-hidden />
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={arrowLabel}
                    title={copy.openInNewTab}
                    render={
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        {...stylex.props(styles.arrowLink)}
                      />
                    }
                  >
                    <ExternalLink size={ICON} aria-hidden />
                  </Button>
                );
              return (
                <div
                  key={docId}
                  role="listitem"
                  {...stylex.props(styles.row, index > 0 && styles.rowSeparator)}
                >
                  {main}
                  {arrow}
                  <RowMenuButton
                    label={copy.actionsFor({ name })}
                    size="icon-xs"
                    entries={() => entriesFor(docId, isSpec)}
                  />
                </div>
              );
            })}
            {hidden > 0 ? (
              <div role="listitem" {...stylex.props(styles.rowSeparator)}>
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  {...stylex.props(styles.showMore)}
                >
                  {copy.showMore({ count: hidden })}
                </button>
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
