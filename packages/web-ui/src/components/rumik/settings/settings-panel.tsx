/**
 * The Settings sidebar, drawn in the area panel's `settings` slot: a title, a search that finds
 * single settings, the pages by group and one disclosure per team. While there is a query the
 * results replace the groups; focus stays in the field and the arrows move the active result.
 */
import { useRender } from "@base-ui/react/use-render";
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { ChevronDown, ChevronRight, ExternalLink, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type {
  SettingsTarget,
  VisibleSettings,
  VisibleSettingsPage,
  VisibleSettingsTeam,
} from "../../../lib/settings/registry";
import { searchSettings, type SettingsSearchResult } from "../../../lib/settings/search";
import { isShortcutSuppressed } from "../../../lib/shortcuts/guard";
import { currentOs, matchesShortcut } from "../../../lib/shortcuts/registry";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { SidebarItem, type SidebarItemProps } from "../sidebar-item";
import { Keycap } from "./keycap";
import { SETTINGS_ICONS } from "./settings-icons";

const styles = stylex.create({
  root: {
    color: v5.ink,
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    minHeight: 0,
  },
  title: {
    fontSize: typeScale.h3,
    fontWeight: 600,
    letterSpacing: "-0.01em",
    margin: 0,
    paddingBlock: "14px 10px",
    paddingInline: "16px",
  },
  find: { marginBlockEnd: "10px", marginInline: "12px", position: "relative" },
  findInput: { paddingInlineEnd: "34px", paddingInlineStart: "31px" },
  findIcon: {
    color: v5.ink3,
    insetBlockStart: "9px",
    insetInlineStart: "10px",
    pointerEvents: "none",
    position: "absolute",
  },
  findEnd: { display: "flex", insetBlockStart: "6px", insetInlineEnd: "6px", position: "absolute" },
  clear: { height: "20px", width: "20px" },
  body: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "14px",
    minHeight: 0,
    overflowY: "auto",
    paddingBlock: "2px 12px",
    paddingInline: "8px",
  },
  nav: { display: "flex", flexDirection: "column", gap: "14px" },
  section: { display: "flex", flexDirection: "column", gap: "1px" },
  caption: {
    color: v5.ink3,
    fontSize: typeScale.small,
    fontWeight: 500,
    margin: 0,
    paddingBlockEnd: "4px",
    paddingInline: "8px",
  },
  teamRow: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "9px",
    minHeight: "28px",
    paddingInline: "8px",
    textAlign: "left",
    width: "100%",
  },
  teamMark: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderRadius: radii.chip,
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontWeight: 500,
    height: "18px",
    justifyContent: "center",
    marginInlineStart: "-2px",
    width: "18px",
  },
  teamName: {
    flex: "1 1 auto",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  chevron: { color: v5.ink3, flexShrink: 0 },
  external: { color: v5.ink3, flexShrink: 0 },
  summary: { marginBlockEnd: "-10px" },
  keys: {
    display: "flex",
    gap: "4px",
    justifyContent: "flex-end",
    paddingBlock: "8px",
    paddingInline: "14px",
  },
  results: { display: "flex", flexDirection: "column", gap: "2px" },
  result: {
    alignItems: "flex-start",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: "transparent",
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "10px",
    paddingBlock: "7px",
    paddingInline: "8px",
    textAlign: "left",
    textDecoration: "none",
    width: "100%",
  },
  resultActive: { backgroundColor: v5Accent.accSoft, borderColor: v5Accent.acc },
  resultIcon: { color: v5.ink3, display: "inline-flex", flexShrink: 0, marginBlockStart: "2px" },
  resultText: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "1px",
    minWidth: 0,
  },
  match: { color: v5Accent.acc, fontWeight: 600 },
  crumb: { color: v5.ink2, fontSize: typeScale.small },
  empty: {
    alignItems: "flex-start",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    paddingBlock: "4px",
    paddingInline: "8px",
  },
  emptyHint: {
    color: v5.ink2,
    fontSize: typeScale.label,
    lineHeight: 1.5,
    margin: 0,
  },
});

export type SettingsPanelCopy = {
  title: string;
  search: string;
  clearSearch: string;
  results(count: number): string;
  noMatch(query: string): string;
  noMatchHint: string;
  showAll: string;
  opensBrowser: string;
};

export const DEFAULT_SETTINGS_PANEL_COPY: SettingsPanelCopy = {
  title: "Settings",
  search: "Search settings",
  clearSearch: "Clear search",
  results: (count) => `${count} ${count === 1 ? "result" : "results"}`,
  noMatch: (query) => `No settings match “${query}”`,
  noMatchHint: "Try a shorter word, or browse all settings.",
  showAll: "Show all settings",
  opensBrowser: "Opens in your browser",
};

