import * as stylex from "@stylexjs/stylex";
import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../../lib/copy/context";
import { StatusGlyph, type StatusCategory } from "../status-glyph";

const styles = stylex.create({
  drawer: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 280px",
    flexDirection: "column",
    gap: "18px",
    overflowY: "auto",
    paddingBlock: "16px",
    paddingInline: "16px",
    width: "280px",
  },
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  sectionRule: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    paddingTop: "16px",
  },
  heading: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  outline1: { paddingLeft: "0px" },
  outline2: { paddingLeft: "12px" },
  outline3: { paddingLeft: "24px" },
  item: { color: v5.ink2, fontSize: typeScale.label, overflow: "hidden", textOverflow: "ellipsis" },
  itemActive: { color: v5Accent.acc, fontWeight: 500 },
  empty: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
  meta: {
    alignItems: "center",
    display: "grid",
    gap: "8px 10px",
    gridTemplateColumns: "76px minmax(0, 1fr)",
    margin: 0,
  },
  metaName: { color: v5.ink3, fontSize: typeScale.small },
  metaValue: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.small,
    gap: "7px",
    margin: 0,
    minWidth: 0,
  },
  mono: { fontFamily: v5.fontMono },
  statusDot: {
    backgroundColor: v5.ink3,
    borderRadius: "50%",
    flex: "none",
    height: "7px",
    width: "7px",
  },
  statusPublished: { backgroundColor: v5.live },
  outlineBtn: {
    display: "block",
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    width: "100%",
  },
  linkBtn: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: "inherit",
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    padding: 0,
    textAlign: "left",
  },
  card: {
    backgroundColor: { ":hover": v5.hov, default: v5.surf },
    borderColor: { ":focus-visible": v5Accent.acc, default: v5.line },
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexDirection: "column",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    gap: "3px",
    paddingBlock: "9px",
    paddingInline: "11px",
    textAlign: "left",
    width: "100%",
  },
  usedInHeading: {
    alignItems: "baseline",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.label,
    fontWeight: 600,
    gap: "8px",
    margin: 0,
  },
  usedInCount: { color: v5.ink3, fontWeight: 400 },
  issueCard: {
    alignItems: "center",
    flexDirection: "row",
    gap: "8px",
  },
  cardKey: { color: v5.ink3, flexShrink: 0, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  cardTitle: {
    flex: "1 1 0",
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
  mirrorPath: {
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    lineHeight: 1.5,
    wordBreak: "break-all",
  },
  mirrorState: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontSize: typeScale.small,
    gap: "7px",
  },
  copy: {
    alignItems: "center",
    alignSelf: "flex-start",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    gap: "6px",
    height: "26px",
    paddingInline: "9px",
  },
});

const OUTLINE_INDENT = [styles.outline1, styles.outline2, styles.outline3] as const;

/** One outline row. `index` is set for a heading of the live editor, which can be revealed. */
export type DocInspectorOutlineEntry = { level: number; text: string; index?: number };

export type DocInspectorProperties = {
  /** The status label (`Draft`, `Published`…); a published doc gets the live dot. */
  status?: { label: string; published?: boolean };
  owner?: string;
  /** Where the doc lives: `Workspace`, a team name, `My draft`. */
  scope?: string;
};

export type DocInspectorMirror = {
  /** `Mirrored`, `Paused`, `Off`: the host knows. */
  label: string;
  /** The path of the doc's file under the mirror folder, when the mirror holds it. */
  path?: string;
  /** What `Copy path` puts on the clipboard (the absolute path); defaults to `path`. */
  copyText?: string;
  /** The mirror is on and running (draws the live dot). */
  active?: boolean;
};

export type DocInspectorDrawerProps = {
  outline: DocInspectorOutlineEntry[];
  /** The `index` of the heading whose section holds the cursor, drawn as the current section. */
  activeHeading?: number | null;
  /** Optional. A row with an `index` becomes a button; this reveals that heading in the editor. */
  onSelectHeading?(entry: DocInspectorOutlineEntry): void;
  properties?: DocInspectorProperties;
  revision: number;
  /** `Synced`, `Saving…`, `Offline`, …: the host knows. */
  syncLabel: string;
  /** Who else is in the doc; Layer 7.2 saves solo (`Solo`). */
  presenceLabel?: string;
  /** Only the desktop has a `.md` mirror; without it the section is not drawn. */
  mirror?: DocInspectorMirror;
  linkedIssues: {
    id: string;
    key: string;
    title: string;
    statusName: string;
    statusCategory: StatusCategory;
    isSpec: boolean;
  }[];
  onOpenIssue?(issueId: string): void;
};

/**
 * Right panel: `Outline` (the current section highlighted), `Properties`, `Used in` as clickable
 * issue rows, and the `.md mirror` with `Copy path` when the host has one.
 */
