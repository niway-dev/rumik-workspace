import * as stylex from "@stylexjs/stylex";
import {
  BookText,
  Bot,
  Building2,
  CalendarDays,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  CircleDot,
  FileText,
  Folder,
  Gauge,
  Home as HomeIcon,
  Inbox,
  Layers,
  NotebookPen,
  Pin,
  Plus,
  Plug,
  Search,
  Settings,
  Sun,
  Timer,
  Trash2,
  UserCheck,
  UserPen,
  UserRound,
  Users,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { motion } from "@rumik/tokens/motion.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { AREAS, areasForApp, type AppId, type AreaId } from "../../../lib/navigation/areas";
import { shortcutKeys } from "../../../lib/shortcuts";
import {
  buildAreaPanel,
  type PanelIcon,
  type PanelModel,
  type PanelTarget,
} from "../../../lib/navigation/area-panel";
import { Button } from "../../ui/button";
import { DraftsToggle } from "../issues-toolbar/drafts-toggle";
import { StoneProgress } from "../stone-progress";
import { initialsFromName } from "./derive";
import {
  DONE_COPY,
  STEP_COPY,
  countSkipped,
  onboardingShortcuts,
  placedLabel,
  roleLabel,
  stoneStates,
  type StepId,
  type StepRecords,
} from "./flow-model";
import {
  hasEmail,
  markOf,
  type CreatedWorkspace,
  type DraftStage,
  type FlowDraft,
} from "./flow-state";
import { ICONS, Icon, Keys, ui } from "./flow-ui";

const reduced = motion.reducedMotion;

const ping = stylex.keyframes({
  "0%": { boxShadow: `0 0 0 0 color-mix(in srgb, ${v5.agent} 45%, transparent)` },
  "70%": { boxShadow: "0 0 0 6px transparent" },
  "100%": { boxShadow: "0 0 0 6px transparent" },
});

const blink = stylex.keyframes({ "50%": { opacity: 0 } });

/* The preview answers to its own column, not the window: the rail and the form share that width.
   The narrow layout is the default because macOS 11 and 12 have no container queries. */
const ROOMY = "@container (min-width: 641px)";
const PHONE = "@media (max-width: 760px)";

const s = stylex.create({
  column: {
    backgroundColor: v5.col,
    boxSizing: "border-box",
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    minHeight: 0,
    minWidth: 0,
    overflowY: { default: "auto", [PHONE]: "visible" },
    paddingBlock: { default: "20px", [PHONE]: "20px 32px" },
    paddingInline: { default: "20px", [PHONE]: "16px" },
  },
  head: { alignItems: "center", display: "flex", flexShrink: 0, gap: "8px", minHeight: "22px" },
  pinging: {
    animationDuration: "2s",
    animationIterationCount: "infinite",
    animationName: { default: ping, [reduced]: "none" },
    animationTimingFunction: "ease-out",
  },
  headLabel: { color: v5.ink3, fontSize: "12px" },
  stage: {
    alignItems: "center",
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexShrink: 0,
    gap: "18px",
    justifyContent: "center",
    minHeight: { default: 0, [PHONE]: "420px" },
    overflow: "hidden",
    paddingBlock: "20px",
    paddingInline: "20px",
    position: "relative",
  },
  hero: { width: "min(280px, 60%, 30vh)" },
  heroText: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    textAlign: "center",
  },
  heroTitle: {
    color: v5.ink,
    fontSize: "26px",
    fontWeight: 600,
    letterSpacing: "-0.04em",
    lineHeight: 1.1,
  },
  heroSub: { color: v5.ink2, fontSize: "13px", lineHeight: 1.6, maxWidth: "440px" },
  pill: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "999px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    display: "flex",
    gap: "10px",
    maxWidth: "100%",
    paddingBlock: "8px",
    paddingLeft: "8px",
    paddingRight: "14px",
  },
  bigAvatar: { color: v5.ink, fontSize: "10.5px", height: "28px", width: "28px" },
  strong: { color: v5.ink, fontWeight: 500, whiteSpace: "nowrap" },
  chips: { display: "flex", flexWrap: "wrap", gap: "8px", justifyContent: "center" },
  note: { color: v5.ink3, fontSize: "11px", lineHeight: 1.6 },
  win: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexShrink: 1,
    fontSize: "12.5px",
    lineHeight: 1.45,
    maxHeight: { default: "640px", [PHONE]: "none" },
    minHeight: { default: "360px", [PHONE]: 0 },
    overflow: "hidden",
  },
  chrome: {
    alignItems: "center",
    backgroundColor: v5.chrome,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexShrink: 0,
    gap: "8px",
    height: "36px",
    paddingInline: "12px",
  },
  lights: { display: "flex", gap: "7px" },
  light: { backgroundColor: v5.line2, borderRadius: "50%", height: "11px", width: "11px" },
  url: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderRadius: "6px",
    color: v5.ink2,
    display: "flex",
    flexGrow: 1,
    fontSize: "11px",
    gap: "6px",
    height: "24px",
    marginInline: "10px",
    minWidth: 0,
    overflow: "hidden",
    paddingInline: "10px",
    whiteSpace: "nowrap",
  },
  sync: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontSize: "10.5px",
    gap: "6px",
    whiteSpace: "nowrap",
  },
  body: {
    display: "flex",
    flexGrow: 1,
    minHeight: { default: 0, [PHONE]: "420px" },
    position: "relative",
  },
  rail: {
    alignItems: "center",
    backgroundColor: v5.side,
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: "4px",
    paddingBlock: "8px",
    width: "48px",
  },
  railGroup: { alignItems: "center", display: "flex", flexDirection: "column", gap: "4px" },
  railSpacer: { flex: "1 1 auto" },
  railItem: {
    alignItems: "center",
    borderRadius: "8px",
    color: v5.ink2,
    display: "flex",
    height: { default: "36px", "@media (max-height: 719px)": "30px" },
    justifyContent: "center",
    position: "relative",
    width: "36px",
  },
  railItemOn: { backgroundColor: v5.hov, color: v5.ink },
  railMark: {
    backgroundColor: v5Accent.acc,
    borderRadius: "2px",
    height: "16px",
    insetInlineStart: "-6px",
    position: "absolute",
    width: "3px",
  },
  panel: {
    backgroundColor: v5.side,
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: { default: "none", [ROOMY]: "flex" },
    flexBasis: "148px",
    flexDirection: "column",
    flexShrink: 0,
    fontFamily: v5.fontUi,
    minWidth: 0,
  },
  panelHeader: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    minHeight: "36px",
    overflow: "hidden",
    paddingInline: "10px",
  },
  panelWs: { color: v5.ink, fontWeight: 600 },
  panelTitle: {
    color: v5.ink,
    fontSize: "13px",
    fontWeight: 600,
    margin: 0,
    paddingBlock: "6px 4px",
    paddingInline: "12px",
  },
  panelBody: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    overflow: "hidden",
    paddingBlock: "0 10px",
    paddingInline: "6px",
  },
  panelSection: { display: "flex", flexDirection: "column", gap: "1px" },
  panelSectionLabel: {
    color: v5.ink3,
    fontSize: "9.5px",
    fontWeight: 500,
    letterSpacing: "0.08em",
    paddingBlock: "4px",
    paddingInline: "8px",
    textTransform: "uppercase",
  },
  panelRow: {
    alignItems: "center",
    borderRadius: "6px",
    color: v5.ink2,
    display: "flex",
    fontSize: "12px",
    gap: "7px",
    minHeight: "26px",
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
  panelRowOn: { backgroundColor: v5.hov, color: v5.ink, fontWeight: 500 },
  panelRowLevel: { paddingLeft: "24px" },
  panelRowLabel: { flexGrow: 1, overflow: "hidden", textOverflow: "ellipsis" },
  panelCount: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "10px" },
  panelIcon: { alignItems: "center", display: "inline-flex", flexShrink: 0 },
  panelChevron: { color: v5.ink3, flexShrink: 0 },
  main: { display: "flex", flexDirection: "column", flexGrow: 1, minWidth: 0 },
  // The one preview with a real button, so a short window must be able to reach it.
  mainScroll: { minHeight: 0, overflowY: "auto" },
  whead: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "8px",
    minHeight: "40px",
    paddingInline: "14px",
    whiteSpace: "nowrap",
  },
  muted: { color: v5.ink3 },
  grow: { flexGrow: 1 },
  pane: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: "16px",
    overflow: "hidden",
    padding: "16px",
  },
  homePane: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: "22px",
    flexShrink: 0,
    padding: { default: "18px", [ROOMY]: "28px 28px 24px" },
  },
  board: {
    alignContent: "start",
    backgroundColor: v5.col,
    display: "grid",
    flexGrow: 1,
    gap: "10px",
    // A column stays readable and the last one runs off the edge, as on a real board.
    gridTemplateColumns: "repeat(3, minmax(132px, 1fr))",
    overflow: "hidden",
    padding: "14px",
  },
  board2: { gap: "12px", gridTemplateColumns: "repeat(2, minmax(110px, 1fr))", padding: "14px" },
  draftBody: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    position: "relative",
  },
  draftBar: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 12px",
    paddingBlock: "8px",
    paddingInline: "16px",
  },
  col: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  colHead: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "12px",
    gap: "7px",
    paddingBlock: "2px",
    paddingInline: "4px",
    whiteSpace: "nowrap",
  },
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    display: "flex",
    flexDirection: "column",
    fontSize: "12.5px",
    gap: "8px",
    lineHeight: 1.4,
    paddingBlock: "10px",
    paddingInline: "11px",
    position: "relative",
  },
  cardDraft: {
    borderColor: v5.dline,
    borderStyle: "dashed",
    boxShadow: `0 0 0 3px ${v5.dbadge}`,
    marginTop: "8px",
  },
  cardFocus: { borderColor: v5Accent.acc, boxShadow: `0 0 0 3px ${v5Accent.accSoft}` },
  cardTop: { alignItems: "center", display: "flex", gap: "6px" },
  id: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "10.5px", whiteSpace: "nowrap" },
  title: { color: v5.ink, fontWeight: 500 },
  badge: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "999px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    display: "inline-flex",
    fontSize: "10.5px",
    fontWeight: 600,
    gap: "4px",
    height: "19px",
    paddingLeft: "6px",
    paddingRight: "8px",
    whiteSpace: "nowrap",
  },
  badgeFloat: { left: "10px", position: "absolute", top: "-10px" },
  empty: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.ink3,
    display: "flex",
    flexDirection: "column",
    fontSize: "12px",
    gap: "8px",
    paddingBlock: "22px",
    paddingInline: "10px",
    textAlign: "center",
  },
  feeds: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
    paddingBlock: "10px",
    paddingInline: "14px",
  },
  smallChip: { fontSize: "10.5px", height: "20px" },
  box: {
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    overflow: "hidden",
  },
  boxRow: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 10px",
    minHeight: "40px",
    paddingBlock: "6px",
    paddingInline: "12px",
  },
  boxHead: { backgroundColor: v5.surf },
  wsTile: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "14px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    display: "inline-flex",
    height: "64px",
    justifyContent: "center",
    width: "64px",
  },
  wsMark: {
    alignItems: "center",
    backgroundColor: v5.ink,
    borderRadius: "10px",
    color: v5.bg,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: "15px",
    fontWeight: 500,
    height: "40px",
    justifyContent: "center",
    width: "40px",
  },
  wsTitle: { color: v5.ink, fontSize: "22px", fontWeight: 600, letterSpacing: "-0.02em" },
  caret: {
    animationDuration: "1.1s",
    animationIterationCount: "infinite",
    animationName: { default: blink, [reduced]: "none" },
    animationTimingFunction: "steps(1)",
    backgroundColor: v5Accent.acc,
    display: "inline-block",
    height: "20px",
    marginLeft: "3px",
    verticalAlign: "-3px",
    width: "2px",
  },
  tiles: {
    display: "grid",
    gap: "8px",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    marginTop: "auto",
  },
  tile: {
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    paddingBlock: "10px",
    paddingInline: "12px",
  },
  tileNote: { color: v5.ink3, fontSize: "11.5px" },
  dashedAvatar: { borderStyle: "dashed", fontSize: "9.5px", height: "26px", width: "26px" },
  avatar26: { color: v5.ink, fontSize: "9.5px", height: "26px", width: "26px" },
  stack: { display: "flex", flexDirection: "column", minWidth: 0 },
  ellipsis: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  diff: {
    backgroundColor: v5.surf,
    borderLeftColor: v5.line2,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    bottom: 0,
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    padding: "16px",
    position: "absolute",
    right: 0,
    top: 0,
    width: "min(330px, 100%)",
  },
  diffLines: {
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    overflow: "hidden",
  },
  minus: {
    backgroundColor: `color-mix(in srgb, ${v5.danger} 10%, transparent)`,
    color: v5.ink2,
    paddingBlock: "7px",
    paddingInline: "10px",
  },
  plus: {
    backgroundColor: `color-mix(in srgb, ${v5.live} 10%, transparent)`,
    color: v5.ink,
    paddingBlock: "7px",
    paddingInline: "10px",
  },
  minusSign: { color: v5.danger },
  plusSign: { color: v5.live },
  diffActions: { display: "flex", gap: "8px", marginTop: "auto" },
  seen: {
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    gridColumn: "1 / -1",
    marginTop: "8px",
    padding: "12px",
  },
  live: { color: v5.live },
  lease: {
    backgroundColor: v5.agentBg,
    borderColor: "transparent",
    color: v5.agent,
    fontSize: "11px",
  },
  leaseDot: { backgroundColor: v5.agent, borderRadius: "50%", height: "6px", width: "6px" },
  timeline: {
    display: "flex",
    flexDirection: "column",
    listStyle: "none",
    margin: 0,
    paddingLeft: "4px",
  },
  event: { display: "flex", gap: "12px", paddingBottom: "14px" },
  eventDot: {
    alignItems: "center",
    backgroundColor: v5.agentBg,
    borderRadius: "50%",
    color: v5.agent,
    display: "inline-flex",
    flexShrink: 0,
    height: "17px",
    justifyContent: "center",
    width: "17px",
  },
  eventDraft: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.dink,
  },
  eventText: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  sub: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "10.5px" },
  motto: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.agent,
    display: "flex",
    gap: "10px",
    marginTop: "auto",
    paddingBlock: "12px",
    paddingInline: "14px",
  },
  mottoText: { color: v5.ink, fontWeight: 600, letterSpacing: "-0.01em" },
  doc: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    gap: "14px",
    overflow: "hidden",
    padding: "18px 22px",
  },
  docTitle: {
    color: v5.ink,
    fontSize: "20px",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    lineHeight: 1.2,
  },
  props: {
    alignItems: "center",
    display: "grid",
    fontSize: "12px",
    gap: "7px 12px",
    gridTemplateColumns: "76px minmax(0, 1fr)",
  },
  rule: { backgroundColor: v5.line, height: "1px" },
  docH: { color: v5.ink, fontSize: "14px", fontWeight: 600 },
  docP: { color: v5.ink2, fontSize: "12.5px", lineHeight: 1.65, margin: 0 },
  mark: {
    backgroundColor: v5Accent.accSoft,
    borderRadius: "3px",
    color: v5.ink,
    paddingInline: "2px",
  },
  pr: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    paddingBlock: "12px",
    paddingInline: "14px",
  },
  emptyPr: {
    borderColor: v5.line2,
    borderRadius: "10px",
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.ink3,
    fontSize: "12.5px",
    paddingBlock: "26px",
    paddingInline: "14px",
    textAlign: "center",
  },
  ruleLog: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    marginTop: "auto",
    paddingBlock: "12px",
    paddingInline: "14px",
  },
  listRow: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: v5.ink2,
    display: "flex",
    gap: "10px",
    minHeight: "38px",
    paddingInline: "16px",
  },
  listId: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px", width: "50px" },
  pop: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    left: "50%",
    padding: "14px",
    position: "absolute",
    top: "40px",
    transform: "translateX(-50%)",
    width: "min(420px, 92%)",
  },
  popTitle: { color: v5.ink3, fontSize: "15px", fontWeight: 500 },
  cmd: {
    alignItems: "center",
    borderRadius: "6px",
    color: v5.ink2,
    display: "flex",
    gap: "10px",
    minHeight: "30px",
    paddingInline: "8px",
  },
  cmdOn: { backgroundColor: v5.hov, color: v5.ink },
  caps: {
    backgroundColor: v5.col,
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "16px",
    justifyContent: "center",
    padding: "12px",
  },
  listWrap: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    overflow: "hidden",
    paddingBlock: "6px",
    position: "relative",
  },
});

