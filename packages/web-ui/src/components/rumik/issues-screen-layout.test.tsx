import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { IssuesScreenLayout } from "./issues-screen-layout";

const frame = (peek?: React.ReactNode) => (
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
    <IssuesScreenLayout.Content peek={peek}>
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
});
