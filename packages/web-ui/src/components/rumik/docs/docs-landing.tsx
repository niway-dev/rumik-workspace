import * as stylex from "@stylexjs/stylex";
import { FileText, Link2, Lock, Search, Upload } from "lucide-react";
import { useId } from "react";
import { motion } from "@rumik/tokens/motion.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  docPathLabel,
  docsHome,
  type DocFolderRow,
  type DocRow,
  type ExplorerSection,
} from "@rumik/domain/docs";
import { Button } from "../../ui/button";
import type { DocsTourStart } from "../../../lib/docs-tour";
import { Avatar } from "../avatar";
import { formatLastSynced } from "../sync-footer";
import { DocsTourHero } from "./docs-tour";
import { useUiCopy } from "../../../lib/copy/context";

const rise = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(6px)" },
  to: { opacity: 1, transform: "none" },
});

const reduced = motion.reducedMotion;

const styles = stylex.create({
  // The space above the page is what the window has to spare, up to a cap: once the content no longer
  // fits, it falls to the minimum instead of pushing the first actions out of view.
  scroller: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    height: "100%",
    overflowY: "auto",
  },
  scrollerHome: { gridTemplateRows: "minmax(28px, clamp(28px, 10vh, 84px)) auto 1fr" },
  scrollerZero: { gridTemplateRows: "minmax(28px, clamp(28px, 14vh, 120px)) auto 1fr" },
  page: {
    animationDuration: motion.itemEnter,
    animationName: { default: rise, [reduced]: "none" },
    animationTimingFunction: motion.easeEnter,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gridRowStart: 2,
    marginInline: "auto",
    paddingBlockEnd: "40px",
    paddingInline: "clamp(16px, 5%, 40px)",
    width: "100%",
  },
  home: { gap: "30px", maxWidth: "860px" },
  zero: { gap: "28px", maxWidth: "760px" },
  loading: { color: v5.ink3, fontSize: typeScale.ui, margin: 0, padding: "20px" },
  title: {
    color: v5.ink,
    fontSize: typeScale.h1,
    fontWeight: 600,
    letterSpacing: "-0.028em",
    lineHeight: 1.2,
    margin: 0,
  },
  zeroTitle: { fontSize: typeScale.display },
  intro: { color: v5.ink2, fontSize: typeScale.h3, lineHeight: 1.6, margin: 0, maxWidth: "560px" },
  quiet: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
  block: { display: "flex", flexDirection: "column", gap: "10px" },
  blockHead: { alignItems: "center", display: "flex", gap: "8px", minHeight: "24px" },
  caption: {
    color: v5.ink3,
    flex: "1",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontWeight: 500,
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  button: {
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    cursor: { default: "pointer", ":disabled": "default" },
    fontFamily: "inherit",
    opacity: { default: 1, ":disabled": 0.5 },
    outlineColor: v5.ink3,
    outlineOffset: "1px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    textAlign: "start",
  },
  hero: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.card,
    boxShadow: v5.sheen,
    display: "flex",
    gap: "12px",
    height: "56px",
    paddingInlineEnd: "10px",
    paddingInlineStart: "18px",
    width: "100%",
  },
  heroTitle: {
    color: v5.ink3,
    flex: "1",
    fontSize: "18px",
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  badge: {
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    fontSize: typeScale.caption,
    fontWeight: 600,
    height: "19px",
    lineHeight: "17px",
    minWidth: 0,
    overflow: "hidden",
    paddingInline: "7px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  privateBadge: { backgroundColor: v5.dbadge, borderColor: v5.dline, color: v5.dink },
  scopeBadge: { backgroundColor: v5.chip, borderColor: v5.line2, color: v5.ink2 },
  cta: {
    backgroundColor: v5.cta,
    borderRadius: radii.control,
    color: v5.ctaInk,
    flexShrink: 0,
    fontSize: typeScale.ui,
    fontWeight: 600,
    height: "34px",
    lineHeight: "34px",
    paddingInline: "14px",
    whiteSpace: "nowrap",
  },
  create: { display: "flex", flexDirection: "column", gap: "14px" },
  lead: { display: "flex", flexDirection: "column", gap: "12px" },
  chips: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  dashed: { borderStyle: "dashed" },
  cards: {
    display: "grid",
    gap: "10px",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 240px), 1fr))",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  cell: { display: "flex", minWidth: 0 },
  card: {
    backgroundColor: { default: v5.surf, ":hover": v5.hov },
    borderColor: { default: v5.line, ":hover": v5.line2 },
    borderRadius: radii.card,
    boxShadow: v5.sheen,
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
    padding: "14px",
    width: "100%",
  },
  where: { alignItems: "center", display: "flex", gap: "8px", minWidth: 0 },
  dot: { borderRadius: "50%", flexShrink: 0, height: "7px", width: "7px" },
  privateDot: { backgroundColor: v5.dink },
  liveDot: { backgroundColor: v5.live },
  path: { color: v5.ink3, fontSize: typeScale.small },
  cut: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  cardTitle: { fontSize: typeScale.h3, fontWeight: 600, letterSpacing: "-0.01em" },
  untitled: { color: v5.ink3 },
  time: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    whiteSpace: "nowrap",
  },
  cardTime: { marginBlockStart: "4px" },
  rows: {
    display: "flex",
    flexDirection: "column",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  row: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderColor: v5.line,
    // Longhands: a logical shorthand loses to the base `borderWidth`, leaving side borders.
    borderInlineStartWidth: 0,
    borderInlineEndWidth: 0,
    borderBlockEndWidth: 0,
    borderRadius: 0,
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.ui,
    gap: "8px",
    minHeight: "38px",
    outlineOffset: "-2px",
    paddingInline: "8px",
    width: "100%",
  },
  owner: { display: "flex" },
  rowTitle: { flex: "1" },
  rowPath: { flexShrink: 1, maxWidth: "40%" },
  rowTime: { flexShrink: 0, textAlign: "end", width: "34px" },
  starts: {
    display: "grid",
    gap: "12px",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))",
  },
  start: {
    alignItems: "center",
    backgroundColor: { default: v5.surf, ":hover": v5.hov },
    borderColor: { default: v5.line, ":hover": v5.line2 },
    borderRadius: radii.card,
    boxShadow: v5.sheen,
    display: "flex",
    gap: "14px",
    padding: "18px",
  },
  icon: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    height: "36px",
    justifyContent: "center",
    width: "36px",
  },
  startText: { display: "flex", flexDirection: "column", gap: "3px", minWidth: 0 },
  name: { color: v5.ink, fontSize: typeScale.body, fontWeight: 600 },
  note: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.5, margin: 0 },
  facts: {
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: "1px",
    display: "grid",
    gap: "28px",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))",
    listStyle: "none",
    margin: 0,
    padding: 0,
    paddingBlockStart: "22px",
  },
  fact: { display: "flex", flexDirection: "column", gap: "5px" },
  factName: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: typeScale.ui,
    fontWeight: 500,
    gap: "8px",
  },
  privateFact: { color: v5.dink },
});

