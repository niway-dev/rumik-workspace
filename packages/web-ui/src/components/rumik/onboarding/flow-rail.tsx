import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { StoneProgress } from "../stone-progress";

import {
  DONE_COPY,
  STEP_COPY,
  STEP_IDS,
  placedLabel,
  progressText,
  statusOf,
  stepIndex,
  stoneStates,
  type StepId,
  type StepRecords,
} from "./flow-model";
import { ICONS, Icon, ui } from "./flow-ui";

const styles = stylex.create({
  rail: {
    backgroundColor: v5.side,
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    boxSizing: "border-box",
    display: { default: "flex", "@media (max-width: 760px)": "none" },
    flexDirection: "column",
    flexShrink: 0,
    gap: "18px",
    paddingBlock: "24px",
    paddingInline: "14px",
    width: "240px",
  },
  head: { alignItems: "center", display: "flex", gap: "12px", paddingInline: "8px" },
  headFlush: { paddingInline: 0 },
  headText: { display: "flex", flexDirection: "column", gap: "3px", minWidth: 0 },
  wsName: {
    color: v5.ink,
    fontWeight: 600,
    letterSpacing: "-0.01em",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  progress: { color: v5.ink3, fontSize: typeScale.small },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  step: {
    alignItems: "flex-start",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: radii.control,
    borderWidth: 0,
    color: v5.ink2,
    cursor: { default: "pointer", ":disabled": "default" },
    display: "flex",
    font: "inherit",
    gap: "12px",
    opacity: { default: 1, ":disabled": 0.55 },
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    paddingBlock: "7px",
    paddingLeft: "8px",
    paddingRight: "10px",
    textAlign: "left",
    width: "100%",
  },
  stepCurrent: {
    backgroundColor: v5.surf,
    boxShadow: `${v5.sheen}, inset 0 0 0 1px ${v5.line2}`,
    color: v5.ink,
  },
  ind: {
    alignItems: "center",
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    height: "22px",
    justifyContent: "center",
    width: "22px",
  },
  indDone: { backgroundColor: v5.ink, borderColor: v5.ink, color: v5.bg },
  indCurrent: { backgroundColor: v5Accent.accSoft, borderColor: v5Accent.acc, color: v5.ink },
  indSkipped: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderStyle: "dashed",
    color: v5.dink,
  },
  indTodo: { backgroundColor: "transparent", borderColor: v5.line2, color: v5.ink3 },
  text: { display: "flex", flexDirection: "column", gap: "1px", minWidth: 0, paddingTop: "2px" },
  label: { fontSize: typeScale.ui, fontWeight: 500 },
  labelStrong: { color: v5.ink },
  sub: { color: v5.ink3, fontSize: typeScale.small },
  subSkipped: { color: v5.dink },
  foot: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    marginTop: "auto",
    paddingInline: "10px",
    paddingTop: "12px",
  },
  mobile: {
    backgroundColor: v5.side,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: { default: "none", "@media (max-width: 760px)": "flex" },
    flexBasis: "100%",
    flexDirection: "column",
    gap: "10px",
    paddingBlock: "16px",
    paddingInline: "20px",
  },
  segments: { display: "grid", gap: "3px", gridTemplateColumns: "repeat(11, minmax(0, 1fr))" },
  segment: { backgroundColor: v5.line2, borderRadius: "2px", height: "3px" },
  segDone: { backgroundColor: v5.ink },
  segCurrent: { backgroundColor: v5Accent.acc },
  segSkipped: { backgroundColor: v5.dline },
});

const IND = {
  done: styles.indDone,
  current: styles.indCurrent,
  skipped: styles.indSkipped,
  todo: styles.indTodo,
} as const;

const SEG = {
  done: styles.segDone,
  current: styles.segCurrent,
  skipped: styles.segSkipped,
  todo: null,
} as const;

function copyOf(id: StepId) {
  return id === "done" ? DONE_COPY : STEP_COPY[id];
}

export type FlowRailProps = {
  current: StepId;
  records: StepRecords;
  workspaceName: string;
  /** Whether the member may jump to a step from the rail. */
  canVisit: (id: StepId) => boolean;
  onVisit: (id: StepId) => void;
};

/**
 * The left rail: the mark fills stone by stone as steps are left behind, and the list under it
 * is an ordered list of buttons with `aria-current="step"` on the step in hand.
 */
export function FlowRail({ current, records, workspaceName, canVisit, onVisit }: FlowRailProps) {
  return (
    <nav aria-label="Setup steps" {...stylex.props(styles.rail)}>
      <div {...stylex.props(styles.head)}>
        <StoneProgress states={stoneStates(current, records)} label={placedLabel(records)} />
        <span {...stylex.props(styles.headText)}>
          <span {...stylex.props(styles.wsName)}>{workspaceName || "Your workspace"}</span>
          <span {...stylex.props(ui.mono, styles.progress)}>{progressText(current, records)}</span>
        </span>
      </div>
      <ol {...stylex.props(styles.list)}>
        {STEP_IDS.map((id) => {
          const status = statusOf(id, current, records);
          const copy = copyOf(id);
          const isCurrent = status === "current";
          return (
            <li key={id}>
              <button
                type="button"
                aria-current={isCurrent ? "step" : undefined}
                disabled={!isCurrent && !canVisit(id)}
                onClick={() => onVisit(id)}
                {...stylex.props(styles.step, isCurrent && styles.stepCurrent)}
              >
                <span {...stylex.props(styles.ind, IND[status])}>
                  {status === "done" ? (
                    <Icon d={ICONS.check} size={11} strokeWidth={2} />
                  ) : (
                    String(stepIndex(id) + 1).padStart(2, "0")
                  )}
                </span>
                <span {...stylex.props(styles.text)}>
                  <span
                    {...stylex.props(
                      styles.label,
                      (isCurrent || status === "done") && styles.labelStrong,
                    )}
                  >
                    {copy.label}
                  </span>
                  <span {...stylex.props(styles.sub, status === "skipped" && styles.subSkipped)}>
                    {status === "skipped" ? "Skipped · in Getting started" : copy.sub}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div {...stylex.props(styles.foot)}>
        <span {...stylex.props(ui.cap)}>Steps 5–10 are optional</span>
        <span {...stylex.props(ui.help)}>
          Skip any of them. Each one waits for you in the Getting started list on Home.
        </span>
      </div>
    </nav>
  );
}

/** The phone header that replaces the rail: the mark, "Step n of 11" and one segment per step. */
export function FlowMobileHeader({ current, records }: { current: StepId; records: StepRecords }) {
  return (
    <div {...stylex.props(styles.mobile)}>
      <div {...stylex.props(styles.head, styles.headFlush)}>
        <StoneProgress states={stoneStates(current, records)} size={36} />
        <span {...stylex.props(styles.headText)}>
          <span {...stylex.props(ui.mono, styles.progress)}>
            Step {stepIndex(current) + 1} of 11
          </span>
          <span {...stylex.props(styles.wsName)}>{copyOf(current).label}</span>
        </span>
      </div>
      <div aria-hidden="true" {...stylex.props(styles.segments)}>
        {STEP_IDS.map((id) => (
          <span key={id} {...stylex.props(styles.segment, SEG[statusOf(id, current, records)])} />
        ))}
      </div>
    </div>
  );
}
