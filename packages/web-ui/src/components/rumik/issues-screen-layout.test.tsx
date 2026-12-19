import { act, render, screen } from "@testing-library/react";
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
