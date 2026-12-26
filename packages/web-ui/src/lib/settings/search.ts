/**
 * Finds pages and single settings among what the viewer can open. Case and accent insensitive,
 * every word must match, and a match in the name outranks one in the search words, which outranks
 * one in the hint. Pure.
 */
import {
  SETTINGS,
  SETTINGS_PAGES,
  type SettingsIcon,
  type SettingsTarget,
  type VisibleSettings,
  type VisibleSettingsPage,
  type VisibleSettingsTeam,
} from "./registry";

export type SettingsSearchResult = {
  /** Unique among the results. */
  key: string;
  target: SettingsTarget;
  label: string;
  /** The parts of `label` that matched, as `[start, end)`, in order and without overlaps. */
  matches: readonly (readonly [number, number])[];
  /** Where it lives: the group or team, then the page when the result is a single setting. */
  crumb: readonly string[];
  icon: SettingsIcon;
  opensBrowser: boolean;
};

export const SEARCH_RESULT_LIMIT = 12;
/** So several teams repeating one setting do not bury the rest. */
export const SEARCH_TEAMS_PER_SETTING = 3;

/** Lower case without accents, with the index in `text` each folded character came from. */
function fold(text: string): { folded: string; at: number[] } {
  let folded = "";
  const at: number[] = [];
  let index = 0;
  for (const char of text) {
    const part = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (let i = 0; i < part.length; i += 1) at.push(index);
    folded += part;
    index += char.length;
  }
  at.push(text.length);
  return { folded, at };
}

function matchRanges(label: string, words: readonly string[]): [number, number][] {
  const { folded, at } = fold(label);
  const found: [number, number][] = [];
  for (const word of words) {
    const start = folded.indexOf(word);
    if (start !== -1) found.push([at[start]!, at[start + word.length]!]);
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of found) {
    const last = merged.at(-1);
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

type Candidate = {
  label: string;
  aliases: string;
  hint: string;
  /** Where it lives (group, team, page): these words find the entry, and rank it last. */
  context: string;
  target: SettingsTarget;
  crumb: readonly string[];
  icon: SettingsIcon;
  opensBrowser: boolean;
  teamIndex: number;
  pageIndex: number;
  /** `-1` for the page itself. */
  settingIndex: number;
};

function candidatesOf(
  visible: VisibleSettings,
  page: VisibleSettingsPage,
  team: VisibleSettingsTeam | null,
  teamIndex: number,
): Candidate[] {
  const group = visible.groups[page.group];
  const owner = team?.name ?? group;
  const place = team === null ? group : `${group} ${team.name}`;
  const shared = {
    icon: page.icon,
    opensBrowser: page.opensBrowser,
    teamIndex,
    pageIndex: SETTINGS_PAGES.findIndex((candidate) => candidate.id === page.id),
  };
  const target: SettingsTarget = {
    page: page.id,
    ...(team === null ? {} : { teamId: team.id }),
  };
  return [
    {
      ...shared,
      label: page.title,
      aliases: page.aliases,
      hint: page.description,
      context: place,
      target,
      crumb: [owner],
      settingIndex: -1,
    },
    ...page.settings.map((setting) => ({
      ...shared,
      label: setting.label,
      aliases: setting.aliases,
      hint: setting.hint,
      context: `${place} ${page.title}`,
      target: { ...target, settingId: setting.id },
      crumb: [owner, page.title],
      settingIndex: SETTINGS.findIndex((candidate) => candidate.id === setting.id),
    })),
  ];
}

/** 0 the name starts with the query, then: in the name, search words, hint, place. */
function scoreOf(
  candidate: Candidate,
  words: readonly string[],
  phrase: string,
): number | undefined {
  const label = fold(candidate.label).folded;
  if (label.startsWith(phrase)) return 0;
  let text = label;
  const tiers = [null, candidate.aliases, candidate.hint, candidate.context];
  for (const [index, extra] of tiers.entries()) {
    if (extra !== null) text += ` ${fold(extra).folded}`;
    if (words.every((word) => text.includes(word))) return index + 1;
  }
  return undefined;
}

export function searchSettings(query: string, visible: VisibleSettings): SettingsSearchResult[] {
  const words = fold(query).folded.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const phrase = words.join(" ");

  const candidates = [
    ...visible.pages.flatMap((page) => candidatesOf(visible, page, null, -1)),
    ...visible.teams.flatMap((team, index) =>
      team.pages.flatMap((page) => candidatesOf(visible, page, team, index)),
    ),
  ];

  const found = candidates.flatMap((candidate) => {
    const score = scoreOf(candidate, words, phrase);
    return score === undefined ? [] : [{ candidate, score }];
  });

  // A setting named like its page (Labels on Labels) is the page's result, not a second one.
  const pageLabels = new Set(
    found
      .filter(({ candidate }) => candidate.settingIndex === -1)
      .map(({ candidate }) => `${candidate.pageIndex}:${candidate.teamIndex}:${candidate.label}`),
  );
  const unique = found.filter(
    ({ candidate }) =>
      candidate.settingIndex === -1 ||
      !pageLabels.has(`${candidate.pageIndex}:${candidate.teamIndex}:${candidate.label}`),
  );

  unique.sort(
    (a, b) =>
      a.score - b.score ||
      Number(a.candidate.teamIndex >= 0) - Number(b.candidate.teamIndex >= 0) ||
      a.candidate.pageIndex - b.candidate.pageIndex ||
      a.candidate.settingIndex - b.candidate.settingIndex ||
      a.candidate.teamIndex - b.candidate.teamIndex,
  );

  // Which team this is among those repeating the same page or setting; 0 outside the teams.
  const seen = new Map<string, number>();
  const ranked = unique.map(({ candidate }) => {
    const same = `${candidate.pageIndex}:${candidate.settingIndex}`;
    const repeat = seen.get(same) ?? 0;
    seen.set(same, repeat + 1);
    return { candidate, repeat };
  });
  // Every setting's first team goes in before any second one, so repetition never pushes a
  // matching setting out. The sort is stable: rank still decides within each round.
  const kept = new Set(
    ranked
      .filter(({ repeat }) => repeat < SEARCH_TEAMS_PER_SETTING)
      .sort((a, b) => a.repeat - b.repeat)
      .slice(0, SEARCH_RESULT_LIMIT),
  );

  return ranked
    .filter((entry) => kept.has(entry))
    .map(({ candidate }) => ({
      key: [candidate.target.page, candidate.target.teamId, candidate.target.settingId]
        .filter(Boolean)
        .join(":"),
      target: candidate.target,
      label: candidate.label,
      matches: matchRanges(candidate.label, words),
      crumb: candidate.crumb,
      icon: candidate.icon,
      opensBrowser: candidate.opensBrowser,
    }));
}
