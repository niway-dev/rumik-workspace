/**
 * One Settings page: its title, groups of rows (label and hint on the left, the control on the
 * right) and tables. It draws no control of its own. The row a search result points at scrolls
 * into view, takes focus on its control and stays lit for a moment.
 */
import * as stylex from "@stylexjs/stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Monitor, User, Users } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { settingDefaults, type SettingsScope } from "../../../lib/settings/registry";

/** How long the row a search result points at stays lit. */
export const SETTING_HIGHLIGHT_MS = 2000;

const phone = "@media (max-width: 820px)";
const reduced = motion.reducedMotion;

const styles = stylex.create({
  root: {
    color: v5.ink,
    flex: "1 1 auto",
    fontFamily: v5.fontUi,
    minHeight: 0,
    minWidth: 0,
    overflowY: "auto",
  },
  column: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "28px",
    marginInline: "auto",
    maxWidth: "800px",
    paddingBlockEnd: { default: "64px", [phone]: "48px" },
    paddingBlockStart: { default: "36px", [phone]: "24px" },
    paddingInline: { default: "40px", [phone]: "16px" },
    width: "100%",
  },
  header: {
    alignItems: "flex-end",
    display: "flex",
    flexWrap: "wrap",
    gap: "12px 24px",
    justifyContent: "space-between",
  },
  heading: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  crumb: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  title: {
    fontSize: typeScale.h2,
    fontWeight: 600,
    letterSpacing: "-0.018em",
    lineHeight: 1.25,
    margin: 0,
  },
  description: { color: v5.ink2, fontSize: typeScale.ui, lineHeight: 1.5, margin: 0 },
  group: { display: "flex", flexDirection: "column", gap: "12px" },
  groupHead: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "4px 10px" },
  groupTitle: { fontSize: typeScale.ui, fontWeight: 600, lineHeight: 1.45, margin: 0 },
  scope: {
    alignItems: "center",
    color: v5.ink3,
    display: "inline-flex",
    fontSize: typeScale.small,
    gap: "5px",
  },
  groupAction: { marginInlineStart: "auto" },
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
  },
  row: {
    alignItems: "center",
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: { ":first-child": 0, default: "1px" },
    boxSizing: "border-box",
    display: "flex",
    flexWrap: { default: "nowrap", [phone]: "wrap" },
    gap: "12px 24px",
    justifyContent: "space-between",
    minHeight: "52px",
    paddingBlock: "10px",
    paddingInline: "16px",
    transitionDuration: { default: motion.itemEnter, [reduced]: motion.reducedEnter },
    transitionProperty: "background-color, box-shadow",
  },
  lit: {
    backgroundColor: v5Accent.accSoft,
    borderRadius: radii.control,
    boxShadow: `inset 0 0 0 1px ${v5Accent.acc}`,
  },
  rowText: {
    display: "flex",
    flex: { default: "1 1 auto", [phone]: "1 1 200px" },
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  rowStart: {
    alignItems: "center",
    display: "flex",
    flex: { default: "1 1 auto", [phone]: "1 1 200px" },
    gap: "12px",
    minWidth: 0,
  },
  label: { fontSize: typeScale.ui, fontWeight: 500, lineHeight: 1.45, overflowWrap: "anywhere" },
  hint: { color: v5.ink2, fontSize: typeScale.label, lineHeight: 1.45 },
  control: {
    alignItems: "center",
    display: "flex",
    flexShrink: { default: 0, [phone]: 1 },
    flexWrap: "wrap",
    fontSize: typeScale.ui,
    gap: "8px",
    justifyContent: { default: "flex-end", [phone]: "flex-start" },
    maxWidth: { default: "60%", [phone]: "100%" },
    minWidth: 0,
  },
  // On a phone each table row stacks: the first cell takes the line, the others wrap under it, each
  // named by its column. The column headers stay for a screen reader.
  tableBox: { overflowX: "auto", position: "relative" },
  table: {
    borderCollapse: "collapse",
    display: { default: null, [phone]: "block" },
    fontSize: typeScale.ui,
    width: "100%",
  },
  thead: {
    clipPath: { default: null, [phone]: "inset(50%)" },
    height: { default: null, [phone]: "1px" },
    overflow: { default: null, [phone]: "hidden" },
    position: { default: null, [phone]: "absolute" },
    width: { default: null, [phone]: "1px" },
  },
  tbody: { display: { default: null, [phone]: "block" } },
  tr: {
    alignItems: { default: null, [phone]: "center" },
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: { default: 0, [phone]: "1px" },
    display: { default: null, [phone]: "flex" },
    flexWrap: { default: null, [phone]: "wrap" },
    gap: { default: null, [phone]: "8px 16px" },
    paddingBlock: { default: null, [phone]: "10px" },
    paddingInline: { default: null, [phone]: "16px" },
  },
  trFirst: { borderBlockStartWidth: 0 },
  th: {
    color: v5.ink3,
    fontSize: typeScale.small,
    fontWeight: 500,
    height: "34px",
    paddingBlock: 0,
    paddingInline: "16px",
    textAlign: "start",
    whiteSpace: "nowrap",
  },
  thWidth: (width: string) => ({ width }),
  td: {
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: { default: "1px", [phone]: 0 },
    alignItems: { default: null, [phone]: "center" },
    color: v5.ink2,
    display: { default: null, [phone]: "flex" },
    height: { default: "46px", [phone]: "auto" },
    paddingBlock: { default: "4px", [phone]: 0 },
    paddingInline: { default: "16px", [phone]: 0 },
  },
  firstCell: { color: v5.ink, flexBasis: { default: null, [phone]: "100%" }, fontWeight: 500 },
  // With a column of actions, those stay on the first line, at its end.
  besideActions: { flexBasis: { default: null, [phone]: "calc(100% - 56px)" } },
  // Room for an action that is a word ("Revoke"), not an icon.
  besideWideActions: { flexBasis: { default: null, [phone]: "calc(100% - 112px)" } },
  actionsCell: { marginInlineStart: { default: null, [phone]: "auto" } },
  belowActions: { order: { default: null, [phone]: 1 } },
  namedCell: {
    "::before": {
      color: v5.ink3,
      content: { default: null, [phone]: "attr(data-label)" },
      fontSize: typeScale.small,
      marginInlineEnd: { default: null, [phone]: "6px" },
    },
  },
  visuallyHidden: {
    clipPath: "inset(50%)",
    height: "1px",
    overflow: "hidden",
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  empty: {
    borderBlockStartColor: v5.line,
    borderBlockStartStyle: "solid",
    borderBlockStartWidth: "1px",
    color: v5.ink2,
    fontSize: typeScale.label,
    margin: 0,
    paddingBlock: "14px",
    paddingInline: "16px",
  },
});

