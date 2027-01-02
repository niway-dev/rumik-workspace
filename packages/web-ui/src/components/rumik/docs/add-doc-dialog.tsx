import { Plus, Search, X } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import {
  addDocsView,
  addIssueDocs,
  freeIssueDocSlots,
  MAX_ISSUE_DOC_IDS,
  newDocTitleFromSearch,
  type AddDocsEntry,
  type AddDocsEntryId,
  type AddDocsGroup,
  type AddDocsRow,
  type IssueDocsPatch,
  type IssueDocsState,
  type SpecDocCandidate,
} from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { v5 } from "@rumik/tokens/v5.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { useUiCopy } from "../../../lib/copy/context";
import { isPlainEnter } from "../../../hooks/use-keyboard-layer";
import { cleanNewDocTitle, MAX_NEW_DOC_TITLE } from "./editor-document-links";

const ICON = 14;
const NARROW = "@media (max-width: 600px)";

const styles = stylex.create({
  triggerLabel: {
    fontWeight: 500,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  popup: {
    display: "flex",
    flexDirection: "column",
    height: "min(470px, var(--available-height))",
    overflow: "hidden",
    padding: 0,
    width: "min(660px, calc(100vw - 16px))",
  },
  searchRow: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexShrink: 0,
    gap: "10px",
    height: "48px",
    paddingInline: "16px 10px",
  },
  searchIcon: { color: v5.ink3, flexShrink: 0 },
  search: {
    backgroundColor: "transparent",
    borderStyle: "none",
    boxShadow: "none",
    flex: "1 1 0",
    height: "auto",
    minWidth: 0,
    paddingBlock: 0,
    paddingInline: 0,
    textOverflow: "ellipsis",
  },
  body: {
    display: "flex",
    flex: "1 1 0",
    flexDirection: { default: "row", [NARROW]: "column" },
    minHeight: 0,
  },
  column: {
    borderInlineEndColor: v5.line,
    borderInlineEndStyle: "solid",
    borderInlineEndWidth: { default: "1px", [NARROW]: 0 },
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: { default: 0, [NARROW]: "1px" },
    boxSizing: "border-box",
    display: "flex",
    flexDirection: { default: "column", [NARROW]: "row" },
    flexShrink: 0,
    gap: { default: "12px", [NARROW]: "4px" },
    overflowX: { default: "hidden", [NARROW]: "auto" },
    overflowY: { default: "auto", [NARROW]: "hidden" },
    padding: "8px",
    width: { default: "176px", [NARROW]: "auto" },
  },
  section: {
    display: "flex",
    flexDirection: { default: "column", [NARROW]: "row" },
    flexShrink: 0,
    gap: "2px",
  },
  sectionHeading: {
    alignSelf: { default: "auto", [NARROW]: "center" },
    color: v5.ink3,
    flexShrink: 0,
    fontSize: typeScale.small,
    paddingBlock: "4px",
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
  entry: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    borderRadius: radii.chip,
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "8px",
    height: "30px",
    justifyContent: "space-between",
    paddingInline: "8px",
    textAlign: "left",
    whiteSpace: "nowrap",
  },
  entrySelected: { backgroundColor: v5.hov, color: v5.ink, fontWeight: 600 },
  entryName: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  entryCount: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontVariantNumeric: "tabular-nums",
  },
  results: {
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
    overflowY: "auto",
    paddingBlock: "8px",
  },
  notice: { color: v5.ink2, fontSize: typeScale.label, margin: 0, paddingInline: "16px" },
  groupHeading: {
    alignItems: "baseline",
    display: "flex",
    fontSize: typeScale.label,
    gap: "8px",
    paddingBlock: "8px 4px",
    paddingInline: "16px",
  },
  groupName: {
    color: v5.ink,
    fontWeight: 600,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  groupHint: { color: v5.ink3, whiteSpace: "nowrap" },
  row: {
    alignItems: "center",
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    gap: "10px",
    minHeight: "36px",
    paddingInline: "16px",
  },
  rowActive: { backgroundColor: v5.hov },
  rowDisabled: { cursor: "default" },
  box: { display: "flex", flexShrink: 0, pointerEvents: "none" },
  title: {
    color: v5.ink,
    fontSize: typeScale.ui,
    fontWeight: 500,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  titleMuted: { color: v5.ink3 },
  key: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
  },
  where: {
    color: v5.ink3,
    fontSize: typeScale.label,
    marginInlineStart: "auto",
    maxWidth: "40%",
    overflow: "hidden",
    paddingInlineStart: "8px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  emptyState: {
    alignItems: "flex-start",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "16px",
  },
  emptyText: { color: v5.ink2, fontSize: typeScale.ui, margin: 0, overflowWrap: "anywhere" },
  status: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: "6px",
    paddingBlock: "8px",
    paddingInline: "16px",
  },
  statusText: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  statusError: { color: v5.danger },
  statusAction: { alignSelf: "flex-start" },
  footer: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexShrink: 0,
    gap: "12px",
    justifyContent: "space-between",
    minHeight: "52px",
    paddingBlock: "8px",
    paddingInline: "10px 12px",
  },
  footerStart: {
    alignItems: "flex-start",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  reason: { color: v5.ink3, fontSize: typeScale.small, margin: 0, paddingInline: "10px" },
  footerEnd: { flexShrink: 0 },
  hidden: {
    clipPath: "inset(50%)",
    height: "1px",
    margin: 0,
    overflow: "hidden",
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
});