export type StepPreviewProps = {
  step: StepId;
  draft: FlowDraft;
  created: CreatedWorkspace | null;
  records: StepRecords;
  host: string;
  /** The app the flow runs in; the desktop rail and lesson use desktop shortcuts. */
  app?: AppId;
  onDraftAction: (to?: DraftStage) => void;
  replayKey: number;
  onReplay: () => void;
};

const NOTES: Partial<Record<StepId, string>> = {
  workspace: "The URL and the issue prefix can change later; old links keep working.",
  teams: "Each device syncs ws, its team:<key> feeds and your own user scope, nothing else.",
  invite: "Invitations are hashed at rest. A link works once, for the email it names.",
  work: "Imported issues keep their history, comments and estimates.",
  drafts:
    "Normal edits are live. Drafts stay private until you publish; offline doc edits merge three ways on reconnect.",
  agents: "Keys are hashed at rest, rate limited, and revocable from Settings → Agents.",
  docs: "Docs are stored as structured content and read as Markdown by people and agents.",
  github: "The App is read-only: Rumik never writes to your repositories.",
  keys: "Shortcuts work offline; search runs on the local replica.",
};

/** The right column: what the step builds, drawn as the app will look with the member's values. */
export function StepPreview(props: StepPreviewProps) {
  const { step } = props;
  const label = step === "done" ? DONE_COPY.preview : STEP_COPY[step].preview;
  return (
    <section aria-label={`Live preview: ${label}`} {...stylex.props(s.column)}>
      <div {...stylex.props(s.head)}>
        <span aria-hidden="true" {...stylex.props(ui.liveDot, s.pinging)} />
        <span {...stylex.props(ui.cap)}>Live preview</span>
        <span {...stylex.props(s.headLabel)}>{label}</span>
      </div>
      {step === "welcome" ? (
        <HeroStage {...props} />
      ) : (
        <>
          <AppWindow {...props} />
          {NOTES[step] !== undefined && (
            <span {...stylex.props(ui.mono, s.note)}>{NOTES[step]}</span>
          )}
        </>
      )}
    </section>
  );
}