export type SettingsPageCopy = {
  scopeDevice: string;
  scopeAccount: string;
  scopeWorkspace: string;
  scopeTeam(team: string): string;
  /** A setting's label and hint, for a view that draws its own row. */
  setting(id: string): { label: string; hint: string };
};

export const DEFAULT_SETTINGS_PAGE_COPY: SettingsPageCopy = {
  scopeDevice: "This device only",
  scopeAccount: "Saved to your account",
  scopeWorkspace: "Everyone in the workspace",
  scopeTeam: (team) => `Everyone in ${team}`,
  setting: settingDefaults,
};

type PageContext = {
  target: string | null;
  targetKey: unknown;
  teamName: string;
  copy: SettingsPageCopy;
};

const SettingsPageContext = createContext<PageContext>({
  target: null,
  targetKey: undefined,
  teamName: "",
  copy: DEFAULT_SETTINGS_PAGE_COPY,
});

/** The page's words for a setting, in the app's language. */
export function useSettingText(): SettingsPageCopy["setting"] {
  return useContext(SettingsPageContext).copy.setting;
}

const FOCUSABLE = "input, select, textarea, button, a[href], [tabindex]";

function firstControl(root: HTMLElement): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
    (element) =>
      // A radio group is entered on its chosen option, which may not be its tab stop yet on the
      // first paint.
      (element.tabIndex >= 0 || element.matches("[role='radio'][aria-checked='true']")) &&
      !element.matches(":disabled, [aria-disabled='true'], [aria-hidden='true']"),
  );
}

/**
 * Scrolls to, focuses and lights the element whose setting the page was asked to show. With
 * `focusSelf` the element takes focus, not its first control: for a list whose first control
 * destroys something, so that an Enter right after a search does nothing.
 */