export type IssueDocCreate = {
  disabledReason: "offline" | "draft" | "noAccess" | null;
  run(input: { intentId: string; title: string }): Promise<{ docId: string; title: string }>;
};

export type AddDocDialogProps = {
  candidates: readonly SpecDocCandidate[];
  state: IssueDocsState;
  teamNames: Readonly<Record<string, string>>;
  teamId?: string;
  workspaceSlug?: string;
  create?: IssueDocCreate;
  disabled?: boolean;
  onSave(patch: IssueDocsPatch): void | Promise<unknown>;
};

type CreatedDoc = { docId: string; title: string };

type Creation =
  | { step: "idle" }
  | { step: "creating" }
  | { step: "failed" }
  | { step: "unattached"; doc: CreatedDoc; attaching: boolean };

// See docs/features/issues.md (Add document).
export function AddDocDialog(props: AddDocDialogProps) {
  const { candidates, state, teamNames, teamId, workspaceSlug, create, disabled = false } = props;
  const docsCopy = useUiCopy().docs;
  const copy = docsCopy.issueDocs;
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<AddDocsEntryId>("all");
  const [search, setSearch] = useState("");
  const [ticked, setTicked] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [creation, setCreation] = useState<Creation>({ step: "idle" });
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const intents = useRef(new Map<string, string>());
  // Read this after the create resolves, or a stale patch is saved: docs/features/issues.md
  const latest = useRef(props);
  latest.current = props;
  const ids = useId();
  const listId = `${ids}list`;

  const spec = state.specDocId ?? null;
  const linkedIds = [...(spec === null || spec === "" ? [] : [spec]), ...(state.docIds ?? [])];
  const view = addDocsView({
    candidates,
    linkedIds,
    selected,
    search,
    teamNames,
    workspaceSlug,
  });

  const readable = new Set(candidates.map((doc) => doc.id));
  const heldTicks = ticked.filter((id) => readable.has(id) && !linkedIds.includes(id));
  const slots = freeIssueDocSlots(state);
  const liveTicks = heldTicks.slice(0, slots);
  const dropped = heldTicks.length - liveTicks.length;
  const full = liveTicks.length >= slots;
  const tickCount = useRef(0);
  tickCount.current = liveTicks.length;
  const writing =
    creation.step === "creating" || (creation.step === "unattached" && creation.attaching);

  const rows = view.groups.flatMap((group) => group.rows);
  const movable = rows.filter((row) => !row.attached).map((row) => row.doc.id);
  const active = activeId !== null && movable.includes(activeId) ? activeId : (movable[0] ?? null);
  const optionId = (docId: string) => `${ids}option-${docId}`;

  const teamName = (teamId === undefined ? undefined : teamNames[teamId]) ?? copy.teamFallback;
  const untitled = copy.untitled;

  const entryLabel = (entry: Pick<AddDocsEntry, "id" | "tag">) => {
    if (entry.tag !== undefined) return entry.tag;
    if (entry.id === "team") return teamName;
    if (entry.id === "workspace") return copy.workspace;
    if (entry.id === "shared") return copy.sharedWith({ team: teamName });
    return copy.all;
  };

  const reset = () => {
    setSelected("all");
    setSearch("");
    setTicked([]);
    setActiveId(null);
  };
  const close = () => {
    setOpen(false);
    reset();
    setCreation((current) => (current.step === "failed" ? { step: "idle" } : current));
  };
  if (disabled && open) close();

  const toggle = (row: AddDocsRow) => {
    if (row.attached) return;
    const id = row.doc.id;
    if (liveTicks.includes(id)) setTicked(liveTicks.filter((entry) => entry !== id));
    else if (!full) setTicked([...liveTicks, id]);
  };

  const add = () => {
    if (writing) return;
    const patch = addIssueDocs(state, liveTicks);
    if (patch === null) return;
    void Promise.resolve(props.onSave(patch)).catch(() => {});
    close();
  };

  const attach = async (doc: CreatedDoc) => {
    try {
      const now = latest.current;
      const patch = addIssueDocs(now.state, [doc.docId]);
      if (patch !== null && (await now.onSave(patch)) === false) throw new Error("not saved");
    } catch {
      setCreation({ step: "unattached", doc, attaching: false });
      setOpen(true);
      return;
    }
    setCreation({ step: "idle" });
    if (tickCount.current === 0) close();
  };

  const attachAgain = (doc: CreatedDoc) => {
    setCreation({ step: "unattached", doc, attaching: true });
    void attach(doc);
  };

  const canCreate = create !== undefined && create.disabledReason === null && !writing;
  const searchedTitle = cleanNewDocTitle(newDocTitleFromSearch(search)).slice(0, MAX_NEW_DOC_TITLE);

  const createDoc = async () => {
    if (!canCreate || slots === 0) return;
    const title = searchedTitle;
    const intentId = intents.current.get(title) ?? newLogicalId();
    intents.current.set(title, intentId);
    setCreation({ step: "creating" });
    let doc: CreatedDoc;
    try {
      doc = await create.run({ intentId, title });
    } catch {
      setCreation({ step: "failed" });
      return;
    }
    intents.current.delete(title);
    await attach(doc);
  };

  const move = (step: 1 | -1) => {
    if (active === null) return;
    const next = movable[movable.indexOf(active) + step];
    if (next === undefined) return;
    setActiveId(next);
    listRef.current
      ?.querySelector(`[id="${optionId(next)}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (!isPlainEnter(event) || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    const row = rows.find((entry) => entry.doc.id === active);
    if (row !== undefined) toggle(row);
  };

  const onDialogKeyDown = (event: KeyboardEvent) => {
    if (!isPlainEnter(event) || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    add();
  };

  const entryButton = (entry: AddDocsEntry) => (
    <button
      key={entry.id}
      type="button"
      aria-pressed={view.selected === entry.id}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        setSelected(entry.id);
        setActiveId(null);
      }}
      {...stylex.props(styles.entry, view.selected === entry.id && styles.entrySelected)}
    >
      <span {...stylex.props(styles.entryName)}>{entryLabel(entry)}</span>
      <span {...stylex.props(styles.entryCount)}>{entry.count}</span>
    </button>
  );

  const groupHeading = (group: AddDocsGroup): { name: string; hint?: string } => {
    if (group.kind === "team") return { name: teamName, hint: copy.teamOfIssue };
    if (group.kind === "workspace") return { name: copy.workspace };
    if (group.kind === "shared") return { name: copy.sharedWith({ team: teamName }) };
    return {
      name: group.folderPath.length === 0 ? copy.noFolder : group.folderPath.join(" / "),
    };
  };

  const whereOf = (row: AddDocsRow, group: AddDocsGroup): string => {
    if (row.attached) return copy.attached;
    if (group.kind === "folder") return "";
    if (row.doc.source === "shared") {
      return copy.fromTeam({ team: teamNames[row.doc.teamId ?? ""] ?? copy.teamFallback });
    }
    return row.doc.folderPath.join(" / ");
  };

  const option = (row: AddDocsRow, group: AddDocsGroup) => {
    const id = row.doc.id;
    const checked = row.attached || liveTicks.includes(id);
    const blocked = row.attached || (!checked && full);
    const where = whereOf(row, group);
    return (
      <div
        key={id}
        id={optionId(id)}
        role="option"
        aria-selected={checked}
        aria-disabled={blocked || undefined}
        tabIndex={-1}
        onMouseDown={(event) => event.preventDefault()}
        onMouseMove={() => {
          if (!row.attached && active !== id) setActiveId(id);
        }}
        onClick={() => toggle(row)}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey) return;
          if (!isPlainEnter(event) && event.key !== " ") return;
          event.preventDefault();
          toggle(row);
        }}
        {...stylex.props(
          styles.row,
          active === id && styles.rowActive,
          blocked && styles.rowDisabled,
        )}
      >
        <span aria-hidden="true" inert {...stylex.props(styles.box)}>
          <Checkbox checked={checked} disabled={blocked} readOnly tabIndex={-1} />
        </span>
        <span {...stylex.props(styles.title, row.attached && styles.titleMuted)}>
          {row.doc.title === "" ? untitled : row.doc.title}
        </span>
        <span {...stylex.props(styles.key)}>{row.doc.key}</span>
        {where === "" ? null : <span {...stylex.props(styles.where)}>{where}</span>}
      </div>
    );
  };

  const placeOrTag = (id: AddDocsEntryId) =>
    [...view.places, ...view.tags].find((entry) => entry.id === id) ?? { id };

  const emptyState = (): ReactNode => {
    if (view.unavailableLink) {
      return <p {...stylex.props(styles.emptyText)}>{copy.cannotAttach}</p>;
    }
    if (view.empty === "entry") {
      return (
        <>
          <p {...stylex.props(styles.emptyText)}>
            {copy.nothingIn({ place: entryLabel(placeOrTag(view.selected)) })}
          </p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSelected("all");
              setActiveId(null);
              inputRef.current?.focus();
            }}
          >
            {copy.resultsInAll({ count: view.matchesInAll })}
          </Button>
        </>
      );
    }
    const query = search.trim();
    return (
      <>
        <p {...stylex.props(styles.emptyText)}>
          {query === "" ? copy.noDocuments : copy.noMatch({ search: query })}
        </p>
        {create === undefined || searchedTitle === "" ? null : (
          <Button
            variant="outline"
            size="sm"
            disabled={!canCreate || slots === 0}
            onClick={() => void createDoc()}
          >
            {copy.createNamed({ title: searchedTitle, team: teamName })}
          </Button>
        )}
      </>
    );
  };

  const reasonText =
    create === undefined || create.disabledReason === null
      ? null
      : create.disabledReason === "offline"
        ? copy.createOffline
        : create.disabledReason === "draft"
          ? copy.createDraft
          : copy.createNoAccess({ team: teamName });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(!disabled);
        else close();
      }}
    >
      <PopoverTrigger
        render={<Button variant="outline" size="sm" disabled={disabled} aria-label={copy.add} />}
      >
        <Plus size={ICON} aria-hidden />
        <span {...stylex.props(styles.triggerLabel)}>{copy.add}</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        collisionPadding={8}
        initialFocus={inputRef}
        aria-label={copy.addPicker}
        style={styles.popup}
        onKeyDown={onDialogKeyDown}
      >
        <div {...stylex.props(styles.searchRow)}>
          <Search size={ICON} aria-hidden {...stylex.props(styles.searchIcon)} />
          <Input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label={copy.search}
            aria-expanded={rows.length > 0}
            aria-controls={rows.length > 0 ? listId : undefined}
            aria-activedescendant={active === null ? undefined : optionId(active)}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder={copy.search}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setActiveId(null);
              if (creation.step === "failed") setCreation({ step: "idle" });
            }}
            onKeyDown={onSearchKeyDown}
            style={styles.search}
          />
          <Button variant="ghost" size="icon-sm" aria-label={copy.close} onClick={close}>
            <X size={ICON} aria-hidden />
          </Button>
        </div>
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.column)}>
            <div role="group" aria-label={copy.lookIn} {...stylex.props(styles.section)}>
              <span aria-hidden {...stylex.props(styles.sectionHeading)}>
                {copy.lookIn}
              </span>
              {view.places.map(entryButton)}
            </div>
            {view.tags.length === 0 ? null : (
              <div role="group" aria-label={copy.tagHeading} {...stylex.props(styles.section)}>
                <span aria-hidden {...stylex.props(styles.sectionHeading)}>
                  {copy.tagHeading}
                </span>
                {view.tags.map(entryButton)}
              </div>
            )}
          </div>
          <div ref={listRef} {...stylex.props(styles.results)}>
            <p role="status" {...stylex.props(styles.hidden)}>
              {search.trim() === "" ? "" : copy.resultCount({ count: rows.length })}
            </p>
            {dropped > 0 || (full && rows.length > 0) ? (
              <p {...stylex.props(styles.notice)}>
                {copy.limitReached({ count: MAX_ISSUE_DOC_IDS })}
                {dropped > 0 ? ` ${copy.ticksDropped({ count: dropped })}` : null}
              </p>
            ) : null}
            {rows.length === 0 ? (
              <div {...stylex.props(styles.emptyState)}>{emptyState()}</div>
            ) : (
              <div role="listbox" id={listId} aria-label={copy.results} aria-multiselectable="true">
                {view.groups.map((group) => {
                  const heading = groupHeading(group);
                  const headingId = `${ids}group-${group.id}`;
                  return (
                    <div key={group.id} role="group" aria-labelledby={headingId}>
                      <div id={headingId} {...stylex.props(styles.groupHeading)}>
                        <span {...stylex.props(styles.groupName)}>{heading.name}</span>
                        {heading.hint === undefined ? null : (
                          <span {...stylex.props(styles.groupHint)}>{heading.hint}</span>
                        )}
                      </div>
                      {group.rows.map((row) => option(row, group))}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        {creation.step === "idle" ? null : (
          <div {...stylex.props(styles.status)}>
            {creation.step === "creating" ? (
              <p role="status" {...stylex.props(styles.statusText)}>
                {copy.creating}
              </p>
            ) : creation.step === "failed" ? (
              <p role="alert" {...stylex.props(styles.statusText, styles.statusError)}>
                {copy.createFailed}
              </p>
            ) : (
              <>
                <p role="alert" {...stylex.props(styles.statusText)}>
                  {copy.attachFailed({
                    title: creation.doc.title === "" ? untitled : creation.doc.title,
                  })}
                </p>
                <div {...stylex.props(styles.statusAction)}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={creation.attaching}
                    onClick={() => attachAgain(creation.doc)}
                  >
                    {copy.attachAgain}
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
        <div {...stylex.props(styles.footer)}>
          <div {...stylex.props(styles.footerStart)}>
            {create === undefined ? null : (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!canCreate || slots === 0}
                  aria-describedby={reasonText === null ? undefined : `${ids}reason`}
                  onClick={() => void createDoc()}
                >
                  <Plus size={ICON} aria-hidden />
                  {copy.newIn({ team: teamName })}
                </Button>
                {reasonText === null ? null : (
                  <p id={`${ids}reason`} {...stylex.props(styles.reason)}>
                    {reasonText}
                  </p>
                )}
              </>
            )}
          </div>
          <div {...stylex.props(styles.footerEnd)}>
            <Button size="sm" disabled={writing || liveTicks.length === 0} onClick={add}>
              {liveTicks.length === 0 ? copy.addNone : copy.addCount({ count: liveTicks.length })}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