function workspaceName(draft: FlowDraft, created: CreatedWorkspace | null) {
  return created?.name || draft.name || "Your workspace";
}

function firstTeam(draft: FlowDraft, created: CreatedWorkspace | null) {
  const row = draft.teams[0];
  return {
    name: row?.name || created?.teams[0]?.name || "Core",
    key: row?.key || created?.teams[0]?.key || "CORE",
  };
}

function prefixOf(draft: FlowDraft) {
  return draft.issuePrefix || "RMK";
}

function HeroStage({ draft, replayKey, onReplay }: StepPreviewProps) {
  const name = draft.displayName.trim() || "You";
  return (
    <div {...stylex.props(s.stage)}>
      <div {...stylex.props(s.hero)}>
        <StoneProgress
          size="fill"
          states={Array.from({ length: 9 }, () => "done" as const)}
          entrance="assemble"
          replayKey={replayKey}
          label="Stone pieces fit together into the Rumik mark"
        />
      </div>
      <div {...stylex.props(s.heroText)}>
        <span {...stylex.props(s.heroTitle)}>Every piece in its place.</span>
        <span {...stylex.props(s.heroSub)}>
          Rumi is Quechua for stone. In Cusco, a twelve-angled stone still fits its neighbours
          without mortar.
        </span>
      </div>
      <div {...stylex.props(s.pill, ui.enter, ui.enterLate)}>
        <span {...stylex.props(ui.avatar, s.bigAvatar)}>{initialsFromName(name)}</span>
        <span {...stylex.props(s.strong)}>{name}</span>
        <span {...stylex.props(ui.chip)}>{roleLabel(draft.role)}</span>
        {draft.name !== "" && <span {...stylex.props(ui.mono, s.sub)}>joins {draft.name}</span>}
      </div>
      <Button type="button" variant="outline" size="xs" onClick={onReplay}>
        <Icon d={ICONS.replay} size={12} />
        Replay
      </Button>
    </div>
  );
}

/** The screen the preview shows and the area its rail highlights, matching the real shell. */
function previewPlace(
  step: StepId,
  teamId: string,
  app: AppId,
): { area: AreaId; current: PanelTarget | null } {
  switch (step) {
    case "workspace":
    case "done":
      return { area: "home", current: null };
    case "invite":
      // Desktop's Settings panel has no Members row (members live in the Settings tab there).
      return { area: "settings", current: app === "web" ? { kind: "members" } : null };
    case "agents":
      return { area: "issues", current: { kind: "agents" } };
    case "docs":
      return { area: "docs", current: null };
    case "teams":
    case "work":
    case "drafts":
    case "github":
    case "keys":
      return { area: "issues", current: { kind: "team-issues", teamId } };
    default:
      return { area: "home", current: null };
  }
}

function urlOf(step: StepId, slug: string, teamKey: string, prefix: string) {
  switch (step) {
    case "workspace":
    case "done":
      return `/w/${slug}`;
    case "invite":
      return `/w/${slug}/settings/members`;
    case "agents":
      return `/w/${slug}/settings/agents`;
    case "docs":
      return `/w/${slug}/docs`;
    case "github":
      return `/w/${slug}/team/${teamKey}/issues?peek=${prefix}-11`;
    default:
      return `/w/${slug}/team/${teamKey}/issues`;
  }
}

/** The id the server or the draft gave a team row, never its key: that is empty while typing. */
function teamRowKey(row: { id: string } | { teamId: string }): string {
  return "id" in row ? row.id : row.teamId;
}

const AREA_LABEL: Record<AreaId, string> = Object.fromEntries(
  AREAS.map((area) => [area.id, area.label]),
) as Record<AreaId, string>;

