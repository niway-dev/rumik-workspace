import * as stylex from "@stylexjs/stylex";
import { Bot, Check, FileText, Folder, Inbox, Layers, Lock, RotateCcw, User } from "lucide-react";
import { useState } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import {
  Avatar,
  Chip,
  DraftBadge,
  IssueCard,
  StatusGlyph,
  SyncStatus,
  TeamMark,
  type StatusCategory,
} from "@rumik/web-ui";

export type PreviewTab = "board" | "spec" | "diff";

/** Fixed reference clock so `LeaseChip` renders deterministically in SSR and client. */
export const DEMO_NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
export const DEMO_LEASE_EXPIRES = DEMO_NOW + 14 * 60_000;

const styles = stylex.create({
  section: {
    marginInline: "auto",
    maxWidth: "1200px",
    paddingInline: {
      default: "24px",
      "@media (max-width: 640px)": "16px",
    },
    paddingBottom: "64px",
    paddingTop: "12px",
    scrollMarginTop: "80px",
  },
  tablist: {
    display: "grid",
    gap: "10px",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      "@media (max-width: 780px)": "1fr",
    },
    marginBottom: "14px",
  },
  tab: {
    backgroundColor: {
      ":hover": v5.col,
      default: "transparent",
    },
    borderColor: {
      ":hover": v5.line2,
      default: v5.line,
    },
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    outlineColor: {
      ":focus-visible": v5Accent.acc,
      default: "transparent",
    },
    outlineOffset: "2px",
    outlineStyle: {
      ":focus-visible": "solid",
      default: "none",
    },
    outlineWidth: "2px",
    paddingBlock: "11px",
    paddingInline: "14px",
    textAlign: "left",
  },
  tabActive: {
    backgroundColor: v5.surf,
    borderColor: v5Accent.acc,
    boxShadow: `0 0 0 1px ${v5Accent.accSoft}`,
    color: v5.ink,
  },
  tabHead: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
  },
  tabNum: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11px",
  },
  tabNumActive: {
    color: v5Accent.acc,
  },
  tabTitle: {
    color: v5.ink,
    fontSize: "13.5px",
    fontWeight: 600,
  },
  tabSub: {
    color: v5.ink3,
    fontSize: "12.5px",
    lineHeight: 1.4,
  },
  window: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    overflow: "hidden",
  },
  chrome: {
    alignItems: "center",
    backgroundColor: v5.chrome,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "12px",
    height: "40px",
    justifyContent: "space-between",
    paddingInline: "14px",
  },
  chromeLeft: {
    alignItems: "center",
    display: "flex",
    gap: "12px",
    minWidth: 0,
  },
  dots: {
    display: "flex",
    gap: "6px",
  },
  dot: {
    backgroundColor: v5.line2,
    borderRadius: "50%",
    height: "10px",
    width: "10px",
  },
  windowTab: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    gap: "6px",
    height: "26px",
    overflow: "hidden",
    paddingInline: "10px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  dirtyDot: {
    backgroundColor: v5.dink,
    borderRadius: "50%",
    height: "6px",
    width: "6px",
  },
  shell: {
    display: "grid",
    gridTemplateColumns: {
      default: "212px minmax(0, 1fr)",
      "@media (max-width: 900px)": "minmax(0, 1fr)",
    },
    minHeight: "500px",
  },
  sidebar: {
    backgroundColor: v5.side,
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    display: {
      default: "flex",
      "@media (max-width: 900px)": "none",
    },
    flexDirection: "column",
    gap: "14px",
    paddingBlock: "12px",
    paddingInline: "10px",
  },
  wsHead: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: "13px",
    fontWeight: 600,
    gap: "8px",
    paddingInline: "8px",
  },
  sideGroup: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  sideCap: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10px",
    letterSpacing: "0.08em",
    paddingBlock: "4px",
    paddingInline: "8px",
    textTransform: "uppercase",
  },
  sideRow: {
    alignItems: "center",
    borderRadius: "6px",
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "8px",
    height: "28px",
    justifyContent: "space-between",
    paddingInline: "8px",
  },
  sideRowActive: {
    backgroundColor: v5.hov,
    color: v5.ink,
    fontWeight: 500,
  },
  sideRowLeft: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    minWidth: 0,
    overflow: "hidden",
  },
  sideMono: {
    fontFamily: v5.fontMono,
    fontSize: "11px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  sideCount: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11px",
  },
  sideDraft: {
    color: v5.dink,
  },
  sideFoot: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    marginTop: "auto",
    paddingTop: "10px",
    paddingInline: "6px",
  },
  stage: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
    position: "relative",
  },
  stageBar: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    justifyContent: "space-between",
    minHeight: "42px",
    paddingBlock: "6px",
    paddingInline: "14px",
  },
  breadcrumb: {
    alignItems: "center",
    color: v5.ink2,
    display: "inline-flex",
    fontSize: "12.5px",
    gap: "8px",
  },
  breadcrumbCurrent: {
    color: v5.ink,
    fontWeight: 500,
  },
  boardScroll: {
    overflowX: "auto",
    paddingTop: "14px",
    paddingInline: "14px",
    paddingBottom: "78px",
  },
  columns: {
    display: "grid",
    gap: "10px",
    gridTemplateColumns: "repeat(4, minmax(220px, 1fr))",
  },
  column: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "8px",
  },
  colHead: {
    alignItems: "center",
    display: "flex",
    gap: "6px",
    justifyContent: "space-between",
    paddingBlock: "2px",
    paddingInline: "4px",
  },
  colHeadLeft: {
    alignItems: "center",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "12.5px",
    fontWeight: 500,
    gap: "6px",
  },
  colCount: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11px",
  },
  colDraftCount: {
    color: v5.dink,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
  },
  draftFloatWrap: {
    bottom: "14px",
    display: "flex",
    justifyContent: "center",
    left: "14px",
    pointerEvents: "none",
    position: "absolute",
    right: "14px",
  },
  draftFloat: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: "10px",
    borderStyle: "dashed",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    color: v5.ink2,
    display: "inline-flex",
    flexWrap: "wrap",
    fontSize: "12px",
    gap: "10px",
    paddingBlock: "6px",
    paddingInline: "10px",
    pointerEvents: "auto",
  },
  draftFloatPublished: {
    borderColor: v5.line2,
    borderStyle: "solid",
  },
  draftLabel: {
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
    gap: "5px",
    height: "20px",
    paddingInline: "8px",
  },
  publishedLabel: {
    alignItems: "center",
    color: v5.live,
    display: "inline-flex",
    fontWeight: 600,
    gap: "5px",
  },
  ghostBtn: {
    backgroundColor: {
      ":hover": v5.hov,
      default: "transparent",
    },
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    fontWeight: 500,
    height: "26px",
    paddingInline: "10px",
  },
  publishBtn: {
    backgroundColor: v5.pub,
    borderStyle: "none",
    borderRadius: "6px",
    color: v5.pubInk,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    fontWeight: 600,
    height: "26px",
    paddingInline: "10px",
  },
  publishBtnDisabled: {
    cursor: "not-allowed",
    opacity: 0.45,
  },
  specBody: {
    marginInline: "auto",
    maxWidth: "680px",
    paddingBlock: "28px",
    paddingInline: {
      default: "28px",
      "@media (max-width: 640px)": "16px",
    },
    width: "100%",
  },
  specFile: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    marginBottom: "8px",
  },
  specTitle: {
    color: v5.ink,
    fontSize: "24px",
    fontWeight: 600,
    letterSpacing: "-0.025em",
    lineHeight: 1.2,
    margin: 0,
    marginBottom: "14px",
  },
  propsTable: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "grid",
    gap: "8px",
    marginBottom: "18px",
    paddingBlock: "12px",
  },
  propRow: {
    alignItems: "center",
    display: "grid",
    gap: "12px",
    gridTemplateColumns: "100px minmax(0, 1fr)",
  },
  propKey: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
  },
  propVal: {
    alignItems: "center",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "12.5px",
    gap: "8px",
  },
  specProse: {
    color: v5.ink2,
    fontSize: "14px",
    lineHeight: 1.65,
    margin: 0,
    marginBottom: "14px",
  },
  wikiLink: {
    backgroundColor: v5Accent.accSoft,
    borderRadius: "4px",
    color: v5Accent.acc,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    paddingBlock: "1px",
    paddingInline: "5px",
  },
  diffBlock: {
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: "8px",
    borderStyle: "dashed",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    marginBottom: "16px",
    padding: "12px 14px",
  },
  diffBlockClean: {
    borderColor: v5.line2,
    borderStyle: "solid",
  },
  diffRemoved: {
    color: v5.danger,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    textDecorationLine: "line-through",
  },
  diffAdded: {
    color: v5.live,
    fontFamily: v5.fontMono,
    fontSize: "12px",
  },
  diffPlain: {
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "12px",
  },
  diffPane: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    marginInline: "auto",
    maxWidth: "740px",
    paddingBlock: "24px",
    paddingInline: {
      default: "24px",
      "@media (max-width: 640px)": "16px",
    },
    width: "100%",
  },
  diffHeadRow: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    justifyContent: "space-between",
  },
  diffTitle: {
    color: v5.ink,
    fontSize: "16px",
    fontWeight: 600,
    margin: 0,
  },
  diffMeta: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
  },
  opCard: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "12px 14px",
  },
  opCardConflict: {
    borderColor: v5.dline,
    borderStyle: "dashed",
  },
  opTop: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "space-between",
  },
  opKindAdd: {
    color: v5.live,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    fontWeight: 600,
  },
  opKindEdit: {
    color: v5.dink,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    fontWeight: 600,
  },
  opKindDrift: {
    color: v5.danger,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    fontWeight: 600,
  },
  opText: {
    color: v5.ink,
    fontSize: "13.5px",
    fontWeight: 500,
    margin: 0,
  },
  opSub: {
    color: v5.ink2,
    fontSize: "12.5px",
    margin: 0,
  },
  choiceRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    marginTop: "6px",
  },
  choiceBtn: {
    backgroundColor: {
      ":hover": v5.hov,
      default: v5.col,
    },
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    fontWeight: 500,
    height: "28px",
    paddingInline: "10px",
  },
  choiceBtnSelected: {
    backgroundColor: v5Accent.accSoft,
    borderColor: v5Accent.acc,
    color: v5Accent.acc,
  },
  diffFooter: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    justifyContent: "space-between",
    marginTop: "4px",
    paddingTop: "14px",
  },
});