function useSettingTarget(settingId: string | undefined, focusSelf = false) {
  const { target, targetKey } = useContext(SettingsPageContext);
  const ref = useRef<HTMLDivElement>(null);
  const isTarget = settingId !== undefined && settingId === target;
  const [lit, setLit] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!isTarget || element === null) return;
    setLit(true);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    element.scrollIntoView?.({ block: "center", behavior: still ? "auto" : "smooth" });
    const control = focusSelf ? undefined : firstControl(element);
    // A read-only row has nothing to focus, so the row takes it and the reader is still there.
    if (control === undefined) element.tabIndex = -1;
    (control ?? element).focus({ preventScroll: true });
    const timer = setTimeout(() => setLit(false), SETTING_HIGHLIGHT_MS);
    return () => {
      clearTimeout(timer);
      setLit(false);
    };
  }, [isTarget, targetKey]);

  return { ref, lit };
}

export type SettingsPageProps = {
  title: string;
  description?: ReactNode;
  /** Above the title, outermost first: the team of a team page. */
  crumb?: readonly string[];
  /** Beside the title. */
  action?: ReactNode;
  /** The `settingId` to scroll to and light, from a search result or the address. */
  target?: string | null;
  /** Change it to light the same target again. */
  targetKey?: unknown;
  /** Named by a `team` group's scope line. */
  teamName?: string;
  copy?: Partial<SettingsPageCopy>;
  children: ReactNode;
};

export function SettingsPage({
  title,
  description,
  crumb,
  action,
  target = null,
  targetKey,
  teamName = "",
  copy,
  children,
}: SettingsPageProps) {
  return (
    <SettingsPageContext.Provider
      value={{ target, targetKey, teamName, copy: { ...DEFAULT_SETTINGS_PAGE_COPY, ...copy } }}
    >
      <div {...stylex.props(styles.root)}>
        <div {...stylex.props(styles.column)}>
          <header {...stylex.props(styles.header)}>
            <div {...stylex.props(styles.heading)}>
              {crumb?.length ? <p {...stylex.props(styles.crumb)}>{crumb.join(" › ")}</p> : null}
              <h1 {...stylex.props(styles.title)}>{title}</h1>
              {description ? <p {...stylex.props(styles.description)}>{description}</p> : null}
            </div>
            {action}
          </header>
          {children}
        </div>
      </div>
    </SettingsPageContext.Provider>
  );
}

const SCOPE_ICONS = { device: Monitor, account: User, workspace: Users, team: Users };

export type SettingsGroupProps = {
  title: string;
  /** Who the group's values apply to, said beside the title. */
  scope?: SettingsScope;
  /** At the far end of the heading: "Invite people", "New label". */
  action?: ReactNode;
  /** No card around the children: a `SettingsTable` or a view that draws its own. */
  bare?: boolean;
  /** From the registry, for a group that is itself the setting: a search result lights its card. */
  settingId?: string;
  children: ReactNode;
};

export function SettingsGroup({
  title,
  scope,
  action,
  bare,
  settingId,
  children,
}: SettingsGroupProps) {
  const { copy, teamName } = useContext(SettingsPageContext);
  const { ref, lit } = useSettingTarget(settingId, true);
  const ScopeIcon = scope === undefined ? null : SCOPE_ICONS[scope];
  const scopeText =
    scope === "device"
      ? copy.scopeDevice
      : scope === "account"
        ? copy.scopeAccount
        : scope === "workspace"
          ? copy.scopeWorkspace
          : scope === "team"
            ? copy.scopeTeam(teamName)
            : null;
  return (
    <section {...stylex.props(styles.group)}>
      <div {...stylex.props(styles.groupHead)}>
        <h2 {...stylex.props(styles.groupTitle)}>{title}</h2>
        {ScopeIcon === null ? null : (
          <span {...stylex.props(styles.scope)}>
            <ScopeIcon size={12} aria-hidden />
            {scopeText}
          </span>
        )}
        {action ? <div {...stylex.props(styles.groupAction)}>{action}</div> : null}
      </div>
      {bare && settingId === undefined ? (
        children
      ) : (
        <div
          ref={ref}
          data-setting-id={settingId}
          data-highlighted={lit ? "true" : undefined}
          {...stylex.props(!bare && styles.card, lit && styles.lit)}
        >
          {children}
        </div>
      )}
    </section>
  );
}

