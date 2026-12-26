import * as stylex from "@stylexjs/stylex";
import { Check } from "lucide-react";
import { memo, useRef, useState, type MouseEvent } from "react";
import { layers } from "@rumik/tokens/layers.stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { itemEnterStyle, useEnterOnMount } from "../ui/motion";
import { Avatar } from "./avatar";
import { Chip } from "./chip";
import { useUiCopy } from "../../lib/copy/context";
import { DraftBadge } from "./draft-badge";
import { LeaseChip } from "./lease-chip";
import { type IssueItemProps } from "./issue-card";
import { ProjectChip, SubIssuesChip } from "./issue-meta-chips";
import { PriorityIcon } from "./priority-icon";
import { StatusGlyph } from "./status-glyph";

const MAX_RESTING_LABELS = 2;
const MAX_STACKED_DOTS = 3;
// Start of the right-edge fade mask on a resting label's text span: any text wider than this
// touches the fade zone, so hovering expands the tray to reveal it unmasked.
const SINGLE_LABEL_FADE_START = 54;
const MULTI_LABEL_FADE_START = 27;

const reduced = motion.reducedMotion;

const trayExpand = stylex.keyframes({
  from: { opacity: 0.72, transform: "translateX(8px)" },
  to: { opacity: 1, transform: "none" },
});

const trayFade = stylex.keyframes({
  from: { opacity: 0.85 },
  to: { opacity: 1 },
});

const styles = stylex.create({
  row: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    boxSizing: "border-box",
    cursor: "pointer",
    display: "flex",
    gap: "8px",
    minHeight: "34px",
    minWidth: 0,
    overflow: "hidden",
    paddingBlock: 0,
    paddingInline: "12px",
    position: "relative",
    width: "100%",
  },
  selected: { backgroundColor: v5Accent.accSoft },
  checkable: {
    "--rumik-check-hover": { ":hover": "1", default: "0" },
    paddingInlineStart: "30px",
  },
  check: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.bg,
    cursor: "pointer",
    display: "inline-flex",
    height: "14px",
    insetInlineStart: "9px",
    justifyContent: "center",
    marginBlockStart: "-7px",
    opacity: {
      ":focus-visible": 1,
      default: "max(var(--rumik-check-hover, 0), var(--rumik-selecting, 0))",
    },
    padding: 0,
    position: "absolute",
    top: "50%",
    width: "14px",
  },
  checkOn: { backgroundColor: v5Accent.acc, borderColor: v5Accent.acc },
  checkOff: { cursor: "not-allowed" },
  key: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    minWidth: "52px",
    whiteSpace: "nowrap",
  },
  // A sentence, not a key: it takes the width it needs instead of the key column.
  keyUnsynced: { fontFamily: "inherit", minWidth: "auto", whiteSpace: "nowrap", width: "auto" },
  title: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    flex: "1 1 80px",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 500,
    minWidth: "64px",
    overflow: "hidden",
    padding: 0,
    textAlign: "left",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Right-hand metadata cluster: yields gracefully before the title disappears or the assignee clips.
  meta: {
    alignItems: "center",
    alignSelf: "stretch",
    display: "flex",
    flex: "0 1 auto",
    gap: "6px",
    marginInlineStart: "2px",
    minWidth: 0,
  },
  metaSlot: {
    alignItems: "center",
    alignSelf: "stretch",
    display: "flex",
    flex: "0 1 auto",
    minWidth: 0,
    overflow: "hidden",
    position: "relative",
  },
  metaSlotExpanded: {
    flex: "0 0 auto",
    overflow: "visible",
  },
  tray: {
    alignItems: "center",
    display: "flex",
    gap: "6px",
    height: "100%",
    minWidth: 0,
  },
  // Right-anchored overlay: glides leftward over the title with a feathered edge, leaving Project
  // and Assignee pixel-locked and never reflowing the title ellipsis underneath.
  trayExpanded: {
    animationDuration: { default: motion.menuEnter, [reduced]: motion.reducedEnter },
    animationName: { default: trayExpand, [reduced]: trayFade },
    animationTimingFunction: motion.easeEnter,
    backgroundImage: `linear-gradient(90deg, transparent 0px, ${v5.hov} 24px)`,
    bottom: 0,
    boxSizing: "border-box",
    overflow: "hidden",
    paddingInlineStart: "28px",
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: layers.raised,
  },
  trayExpandedSelected: {
    backgroundImage: `linear-gradient(90deg, transparent 0px, ${v5Accent.accSoft} 24px), linear-gradient(90deg, transparent 0px, ${v5.col} 24px)`,
  },
  labelsGroup: {
    alignItems: "center",
    display: "inline-flex",
    flexShrink: 0,
    gap: "6px",
  },
  labelText: {
    display: "block",
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  labelTextCompactSingle: {
    maxWidth: "69px",
    maskImage: "linear-gradient(90deg, #000 0px, #000 54px, transparent 69px)",
    WebkitMaskImage: "linear-gradient(90deg, #000 0px, #000 54px, transparent 69px)",
  },
  labelTextCompactMulti: {
    maxWidth: "39px",
    maskImage: "linear-gradient(90deg, #000 0px, #000 27px, transparent 39px)",
    WebkitMaskImage: "linear-gradient(90deg, #000 0px, #000 27px, transparent 39px)",
  },
  labelTextExpanded: {
    maxWidth: "220px",
    maskImage: "none",
    WebkitMaskImage: "none",
    textOverflow: "ellipsis",
  },
  dotStack: {
    alignItems: "center",
    display: "inline-flex",
    flexShrink: 0,
  },
  stackDot: {
    borderRadius: "50%",
    boxShadow: `0 0 0 1.5px ${v5.chip}`,
    flexShrink: 0,
    height: "6px",
    width: "6px",
  },
  stackDotOverlap: { marginInlineStart: "-2.5px" },
  overflowCount: {
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
  },
  assignee: {
    alignItems: "center",
    display: "inline-flex",
    flexShrink: 0,
    marginInlineStart: "2px",
  },
});

