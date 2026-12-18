import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DraftBar } from "./draft-bar";

const summary = { text: "+1 new · 2 edited", total: 3 };

describe("DraftBar", () => {
  it("shows the private-draft pill, the name, the summary and Discard and Publish", () => {
    render(
      <DraftBar
        name="Auth & sync refactor"
        summary={summary}
        busy={false}
        onDiscard={() => undefined}
        onPublish={() => undefined}
      />,
    );
    const bar = screen.getByRole("group", { name: "Private draft" });
    expect(bar).toHaveTextContent("Private draft");
    expect(bar).toHaveTextContent("Auth & sync refactor");
    expect(bar).toHaveTextContent("+1 new · 2 edited");
    expect(screen.getByRole("button", { name: "Discard" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publish 3" })).toBeInTheDocument();
  });

  it("draws Review diff only when a handler is passed", async () => {
    const onReview = vi.fn();
    const { rerender } = render(
      <DraftBar
        summary={summary}
        busy={false}
        onDiscard={() => undefined}
        onPublish={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: "Review diff" })).toBeNull();
    rerender(
      <DraftBar
        summary={summary}
        busy={false}
        onReview={onReview}
        onDiscard={() => undefined}
        onPublish={() => undefined}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Review diff" }));
    expect(onReview).toHaveBeenCalledOnce();
  });

  it("publishes and discards through their handlers, and draws nothing without ops", async () => {
    const onPublish = vi.fn();
    const onDiscard = vi.fn();
    const { rerender } = render(
      <DraftBar summary={summary} busy={false} onDiscard={onDiscard} onPublish={onPublish} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Publish 3" }));
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onPublish).toHaveBeenCalledOnce();
    expect(onDiscard).toHaveBeenCalledOnce();
    rerender(<DraftBar summary={null} busy={false} onDiscard={onDiscard} onPublish={onPublish} />);
    expect(screen.queryByRole("group", { name: "Private draft" })).toBeNull();
  });
});