/** The slice of `useDocsExplorer` (`@rumik/sync-react`) the view reads. */
export type DocsLandingExplorer =
  /** `unread`: the replica has not answered yet. */
  | { state: "syncing"; unread?: true }
  | {
      state: "ready";
      /** Every scope answered: only then does "no doc" mean there is none. */
      complete: boolean;
      memberId: string;
      sections: ExplorerSection[];
      docs: DocRow[];
      folders: readonly DocFolderRow[];
      teams: readonly { id: string; name: string }[];
    };

export type DocsLandingProps = {
  explorer: DocsLandingExplorer;
  offline: boolean;
  onNewDoc(): void;
  onImport(): void;
  onSearch(): void;
  onOpen(docId: string): void;
  /** Leaves for the docs table; without it there is no `All docs`. */
  onOpenTable?(): void;
  /** The section `onNewDoc` files the doc in (`defaultNewDocSection`). */
  createTarget?: Pick<ExplorerSection, "kind" | "title" | "teamName">;
  /** Names by member id, for the owners under `New from your team`. */
  memberNames?: Readonly<Record<string, string>>;
  /** How the host writes the New menu's shortcut (`N`, `⌘N`); `null` when it has none. */
  newMenuKeys?: string | null;
  /** How the host writes Cmd+K. */
  commandMenuKeys?: string | null;
  /** `useDocsTourStart(...)`; without it the zero state offers no tour. */
  tour?: DocsTourStart;
  /** The clock of the relative times; a host passes one that moves (`useMinuteNow`). */
  now?: number;
};

/** `now`, `20m`, `3h`, `4d`: a team row has no room for more. */
function shortAge(at: number, now: number, justNow: string): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return justNow;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** Where a new doc is filed when that is not the member's private drafts. */
function sharedTarget(
  target: DocsLandingProps["createTarget"],
  workspace: string,
): string | undefined {
  if (target === undefined || target.kind === "drafts") return undefined;
  if (target.kind === "workspace") return workspace;
  return target.teamName ?? target.title;
}

/**
 * What Docs shows while no doc is open: a home to write from, or what Docs is for while there is no
 * doc at all. Every action is the host's own, the one its explorer already runs.
 */