type ExpandMetrics = { slotWidth: number; maxExpandedWidth: number };

/** The v5 list row: priority, key, status glyph, ellipsized title, hover-expanding labels, project, lease and pinned assignee. */
export const IssueRow = memo(function IssueRow({
  issueKey,
  title,
  statusCategory,
  statusName,
  priority,
  labels,
  assigneeName,
  project,
  subIssues,
  specReview,
  draft = false,
  edited = false,
  unsynced = false,
  selected = false,
  createdAt,
  lease,
  onOpen,
  onAuxClick,
  checked = false,
  onCheck,
  checkDisabledReason,
}: IssueItemProps) {
  const entering = useEnterOnMount(createdAt);
  const { card: copy, bulk } = useUiCopy().issues;
  const titleRef = useRef<HTMLButtonElement>(null);
  const metaSlotRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [metrics, setMetrics] = useState<ExpandMetrics | null>(null);

  const hasLabels = labels.length > 0;
  const multiLabel = labels.length >= 2;
  const overflow = labels.slice(MAX_RESTING_LABELS);
  const shownLabels = expanded ? labels : labels.slice(0, MAX_RESTING_LABELS);
  const isExpanded = expanded && hasLabels;
  const hasExpandableCluster = draft || edited || subIssues != null || hasLabels;
  const hasMeta = hasExpandableCluster || project != null || lease != null;

  const collapse = () => {
    setExpanded(false);
    setMetrics(null);
  };

  const handleLabelsEnter = () => {
    if (!hasLabels || expanded) return;
    const slot = metaSlotRef.current;
    const labelsEl = labelsRef.current;
    const fadeStart = multiLabel ? MULTI_LABEL_FADE_START : SINGLE_LABEL_FADE_START;

    let truncated = overflow.length > 0;
    if (!truncated && slot !== null && slot.scrollWidth > slot.clientWidth + 1) {
      truncated = true;
    }
    if (!truncated && labelsEl !== null) {
      for (const node of labelsEl.querySelectorAll<HTMLElement>("[data-row-label-text]")) {
        if (node.scrollWidth > node.clientWidth + 1 || node.scrollWidth > fadeStart) {
          truncated = true;
          break;
        }
      }
    }
    if (!truncated) return;

    if (slot !== null) {
      const slotRect = slot.getBoundingClientRect();
      const titleRect = titleRef.current?.getBoundingClientRect();
      if (slotRect.width > 0) {
        const available =
          titleRect !== undefined && titleRect.width > 0
            ? Math.max(slotRect.width, slotRect.right - titleRect.left)
            : slotRect.width;
        setMetrics({ slotWidth: slotRect.width, maxExpandedWidth: available });
      }
    }
    setExpanded(true);
  };

  const overflowSummary =
    overflow.length > 0
      ? `+${overflow.length}: ${overflow.map((l) => l.name).join(", ")}`
      : undefined;

  const checkOff = draft
    ? bulk.draftOnly
    : unsynced || issueKey === null
      ? bulk.unsynced
      : checkDisabledReason;

  const open = (event: MouseEvent<HTMLElement>) => {
    if (event.shiftKey && onCheck !== undefined) onCheck(true);
    else onOpen(event);
  };

  return (
    // The title button is the control; a click anywhere else on the row is a larger mouse target.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      onClick={open}
      onMouseDown={(event) => {
        if (event.shiftKey && onCheck !== undefined) event.preventDefault();
      }}
      onAuxClick={onAuxClick}
      onMouseLeave={collapse}
      {...stylex.props(
        styles.row,
        onCheck !== undefined && styles.checkable,
        (selected || checked) && styles.selected,
        entering && itemEnterStyle,
      )}
    >
      {onCheck === undefined ? null : (
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-label={bulk.select({ name: issueKey ?? title })}
          aria-disabled={checkOff === undefined ? undefined : true}
          title={checkOff}
          onClick={(event) => {
            event.stopPropagation();
            onCheck(event.shiftKey);
          }}
          {...stylex.props(
            styles.check,
            checked && styles.checkOn,
            checkOff !== undefined && styles.checkOff,
          )}
        >
          {checked ? <Check size={10} strokeWidth={3} aria-hidden /> : null}
        </button>
      )}
      <Chip tight>
        <PriorityIcon priority={priority} />
      </Chip>
      <span
        title={unsynced ? copy.unsyncedTitle : undefined}
        {...stylex.props(styles.key, unsynced && styles.keyUnsynced)}
      >
        {issueKey ?? (unsynced ? copy.unsynced : "DRAFT")}
      </span>
      <StatusGlyph category={statusCategory} label={statusName} specReview={specReview} />
      <button
        ref={titleRef}
        type="button"
        data-issue-title
        aria-current={selected ? "true" : undefined}
        disabled={issueKey === null && !unsynced}
        onClick={(event) => {
          event.stopPropagation();
          open(event);
        }}
        {...stylex.props(styles.title)}
      >
        {title}
      </button>
      {hasMeta ? (
        <div {...stylex.props(styles.meta)}>
          {hasExpandableCluster ? (
            <div
              ref={metaSlotRef}
              onMouseLeave={collapse}
              {...stylex.props(styles.metaSlot, isExpanded && styles.metaSlotExpanded)}
              style={
                isExpanded && metrics !== null ? { width: `${metrics.slotWidth}px` } : undefined
              }
            >
              <div
                data-labels-expanded={isExpanded ? "true" : undefined}
                {...stylex.props(
                  styles.tray,
                  isExpanded && styles.trayExpanded,
                  isExpanded && selected && styles.trayExpandedSelected,
                )}
                style={
                  isExpanded && metrics !== null
                    ? { maxWidth: `${metrics.maxExpandedWidth}px` }
                    : undefined
                }
              >
                {draft || edited ? <DraftBadge kind={draft ? "draft" : "edited"} /> : null}
                {subIssues ? <SubIssuesChip done={subIssues.done} total={subIssues.total} /> : null}
                {hasLabels ? (
                  <div
                    ref={labelsRef}
                    data-row-labels=""
                    onMouseEnter={handleLabelsEnter}
                    {...stylex.props(styles.labelsGroup)}
                  >
                    {shownLabels.map((label, index) => (
                      <Chip key={`${label.name}-${index}`} dotColor={label.color}>
                        <span
                          data-row-label-text=""
                          {...stylex.props(
                            styles.labelText,
                            isExpanded
                              ? styles.labelTextExpanded
                              : multiLabel
                                ? styles.labelTextCompactMulti
                                : styles.labelTextCompactSingle,
                          )}
                        >
                          {label.name}
                        </span>
                      </Chip>
                    ))}
                    {!isExpanded && overflow.length > 0 ? (
                      <Chip
                        icon={
                          <span aria-hidden {...stylex.props(styles.dotStack)}>
                            {overflow.slice(0, MAX_STACKED_DOTS).map((label, index) => (
                              <span
                                key={`${label.name}-${index}`}
                                {...stylex.props(
                                  styles.stackDot,
                                  index > 0 && styles.stackDotOverlap,
                                )}
                                style={{ backgroundColor: label.color }}
                              />
                            ))}
                          </span>
                        }
                      >
                        <span aria-label={overflowSummary} {...stylex.props(styles.overflowCount)}>
                          +{overflow.length}
                        </span>
                      </Chip>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
          {project ? <ProjectChip {...project} truncate /> : null}
          {lease == null ? null : <LeaseChip {...lease} />}
        </div>
      ) : null}
      <span {...stylex.props(styles.assignee)}>
        <Avatar name={assigneeName} />
      </span>
    </div>
  );
});