const TAB_ITEMS: ReadonlyArray<{
  id: PreviewTab;
  num: string;
  title: string;
  subtitle: string;
}> = [
  {
    id: "board",
    num: "01",
    title: "Board & Drafts",
    subtitle: "Live cards, private drafts, and an active agent lease",
  },
  {
    id: "spec",
    num: "02",
    title: "Spec Editor",
    subtitle: "A Markdown spec mirrored to a local .md file",
  },
  {
    id: "diff",
    num: "03",
    title: "Diff & Publish",
    subtitle: "Catch live drift before anything reaches the team",
  },
];

const noop = () => {};

type WorkspacePreviewProps = {
  activeTab: PreviewTab;
  onTabChange: (tab: PreviewTab) => void;
};

type ConflictChoice = "mine" | "live" | null;

export function WorkspacePreview({ activeTab, onTabChange }: WorkspacePreviewProps) {
  const [conflictChoice, setConflictChoice] = useState<ConflictChoice>(null);
  const [published, setPublished] = useState(false);

  const rmk11InReview = published && conflictChoice === "mine";
  const pendingCount = published ? 0 : conflictChoice === "live" ? 2 : 3;

  const handlePublishFromDiff = () => {
    if (conflictChoice === null) return;
    setPublished(true);
    onTabChange("board");
  };

  const handleReset = () => {
    setPublished(false);
    setConflictChoice(null);
  };

  const windowTitle =
    activeTab === "board"
      ? "Dev · Issues"
      : activeTab === "spec"
        ? "RMK-11-tiered-sync.md"
        : "Private draft · Auth & sync";

  const columns: Array<{
    name: string;
    category: StatusCategory;
    specReview?: boolean;
    draftNote?: string;
    cards: Array<{
      key: string | null;
      title: string;
      priority: 0 | 1 | 2 | 3 | 4;
      assignee: string | null;
      labels: { name: string; color: string }[];
      draft?: boolean;
      edited?: boolean;
      selected?: boolean;
      lease?: boolean;
    }>;
  }> = [
    {
      name: "Backlog",
      category: "backlog",
      draftNote: published ? undefined : "+1 draft",
      cards: [
        {
          key: "RMK-21",
          title: "Version-hinted wait on scope cursor",
          priority: 3,
          assignee: "Ana L.",
          labels: [{ name: "Core Sync", color: "#6E93C4" }],
        },
        {
          key: published ? "RMK-42" : null,
          title: "Rotate device keys on workspace rejoin",
          priority: 1,
          assignee: "Cris S.",
          labels: [{ name: "auth", color: "#C98268" }],
          draft: !published,
        },
      ],
    },
    {
      name: "Spec Review",
      category: "unstarted",
      specReview: true,
      cards: [
        {
          key: "RMK-16",
          title: "Draft overlay for delegated agent changes",
          priority: 2,
          assignee: "Mika K.",
          labels: [{ name: "spec", color: "#5EA8B0" }],
        },
        {
          key: "RMK-23",
          title: "Keyboard map for board column rails",
          priority: 3,
          assignee: "Mika K.",
          labels: [{ name: "ux", color: "#6FA888" }],
        },
      ],
    },
    {
      name: "In Progress",
      category: "started",
      draftNote: published ? undefined : "~1 edited",
      cards: [
        ...(!rmk11InReview
          ? [
              {
                key: "RMK-11",
                title: "Tiered sync: HOT, WARM and COLD scopes",
                priority: 1 as const,
                assignee: "Cris S.",
                labels: [{ name: "Core Sync", color: "#6E93C4" }],
                selected: true,
                lease: true,
              },
            ]
          : []),
        {
          key: "RMK-19",
          title: published ? "Unsubscribe grace window: 30 s" : "Unsubscribe grace window: 30 s",
          priority: 2,
          assignee: "Mika K.",
          labels: [{ name: "Core Sync", color: "#6E93C4" }],
          draft: !published,
          edited: !published,
        },
        {
          key: "RMK-14",
          title: "Desktop SQLite replica cold-start index",
          priority: 2,
          assignee: "Cris S.",
          labels: [{ name: "Desktop Shell", color: "#6FA888" }],
        },
      ],
    },
    {
      name: "In Review",
      category: "completed",
      cards: [
        ...(rmk11InReview
          ? [
              {
                key: "RMK-11",
                title: "Tiered sync: HOT, WARM and COLD scopes",
                priority: 1 as const,
                assignee: "Cris S.",
                labels: [{ name: "Core Sync", color: "#6E93C4" }],
                selected: true,
                lease: true,
              },
            ]
          : []),
        {
          key: "RMK-9",
          title: "Scoped feed cursor per team boundary",
          priority: 2,
          assignee: "Ana L.",
          labels: [{ name: "Core Sync", color: "#6E93C4" }],
        },
        {
          key: "RMK-12",
          title: "Snapshot pull for cold document bodies",
          priority: 3,
          assignee: "Cris S.",
          labels: [{ name: "sync", color: "#9A8BC4" }],
        },
      ],
    },
  ];

  return (
    <section
      id="product"
      aria-label="Interactive workspace preview"
      {...stylex.props(styles.section)}
    >
      <div role="tablist" aria-label="Product preview views" {...stylex.props(styles.tablist)}>
        {TAB_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`preview-tab-${item.id}`}
              aria-selected={isActive}
              aria-controls="preview-tabpanel"
              onClick={() => onTabChange(item.id)}
              {...stylex.props(styles.tab, isActive && styles.tabActive)}
            >
              <span {...stylex.props(styles.tabHead)}>
                <span {...stylex.props(styles.tabNum, isActive && styles.tabNumActive)}>
                  {item.num}
                </span>
                <span {...stylex.props(styles.tabTitle)}>{item.title}</span>
              </span>
              <span {...stylex.props(styles.tabSub)}>{item.subtitle}</span>
            </button>
          );
        })}
      </div>

      <div
        id="preview-tabpanel"
        role="tabpanel"
        aria-labelledby={`preview-tab-${activeTab}`}
        {...stylex.props(styles.window)}
      >
        {/* Window chrome strip */}
        <div {...stylex.props(styles.chrome)}>
          <div {...stylex.props(styles.chromeLeft)}>
            <span aria-hidden="true" {...stylex.props(styles.dots)}>
              <span {...stylex.props(styles.dot)} />
              <span {...stylex.props(styles.dot)} />
              <span {...stylex.props(styles.dot)} />
            </span>
            <span {...stylex.props(styles.windowTab)}>
              <span>{windowTitle}</span>
              {!published ? <span aria-hidden="true" {...stylex.props(styles.dirtyDot)} /> : null}
            </span>
          </div>
          <SyncStatus state="synced" label="Synced · r5 · local 0 ms" />
        </div>

        <div {...stylex.props(styles.shell)}>
          {/* Workspace sidebar */}
          <aside aria-label="Workspace navigation preview" {...stylex.props(styles.sidebar)}>
            <div {...stylex.props(styles.wsHead)}>
              <Layers size={14} aria-hidden />
              <span>Rumik Core</span>
            </div>

            {activeTab === "spec" ? (
              <div {...stylex.props(styles.sideGroup)}>
                <span {...stylex.props(styles.sideCap)}>Local .md mirror</span>
                <div {...stylex.props(styles.sideRow)}>
                  <span {...stylex.props(styles.sideRowLeft)}>
                    <Folder size={13} aria-hidden />
                    <span>specs/</span>
                  </span>
                  <span {...stylex.props(styles.sideCount)}>3</span>
                </div>
                <div {...stylex.props(styles.sideRow, styles.sideRowActive)}>
                  <span {...stylex.props(styles.sideRowLeft)}>
                    <FileText size={13} aria-hidden />
                    <span {...stylex.props(styles.sideMono)}>RMK-11-tiered-sync.md</span>
                  </span>
                </div>
                <div {...stylex.props(styles.sideRow)}>
                  <span {...stylex.props(styles.sideRowLeft)}>
                    <FileText size={13} aria-hidden />
                    <span {...stylex.props(styles.sideMono)}>RMK-14-sqlite-index.md</span>
                  </span>
                </div>
                <div {...stylex.props(styles.sideRow)}>
                  <span {...stylex.props(styles.sideRowLeft)}>
                    <FileText size={13} aria-hidden />
                    <span {...stylex.props(styles.sideMono)}>RMK-16-draft-overlay.md</span>
                  </span>
                </div>
              </div>
            ) : (
              <>
                <div {...stylex.props(styles.sideGroup)}>
                  <div {...stylex.props(styles.sideRow)}>
                    <span {...stylex.props(styles.sideRowLeft)}>
                      <Inbox size={13} aria-hidden />
                      <span>Inbox</span>
                    </span>
                    <span {...stylex.props(styles.sideCount)}>2</span>
                  </div>
                  <div {...stylex.props(styles.sideRow)}>
                    <span {...stylex.props(styles.sideRowLeft)}>
                      <User size={13} aria-hidden />
                      <span>My issues</span>
                    </span>
                    <span {...stylex.props(styles.sideCount)}>5</span>
                  </div>
                  <div {...stylex.props(styles.sideRow)}>
                    <span {...stylex.props(styles.sideRowLeft)}>
                      <Bot size={13} aria-hidden />
                      <span>Agents</span>
                    </span>
                    <span {...stylex.props(styles.sideCount)}>1</span>
                  </div>
                </div>

                <div {...stylex.props(styles.sideGroup)}>
                  <span {...stylex.props(styles.sideCap)}>Teams</span>
                  <div {...stylex.props(styles.sideRow, styles.sideRowActive)}>
                    <span {...stylex.props(styles.sideRowLeft)}>
                      <TeamMark teamKey="DV" open />
                      <span>Dev · Issues</span>
                    </span>
                    <span {...stylex.props(styles.sideCount)}>9</span>
                  </div>
                  <div {...stylex.props(styles.sideRow)}>
                    <span {...stylex.props(styles.sideRowLeft)}>
                      <TeamMark teamKey="DS" open={false} />
                      <span>Design</span>
                    </span>
                  </div>
                  <div {...stylex.props(styles.sideRow)}>
                    <span {...stylex.props(styles.sideRowLeft)}>
                      <TeamMark teamKey="MR" open={false} />
                      <span>Marketing</span>
                    </span>
                  </div>
                </div>

                <div {...stylex.props(styles.sideGroup)}>
                  <span {...stylex.props(styles.sideCap)}>Private drafts</span>
                  <div {...stylex.props(styles.sideRow)}>
                    <span {...stylex.props(styles.sideRowLeft, styles.sideDraft)}>
                      <Lock size={12} aria-hidden />
                      <span>Auth & sync</span>
                    </span>
                    <span {...stylex.props(styles.sideCount)}>{pendingCount}</span>
                  </div>
                </div>
              </>
            )}

            <div {...stylex.props(styles.sideFoot)}>
              <SyncStatus state="synced" label="SQLite replica · r5" />
            </div>
          </aside>

          {/* Main interactive stage */}
          <div {...stylex.props(styles.stage)}>
            <div {...stylex.props(styles.stageBar)}>
              <div {...stylex.props(styles.breadcrumb)}>
                <TeamMark teamKey="DV" open />
                <span>Dev</span>
                <span>/</span>
                <span {...stylex.props(styles.breadcrumbCurrent)}>
                  {activeTab === "board"
                    ? "Issues"
                    : activeTab === "spec"
                      ? "Docs / Specs / RMK-11-tiered-sync.md"
                      : "Private draft / Auth & sync"}
                </span>
              </div>
              {!published ? <DraftBadge kind="draft" /> : <Chip>Published · r6</Chip>}
            </div>

            {activeTab === "board" ? (
              <>
                <div {...stylex.props(styles.boardScroll)}>
                  <div {...stylex.props(styles.columns)}>
                    {columns.map((col) => (
                      <div key={col.name} {...stylex.props(styles.column)}>
                        <div {...stylex.props(styles.colHead)}>
                          <span {...stylex.props(styles.colHeadLeft)}>
                            <StatusGlyph
                              category={col.category}
                              label={col.name}
                              specReview={col.specReview}
                            />
                            <span>{col.name}</span>
                            <span {...stylex.props(styles.colCount)}>{col.cards.length}</span>
                          </span>
                          {col.draftNote ? (
                            <span {...stylex.props(styles.colDraftCount)}>{col.draftNote}</span>
                          ) : null}
                        </div>
                        {col.cards.map((card) => (
                          <IssueCard
                            key={card.key ?? card.title}
                            issueKey={card.key}
                            title={card.title}
                            statusCategory={col.category}
                            statusName={col.name}
                            specReview={col.specReview}
                            priority={card.priority}
                            labels={card.labels}
                            assigneeName={card.assignee}
                            draft={card.draft}
                            edited={card.edited}
                            selected={card.selected}
                            lease={
                              card.lease
                                ? {
                                    agentName: "Claude",
                                    expiresAt: DEMO_LEASE_EXPIRES,
                                    runUrlMode: "text",
                                    now: DEMO_NOW,
                                  }
                                : null
                            }
                            onOpen={card.key === "RMK-11" ? () => onTabChange("spec") : noop}
                          />
                        ))}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Floating Private Draft review bar — clear bottom margin keeps every card unobstructed */}
                <div {...stylex.props(styles.draftFloatWrap)}>
                  <div
                    {...stylex.props(styles.draftFloat, published && styles.draftFloatPublished)}
                  >
                    {published ? (
                      <>
                        <span {...stylex.props(styles.publishedLabel)}>
                          <Check size={13} aria-hidden /> Published to team (r6)
                        </span>
                        <button
                          type="button"
                          onClick={handleReset}
                          {...stylex.props(styles.ghostBtn)}
                        >
                          <RotateCcw size={11} aria-hidden /> Reset demo
                        </button>
                      </>
                    ) : (
                      <>
                        <span {...stylex.props(styles.draftLabel)}>
                          <Lock size={10} aria-hidden /> Private draft
                        </span>
                        <span>3 changes · only you</span>
                        <button
                          type="button"
                          onClick={() => onTabChange("diff")}
                          {...stylex.props(styles.ghostBtn)}
                        >
                          Review diff
                        </button>
                        <button
                          type="button"
                          onClick={() => onTabChange("diff")}
                          {...stylex.props(styles.publishBtn)}
                        >
                          Review &amp; publish 3
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </>
            ) : null}

            {activeTab === "spec" ? (
              <div {...stylex.props(styles.specBody)}>
                <div {...stylex.props(styles.specFile)}>~/rumik/specs/RMK-11-tiered-sync.md</div>
                <h3 {...stylex.props(styles.specTitle)}>Tiered local-first sync over Convex</h3>

                <div {...stylex.props(styles.propsTable)}>
                  <div {...stylex.props(styles.propRow)}>
                    <span {...stylex.props(styles.propKey)}>status</span>
                    <span {...stylex.props(styles.propVal)}>
                      <StatusGlyph
                        category={rmk11InReview ? "completed" : "started"}
                        label={rmk11InReview ? "In Review" : "In Progress"}
                      />
                      <span>{rmk11InReview ? "In Review" : "In Progress"}</span>
                    </span>
                  </div>
                  <div {...stylex.props(styles.propRow)}>
                    <span {...stylex.props(styles.propKey)}>spec_for</span>
                    <span {...stylex.props(styles.propVal)}>
                      <span {...stylex.props(styles.wikiLink)}>RMK-11</span>
                    </span>
                  </div>
                  <div {...stylex.props(styles.propRow)}>
                    <span {...stylex.props(styles.propKey)}>owner</span>
                    <span {...stylex.props(styles.propVal)}>
                      <Avatar name="Cris S." />
                      <span>Cris S.</span>
                    </span>
                  </div>
                </div>

                <p {...stylex.props(styles.specProse)}>
                  Every root row belongs to one scope (
                  <span {...stylex.props(styles.wikiLink)}>ws</span>,{" "}
                  <span {...stylex.props(styles.wikiLink)}>team:&lt;id&gt;</span>, or{" "}
                  <span {...stylex.props(styles.wikiLink)}>user:&lt;memberId&gt;</span>). Scoped
                  cursors defined in <span {...stylex.props(styles.wikiLink)}>[[RMK-9]]</span> keep
                  document bodies out of the live feed until a reader opens them.
                </p>

                <div {...stylex.props(styles.diffBlock, published && styles.diffBlockClean)}>
                  {published && conflictChoice === "live" ? (
                    <span {...stylex.props(styles.diffPlain)}>
                      Drop idle subscriptions after 15 s (live revision kept).
                    </span>
                  ) : published && conflictChoice === "mine" ? (
                    <span {...stylex.props(styles.diffPlain)}>
                      Keep idle subscriptions warm for 30 s before detaching (published at r6).
                    </span>
                  ) : (
                    <>
                      <span {...stylex.props(styles.diffRemoved)}>
                        − Drop idle subscriptions after 15 s.
                      </span>
                      <span {...stylex.props(styles.diffAdded)}>
                        + Keep idle subscriptions warm for 30 s before detaching.
                      </span>
                    </>
                  )}
                </div>

                {!published ? (
                  <button
                    type="button"
                    onClick={() => onTabChange("diff")}
                    {...stylex.props(styles.ghostBtn)}
                  >
                    Review pending diff →
                  </button>
                ) : null}
              </div>
            ) : null}

            {activeTab === "diff" ? (
              <div {...stylex.props(styles.diffPane)}>
                <div {...stylex.props(styles.diffHeadRow)}>
                  <h3 {...stylex.props(styles.diffTitle)}>Auth &amp; sync changeset</h3>
                  <span {...stylex.props(styles.diffMeta)}>
                    base r4 → head r5 · proposed by Claude
                  </span>
                </div>

                <div {...stylex.props(styles.opCard)}>
                  <div {...stylex.props(styles.opTop)}>
                    <span {...stylex.props(styles.opKindAdd)}>+ NEW ISSUE · DRAFT</span>
                    <Chip dotColor="#C98268">auth</Chip>
                  </div>
                  <p {...stylex.props(styles.opText)}>Rotate device keys on workspace rejoin</p>
                  <p {...stylex.props(styles.opSub)}>
                    Assigned to Cris S. · gets its RMK number on publish.
                  </p>
                </div>

                <div {...stylex.props(styles.opCard)}>
                  <div {...stylex.props(styles.opTop)}>
                    <span {...stylex.props(styles.opKindEdit)}>~ EDITED · RMK-19</span>
                    <Chip dotColor="#6E93C4">Core Sync</Chip>
                  </div>
                  <p {...stylex.props(styles.opText)}>Unsubscribe grace window: 15 s → 30 s</p>
                  <p {...stylex.props(styles.opSub)}>
                    Matches updated lifecycle step in RMK-11-tiered-sync.md.
                  </p>
                </div>

                <div {...stylex.props(styles.opCard, styles.opCardConflict)}>
                  <div {...stylex.props(styles.opTop)}>
                    <span {...stylex.props(styles.opKindDrift)}>
                      ! LIVE DRIFT · RMK-11 (r4 → r5)
                    </span>
                    <DraftBadge kind="edited" />
                  </div>
                  <p {...stylex.props(styles.opText)}>
                    Live moved while this draft was open: Mika K. kept RMK-11 in In Progress while
                    Claude proposed moving it to In Review.
                  </p>
                  <div {...stylex.props(styles.choiceRow)}>
                    <button
                      type="button"
                      aria-pressed={conflictChoice === "mine"}
                      onClick={() => setConflictChoice("mine")}
                      {...stylex.props(
                        styles.choiceBtn,
                        conflictChoice === "mine" && styles.choiceBtnSelected,
                      )}
                    >
                      Keep draft (move to In Review)
                    </button>
                    <button
                      type="button"
                      aria-pressed={conflictChoice === "live"}
                      onClick={() => setConflictChoice("live")}
                      {...stylex.props(
                        styles.choiceBtn,
                        conflictChoice === "live" && styles.choiceBtnSelected,
                      )}
                    >
                      Take live (stay In Progress)
                    </button>
                  </div>
                </div>

                <div {...stylex.props(styles.diffFooter)}>
                  <span {...stylex.props(styles.diffMeta)}>
                    {published
                      ? "Changeset published to team at r6."
                      : conflictChoice === null
                        ? "Choose how to resolve RMK-11 before publishing."
                        : `Ready to publish ${conflictChoice === "live" ? "2" : "3"} changes.`}
                  </span>
                  {published ? (
                    <button type="button" onClick={handleReset} {...stylex.props(styles.ghostBtn)}>
                      Reset demo
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={conflictChoice === null}
                      onClick={handlePublishFromDiff}
                      {...stylex.props(
                        styles.publishBtn,
                        conflictChoice === null && styles.publishBtnDisabled,
                      )}
                    >
                      Publish {conflictChoice === "live" ? "2" : "3"} changes
                    </button>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
