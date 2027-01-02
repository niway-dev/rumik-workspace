import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROFILE, renderShell } from "@/features/issues/__tests__/harness";
import type { DesktopLocation } from "../desktop-location";
import { openTabsProfile } from "../tabs-storage";

const mac = vi.hoisted(() => ({ value: true }));
vi.mock("../native-window", async (original) => ({
  ...(await original<typeof import("../native-window")>()),
  isMac: () => mac.value,
}));

beforeEach(() => {
  localStorage.clear();
  openTabsProfile(PROFILE);
  mac.value = true;
});
afterEach(() => vi.restoreAllMocks());

const issues = (peekIssueId: string | null = null): DesktopLocation => ({
  kind: "team-issues",
  teamId: "t1",
  layout: "list",
  peekIssueId,
});
const DOCS: DesktopLocation = { kind: "docs", docId: null, tab: "table" };

type Shell = Awaited<ReturnType<typeof renderShell>>;
const here = (shell: Shell) => shell.tabs().active!.location;
const badge = () => document.querySelector("[data-history-swipe]");

/** A swipe on the page; a pause first, so it is a gesture of its own. */
async function swipe(deltaX: number, events = 10) {
  await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
  for (let n = 0; n < events; n++) fireEvent.wheel(document.body, { deltaX });
}

/** From the list to an issue, as a member gets there, and then to Docs. */
async function listIssueDocs() {
  const shell = await renderShell({ chrome: true });
  await userEvent.click(await screen.findByRole("button", { name: "Fix login redirect" }));
  act(() => shell.tabs().dispatch({ type: "go", location: DOCS, id: "x" }));
  expect(here(shell)).toEqual(DOCS);
  return shell;
}

describe("swiping through the tab's history", () => {
  it("walks back from a doc to the issue and to the list, and forward again", async () => {
    const shell = await listIssueDocs();
    await swipe(-30);
    await waitFor(() => expect(here(shell)).toEqual(issues("i1")));
    await swipe(-30);
    await waitFor(() => expect(here(shell)).toEqual(issues()));
    // The start of the history: nothing to go back to, and no badge that says otherwise.
    await swipe(-30);
    expect(here(shell)).toEqual(issues());
    await swipe(30);
    await waitFor(() => expect(here(shell)).toEqual(issues("i1")));
    await swipe(30);
    await waitFor(() => expect(here(shell)).toEqual(DOCS));
  });

  it("shows a badge on the side it goes to while the swipe is short, and stays", async () => {
    const shell = await listIssueDocs();
    expect(badge()).toBeNull();
    await swipe(-20, 5);
    expect(badge()).toHaveAttribute("data-history-swipe", "back");
    expect(here(shell)).toEqual(DOCS);
  });

  it("stands down while a dialog is open", async () => {
    const shell = await listIssueDocs();
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    await swipe(-30);
    dialog.remove();
    expect(here(shell)).toEqual(DOCS);
  });

  it("is macOS only", async () => {
    mac.value = false;
    const shell = await listIssueDocs();
    await swipe(-30);
    expect(here(shell)).toEqual(DOCS);
  });
});
