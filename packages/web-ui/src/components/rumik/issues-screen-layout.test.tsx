import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setPeekLayout } from "../../lib/peek-layout-preference";
import { IssuesScreenLayout } from "./issues-screen-layout";

afterEach(() => act(() => setPeekLayout("side")));

const frame = (peek?: React.ReactNode, onDismissPeek?: () => void) => (
  <IssuesScreenLayout>
    <IssuesScreenLayout.Header
      teamName="Dev"
      teamKey="DV"
      tabs={<span>All issues tab</span>}
      actions={<button type="button">New issue</button>}
    />
    <IssuesScreenLayout.Toolbar
      start={<button type="button">Filter</button>}
      end={<span>Search</span>}
    />
    <IssuesScreenLayout.Content
      peek={peek}
      {...(onDismissPeek === undefined ? {} : { onDismissPeek })}
    >
      <p>Board content</p>
    </IssuesScreenLayout.Content>
  </IssuesScreenLayout>
);

describe("IssuesScreenLayout", () => {
  it("names the team and the page in row 1 and shows both header rows", () => {
    render(frame());
    expect(screen.getByRole("heading", { level: 1, name: "Dev" })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Issues");
    expect(screen.getByText("All issues tab")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New issue" })).toBeInTheDocument();
    expect(screen.getByRole("toolbar", { name: "Issue filters" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter" })).toBeInTheDocument();
    expect(screen.getByText("Search")).toBeInTheDocument();
  });

  it("puts the board or list in the content row", () => {
    render(frame());
    expect(screen.getByText("Board content")).toBeInTheDocument();
  });

  it("mounts the peek beside the content when one is open", () => {
    render(frame(<section aria-label="Issue peek">Peek body</section>));
    expect(screen.getByRole("region", { name: "Issue peek" })).toBeInTheDocument();
    expect(screen.getByText("Peek body")).toBeInTheDocument();
  });

  it("renders no peek column when there is no peek", () => {
    const { container } = render(frame(null));
    expect(screen.queryByText("Peek body")).toBeNull();
    expect(container.querySelectorAll("header")).toHaveLength(1);
    expect(screen.getByText("Board content").parentElement?.nextElementSibling).toBeNull();
  });

  it("dims the board behind the modal layout and closes the peek from the backdrop", async () => {
    act(() => setPeekLayout("modal"));
    const onDismissPeek = vi.fn();
    const { container } = render(
      frame(<section aria-label="Issue peek">Peek body</section>, onDismissPeek),
    );
    expect(container.querySelector("[data-peek-layout]")).toHaveAttribute(
      "data-peek-layout",
      "modal",
    );
    await userEvent.click(screen.getByRole("button", { name: "Close peek" }));
    expect(onDismissPeek).toHaveBeenCalledTimes(1);
  });

  it("draws no backdrop in the side layout", () => {
    render(frame(<section aria-label="Issue peek">Peek body</section>, vi.fn()));
    expect(screen.queryByRole("button", { name: "Close peek" })).toBeNull();
  });
});

describe("IssuesScreenLayout focus after the peek closes", () => {
  const view = (openId: string | null) => (
    <IssuesScreenLayout>
      <IssuesScreenLayout.Content
        peekIssueId={openId}
        peek={openId === null ? null : <button type="button">In the peek</button>}
        onDismissPeek={() => {}}
      >
        {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- stands in for a board card. */}
        <div data-board-card="i1" tabIndex={0}>
          Card
        </div>
        <button type="button">Elsewhere</button>
      </IssuesScreenLayout.Content>
    </IssuesScreenLayout>
  );

  it("goes to the issue's card when the peek held it", () => {
    const { rerender } = render(view("i1"));
    act(() => screen.getByRole("button", { name: "In the peek" }).focus());

    rerender(view(null));

    expect(screen.getByText("Card")).toHaveFocus();
  });

  it("survives a peek id from the URL that is not a valid selector", () => {
    const { rerender } = render(view('x"] \\'));
    act(() => screen.getByRole("button", { name: "In the peek" }).focus());

    expect(() => rerender(view(null))).not.toThrow();
  });

  it("goes to the card when the modal backdrop closes the peek", () => {
    act(() => setPeekLayout("modal"));
    const { rerender } = render(view("i1"));
    act(() => screen.getByRole("button", { name: "In the peek" }).focus());
    act(() => screen.getByRole("button", { name: "Close peek" }).focus());

    rerender(view(null));

    expect(screen.getByText("Card")).toHaveFocus();
  });

  it("stays where it is when it had left the peek", () => {
    const { rerender } = render(view("i1"));
    act(() => screen.getByRole("button", { name: "In the peek" }).focus());
    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());

    rerender(view(null));

    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });
});

describe("focus on a new issue", () => {
  const view = (cards: string[], onIssueFocused = vi.fn()) => (
    <IssuesScreenLayout>
      <IssuesScreenLayout.Content
        peek={<button type="button">In the peek</button>}
        peekIssueId="new"
        focusIssueId="new"
        onIssueFocused={onIssueFocused}
      >
        {cards.map((id) => (
          <div key={id} data-board-card={id} tabIndex={-1}>
            Card {id}
          </div>
        ))}
        <button type="button">Elsewhere</button>
      </IssuesScreenLayout.Content>
    </IssuesScreenLayout>
  );

  it("waits for the card the replica has not shown yet, then focuses it", async () => {
    const onIssueFocused = vi.fn();
    const { rerender } = render(view(["old"], onIssueFocused));
    expect(screen.getByText("Card old")).not.toHaveFocus();

    rerender(view(["old", "new"], onIssueFocused));

    await waitFor(() => expect(screen.getByText("Card new")).toHaveFocus());
    expect(onIssueFocused).toHaveBeenCalledTimes(1);
  });

  it("focuses the peek when the view does not show the issue", async () => {
    render(view(["old"]));
    await waitFor(() => expect(screen.getByRole("button", { name: "In the peek" })).toHaveFocus(), {
      timeout: 2000,
    });
  });

  it("leaves focus alone once the member does something else", async () => {
    const onIssueFocused = vi.fn();
    const { rerender } = render(view(["old"], onIssueFocused));
    await userEvent.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(onIssueFocused).toHaveBeenCalledTimes(1);

    rerender(view(["old", "new"], onIssueFocused));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });
});