const RAIL_ICONS: Record<AreaId, ReactNode> = {
  home: <HomeIcon size={17} />,
  inbox: <Inbox size={17} />,
  issues: <CircleDot size={17} />,
  docs: <BookText size={17} />,
  notes: <NotebookPen size={17} />,
  calendar: <CalendarDays size={17} />,
  settings: <Settings size={17} />,
};

const PANEL_ICONS: Record<PanelIcon, ReactNode> = {
  inbox: <Inbox size={13} />,
  today: <Sun size={13} />,
  week: <CalendarRange size={13} />,
  assigned: <UserCheck size={13} />,
  created: <UserPen size={13} />,
  pin: <Pin size={13} />,
  agents: <Bot size={13} />,
  issues: <CircleDot size={13} />,
  sprints: <Timer size={13} />,
  views: <Layers size={13} />,
  team: <Users size={13} />,
  preferences: <UserRound size={13} />,
  workspace: <Building2 size={13} />,
  teams: <Users size={13} />,
  general: <Settings size={13} />,
  members: <Users size={13} />,
  integrations: <Plug size={13} />,
  usage: <Gauge size={13} />,
  trash: <Trash2 size={13} />,
};

function PreviewRail({ area, app }: { area: AreaId; app: AppId }) {
  const mainAreas = areasForApp(app).filter((entry) => entry.placement === "main");
  const item = (id: AreaId) => (
    <span
      key={id}
      title={AREA_LABEL[id]}
      aria-label={AREA_LABEL[id]}
      data-preview-area={id}
      data-active={area === id ? "true" : undefined}
      {...stylex.props(s.railItem, area === id && s.railItemOn)}
    >
      {area === id ? <span {...stylex.props(s.railMark)} /> : null}
      {RAIL_ICONS[id]}
    </span>
  );
  return (
    <div data-preview-rail="" aria-hidden="true" {...stylex.props(s.rail)}>
      <div {...stylex.props(s.railGroup)}>{mainAreas.map((entry) => item(entry.id))}</div>
      <span {...stylex.props(s.railSpacer)} />
      <div {...stylex.props(s.railGroup)}>
        <span title="New" aria-label="New" data-preview-area="new" {...stylex.props(s.railItem)}>
          <Plus size={17} />
        </span>
        <span
          title="Search"
          aria-label="Search"
          data-preview-area="search"
          {...stylex.props(s.railItem)}
        >
          <Search size={17} />
        </span>
        {item("settings")}
      </div>
    </div>
  );
}

