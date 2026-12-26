/**
 * The React side of the Docs editor menus: a hook that turns the trigger controller plus a set of
 * providers into menu state, and the popup that shows it.
 *
 *   const menu = useEditorSuggestions(editor, [
 *     createCommandProvider({ actions, labels }),   // `/`
 *     myDocumentProvider,                           // `@` and `[[`, owned by Layer 3
 *   ]);
 *   return <><EditorContent editor={editor} /><EditorSuggestionPopup menu={menu} /></>;
 *
 * Focus never leaves the editor. Arrow keys, Enter and Escape reach the menu through the editor's
 * key bindings; the pointer works through the popup, which refuses focus on mouse down.
 */
import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import type { Editor } from "@tiptap/react";
import {
  AtSign,
  Code,
  FilePlus,
  FileText,
  Hash,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Image,
  Info,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Mic,
  Minus,
  Quote,
  Table,
  Type,
  Terminal,
  Users,
} from "lucide-react";
import {
  createElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  buildCommandItems,
  COMMAND_GROUP_ORDER,
  filterCommands,
  runEditorCommand,
  type DocRange,
  type EditorCommandActions,
  type EditorCommandGroup,
  type EditorCommandId,
  type EditorCommandItem,
  type EditorCommandLabels,
} from "./editor-commands";
import {
  getSuggestionController,
  type SuggestionKey,
  type SuggestionSession,
} from "./editor-interactions";
import {
  DEFAULT_PICKER_MESSAGES,
  EditorPicker,
  optionDomId,
  orderByGroup,
  type PickerMessages,
  type PickerOption,
  type PickerStatus,
} from "./editor-picker";
import { computePopupPlacement, type PopupPlacement } from "./editor-popup-position";

