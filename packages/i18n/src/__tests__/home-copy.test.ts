import type { HomeScreenCopy } from "@rumik/web-ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import { messages } from "..";
import { I18nProvider } from "../provider";
import { useHomeCopy } from "../ui/home-copy";

const CATALOGS = { en, es } as const;
const LOCALES = ["en", "es"] as const;

type Locale = (typeof LOCALES)[number];
type Translator = (key: string, values: Record<string, string | number>) => string;
type CapturedCopy = ReturnType<typeof useHomeCopy>;

function translatorOf(locale: Locale): Translator {
  return createTranslator({
    locale,
    messages: messages[locale],
    timeZone: "UTC",
  }) as unknown as Translator;
}

function capture(locale: Locale): CapturedCopy {
  let copy: CapturedCopy | undefined;
  function Probe() {
    copy = useHomeCopy();
    return null;
  }
  renderToStaticMarkup(
    createElement(I18nProvider, {
      initialLocale: locale,
      messagesByLocale: messages,
      children: createElement(Probe),
    }),
  );
  if (copy === undefined) throw new Error("useHomeCopy did not resolve");
  return copy;
}

const STRING_CATALOG_KEYS = {
  newDoc: "newDoc",
  newIssue: "newIssue",
  myIssues: "myIssues",
  emptyCreated: "emptyCreatedList",
  showLess: "showLess",
  thisWeek: "thisWeek",
  unassignedTitle: "unassignedTitle",
  updatedTitle: "updatedTitle",
  devIssues: "devIssues",
  allIssues: "allIssues",
  take: "take",
  taking: "taking",
  startHere: "startHere",
  startHereEmpty: "startHereEmpty",
  calendar: "calendar",
  noSprint: "noSprint",
  planSprint: "planSprint",
  inbox: "inbox",
  inboxEmpty: "inboxEmpty",
  inboxUnread: "inboxUnread",
  inboxRead: "inboxRead",
  seeAll: "seeAll",
  open: "open",
  agentsTitle: "agentsTitle",
  privateTab: "privateTab",
  pinnedTab: "pinnedTab",
  notesAndDocs: "notesAndDocs",
  privateEmptyLine: "privateEmptyLine",
  pinnedEmpty: "pinnedEmpty",
  notes: "notes",
  docs: "docs",
  recentDocs: "recentDocs",
  quickNoteLabel: "quickNoteLabel",
  quickNotePlaceholder: "quickNotePlaceholder",
  quickNotePlaceholderBig: "quickNotePlaceholderBig",
  recordNote: "recordNote",
  draftKey: "draftKey",
  untitledDoc: "untitledDoc",
  untitledNote: "untitledNote",
  peekLabel: "peekLabel",
} as const satisfies Partial<Record<keyof HomeScreenCopy, string>>;

const functionCases = {
  emptyToday: [{ call: ["C"], catalog: "emptyTodayList", values: { key: "C" } }],
  emptyAssigned: [{ call: ["C"], catalog: "emptyAssignedList", values: { key: "C" } }],
  more: [{ call: [3], catalog: "moreRows", values: { count: 3 } }],
  takeIssue: [{ call: ["RMK-1"], catalog: "takeIssue", values: { key: "RMK-1" } }],
  hasIt: [{ call: ["Ana"], catalog: "hasIt", values: { name: "Ana" } }],
  sprintProgress: [{ call: [9, 14], catalog: "sprintProgress", values: { done: 9, total: 14 } }],
  sprintEnds: [{ call: ["Wed 6"], catalog: "sprintEnds", values: { ends: "Wed 6" } }],
  sprintBar: [
    {
      call: [9, 3, 2],
      catalog: "sprintBar",
      values: { done: 9, inProgress: 3, rest: 2 },
    },
  ],
  otherSprints: [{ call: [2], catalog: "otherSprints", values: { count: 2 } }],
  otherSprintsTitle: [{ call: [2], catalog: "otherSprintsTitle", values: { count: 2 } }],
  unpin: [{ call: ["Bugs"], catalog: "unpin", values: { title: "Bugs" } }],
} as const satisfies Partial<
  Record<
    keyof HomeScreenCopy,
    readonly {
      call: readonly (string | number)[];
      catalog: string;
      values: Record<string, string | number>;
    }[]
  >
>;

type Covered = keyof typeof STRING_CATALOG_KEYS | keyof typeof functionCases | "tabs" | "greeting";
const allCovered: Exclude<keyof HomeScreenCopy, Covered> extends never ? true : never = true;
void allCovered;

const expectedKeys = [
  ...Object.keys(STRING_CATALOG_KEYS),
  ...Object.keys(functionCases),
  "tabs",
  "greeting",
].sort();

describe("useHomeCopy", () => {
  for (const locale of LOCALES) {
    it(`resolves every Home screen string from ${locale}.json`, () => {
      const copy = capture(locale) as unknown as Record<string, unknown>;
      const catalog = CATALOGS[locale].home as Record<string, unknown>;
      const t = translatorOf(locale);

      expect(Object.keys(copy).sort()).toEqual(expect.arrayContaining(expectedKeys));

      for (const [key, catalogKey] of Object.entries(STRING_CATALOG_KEYS)) {
        expect(copy[key], key).toBe(catalog[catalogKey]);
      }

      const tabs = copy.tabs as Record<string, string>;
      for (const tab of ["today", "assigned", "created"] as const) {
        const suffix = `${tab[0]!.toUpperCase()}${tab.slice(1)}`;
        expect(tabs[tab], `tabs.${tab}`).toBe(catalog[`tab${suffix}`]);
      }

      const greeting = copy.greeting as (period: string, name: string) => string;
      expect(greeting("morning", "")).toBe(t("home.greetingMorning", { hasName: "no", name: "" }));
      expect(greeting("afternoon", "Cris")).toBe(
        t("home.greetingAfternoon", { hasName: "yes", name: "Cris" }),
      );
      expect(greeting("evening", "")).toBe(t("home.greetingEvening", { hasName: "no", name: "" }));

      for (const [key, samples] of Object.entries(functionCases)) {
        const resolved = copy[key] as (...args: (string | number)[]) => string;
        for (const sample of samples) {
          expect(resolved(...sample.call), key).toBe(t(`home.${sample.catalog}`, sample.values));
        }
      }
    });
  }
});
