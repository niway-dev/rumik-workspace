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
import type { SettingsScope } from "../../../lib/settings/registry";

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
  label: { fontSize: typeScale.ui, fontWeight: 500, lineHeight: 1.45 },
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
  tableBox: { overflowX: "auto" },
  table: { borderCollapse: "collapse", fontSize: typeScale.ui, width: "100%" },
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
    borderBlockStartWidth: "1px",
    color: v5.ink2,
    height: "46px",
    paddingBlock: "4px",
    paddingInline: "16px",
  },
  firstCell: { color: v5.ink, fontWeight: 500 },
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
};

export const DEFAULT_SETTINGS_PAGE_COPY: SettingsPageCopy = {
  scopeDevice: "This device only",
  scopeAccount: "Saved to your account",
  scopeWorkspace: "Everyone in the workspace",
  scopeTeam: (team) => `Everyone in ${team}`,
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

/** Scrolls to, focuses and lights the element whose setting the page was asked to show. */
function useSettingTarget(settingId: string | undefined) {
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
    const control = firstControl(element);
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
  children: ReactNode;
};

export function SettingsGroup({ title, scope, action, bare, children }: SettingsGroupProps) {
  const { copy, teamName } = useContext(SettingsPageContext);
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
      {bare ? children : <div {...stylex.props(styles.card)}>{children}</div>}
    </section>
  );
}

export type SettingsRowProps = {
  /** From the registry, so a search result can land here. */
  settingId?: string;
  label: string;
  hint?: ReactNode;
  /** The id of the control, when it is one a `<label>` can name. */
  htmlFor?: string;
  /** The control, or the read-only value. */
  children?: ReactNode;
};

export function SettingsRow({ settingId, label, hint, htmlFor, children }: SettingsRowProps) {
  const { ref, lit } = useSettingTarget(settingId);
  const Label = htmlFor === undefined ? "span" : "label";
  return (
    <div
      ref={ref}
      data-setting-id={settingId}
      data-highlighted={lit ? "true" : undefined}
      {...stylex.props(styles.row, lit && styles.lit)}
    >
      <div {...stylex.props(styles.rowText)}>
        <Label htmlFor={htmlFor} {...stylex.props(styles.label)}>
          {label}
        </Label>
        {hint ? <span {...stylex.props(styles.hint)}>{hint}</span> : null}
      </div>
      <div {...stylex.props(styles.control)}>{children}</div>
    </div>
  );
}

export type SettingsColumn = {
  key: string;
  /** Empty for a column of actions. */
  header: string;
  width?: string;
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
};

export function SettingsTable({ label, columns, rows, empty, settingId }: SettingsTableProps) {
  const { ref, lit } = useSettingTarget(settingId);
  return (
    <div
      ref={ref}
      data-setting-id={settingId}
      data-highlighted={lit ? "true" : undefined}
      {...stylex.props(styles.card, lit && styles.lit)}
    >
      <div {...stylex.props(styles.tableBox)}>
        <table aria-label={label} {...stylex.props(styles.table)}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.key}
                  scope="col"
                  {...stylex.props(
                    styles.th,
                    column.width !== undefined && styles.thWidth(column.width),
                  )}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                {columns.map((column, index) => (
                  <td
                    key={column.key}
                    {...stylex.props(styles.td, index === 0 && styles.firstCell)}
                  >
                    {row.cells[index]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 && empty ? <p {...stylex.props(styles.empty)}>{empty}</p> : null}
    </div>
  );
}
