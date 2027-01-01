import { msg, plural } from "./messages";

/** The words of the Getting started card, its sidebar chip and the Practice dialog. */
export const GETTING_STARTED_COPY = {
  title: "Getting started",
  left: plural("{count} left.", "{count} left."),
  leftWithSkipped: plural(
    "{count} left. The dashed ones are what you skipped during setup.",
    "{count} left. The dashed ones are what you skipped during setup.",
  ),
  allDone: "All done. Hide this card whenever you like.",
  skippedBadge: "Skipped in setup",
  hide: "Hide Getting started",
  mark: msg("{done} of {total} done"),
  hidden: "Getting started is hidden. It stays in the sidebar until every item is done.",
  showAgain: "Show it again",
  showOnHome: "Show on Home",
  then: " then ",
  items: {
    workspace: { label: "Create your workspace", where: "Workspace settings", cta: "Open" },
    teams: { label: "Set up your teams", where: "Teams", cta: "Open" },
    invite: { label: "Invite your people", where: "Settings → Members", cta: "Open" },
    keys: {
      label: "Learn four keys",
      note: msg("{first}, {second}, {third} and {fourth}"),
      cta: "Practice",
    },
    issue: {
      label: "Create your first issue",
      note: msg("Press {key} to create an issue. It becomes your team's first issue."),
      cta: "Create",
    },
    agent: {
      label: "Connect an agent",
      note: "Mint a scoped key, then paste one line into Claude Code.",
      where: "Settings → Agents",
      cta: "Set up",
    },
    github: {
      label: "Connect GitHub",
      note: "Link pull requests by issue key and move issues by your rules.",
      where: "Settings → Integrations",
      cta: "Connect",
    },
  },
  practice: {
    description: "Press each one on the pad, or click it. They work everywhere in Rumik.",
    done: "Done",
    later: "Later",
    pad: "Practice pad",
    progress: msg("Click here, then press the keys. {learned} of {total} learned."),
    shortcuts: {
      create: "Create a new issue",
      command: "Open the command menu",
      search: "Search everything, locally",
      issues: "Go to Issues",
      home: "Go to Home",
    },
  },
};