const styles = stylex.create({
  popup: {
    backgroundColor: v5.chrome,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    overflowY: "auto",
    position: "fixed",
    width: "min(320px, calc(100vw - 16px))",
    zIndex: layers.popover,
  },
  hidden: {
    border: 0,
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  example: {
    backgroundColor: v5.chrome,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "10px 12px",
    position: "fixed",
    width: "200px",
    zIndex: layers.popover,
  },
  exampleTitle: { fontSize: typeScale.label, fontWeight: 600, margin: 0 },
  exampleDesc: { color: v5.ink2, fontSize: typeScale.small, lineHeight: 1.4, margin: 0 },
  exampleSyntax: {
    backgroundColor: v5.chip,
    borderRadius: radii.chip,
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    padding: "3px 6px",
    width: "fit-content",
  },
});

const EXAMPLE_WIDTH = 200;
const EXAMPLE_GAP = 8;
const EXAMPLE_MARGIN = 8;

/** What a provider gets when the menu asks for items. */
export type SuggestionRequest = {
  /** Aborted when the query, the caret or the document moves on. Honor it; ignore late answers. */
  signal: AbortSignal;
  editor: Editor;
};

/** What a provider gets when the writer picks an item. `range` is the trigger text to replace. */
export type SuggestionSelection = { editor: Editor; range: DocRange; query: string };

/**
 * One source of menu items for one or more triggers. `getItems` may return an array (shown at
 * once) or a promise (the menu shows "loading" meanwhile). `onSelect` owns the commit: replace
 * `range` and nothing else, in one transaction so one undo restores the typed text.
 */
export type SuggestionProvider<T = unknown> = {
  /** Trigger ids this provider serves (`command`, `mention`, `tag`, `wiki`). */
  triggers: readonly string[];
  /** Accessible name of the list. */
  label: string;
  getItems(query: string, context: SuggestionRequest): T[] | Promise<T[]>;
  toOption(item: T): PickerOption;
  onSelect(item: T, context: SuggestionSelection): void;
  groupLabels?: Record<string, string>;
};

/** Lets a typed provider sit in a list of providers for different item types. */
export function defineSuggestionProvider<T>(provider: SuggestionProvider<T>): SuggestionProvider {
  return provider as unknown as SuggestionProvider;
}

type Loaded = { revision: number; status: PickerStatus; items: unknown[] };

export type EditorSuggestionMenu = {
  /** A menu should be on screen. */
  open: boolean;
  editor: Editor | null;
  session: SuggestionSession | null;
  label: string;
  status: PickerStatus;
  options: PickerOption[];
  activeId: string | null;
  listboxId: string;
  groupLabels: Record<string, string> | undefined;
  messages: PickerMessages;
  /** Text for a polite live region: result count, loading, empty, error. */
  announcement: string;
  setActiveId(id: string): void;
  select(optionId: string): void;
  dismiss(): void;
};

export type UseEditorSuggestionsOptions = { messages?: Partial<PickerMessages> };

/**
 * Menu state for the editor's open trigger. Stale answers are dropped: a result only lands if its
 * revision is still the session's, so moving the caret, typing, switching document or dismissing
 * before an async provider answers never shows or commits an old list.
 */
export function useEditorSuggestions(
  editor: Editor | null,
  providers: readonly SuggestionProvider[],
  options: UseEditorSuggestionsOptions = {},
): EditorSuggestionMenu {
  const controller = getSuggestionController(editor);
  const listboxId = useId();
  const messages = useMemo(
    () => ({ ...DEFAULT_PICKER_MESSAGES, ...options.messages }),
    [options.messages],
  );

  const subscribe = useCallback(
    (listener: () => void) => controller?.subscribe(listener) ?? (() => {}),
    [controller],
  );
  const session = useSyncExternalStore(
    subscribe,
    () => controller?.getSession() ?? null,
    () => null,
  );

  const providersRef = useRef(providers);
  providersRef.current = providers;
  const provider = session
    ? providers.find((entry) => entry.triggers.includes(session.trigger.id))
    : undefined;

  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const revision = session?.revision;
  const query = session?.query;
  const providerKey = provider ? providers.indexOf(provider) : -1;

  useLayoutEffect(() => {
    if (!editor || !session || !provider) return;
    const source = providersRef.current[providerKey];
    if (!source) return;
    const abort = new AbortController();
    const land = (status: PickerStatus, items: unknown[]) => {
      if (!abort.signal.aborted) setLoaded({ revision: session.revision, status, items });
    };
    try {
      const result = source.getItems(session.query, { signal: abort.signal, editor });
      if (Array.isArray(result)) land(result.length === 0 ? "empty" : "ready", result);
      else {
        setLoaded({ revision: session.revision, status: "loading", items: [] });
        result.then(
          (items) => land(items.length === 0 ? "empty" : "ready", items),
          () => land("error", []),
        );
      }
    } catch {
      land("error", []);
    }
    return () => abort.abort();
    // `session` is read through its revision: it changes whenever the trigger, caret or query does.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, revision, query, providerKey]);

  const current: Loaded =
    loaded && session && loaded.revision === session.revision
      ? loaded
      : { revision: session?.revision ?? -1, status: "loading", items: [] };

  const entries = useMemo(() => {
    if (!provider) return [];
    const options = current.items.map((item) => ({ item, option: provider.toOption(item) }));
    const order = orderByGroup(options.map((entry) => entry.option));
    return order.map((option) => options.find((entry) => entry.option === option)!);
  }, [provider, current.items]);
  const pickerOptions = useMemo(() => entries.map((entry) => entry.option), [entries]);

  const [activeChoice, setActiveChoice] = useState<string | null>(null);
  const activeId =
    pickerOptions.find((option) => option.id === activeChoice && !option.disabled)?.id ??
    pickerOptions.find((option) => !option.disabled)?.id ??
    null;

  const open = Boolean(session && provider);
  const status: PickerStatus =
    current.status === "ready" && pickerOptions.length === 0 ? "empty" : current.status;

  const live = useRef({ entries, activeId, status, session, provider, editor });
  live.current = { entries, activeId, status, session, provider, editor };

  const select = useCallback((optionId: string) => {
    const { entries, session, provider, editor } = live.current;
    const entry = entries.find((candidate) => candidate.option.id === optionId);
    if (!entry || entry.option.disabled || !session || !provider || !editor) return;
    provider.onSelect(entry.item, { editor, range: session.range, query: session.query });
    // A commit that left the text alone (a dialog opened, an async create started) must not
    // leave a menu that can commit twice.
    const after = getSuggestionController(editor);
    if (after?.getSession()?.revision === session.revision) after.dismiss();
  }, []);

  useEffect(() => {
    if (!controller) return;
    return controller.setKeyHandler((key: SuggestionKey) => {
      const { entries, activeId, status, provider, session } = live.current;
      if (!session || !provider) return false;
      if (key === "Escape") {
        controller.dismiss();
        return true;
      }
      const enabled = entries.filter((entry) => !entry.option.disabled);
      if (status !== "ready" || enabled.length === 0) return false;
      if (key === "Enter") {
        if (activeId === null) return false;
        select(activeId);
        return true;
      }
      const index = enabled.findIndex((entry) => entry.option.id === activeId);
      const next = key === "ArrowDown" ? index + 1 : index - 1;
      setActiveChoice(enabled[(next + enabled.length) % enabled.length]!.option.id);
      return true;
    });
  }, [controller, select]);

  // Announce the menu to assistive technology without moving focus out of the editor.
  useEffect(() => {
    if (!editor || !open) return;
    const dom = editor.view.dom;
    dom.setAttribute("aria-haspopup", "listbox");
    dom.setAttribute("aria-autocomplete", "list");
    if (status === "ready") dom.setAttribute("aria-controls", listboxId);
    if (status === "ready" && activeId)
      dom.setAttribute("aria-activedescendant", optionDomId(listboxId, activeId));
    return () => {
      for (const name of [
        "aria-haspopup",
        "aria-autocomplete",
        "aria-controls",
        "aria-activedescendant",
      ]) {
        dom.removeAttribute(name);
      }
    };
  }, [editor, open, status, activeId, listboxId]);

  const announcement =
    status === "loading"
      ? messages.loading
      : status === "error"
        ? messages.error
        : status === "empty"
          ? messages.empty
          : messages.results(pickerOptions.length);

  return {
    open,
    editor,
    session,
    label: provider?.label ?? "",
    status,
    options: pickerOptions,
    activeId,
    listboxId,
    groupLabels: provider?.groupLabels,
    messages,
    announcement,
    setActiveId: setActiveChoice,
    select,
    dismiss: () => controller?.dismiss(),
  };
}

export const COMMAND_ICONS: Record<EditorCommandId, ComponentType<{ size?: number }>> = {
  text: Type,
  "heading-1": Heading1,
  "heading-2": Heading2,
  "heading-3": Heading3,
  "heading-4": Heading4,
  "heading-5": Heading5,
  "heading-6": Heading6,
  "bulleted-list": List,
  "numbered-list": ListOrdered,
  "todo-list": ListChecks,
  quote: Quote,
  divider: Minus,
  "code-block": Code,
  terminal: Terminal,
  table: Table,
  callout: Info,
  "link-document": FileText,
  "new-document": FilePlus,
  "mention-person": AtSign,
  tag: Hash,
  link: Link2,
  "image-url": Image,
  "voice-recording": Mic,
  "meeting-recording": Users,
};

export type CommandProviderOptions = {
  /** Localized names, descriptions and search aliases. */
  labels?: EditorCommandLabels;
  /** Handlers for entries that need another surface; an entry without one is hidden. */
  actions?: EditorCommandActions;
  /** Names of the groups. Default English. */
  groupLabels?: Partial<Record<EditorCommandGroup, string>>;
  /** Accessible name of the list. Default "Commands". */
  label?: string;
};

const DEFAULT_GROUP_LABELS: Record<EditorCommandGroup, string> = {
  capture: "Capture",
  text: "Text",
  lists: "Lists",
  blocks: "Blocks",
  insert: "Insert",
  link: "Link",
};

/** The `/` provider: the catalog filtered by what is valid at the caret and by the query. */
export function createCommandProvider(options: CommandProviderOptions = {}): SuggestionProvider {
  const groupLabels = { ...DEFAULT_GROUP_LABELS, ...options.groupLabels };
  const order = new Map(COMMAND_GROUP_ORDER.map((group, index) => [group, index]));
  return defineSuggestionProvider<EditorCommandItem>({
    triggers: ["command"],
    label: options.label ?? "Commands",
    groupLabels,
    getItems: (query, { editor }) => {
      const triggerIds = getSuggestionController(editor)?.getTriggerIds() ?? [];
      const items = buildCommandItems(editor, {
        labels: options.labels,
        actions: options.actions,
        triggerIds,
      });
      const filtered = filterCommands(items, query);
      // An empty query lists by group; a query lists by relevance.
      return query.trim() === ""
        ? [...filtered].sort((a, b) => (order.get(a.group) ?? 0) - (order.get(b.group) ?? 0))
        : filtered;
    },
    toOption: (item) => ({
      id: item.id,
      label: item.label,
      description: item.description,
      group: item.group,
      meta: item.syntax?.trim() ? item.syntax.trim() : undefined,
      icon: createElement(COMMAND_ICONS[item.id], { size: 16 }),
      preview: {
        title: item.label,
        description: item.description,
        ...(item.syntax?.trim() ? { syntax: item.syntax.trim() } : {}),
      },
    }),
    onSelect: (item, { editor, range }) => {
      runEditorCommand(editor, item.id, range, { actions: options.actions });
    },
  });
}

function caretRect(editor: Editor, range: DocRange) {
  try {
    const rect = editor.view.coordsAtPos(range.to);
    return { left: rect.left, top: rect.top, bottom: rect.bottom };
  } catch {
    const rect = editor.view.dom.getBoundingClientRect();
    return { left: rect.left, top: rect.top, bottom: rect.bottom };
  }
}

export type EditorSuggestionPopupProps = {
  menu: EditorSuggestionMenu;
  /** Extra content under the list, e.g. an example of the selected command. */
  footer?: ReactNode;
};

/**
 * The floating menu, `position: fixed` so no scrolling ancestor clips it (mount it outside any
 * element with a CSS `transform`). Anchored to the caret, below it when it fits and flipped above when it does
 * not, clamped inside the viewport on both axes, kept in place on scroll and resize. Clicking it
 * never steals focus from the editor.
 */
export function EditorSuggestionPopup({ menu, footer }: EditorSuggestionPopupProps) {
  const { open, editor, session } = menu;
  const ref = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<PopupPlacement | null>(null);
  const [popupWidth, setPopupWidth] = useState(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    const bump = () => setTick((value) => value + 1);
    window.addEventListener("resize", bump);
    window.addEventListener("scroll", bump, true);
    return () => {
      window.removeEventListener("resize", bump);
      window.removeEventListener("scroll", bump, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!open || !editor || !session || !element) return;
    const rect = element.getBoundingClientRect();
    const natural = Math.max(element.scrollHeight + 2, rect.height);
    setPopupWidth(rect.width || 320);
    setPlacement(
      computePopupPlacement(
        caretRect(editor, session.range),
        { width: rect.width, height: natural },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [open, editor, session, menu.status, menu.options.length, tick]);

  if (!open) return null;
  const activeOption =
    menu.status === "ready" && menu.activeId !== null
      ? menu.options.find((option) => option.id === menu.activeId)
      : undefined;
  const preview = activeOption?.preview;
  let exampleLeft: number | null = null;
  if (preview !== undefined && placement !== null) {
    const rightSpace =
      window.innerWidth - (placement.left + popupWidth + EXAMPLE_GAP + EXAMPLE_MARGIN);
    const leftSpace = placement.left - EXAMPLE_GAP - EXAMPLE_MARGIN;
    if (rightSpace >= EXAMPLE_WIDTH) exampleLeft = placement.left + popupWidth + EXAMPLE_GAP;
    else if (leftSpace >= EXAMPLE_WIDTH) exampleLeft = placement.left - EXAMPLE_GAP - EXAMPLE_WIDTH;
  }

  return (
    <>
      {/* Only keeps the caret in the editor on a press; the editor's own keys drive the list. */}
      {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        ref={ref}
        data-editor-suggestion-popup=""
        data-side={placement?.side}
        onMouseDown={(event) => event.preventDefault()}
        style={{
          left: placement?.left ?? 0,
          top: placement?.top ?? 0,
          maxHeight: placement?.maxHeight,
          visibility: placement ? "visible" : "hidden",
        }}
        {...stylex.props(styles.popup)}
      >
        <EditorPicker
          id={menu.listboxId}
          label={menu.label}
          options={menu.options}
          status={menu.status}
          activeId={menu.activeId}
          onActiveChange={menu.setActiveId}
          onSelect={(option) => menu.select(option.id)}
          messages={menu.messages}
          groupLabels={menu.groupLabels}
        />
        {footer}
        <div role="status" aria-live="polite" {...stylex.props(styles.hidden)}>
          {menu.announcement}
        </div>
      </div>
      {preview !== undefined && placement !== null && exampleLeft !== null ? (
        <div
          aria-hidden="true"
          data-editor-suggestion-example=""
          onMouseDown={(event) => event.preventDefault()}
          style={{ left: exampleLeft, top: placement.top }}
          {...stylex.props(styles.example)}
        >
          <p {...stylex.props(styles.exampleTitle)}>{preview.title}</p>
          {preview.description ? (
            <p {...stylex.props(styles.exampleDesc)}>{preview.description}</p>
          ) : null}
          {preview.syntax ? (
            <code {...stylex.props(styles.exampleSyntax)}>{preview.syntax}</code>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