/** How a row reaches its place in one app: a route link, a tab, or a plain click. */
export type SettingsResolver = (
  target: SettingsTarget,
) => Pick<SidebarItemProps, "href" | "onClick" | "onAuxClick" | "render">;

export type SettingsPanelProps = {
  /** From `visibleSettings`. */
  visible: VisibleSettings;
  /** The page on screen, or `null`. */
  current: Pick<SettingsTarget, "page" | "teamId"> | null;
  resolve: SettingsResolver;
  /** The app's reason for `/` to stand down, beyond typing and dialogs (a shortcut capture). */
  isShortcutBlocked?: () => boolean;
  copy?: Partial<SettingsPanelCopy>;
};

function highlighted(label: string, matches: SettingsSearchResult["matches"]): ReactNode[] {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [start, end] of matches) {
    parts.push(
      label.slice(from, start),
      <b key={start} {...stylex.props(styles.match)}>
        {label.slice(start, end)}
      </b>,
    );
    from = end;
  }
  parts.push(label.slice(from));
  return parts;
}

function OpensBrowser({ label }: { label: string }) {
  return (
    <ExternalLink size={12} role="img" aria-label={label} {...stylex.props(styles.external)} />
  );
}

function ResultRow({
  id,
  result,
  active,
  resolve,
  opensBrowser,
}: {
  id: string;
  result: SettingsSearchResult;
  active: boolean;
  resolve: SettingsResolver;
  opensBrowser: string;
}) {
  const { href, onClick, onAuxClick, render } = resolve(result.target);
  const styleProps = stylex.props(styles.result, active && styles.resultActive);
  return useRender({
    defaultTagName: href ? "a" : "button",
    render,
    props: {
      id,
      role: "option",
      "aria-selected": active,
      // The arrows move through the results while focus stays in the field.
      tabIndex: -1,
      onMouseDown: (event: { preventDefault(): void }) => event.preventDefault(),
      ...(href ? { href } : {}),
      ...(!href && !render ? { type: "button" as const } : {}),
      onClick,
      onAuxClick,
      className: styleProps.className,
      style: styleProps.style,
      children: (
        <>
          <span aria-hidden {...stylex.props(styles.resultIcon)}>
            {SETTINGS_ICONS[result.icon]}
          </span>
          <span {...stylex.props(styles.resultText)}>
            <span>{highlighted(result.label, result.matches)}</span>
            <span {...stylex.props(styles.crumb)}>{result.crumb.join(" › ")}</span>
          </span>
          {result.opensBrowser ? <OpensBrowser label={opensBrowser} /> : null}
        </>
      ),
    },
  });
}

