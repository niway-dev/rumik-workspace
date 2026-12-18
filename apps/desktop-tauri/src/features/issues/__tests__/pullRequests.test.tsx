import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { renderShell, WORKSPACE_ID } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const LIST = getFunctionName(api.github.listIssuePullRequests);

const link = (patch: Record<string, unknown> = {}) => ({
  id: "l1",
  number: 42,
  title: "Fix the login redirect",
  url: "https://github.com/acme/web/pull/42",
  repoFullName: "acme/web",
  state: "open",
  reviewState: "approved",
  trusted: true,
  isFork: false,
  ...patch,
});

const openPeek = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
  return screen.findByRole("complementary", { name: "Issue peek" });
};

describe("linked pull requests in the peek (desktop)", () => {
  it("lists the pull requests of the issue with state, review and the external fork flag", async () => {
    const user = userEvent.setup();
    const calls: unknown[] = [];
    // A live query returns the same reference until the data changes.
    const links = [
      link(),
      link({
        id: "l2",
        number: 7,
        title: "Docs from a fork",
        url: "https://github.com/acme/web/pull/7",
        state: "draft",
        reviewState: "none",
        trusted: false,
        isFork: true,
      }),
    ];
    await renderShell({
      live: (ref, args) => {
        if (getFunctionName(ref as never) !== LIST) return undefined;
        calls.push(args);
        return links;
      },
    });
    const peek = await openPeek(user);

    expect(
      await within(peek).findByRole("link", { name: /Fix the login redirect/ }),
    ).toHaveAttribute("href", "https://github.com/acme/web/pull/42");
    expect(within(peek).getByText("Open")).toBeInTheDocument();
    expect(within(peek).getByText("Approved")).toBeInTheDocument();
    expect(within(peek).getByText("Draft")).toBeInTheDocument();
    expect(within(peek).getAllByText("External fork")).toHaveLength(1);
    expect(calls[0]).toEqual({ workspaceId: WORKSPACE_ID, issueId: "i1" });
  });

  it("renders nothing when the issue has no linked pull request", async () => {
    const user = userEvent.setup();
    const none: unknown[] = [];
    let asked = 0;
    await renderShell({
      live: (ref) => {
        if (getFunctionName(ref as never) !== LIST) return undefined;
        asked += 1;
        return none;
      },
    });
    const peek = await openPeek(user);

    await waitFor(() => expect(asked).toBeGreaterThan(0));
    expect(within(peek).queryByText("Pull requests")).not.toBeInTheDocument();
  });

  it("does not query while offline and says why", async () => {
    const user = userEvent.setup();
    const calls: unknown[] = [];
    await renderShell({
      status: { state: "offline" },
      live: (ref, args) => {
        if (getFunctionName(ref as never) === LIST) calls.push(args);
        return undefined;
      },
    });
    const peek = await openPeek(user);

    expect(await within(peek).findByText(/Pull requests need a connection/)).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });
});
