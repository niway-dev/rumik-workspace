import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncStatus } from "@rumik/application/sync";

const h = vi.hoisted(() => ({
  auth: { isAuthenticated: false, isLoading: false },
  status: {} as Partial<SyncStatus>,
}));
vi.mock("convex/react", () => ({ useConvexAuth: () => h.auth }));
vi.mock("@rumik/sync-react", () => ({ useSyncStatus: () => h.status }));
vi.mock("@tanstack/react-router", () => ({
  useLocation: ({ select }: { select: (location: { href: string }) => string }) =>
    select({ href: "/w/acme/t/ENG?peek=ENG-1&layout=list" }),
}));

import { NOTICE_DELAY_MS, SessionEndedNotice } from "../session-ended-notice";

const ended: Partial<SyncStatus> = { state: "error", errorCode: "UNAUTHENTICATED", pending: 3 };
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("the notice that the session ended", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.auth = { isAuthenticated: false, isLoading: false };
    h.status = ended;
  });
  afterEach(() => vi.useRealTimers());

  it("says what waits and leads back to the same screen", async () => {
    render(<SessionEndedNotice />);
    await wait(NOTICE_DELAY_MS);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your session ended. Sign in to sync 3 changes.",
    );
    const href = screen.getByText("Sign in").closest("a")?.getAttribute("href") ?? "";
    expect(new URL(href, "https://app.test").searchParams.get("redirect")).toBe(
      "/w/acme/t/ENG?peek=ENG-1&layout=list",
    );
  });

  it("stays silent when another tab takes over in time", async () => {
    const view = render(<SessionEndedNotice />);
    await wait(NOTICE_DELAY_MS - 1_000);
    h.status = { state: "idle", pending: 0 };
    view.rerender(<SessionEndedNotice />);
    await wait(NOTICE_DELAY_MS);
    expect(view.container).toBeEmptyDOMElement();
  });

  it("goes away once the member is signed in again", async () => {
    const view = render(<SessionEndedNotice />);
    await wait(NOTICE_DELAY_MS);
    h.auth = { isAuthenticated: true, isLoading: false };
    view.rerender(<SessionEndedNotice />);
    expect(view.container).toBeEmptyDOMElement();
  });

  it.each([
    ["the client is still getting its token", { isAuthenticated: false, isLoading: true }, ended],
    ["this tab has an identity", { isAuthenticated: true, isLoading: false }, ended],
    [
      "it is only offline",
      { isAuthenticated: false, isLoading: false },
      { state: "offline", pending: 3 } as const,
    ],
  ])("does not ask to sign in when %s", async (_case, auth, status) => {
    h.auth = auth;
    h.status = status;
    const view = render(<SessionEndedNotice />);
    await wait(NOTICE_DELAY_MS * 2);
    expect(view.container).toBeEmptyDOMElement();
  });
});