export function SettingsPanel({
  visible,
  current,
  resolve,
  isShortcutBlocked,
  copy: overrides,
}: SettingsPanelProps) {
  const copy = { ...DEFAULT_SETTINGS_PANEL_COPY, ...overrides };
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const currentTeam = current?.teamId;
  // From the first paint, or the current team's pages would pop in under it.
  const [openTeams, setOpenTeams] = useState<Readonly<Record<string, boolean>>>(() =>
    currentTeam === undefined ? {} : { [currentTeam]: true },
  );

  // Navigating to another team's page opens that team, whatever was closed before.
  useEffect(() => {
    if (currentTeam !== undefined) setOpenTeams((open) => ({ ...open, [currentTeam]: true }));
  }, [currentTeam]);

  const blocked = useRef(isShortcutBlocked);
  blocked.current = isShortcutBlocked;
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (!matchesShortcut("searchSettings", event, { app: "web", os: currentOs() })) return;
      const isBlocked = () => blocked.current?.() === true;
      if (isShortcutSuppressed(event, document, true, { blocked: isBlocked })) return;
      event.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const searching = query.trim() !== "";
  const results = searching ? searchSettings(query, visible) : [];
  const active = Math.min(selected, results.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  useEffect(() => {
    list.current?.children[active]?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const search = (value: string) => {
    setQuery(value);
    setSelected(0);
  };
  const reset = () => {
    search("");
    input.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (results.length === 0) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setSelected((active + step + results.length) % results.length);
    } else if (event.key === "Enter") {
      const row = list.current?.children[active];
      if (!(row instanceof HTMLElement)) return;
      event.preventDefault();
      row.click();
    } else if (event.key === "Escape") {
      // The field owns Escape: clearing it must not also close what is behind.
      event.preventDefault();
      event.stopPropagation();
      if (query === "") input.current?.blur();
      else search("");
    }
  };

  const pageRow = (page: VisibleSettingsPage, team: VisibleSettingsTeam | null) => (
    <SidebarItem
      key={page.id}
      label={page.title}
      icon={SETTINGS_ICONS[page.icon]}
      level={team === null ? 0 : 1}
      quiet
      selected={current?.page === page.id && current.teamId === team?.id}
      trailing={page.opensBrowser ? <OpensBrowser label={copy.opensBrowser} /> : undefined}
      {...resolve({ page: page.id, ...(team === null ? {} : { teamId: team.id }) })}
    />
  );

  return (
    <div {...stylex.props(styles.root)}>
      <h2 {...stylex.props(styles.title)}>{copy.title}</h2>
      <div {...stylex.props(styles.find)}>
        <Search size={14} aria-hidden {...stylex.props(styles.findIcon)} />
        <Input
          ref={input}
          role="combobox"
          aria-label={copy.search}
          aria-expanded={results.length > 0}
          aria-controls={results.length > 0 ? listId : undefined}
          aria-activedescendant={results.length > 0 ? optionId(active) : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder={copy.search}
          value={query}
          onChange={(event) => search(event.target.value)}
          onKeyDown={onKeyDown}
          style={styles.findInput}
        />
        <span {...stylex.props(styles.findEnd)}>
          {query === "" ? (
            <Keycap>/</Keycap>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={copy.clearSearch}
              style={styles.clear}
              onClick={reset}
            >
              <X size={12} aria-hidden />
            </Button>
          )}
        </span>
      </div>

      <div {...stylex.props(styles.body)}>
        {!searching ? (
          <nav aria-label={copy.title} {...stylex.props(styles.nav)}>
            {(["account", "features", "workspace"] as const).map((group) => {
              const pages = visible.pages.filter((page) => page.group === group);
              if (pages.length === 0) return null;
              return (
                <div key={group} {...stylex.props(styles.section)}>
                  <p {...stylex.props(styles.caption)}>{visible.groups[group]}</p>
                  {pages.map((page) => pageRow(page, null))}
                </div>
              );
            })}
            {visible.teams.length === 0 ? null : (
              <div {...stylex.props(styles.section)}>
                <p {...stylex.props(styles.caption)}>{visible.groups.team}</p>
                {visible.teams.map((team) => {
                  const open = openTeams[team.id] === true;
                  return (
                    <div key={team.id} {...stylex.props(styles.section)}>
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => setOpenTeams((all) => ({ ...all, [team.id]: !open }))}
                        {...stylex.props(styles.teamRow)}
                      >
                        <span aria-hidden {...stylex.props(styles.teamMark)}>
                          {team.name.slice(0, 1).toUpperCase()}
                        </span>
                        <span {...stylex.props(styles.teamName)}>{team.name}</span>
                        {open ? (
                          <ChevronDown size={12} aria-hidden {...stylex.props(styles.chevron)} />
                        ) : (
                          <ChevronRight size={12} aria-hidden {...stylex.props(styles.chevron)} />
                        )}
                      </button>
                      {open ? team.pages.map((page) => pageRow(page, team)) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </nav>
        ) : results.length > 0 ? (
          <>
            <p role="status" {...stylex.props(styles.caption, styles.summary)}>
              {copy.results(results.length)}
            </p>
            <div
              ref={list}
              id={listId}
              role="listbox"
              aria-label={copy.search}
              {...stylex.props(styles.results)}
            >
              {results.map((result, index) => (
                <ResultRow
                  key={result.key}
                  id={optionId(index)}
                  result={result}
                  active={index === active}
                  resolve={resolve}
                  opensBrowser={copy.opensBrowser}
                />
              ))}
            </div>
          </>
        ) : (
          <div>
            <p role="status" {...stylex.props(styles.caption)}>
              {copy.noMatch(query.trim())}
            </p>
            <div {...stylex.props(styles.empty)}>
              <p {...stylex.props(styles.emptyHint)}>{copy.noMatchHint}</p>
              <Button type="button" variant="outline" size="sm" onClick={reset}>
                {copy.showAll}
              </Button>
            </div>
          </div>
        )}
      </div>
      {results.length > 0 ? (
        <div aria-hidden {...stylex.props(styles.keys)}>
          <Keycap>↑↓</Keycap>
          <Keycap>↵</Keycap>
        </div>
      ) : null}
    </div>
  );
}