export type SettingsRowProps = {
  /** From the registry, so a search result can land here. */
  settingId?: string;
  label: string;
  hint?: ReactNode;
  /** A mark before the name: a status glyph, a label's color. */
  leading?: ReactNode;
  /** The id of the control, when it is one a `<label>` can name. */
  htmlFor?: string;
  /** The control, or the read-only value. */
  children?: ReactNode;
};

export function SettingsRow({
  settingId,
  label,
  hint,
  leading,
  htmlFor,
  children,
}: SettingsRowProps) {
  const { ref, lit } = useSettingTarget(settingId);
  const Label = htmlFor === undefined ? "span" : "label";
  const text = (
    <div {...stylex.props(styles.rowText)}>
      <Label htmlFor={htmlFor} {...stylex.props(styles.label)}>
        {label}
      </Label>
      {hint ? <span {...stylex.props(styles.hint)}>{hint}</span> : null}
    </div>
  );
  return (
    <div
      ref={ref}
      data-setting-id={settingId}
      data-highlighted={lit ? "true" : undefined}
      {...stylex.props(styles.row, lit && styles.lit)}
    >
      {leading === undefined ? (
        text
      ) : (
        <div {...stylex.props(styles.rowStart)}>
          {leading}
          {text}
        </div>
      )}
      <div {...stylex.props(styles.control)}>{children}</div>
    </div>
  );
}

export type SettingsColumn = {
  key: string;
  /** Empty for a column of actions. */
  header: string;
  width?: string;
  /** Say the header to a screen reader only: a column of actions. */
  hideHeader?: boolean;
};

export type SettingsTableProps = {
  /** Names the table for a screen reader. */
  label: string;
  columns: readonly SettingsColumn[];
  /** One cell per column, in order. */
  rows: readonly { id: string; cells: readonly ReactNode[] }[];
  /** Said under the header when there are no rows. */
  empty?: ReactNode;
  settingId?: string;
  /** No card of its own: the table sits inside one. */
  bare?: boolean;
  /** The actions are words, not an icon: a phone's first line keeps more room for them. */
  wideActions?: boolean;
};

export function SettingsTable({
  label,
  columns,
  rows,
  empty,
  settingId,
  bare,
  wideActions,
}: SettingsTableProps) {
  const { ref, lit } = useSettingTarget(settingId);
  const actions = columns.length > 1 && columns.at(-1)?.hideHeader === true;
  return (
    <div
      ref={ref}
      data-setting-id={settingId}
      data-highlighted={lit ? "true" : undefined}
      {...stylex.props(!bare && styles.card, lit && styles.lit)}
    >
      <div {...stylex.props(styles.tableBox)}>
        <table role="table" aria-label={label} {...stylex.props(styles.table)}>
          <thead role="rowgroup" {...stylex.props(styles.thead)}>
            <tr role="row">
              {columns.map((column) => (
                <th
                  key={column.key}
                  role="columnheader"
                  scope="col"
                  {...stylex.props(
                    styles.th,
                    column.width !== undefined && styles.thWidth(column.width),
                  )}
                >
                  {column.hideHeader ? (
                    <span {...stylex.props(styles.visuallyHidden)}>{column.header}</span>
                  ) : (
                    column.header
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup" {...stylex.props(styles.tbody)}>
            {rows.map((row, rowIndex) => (
              <tr
                key={row.id}
                role="row"
                {...stylex.props(styles.tr, rowIndex === 0 && styles.trFirst)}
              >
                {columns.map((column, index) => {
                  const name = index === 0 || column.hideHeader ? "" : column.header;
                  return (
                    <td
                      key={column.key}
                      role="cell"
                      data-label={name === "" ? undefined : name}
                      {...stylex.props(
                        styles.td,
                        name !== "" && styles.namedCell,
                        index === 0 && styles.firstCell,
                        actions && index === 0 && styles.besideActions,
                        actions && wideActions && index === 0 && styles.besideWideActions,
                        actions && index === columns.length - 1 && styles.actionsCell,
                        actions && index > 0 && index < columns.length - 1 && styles.belowActions,
                      )}
                    >
                      {row.cells[index]}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 && empty ? <p {...stylex.props(styles.empty)}>{empty}</p> : null}
    </div>
  );
}