export function DocsLanding(props: DocsLandingProps) {
  const copy = useUiCopy().docs.landing;
  const { explorer } = props;
  // A doc shared with a team has no row of its own here: the trees say whether anything exists.
  const empty =
    explorer.state === "ready" && explorer.sections.every((section) => section.nodes.length === 0);

  if (explorer.state !== "ready" || (empty && !explorer.complete)) {
    // Offline nothing more arrives; a replica not read yet may still hold everything.
    const missing = props.offline && !(explorer.state === "syncing" && explorer.unread);
    return (
      <p role="status" {...stylex.props(styles.loading)}>
        {missing ? copy.notOnDevice : copy.loading}
      </p>
    );
  }

  return (
    <div {...stylex.props(styles.scroller, empty ? styles.scrollerZero : styles.scrollerHome)}>
      {empty ? <Zero {...props} /> : <Home {...props} explorer={explorer} />}
    </div>
  );
}

function Home(props: DocsLandingProps & { explorer: { state: "ready" } }) {
  const copy = useUiCopy().docs.landing;
  const syncCopy = useUiCopy().nav.sync;
  const { explorer, offline, createTarget, newMenuKeys, commandMenuKeys, now = Date.now() } = props;
  const badgeId = useId();
  const reasonId = useId();
  const recentId = useId();
  const teamId = useId();
  const { recent, fromTeam } = docsHome(explorer);
  const shared = sharedTarget(createTarget, copy.workspace);
  const badge =
    createTarget === undefined
      ? null
      : shared === undefined
        ? copy.startsPrivate
        : copy.startsIn({ place: shared });
  const describedBy = [badge === null ? null : badgeId, offline ? reasonId : null]
    .filter((id) => id !== null)
    .join(" ");
  const hint = [
    newMenuKeys ? copy.newMenuKeys({ keys: newMenuKeys }) : null,
    commandMenuKeys ? copy.commandKeys({ keys: commandMenuKeys }) : null,
  ].filter((part) => part !== null);
  const path = (doc: DocRow) => docPathLabel(doc, explorer.teams, explorer.folders);
  const title = (doc: DocRow, style: stylex.StyleXStyles) => (
    <span {...stylex.props(style, styles.cut, doc.title === "" && styles.untitled)}>
      {doc.title || copy.untitled}
    </span>
  );

  return (
    <div {...stylex.props(styles.page, styles.home)}>
      <div {...stylex.props(styles.create)}>
        <h1 {...stylex.props(styles.title)}>{copy.prompt}</h1>
        <button
          type="button"
          aria-label={copy.newDoc}
          aria-describedby={describedBy || undefined}
          disabled={offline}
          onClick={props.onNewDoc}
          {...stylex.props(styles.button, styles.hero)}
        >
          <span {...stylex.props(styles.heroTitle)}>{copy.untitled}</span>
          {badge === null ? null : (
            <span
              id={badgeId}
              {...stylex.props(
                styles.badge,
                shared === undefined ? styles.privateBadge : styles.scopeBadge,
              )}
            >
              {badge}
            </span>
          )}
          <span {...stylex.props(styles.cta)}>{copy.newDoc}</span>
        </button>
        <div {...stylex.props(styles.chips)}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            style={styles.dashed}
            aria-describedby={offline ? reasonId : undefined}
            disabled={offline}
            onClick={props.onImport}
          >
            <Upload size={12} aria-hidden />
            {copy.importMarkdown}
          </Button>
          <Button type="button" variant="secondary" size="sm" onClick={props.onSearch}>
            <Search size={12} aria-hidden />
            {copy.searchDocs}
          </Button>
          {hint.length === 0 ? null : <p {...stylex.props(styles.quiet)}>{hint.join(" · ")}</p>}
        </div>
        {offline ? (
          <p id={reasonId} {...stylex.props(styles.quiet)}>
            {copy.offlineReason}
          </p>
        ) : null}
      </div>
      {recent.length === 0 ? null : (
        <section {...stylex.props(styles.block)}>
          <div {...stylex.props(styles.blockHead)}>
            <h2 id={recentId} {...stylex.props(styles.caption)}>
              {copy.pickUp}
            </h2>
            {props.onOpenTable === undefined ? null : (
              <Button type="button" variant="ghost" size="xs" onClick={props.onOpenTable}>
                {copy.allDocs}
              </Button>
            )}
          </div>
          <ul aria-labelledby={recentId} {...stylex.props(styles.cards)}>
            {recent.map((doc) => (
              <li key={doc.id} {...stylex.props(styles.cell)}>
                <button
                  type="button"
                  onClick={() => props.onOpen(doc.id)}
                  {...stylex.props(styles.button, styles.card)}
                >
                  <span {...stylex.props(styles.where)}>
                    <span
                      aria-hidden
                      {...stylex.props(
                        styles.dot,
                        doc.scopeKey.startsWith("user:") ? styles.privateDot : styles.liveDot,
                      )}
                    />
                    <span {...stylex.props(styles.path, styles.cut)}>{path(doc)}</span>
                  </span>
                  {title(doc, styles.cardTitle)}
                  {doc.updatedAt === undefined ? null : (
                    <span {...stylex.props(styles.time, styles.cardTime)}>
                      {copy.edited({ when: formatLastSynced(doc.updatedAt, now, syncCopy) })}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {fromTeam.length === 0 ? null : (
        <section {...stylex.props(styles.block)}>
          <div {...stylex.props(styles.blockHead)}>
            <h2 id={teamId} {...stylex.props(styles.caption)}>
              {copy.newFromTeam}
            </h2>
          </div>
          <ul aria-labelledby={teamId} {...stylex.props(styles.rows)}>
            {fromTeam.map((doc) => {
              const owner = props.memberNames?.[doc.ownerMemberId]?.trim() ?? "";
              const where = path(doc);
              const age = shortAge(doc.publishedAt!, now, copy.shortNow);
              return (
                <li key={doc.id}>
                  <button
                    type="button"
                    aria-label={[
                      doc.title || copy.untitled,
                      owner && copy.by({ name: owner }),
                      where,
                      age,
                    ]
                      .filter(Boolean)
                      .join(", ")}
                    onClick={() => props.onOpen(doc.id)}
                    {...stylex.props(styles.button, styles.row)}
                  >
                    <span aria-hidden {...stylex.props(styles.owner)}>
                      <Avatar name={owner} blank="" />
                    </span>
                    {title(doc, styles.rowTitle)}
                    <span {...stylex.props(styles.path, styles.cut, styles.rowPath)}>{where}</span>
                    <span {...stylex.props(styles.time, styles.rowTime)}>{age}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

function Zero(props: DocsLandingProps) {
  const copy = useUiCopy().docs.landing;
  const { offline } = props;
  const reasonId = useId();
  const shared = sharedTarget(props.createTarget, copy.workspace);
  const starts =
    props.createTarget === undefined
      ? ""
      : shared === undefined
        ? ` ${copy.everyPrivate}`
        : ` ${copy.filedIn({ place: shared })}`;
  const cards = [
    {
      name: copy.blank,
      note: copy.blankNote,
      Icon: FileText,
      run: props.onNewDoc,
    },
    { name: copy.importMarkdown, note: copy.importNote, Icon: Upload, run: props.onImport },
  ];
  const facts = [
    {
      name: shared === undefined ? copy.privateUntil : copy.privateDrafts,
      note: copy.draftsNote,
      Icon: Lock,
      style: styles.privateFact,
    },
    {
      name: copy.linked,
      note: copy.linkedNote,
      Icon: Link2,
    },
    {
      name: copy.yoursMd,
      note: copy.yoursMdNote,
      Icon: FileText,
    },
  ];

  return (
    <div {...stylex.props(styles.page, styles.zero)}>
      <div {...stylex.props(styles.lead)}>
        <p {...stylex.props(styles.caption)}>{copy.docs}</p>
        <h1 {...stylex.props(styles.title, styles.zeroTitle)}>{copy.writeFirst}</h1>
        <p {...stylex.props(styles.intro)}>
          {copy.intro}
          {starts}
        </p>
      </div>
      {props.tour === undefined ? null : (
        <DocsTourHero tour={props.tour} offline={offline} reasonId={reasonId} />
      )}
      <div {...stylex.props(styles.block)}>
        <p {...stylex.props(styles.caption)}>
          {props.tour === undefined ? copy.startFrom : copy.orStartFrom}
        </p>
        <div {...stylex.props(styles.starts)}>
          {cards.map(({ name, note, Icon, run }) => (
            <button
              key={name}
              type="button"
              aria-describedby={offline ? reasonId : undefined}
              disabled={offline}
              onClick={run}
              {...stylex.props(styles.button, styles.start)}
            >
              <span {...stylex.props(styles.icon)}>
                <Icon size={16} aria-hidden />
              </span>
              <span {...stylex.props(styles.startText)}>
                <span {...stylex.props(styles.name)}>{name}</span>
                <span {...stylex.props(styles.note)}>{note}</span>
              </span>
            </button>
          ))}
        </div>
        {offline ? (
          <p id={reasonId} {...stylex.props(styles.quiet)}>
            {copy.offlineReason}
          </p>
        ) : null}
      </div>
      <ul {...stylex.props(styles.facts)}>
        {facts.map(({ name, note, Icon, style }) => (
          <li key={name} {...stylex.props(styles.fact)}>
            <span {...stylex.props(styles.factName, style)}>
              <Icon size={14} aria-hidden />
              {name}
            </span>
            <p {...stylex.props(styles.note)}>{note}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