export function DocInspectorDrawer({
  outline,
  activeHeading,
  onSelectHeading,
  properties,
  revision,
  syncLabel,
  presenceLabel,
  mirror,
  linkedIssues,
  onOpenIssue,
}: DocInspectorDrawerProps) {
  const uiCopy = useUiCopy();
  const words = uiCopy.docs.inspector;
  const specWord = uiCopy.docs.issueDocs.spec;
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (copy === "idle") return;
    const timer = setTimeout(() => setCopy("idle"), 1500);
    return () => clearTimeout(timer);
  }, [copy]);
  const copyText = mirror?.copyText ?? mirror?.path;

  return (
    <aside aria-label={words.inspector} {...stylex.props(styles.drawer)}>
      <nav aria-label={words.outline} {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.heading)}>{words.outline}</h2>
        {outline.length === 0 ? (
          <p {...stylex.props(styles.empty)}>{words.noHeadings}</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {outline.map((entry, index) => {
              const current = entry.index !== undefined && entry.index === activeHeading;
              return (
                <li
                  key={`${entry.text}:${index}`}
                  aria-current={current ? "location" : undefined}
                  {...stylex.props(
                    styles.item,
                    OUTLINE_INDENT[Math.min(entry.level, 3) - 1],
                    current && styles.itemActive,
                  )}
                >
                  {onSelectHeading !== undefined && entry.index !== undefined ? (
                    <button
                      type="button"
                      {...stylex.props(styles.linkBtn, styles.outlineBtn)}
                      onClick={() => onSelectHeading(entry)}
                    >
                      {entry.text}
                    </button>
                  ) : (
                    entry.text
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </nav>
      <section {...stylex.props(styles.section, styles.sectionRule)}>
        <h2 {...stylex.props(styles.heading)}>{words.properties}</h2>
        <dl {...stylex.props(styles.meta)}>
          {properties?.status === undefined ? null : (
            <>
              <dt {...stylex.props(styles.metaName)}>{words.status}</dt>
              <dd {...stylex.props(styles.metaValue)}>
                <span
                  aria-hidden
                  {...stylex.props(
                    styles.statusDot,
                    properties.status.published === true && styles.statusPublished,
                  )}
                />
                {properties.status.label}
              </dd>
            </>
          )}
          {properties?.owner === undefined || properties.owner === "" ? null : (
            <>
              <dt {...stylex.props(styles.metaName)}>{words.owner}</dt>
              <dd {...stylex.props(styles.metaValue)}>{properties.owner}</dd>
            </>
          )}
          {properties?.scope === undefined ? null : (
            <>
              <dt {...stylex.props(styles.metaName)}>{words.scope}</dt>
              <dd {...stylex.props(styles.metaValue)}>{properties.scope}</dd>
            </>
          )}
          <dt {...stylex.props(styles.metaName)}>{words.revision}</dt>
          <dd {...stylex.props(styles.metaValue, styles.mono)}>{revision}</dd>
          <dt {...stylex.props(styles.metaName)}>{words.sync}</dt>
          <dd {...stylex.props(styles.metaValue)}>{syncLabel}</dd>
          <dt {...stylex.props(styles.metaName)}>{words.presence}</dt>
          <dd {...stylex.props(styles.metaValue)}>{presenceLabel ?? words.solo}</dd>
        </dl>
      </section>
      <section {...stylex.props(styles.section, styles.sectionRule)}>
        <h2 {...stylex.props(styles.usedInHeading)}>
          {words.usedIn} <span {...stylex.props(styles.usedInCount)}>{linkedIssues.length}</span>
        </h2>
        {linkedIssues.length === 0 ? (
          <p {...stylex.props(styles.empty)}>{words.noIssues}</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {linkedIssues.map((issue) => (
              <li key={issue.id}>
                <button
                  type="button"
                  aria-label={words.openIssue({ key: issue.key, title: issue.title })}
                  {...stylex.props(styles.card, styles.issueCard)}
                  onClick={() => onOpenIssue?.(issue.id)}
                >
                  <StatusGlyph
                    category={issue.statusCategory}
                    label={issue.statusName === "" ? words.unknownStatus : issue.statusName}
                  />
                  <span {...stylex.props(styles.cardKey)}>{issue.key}</span>
                  <span {...stylex.props(styles.cardTitle)}>{issue.title}</span>
                  {issue.isSpec ? (
                    <span {...stylex.props(styles.specBadge)}>{specWord}</span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {mirror === undefined ? null : (
        <section {...stylex.props(styles.section, styles.sectionRule)}>
          <h2 {...stylex.props(styles.heading)}>{words.mirror}</h2>
          {mirror.path === undefined ? null : (
            <span {...stylex.props(styles.mirrorPath)}>{mirror.path}</span>
          )}
          <span {...stylex.props(styles.mirrorState)}>
            {mirror.active === true ? (
              <span aria-hidden {...stylex.props(styles.statusDot, styles.statusPublished)} />
            ) : null}
            {mirror.label}
          </span>
          {copyText === undefined ? null : (
            <button
              type="button"
              {...stylex.props(styles.copy)}
              onClick={() => {
                if (navigator.clipboard === undefined) {
                  setCopy("failed");
                  return;
                }
                void navigator.clipboard.writeText(copyText).then(
                  () => setCopy("copied"),
                  () => setCopy("failed"),
                );
              }}
            >
              {copy === "copied" ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
              {copy === "copied"
                ? words.copied
                : copy === "failed"
                  ? words.copyFailed
                  : words.copyPath}
            </button>
          )}
        </section>
      )}
    </aside>
  );
}