function PreviewPanel({
  model,
  ws,
  team,
}: {
  model: PanelModel;
  ws: string;
  team: { name: string; key: string };
}) {
  return (
    <aside
      data-preview-panel={model.area}
      aria-hidden="true"
      aria-label={model.title}
      {...stylex.props(s.panel)}
    >
      <div {...stylex.props(s.panelHeader)}>
        <span {...stylex.props(ui.teamMark)}>{markOf(ws)}</span>
        <span {...stylex.props(s.ellipsis, s.panelWs)}>{ws}</span>
      </div>
      <h2 {...stylex.props(s.panelTitle)}>{model.title}</h2>
      {model.slot === "docs-explorer" ? (
        <DocsPanelTree team={team} />
      ) : (
        <div {...stylex.props(s.panelBody)}>
          {model.sections.map((section) => (
            <div key={section.id} {...stylex.props(s.panelSection)}>
              {section.label === undefined ? null : (
                <div {...stylex.props(s.panelSectionLabel)}>{section.label}</div>
              )}
              {section.items.map((item) =>
                item.kind === "group" ? (
                  <div key={item.id}>
                    <div {...stylex.props(s.panelRow)}>
                      <span {...stylex.props(ui.teamMark)}>{markOf(item.label)}</span>
                      <span {...stylex.props(s.panelRowLabel)}>{item.label}</span>
                      {item.open ? (
                        <ChevronDown size={12} {...stylex.props(s.panelChevron)} />
                      ) : (
                        <ChevronRight size={12} {...stylex.props(s.panelChevron)} />
                      )}
                    </div>
                    {item.open ? (
                      <div {...stylex.props(s.panelSection)}>
                        {item.children.map((child) => (
                          <div
                            key={child.id}
                            {...stylex.props(
                              s.panelRow,
                              s.panelRowLevel,
                              child.selected && s.panelRowOn,
                            )}
                          >
                            <span {...stylex.props(s.panelIcon)}>{PANEL_ICONS[child.icon]}</span>
                            <span {...stylex.props(s.panelRowLabel)}>{child.label}</span>
                            {child.count === undefined ? null : (
                              <span {...stylex.props(s.panelCount)}>{child.count}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div key={item.id} {...stylex.props(s.panelRow, item.selected && s.panelRowOn)}>
                    <span {...stylex.props(s.panelIcon)}>{PANEL_ICONS[item.icon]}</span>
                    <span {...stylex.props(s.panelRowLabel)}>{item.label}</span>
                    {item.count === undefined ? null : (
                      <span {...stylex.props(s.panelCount)}>{item.count}</span>
                    )}
                  </div>
                ),
              )}
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}

function DocsPanelTree({ team }: { team: { name: string; key: string } }) {
  return (
    <div {...stylex.props(s.panelBody)}>
      <div {...stylex.props(s.panelSection)}>
        <div {...stylex.props(s.panelSectionLabel)}>Workspace</div>
        <div {...stylex.props(s.panelRow)}>
          <span {...stylex.props(s.panelIcon)}>
            <Folder size={13} />
          </span>
          <span {...stylex.props(s.panelRowLabel)}>Specs</span>
        </div>
        <div {...stylex.props(s.panelRow, s.panelRowLevel, s.panelRowOn)}>
          <span {...stylex.props(s.panelIcon)}>
            <FileText size={13} />
          </span>
          <span {...stylex.props(s.panelRowLabel)}>Tiered sync</span>
        </div>
        <div {...stylex.props(s.panelRow)}>
          <span {...stylex.props(s.panelIcon)}>
            <Folder size={13} />
          </span>
          <span {...stylex.props(s.panelRowLabel)}>Playbooks</span>
        </div>
      </div>
      <div {...stylex.props(s.panelSection)}>
        <div {...stylex.props(s.panelSectionLabel)}>Teams</div>
        <div {...stylex.props(s.panelRow)}>
          <span {...stylex.props(ui.teamMark)}>{markOf(team.name)}</span>
          <span {...stylex.props(s.panelRowLabel)}>{team.name}</span>
        </div>
        <div {...stylex.props(s.panelRow, s.panelRowLevel)}>
          <span {...stylex.props(s.panelIcon)}>
            <Folder size={13} />
          </span>
          <span {...stylex.props(s.panelRowLabel)}>Specs</span>
        </div>
      </div>
    </div>
  );
}

function AppWindow(props: StepPreviewProps) {
  const { step, draft, created, host, app = "web" } = props;
  const ws = workspaceName(draft, created);
  const team = firstTeam(draft, created);
  const slug = created?.slug ?? (draft.slug || "your-workspace");
  const teams = draft.teams.length > 0 ? draft.teams : (created?.teams ?? []);
  const firstId = teams[0] === undefined ? "team-1" : teamRowKey(teams[0]);
  const { area, current } = previewPlace(step, firstId, app);
  const panelTeams = teams.map((row, index) => ({
    id: teamRowKey(row),
    key: row.key || `T${index + 1}`,
    name: row.name || "New team",
  }));
  const model = buildAreaPanel({
    area,
    app,
    teams: panelTeams,
    current,
    openIssues: new Map(panelTeams.length > 0 ? [[panelTeams[0]!.id, 3]] : []),
    isAdmin: true,
    homeFilters: true,
  });
  return (
    <div
      key={step}
      data-preview-window=""
      data-active-area={area}
      {...stylex.props(s.win, ui.enter)}
      aria-hidden={step === "done" ? undefined : "true"}
    >
      <div aria-hidden="true" {...stylex.props(s.chrome)}>
        <span {...stylex.props(s.lights)}>
          <i {...stylex.props(s.light)} />
          <i {...stylex.props(s.light)} />
          <i {...stylex.props(s.light)} />
        </span>
        <span {...stylex.props(s.url, ui.mono)}>
          {host}
          {urlOf(step, slug, team.key, prefixOf(draft))}
        </span>
        <span {...stylex.props(s.sync, ui.mono)}>
          <span {...stylex.props(ui.liveDot)} />
          Synced · local
        </span>
      </div>
      <div {...stylex.props(s.body)}>
        <PreviewRail area={area} app={app} />
        <PreviewPanel model={model} ws={ws} team={team} />
        <div {...stylex.props(s.main, step === "done" && s.mainScroll)}>
          {step === "workspace" && <WorkspaceHome {...props} />}
          {step === "teams" && <TeamBoard {...props} />}
          {step === "invite" && <MembersPane {...props} />}
          {step === "work" && <WorkPane {...props} />}
          {step === "drafts" && <DraftPane {...props} />}
          {step === "agents" && <AgentPane {...props} />}
          {step === "docs" && <DocPane {...props} />}
          {step === "github" && <GithubPane {...props} />}
          {step === "keys" && <KeysPane {...props} />}
          {step === "done" && <DonePane {...props} />}
        </div>
      </div>
    </div>
  );
}

function DonePane({ draft, created, records, replayKey, onReplay }: StepPreviewProps) {
  const ws = workspaceName(draft, created);
  const skipped = countSkipped(records);
  const invites = draft.invites.filter((row) => row.link !== undefined).length;
  const teamCount = created?.teams.length || draft.teams.length;
  return (
    <div {...stylex.props(s.homePane)}>
      <span {...stylex.props(ui.cap)}>{ws} · Home</span>
      <div
        {...stylex.props(s.hero)}
        style={{ width: "min(200px, 70%, 20vh)", marginInline: "auto" }}
      >
        <StoneProgress
          size="fill"
          states={stoneStates("done", records)}
          entrance="settle"
          replayKey={replayKey}
          label={placedLabel(records)}
        />
      </div>
      <div {...stylex.props(s.heroText)}>
        <span {...stylex.props(s.heroTitle)}>
          {skipped > 0 ? "Your workspace is ready" : `${ws} is ready`}
        </span>
        <span {...stylex.props(s.heroSub)}>
          {skipped > 0
            ? "The steps you skipped wait in Getting started on Home, one click from where you need them."
            : "Every step done. Your workspace syncs to this device and keeps working offline."}
        </span>
      </div>
      <div {...stylex.props(s.chips, ui.enter, ui.enterLate)}>
        <span {...stylex.props(ui.chip, ui.mono)}>
          {teamCount} {teamCount === 1 ? "team" : "teams"} · {invites}{" "}
          {invites === 1 ? "invite" : "invites"}
        </span>
        <span {...stylex.props(ui.chip, ui.mono)}>/w/{created?.slug ?? draft.slug}</span>
      </div>
      <Button type="button" variant="outline" size="xs" onClick={onReplay}>
        <Icon d={ICONS.replay} size={12} />
        Settle again
      </Button>
    </div>
  );
}

function TeamHead({
  draft,
  created,
  right,
}: {
  draft: FlowDraft;
  created: CreatedWorkspace | null;
  right?: ReactNode;
}) {
  const team = firstTeam(draft, created);
  return (
    <div {...stylex.props(s.whead)}>
      <span {...stylex.props(ui.teamMark)}>{markOf(team.name)}</span>
      <span {...stylex.props(s.strong)}>{team.name}</span>
      <span {...stylex.props(s.muted)}>/ Issues</span>
      <span {...stylex.props(s.grow)} />
      {right}
    </div>
  );
}

function IssueCard({
  id,
  title,
  who,
  children,
  draft = false,
}: {
  id: string;
  title: string;
  who?: string;
  children?: ReactNode;
  draft?: boolean;
}) {
  return (
    <div {...stylex.props(s.card, draft && s.cardDraft)}>
      <span {...stylex.props(s.cardTop)}>
        <span {...stylex.props(s.id)}>{id}</span>
        <span {...stylex.props(s.grow)} />
        {who !== undefined && <span {...stylex.props(ui.avatar)}>{who}</span>}
      </span>
      <span {...stylex.props(s.title)}>{title}</span>
      {children}
    </div>
  );
}

function WorkspaceHome({ draft, created, host }: StepPreviewProps) {
  const ws = workspaceName(draft, created);
  const prefix = prefixOf(draft);
  return (
    <div {...stylex.props(s.homePane)}>
      <span {...stylex.props(ui.cap)}>{ws} · Home</span>
      <div {...stylex.props(ui.row)} style={{ gap: 16 }}>
        <span {...stylex.props(s.wsTile)}>
          <span {...stylex.props(s.wsMark)}>{markOf(ws)}</span>
        </span>
        <span {...stylex.props(s.stack)}>
          <span {...stylex.props(s.wsTitle)}>
            {ws}
            <span {...stylex.props(s.caret)} />
          </span>
          <span {...stylex.props(ui.mono, s.sub, s.ellipsis)}>
            {host}/w/{draft.slug || "your-workspace"}
          </span>
        </span>
      </div>
      <div {...stylex.props(s.box)}>
        <span {...stylex.props(s.boxRow, s.boxHead)}>
          <span {...stylex.props(ui.cap)}>Your first issues will read</span>
        </span>
        {["Write the first spec", "Invite the team", "Connect an agent"].map((title, index) => (
          <span key={title} {...stylex.props(s.boxRow)} style={{ opacity: 1 - index * 0.25 }}>
            <span {...stylex.props(s.listId)}>
              {prefix}-{index + 1}
            </span>
            <span {...stylex.props(s.muted)}>
              <Icon d={ICONS.circle} />
            </span>
            <span>{title}</span>
          </span>
        ))}
      </div>
      <span {...stylex.props(ui.mono, s.note)} style={{ marginTop: "auto" }}>
        Time zone {draft.timezone} decides Today and when sprints close.
      </span>
    </div>
  );
}

function TeamBoard({ draft, created }: StepPreviewProps) {
  const team = firstTeam(draft, created);
  const prefix = prefixOf(draft);
  const teams = draft.teams.length > 0 ? draft.teams : (created?.teams ?? []);
  const initials = initialsFromName(draft.displayName || "You");
  const cols = [
    { name: "Backlog", cards: [{ id: `${prefix}-3`, title: "Spec the sync feeds" }] },
    { name: "Todo", cards: [{ id: `${prefix}-2`, title: "Invite the team" }] },
    { name: "In Progress", cards: [{ id: `${prefix}-1`, title: "Set up the workspace" }] },
  ];
  return (
    <>
      <TeamHead
        draft={draft}
        created={created}
        right={<span {...stylex.props(ui.chip, ui.mono, s.smallChip)}>{team.key}</span>}
      />
      <div {...stylex.props(s.board)}>
        {cols.map((col) => (
          <div key={col.name} {...stylex.props(s.col)}>
            <span {...stylex.props(s.colHead)}>
              <Icon d={col.name === "In Progress" ? ICONS.progress : ICONS.circle} size={12} />
              {col.name}
            </span>
            {col.cards.map((card) => (
              <IssueCard key={card.id} id={card.id} title={card.title} who={initials}>
                <span>
                  <span {...stylex.props(ui.chip, s.smallChip)}>
                    <span {...stylex.props(ui.teamMark)}>{markOf(team.name)}</span>
                    {team.name}
                  </span>
                </span>
              </IssueCard>
            ))}
          </div>
        ))}
      </div>
      <div {...stylex.props(s.feeds)}>
        <span {...stylex.props(ui.cap)}>Sync feeds</span>
        <span {...stylex.props(ui.chip, ui.mono, s.smallChip)}>ws</span>
        {teams.map((row) => (
          <span key={teamRowKey(row)} {...stylex.props(ui.chip, ui.mono, s.smallChip)}>
            team:{row.key || "…"}
          </span>
        ))}
        <span {...stylex.props(ui.chip, ui.mono, s.smallChip)}>user:{initials}</span>
      </div>
    </>
  );
}

function MembersPane({ draft, created }: StepPreviewProps) {
  const team = firstTeam(draft, created);
  const invites = draft.invites.filter(hasEmail);
  return (
    <>
      <div {...stylex.props(s.whead)}>
        <Icon d={ICONS.users} />
        <span {...stylex.props(s.strong)}>Members</span>
        <span {...stylex.props(ui.mono, s.sub)}>1 active · {invites.length} pending</span>
        <span {...stylex.props(s.grow)} />
        <span {...stylex.props(ui.mono, s.sub)}>Seats: unlimited · $0</span>
      </div>
      <div {...stylex.props(s.pane)}>
        <div {...stylex.props(s.box)}>
          <span {...stylex.props(s.boxRow, s.boxHead)}>
            <span {...stylex.props(ui.avatar, s.avatar26)}>
              {initialsFromName(draft.displayName || "You")}
            </span>
            <span {...stylex.props(s.strong)}>
              {draft.displayName || "You"} <span {...stylex.props(s.muted)}>(you)</span>
            </span>
            <span {...stylex.props(s.grow)} />
            <span {...stylex.props(ui.chip)}>Owner</span>
          </span>
        </div>
        <div {...stylex.props(ui.field)}>
          <span {...stylex.props(ui.cap)}>Pending invitations</span>
          <div {...stylex.props(s.box)}>
            {invites.length === 0 && (
              <span {...stylex.props(s.boxRow, s.muted)}>
                No invitations yet. Type an email on the left.
              </span>
            )}
            {invites.map((row) => (
              <span key={row.id} {...stylex.props(s.boxRow)}>
                <span {...stylex.props(ui.avatar, s.dashedAvatar)}>
                  {row.email.slice(0, 2).toUpperCase()}
                </span>
                <span {...stylex.props(s.stack)}>
                  <span {...stylex.props(s.ellipsis)}>{row.email}</span>
                  <span {...stylex.props(s.sub)}>
                    {row.link !== undefined ? "link ready · single use · 7 days" : "not sent yet"}
                  </span>
                </span>
                <span {...stylex.props(s.grow)} />
                <span {...stylex.props(ui.chip)}>{row.role === "admin" ? "Admin" : "Member"}</span>
                <span {...stylex.props(ui.chip)}>
                  <span {...stylex.props(ui.teamMark)}>{markOf(team.name)}</span>
                  {team.name}
                </span>
              </span>
            ))}
          </div>
        </div>
        <div {...stylex.props(s.tiles)}>
          {(
            [
              ["Owner", "Everything, and roles"],
              ["Admin", "Reads every team"],
              ["Member", "Their teams only"],
            ] as const
          ).map(([role, note]) => (
            <span key={role} {...stylex.props(s.tile)}>
              <span {...stylex.props(ui.mono, s.strong)}>{role}</span>
              <span {...stylex.props(s.tileNote)}>{note}</span>
            </span>
          ))}
        </div>
      </div>
    </>
  );
}

function WorkPane({ draft, created, app = "web" }: StepPreviewProps) {
  const team = firstTeam(draft, created);
  if (draft.source === "agent") {
    return (
      <>
        <div {...stylex.props(s.whead)}>
          <Icon d={ICONS.agent} />
          <span {...stylex.props(s.strong)}>Import with your AI agent</span>
          <span {...stylex.props(s.grow)} />
          <span {...stylex.props(ui.mono, s.sub)}>copy-ready prompt</span>
        </div>
        <div {...stylex.props(s.pane)}>
          <span {...stylex.props(ui.row)}>
            <span {...stylex.props(ui.chip, ui.mono)}>Claude Code · Codex · Gemini</span>
            <Icon d={ICONS.arrowRight} size={14} />
            <span {...stylex.props(ui.chip)}>
              <span {...stylex.props(ui.teamMark)}>{markOf(team.name)}</span>
              {team.name} · {team.key}
            </span>
          </span>
          <div {...stylex.props(s.box)}>
            {[
              "Installs rumik-cli and the Rumik skill",
              "Reads context --json before writing",
              "Dry-runs, then imports Linear or any export",
            ].map((part) => (
              <span key={part} {...stylex.props(s.boxRow)}>
                <span {...stylex.props(s.live)}>
                  <Icon d={ICONS.check} strokeWidth={2} />
                </span>
                {part}
              </span>
            ))}
          </div>
          <span {...stylex.props(ui.mono, s.note)}>
            No secrets in the prompt: your agent asks for a publish-scoped key.
          </span>
        </div>
      </>
    );
  }
  if (draft.source === "linear") {
    return (
      <>
        <div {...stylex.props(s.whead)}>
          <Icon d={ICONS.upload} />
          <span {...stylex.props(s.strong)}>Import from Linear</span>
          <span {...stylex.props(s.grow)} />
          <span {...stylex.props(ui.mono, s.sub)}>runs from the CLI</span>
        </div>
        <div {...stylex.props(s.pane)}>
          <span {...stylex.props(ui.row)}>
            <span {...stylex.props(ui.chip, ui.mono)}>Linear · ENG</span>
            <Icon d={ICONS.arrowRight} size={14} />
            <span {...stylex.props(ui.chip)}>
              <span {...stylex.props(ui.teamMark)}>{markOf(team.name)}</span>
              {team.name} · {team.key}
            </span>
          </span>
          <div {...stylex.props(s.box)}>
            {["Issues and sub-issues", "Comments", "Labels and statuses", "Estimates"].map(
              (part) => (
                <span key={part} {...stylex.props(s.boxRow)}>
                  <span {...stylex.props(s.live)}>
                    <Icon d={ICONS.check} strokeWidth={2} />
                  </span>
                  {part}
                </span>
              ),
            )}
          </div>
          <span {...stylex.props(ui.mono, s.note)}>
            Re-running adds nothing: ids derive from the Linear ids.
          </span>
        </div>
      </>
    );
  }
  return (
    <>
      <TeamHead
        draft={draft}
        created={created}
        right={<span {...stylex.props(ui.chip)}>Empty</span>}
      />
      <div {...stylex.props(s.board)}>
        {["Backlog", "Todo", "In Progress"].map((name) => (
          <div key={name} {...stylex.props(s.col)}>
            <span {...stylex.props(s.colHead)}>
              <Icon d={ICONS.circle} size={12} />
              {name}
            </span>
            {name === "Backlog" && (
              <div {...stylex.props(s.empty)}>
                <span>No issues yet</span>
                <span {...stylex.props(ui.row)}>
                  Press <Keys keys={shortcutKeys("createIssue", app, "mac") ?? []} />
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

function DraftPane({ draft, created, onDraftAction }: StepPreviewProps) {
  const prefix = prefixOf(draft);
  const stage = draft.draftStage;
  const drafting = stage === "draft" || stage === "review";
  const value = stage === "live" ? "15 s" : "30 s";
  const team = firstTeam(draft, created);
  const [focused, setFocused] = useState(false);
  return (
    <>
      <TeamHead
        draft={draft}
        created={created}
        right={
          stage === "draft" || stage === "review" ? (
            <span {...stylex.props(s.badge)}>Private draft · 1 change</span>
          ) : stage === "published" ? (
            <span {...stylex.props(ui.chip, ui.mono, s.live)}>Published to {team.name}</span>
          ) : null
        }
      />
      <div {...stylex.props(s.draftBody)}>
        <div {...stylex.props(s.draftBar)}>
          <DraftsToggle
            checked={drafting}
            tabIndex={-1}
            onChange={(on) => onDraftAction(on ? "draft" : "live")}
          />
          <span {...stylex.props(ui.cap)}>
            {drafting ? "On · changes stay private until you publish" : "Off · edits go live"}
          </span>
          <span aria-hidden="true" {...stylex.props(s.grow)} />
          <span {...stylex.props(ui.chip, s.smallChip)}>Agent proposals always draft</span>
        </div>
        <div {...stylex.props(s.board, s.board2)}>
          <div {...stylex.props(s.col)}>
            <span {...stylex.props(s.colHead)}>
              <Icon d={ICONS.circle} size={12} />
              Backlog
            </span>
            <IssueCard id={`${prefix}-21`} title="Version-hinted wait on scope cursor" who="AL" />
          </div>
          <div {...stylex.props(s.col)}>
            <span {...stylex.props(s.colHead)}>
              <Icon d={ICONS.progress} size={12} />
              In Progress
            </span>
            <div
              onMouseEnter={() => setFocused(true)}
              onMouseLeave={() => setFocused(false)}
              {...stylex.props(
                s.card,
                drafting && s.cardDraft,
                focused && stage === "live" && s.cardFocus,
              )}
            >
              {drafting && <span {...stylex.props(s.badge, s.badgeFloat)}>Draft</span>}
              <span {...stylex.props(s.cardTop)}>
                <span {...stylex.props(s.id)}>{prefix}-19</span>
                <span {...stylex.props(s.grow)} />
                <span {...stylex.props(ui.avatar)}>MK</span>
              </span>
              <span {...stylex.props(s.title)}>Unsubscribe grace window: {value}</span>
            </div>
            <IssueCard id={`${prefix}-14`} title="Desktop replica cold-start index" who="CS" />
          </div>
          <div {...stylex.props(s.seen)}>
            <span {...stylex.props(ui.row)}>
              <span {...stylex.props(ui.avatar)}>AL</span>
              <span {...stylex.props(ui.cap)}>What a teammate sees right now</span>
            </span>
            <span {...stylex.props(ui.row)}>
              <span {...stylex.props(s.id)}>{prefix}-19</span>
              <span {...stylex.props(s.title)}>
                Unsubscribe grace window: {stage === "published" ? "30 s" : "15 s"}
              </span>
              <span {...stylex.props(s.grow)} />
              <span {...stylex.props(s.sub, stage === "published" && s.live)}>
                {stage === "published" ? "updated" : "unchanged"}
              </span>
            </span>
          </div>
        </div>
        {stage === "review" && (
          <div {...stylex.props(s.diff, ui.enter)}>
            <span {...stylex.props(ui.row)}>
              <span {...stylex.props(s.badge)}>Private draft</span>
              <span {...stylex.props(s.strong)}>Review changes</span>
            </span>
            <div {...stylex.props(s.diffLines)}>
              <span {...stylex.props(s.minus)}>
                <span {...stylex.props(s.minusSign)}>− </span>Unsubscribe grace window: 15 s
              </span>
              <span {...stylex.props(s.plus)}>
                <span {...stylex.props(s.plusSign)}>+ </span>Unsubscribe grace window: 30 s
              </span>
            </div>
            <span {...stylex.props(s.headLabel)}>
              Nothing is live until you publish. Live has not moved since you started.
            </span>
            <span {...stylex.props(s.diffActions)}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                tabIndex={-1}
                onClick={() => onDraftAction("live")}
              >
                Discard
              </Button>
              <Button type="button" size="sm" tabIndex={-1} onClick={() => onDraftAction()}>
                Publish 1 change
              </Button>
            </span>
          </div>
        )}
      </div>
    </>
  );
}

function AgentPane({ draft }: StepPreviewProps) {
  const prefix = prefixOf(draft);
  return (
    <>
      <div {...stylex.props(s.whead)}>
        <span {...stylex.props(s.live)}>
          <Icon d={ICONS.agent} />
        </span>
        <span {...stylex.props(s.strong)}>Agents</span>
        <span {...stylex.props(s.muted)}>/ claude-code</span>
        <span {...stylex.props(s.grow)} />
        <span {...stylex.props(ui.chip, ui.mono, s.smallChip)}>read · drafts · lease</span>
      </div>
      <div {...stylex.props(s.pane)}>
        <div {...stylex.props(s.card, s.cardFocus)}>
          <span {...stylex.props(s.cardTop)}>
            <span {...stylex.props(s.id)}>{prefix}-11</span>
            <span {...stylex.props(ui.chip, s.smallChip)}>In Progress</span>
            <span {...stylex.props(s.grow)} />
            <span {...stylex.props(ui.chip, ui.mono, s.lease)}>
              <span {...stylex.props(s.leaseDot, s.pinging)} />
              claude-code · 14m left
            </span>
          </span>
          <span {...stylex.props(s.title)}>Tiered sync: HOT, WARM and COLD subscriptions</span>
          <span {...stylex.props(ui.mono, s.sub)}>feat/{prefix.toLowerCase()}-11-tiered-sync</span>
        </div>
        <ol {...stylex.props(s.timeline)}>
          <li {...stylex.props(s.event)}>
            <span {...stylex.props(s.eventDot)}>
              <Icon d={ICONS.check} size={9} strokeWidth={2} />
            </span>
            <span {...stylex.props(s.eventText)}>
              <span>
                <span {...stylex.props(s.strong)}>claude-code</span>{" "}
                <span {...stylex.props(s.muted)}>claimed a lease on {prefix}-11</span>
              </span>
              <span {...stylex.props(s.sub)}>issues.start · 15 min · moved to In Progress</span>
            </span>
          </li>
          <li {...stylex.props(s.event)}>
            <span {...stylex.props(s.eventDot, s.eventDraft)}>
              <Icon d={ICONS.draft} size={9} />
            </span>
            <span {...stylex.props(s.eventText)}>
              <span>
                <span {...stylex.props(s.strong)}>claude-code</span>{" "}
                <span {...stylex.props(s.muted)}>proposed a change to the spec</span>
              </span>
              <span {...stylex.props(ui.row)}>
                <span {...stylex.props(s.badge)}>Agent draft</span>
                <span {...stylex.props(ui.mono, s.sub)}>tiered-sync.md · 1 block</span>
              </span>
            </span>
          </li>
          <li {...stylex.props(s.event)}>
            <span {...stylex.props(ui.avatar)}>{initialsFromName(draft.displayName || "You")}</span>
            <span {...stylex.props(s.eventText)}>
              <span {...stylex.props(s.muted)}>You decide what goes live.</span>
              <span {...stylex.props(s.sub)}>
                without the publish scope, nothing it writes is live
              </span>
            </span>
          </li>
        </ol>
        <div {...stylex.props(s.motto)}>
          <Icon d={ICONS.agent} size={15} />
          <span {...stylex.props(s.mottoText)}>Agents propose, people publish.</span>
        </div>
      </div>
    </>
  );
}

function DocPane({ draft, created }: StepPreviewProps) {
  const team = firstTeam(draft, created);
  const prefix = prefixOf(draft);
  const name = draft.displayName || "You";
  return (
    <>
      <div {...stylex.props(s.whead)}>
        <span {...stylex.props(s.muted)}>{team.name} / Specs /</span>
        <span {...stylex.props(ui.mono, s.sub)}>tiered-sync</span>
      </div>
      <div {...stylex.props(s.doc)}>
        <span {...stylex.props(s.docTitle)}>Tiered sync: HOT, WARM and COLD subscriptions</span>
        <div {...stylex.props(s.props)}>
          <span {...stylex.props(s.muted)}>Status</span>
          <span>
            <span {...stylex.props(ui.chip, s.smallChip)}>In review</span>
          </span>
          <span {...stylex.props(s.muted)}>Owner</span>
          <span {...stylex.props(ui.row)}>
            <span {...stylex.props(ui.avatar)}>{initialsFromName(name)}</span>
            {name}
          </span>
          <span {...stylex.props(s.muted)}>Specifies</span>
          <span {...stylex.props(ui.row)}>
            <span {...stylex.props(s.id)}>{prefix}-11</span>
            Tiered sync subscriptions
          </span>
          <span {...stylex.props(s.muted)}>Tags</span>
          <span {...stylex.props(ui.row)}>
            <span {...stylex.props(ui.chip, s.smallChip)}>spec</span>
            <span {...stylex.props(ui.chip, s.smallChip)}>sync</span>
          </span>
        </div>
        <div {...stylex.props(s.rule)} />
        <span {...stylex.props(s.docH)}>Subscription lifecycle</span>
        <p {...stylex.props(s.docP)}>
          A view subscribes HOT while it is on screen. When it closes, the feed stays WARM for a{" "}
          <span {...stylex.props(s.mark)}>30 s grace window</span>, then drops to COLD.
        </p>
      </div>
    </>
  );
}

function GithubPane({ draft }: StepPreviewProps) {
  const prefix = prefixOf(draft);
  const branch = `feat/${prefix.toLowerCase()}-11-tiered-sync`;
  return (
    <>
      <div {...stylex.props(s.whead)}>
        <span {...stylex.props(s.id)}>{prefix}-11</span>
        <span {...stylex.props(s.strong)}>Tiered sync subscriptions</span>
        <span {...stylex.props(s.grow)} />
        <span {...stylex.props(ui.chip)}>In Progress</span>
      </div>
      <div {...stylex.props(s.pane)}>
        <div {...stylex.props(ui.field)}>
          <span {...stylex.props(ui.cap)}>Branch</span>
          <span {...stylex.props(ui.chip, ui.mono)}>
            <Icon d={ICONS.branch} size={12} />
            {branch}
          </span>
        </div>
        <div {...stylex.props(ui.field)}>
          <span {...stylex.props(ui.cap)}>Pull requests</span>
          <div {...stylex.props(s.emptyPr)}>
            Once the GitHub App is connected, pull requests that name {prefix}-11 appear here.
          </div>
        </div>
        <div {...stylex.props(s.ruleLog)}>
          <span {...stylex.props(ui.cap)}>Status rules</span>
          <span {...stylex.props(ui.mono, s.sub)}>
            PR opened → In Review
            <br />
            PR merged → Done
          </span>
        </div>
      </div>
    </>
  );
}

const ROWS = [
  ["11", "Tiered sync subscriptions"],
  ["19", "Unsubscribe grace window: 30 s"],
  ["14", "Desktop replica cold-start index"],
  ["21", "Version-hinted wait on scope cursor"],
  ["8", "Leases renew while the agent works"],
] as const;

function KeysPane({ draft, created, app = "web" }: StepPreviewProps) {
  const prefix = prefixOf(draft);
  const team = firstTeam(draft, created);
  const last = draft.lastShortcut;
  const shortcuts = onboardingShortcuts(app);
  return (
    <>
      <div {...stylex.props(s.whead)}>
        <span {...stylex.props(ui.teamMark)}>{markOf(team.name)}</span>
        <span {...stylex.props(s.strong)}>{`${team.name} / Issues`}</span>
        <span {...stylex.props(s.grow)} />
        <span {...stylex.props(ui.mono, s.sub)}>
          {draft.learned.length} of {shortcuts.length} learned
        </span>
      </div>
      <div {...stylex.props(s.listWrap)}>
        {ROWS.map(([n, title]) => (
          <span key={n} {...stylex.props(s.listRow)} style={{ opacity: last === null ? 1 : 0.45 }}>
            <span {...stylex.props(s.listId)}>
              {prefix}-{n}
            </span>
            <span {...stylex.props(s.title, s.ellipsis)}>{title}</span>
          </span>
        ))}
        {last === "create" && (
          <div {...stylex.props(s.pop, ui.enter)}>
            <span {...stylex.props(ui.cap)}>New issue · {prefix}-22</span>
            <span {...stylex.props(s.popTitle)}>
              Issue title
              <span {...stylex.props(s.caret)} />
            </span>
            <span {...stylex.props(ui.row)}>
              <span {...stylex.props(ui.chip)}>Backlog</span>
              <span {...stylex.props(ui.chip)}>No priority</span>
            </span>
          </div>
        )}
        {last === "command" && (
          <div {...stylex.props(s.pop, ui.enter)}>
            <span {...stylex.props(s.muted)}>Type a command or search…</span>
            {["Create issue", "Go to Issues", "Go to Docs", "Switch theme"].map((label, index) => (
              <span key={label} {...stylex.props(s.cmd, index === 0 && s.cmdOn)}>
                {label}
              </span>
            ))}
          </div>
        )}
        {last === "search" && (
          <div {...stylex.props(s.pop, ui.enter)}>
            <span {...stylex.props(ui.row)}>
              grace
              <span {...stylex.props(s.grow)} />
              <span {...stylex.props(ui.mono, s.sub)}>local · 0 ms</span>
            </span>
            <span {...stylex.props(s.cmd, s.cmdOn)}>
              <span {...stylex.props(s.id)}>{prefix}-19</span>
              Unsubscribe <span {...stylex.props(s.mark)}>grace</span> window: 30 s
            </span>
          </div>
        )}
        {last === "home" && (
          <div {...stylex.props(s.pop, ui.enter)}>
            <span {...stylex.props(ui.cap)}>Home</span>
            <span {...stylex.props(s.popTitle)}>{team.name} · My work</span>
            <span {...stylex.props(ui.row)}>
              <span {...stylex.props(ui.chip)}>Today</span>
              <span {...stylex.props(ui.chip)}>Assigned to me</span>
              <span {...stylex.props(ui.chip)}>Created by me</span>
            </span>
          </div>
        )}
      </div>
      <div {...stylex.props(s.caps)}>
        {shortcuts.map((shortcut) => (
          <Keys key={shortcut.id} keys={shortcut.keys} />
        ))}
      </div>
    </>
  );
}
