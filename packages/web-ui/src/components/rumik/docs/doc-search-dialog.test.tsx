import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { DocSearchDialog, type DocSearchHit } from "./doc-search-dialog";

const docs: DocSearchHit[] = [
  { id: "d1", key: "DOC-1", title: "Onboarding guide" },
  { id: "d2", key: "DOC-2", title: "" },
  { id: "d3", key: "DOC-3", title: "Release checklist" },
];

function open(options: { recentDocs?: DocSearchHit[] } = {}) {
  const onSelect = vi.fn();
  const onOpenChange = vi.fn();
  const onText = vi.fn();
  function Host() {
    const [text, setText] = useState("");
    return (
      <DocSearchDialog
        open
        onOpenChange={onOpenChange}
        text={text}
        onTextChange={(next) => {
          onText(next);
          setText(next);
        }}
        hits={text === "" ? [] : docs.filter((doc) => doc.title.toLowerCase().includes(text))}
        onSelect={onSelect}
        {...options}
      />
    );
  }
  render(<Host />);
  return { onSelect, onOpenChange, onText, user: userEvent.setup() };
}

const field = () => screen.getByRole("combobox", { name: "Search docs" });
const options = () => screen.queryAllByRole("option");
const selected = () => screen.getByRole("option", { selected: true });

describe("DocSearchDialog", () => {
  it("hints at what can be typed while the query is empty", async () => {
    open();
    expect(await screen.findByRole("dialog", { name: "Search docs" })).toBeInTheDocument();
    expect(field()).toHaveFocus();
    expect(screen.getByText(/by title or by key, such as DOC-3/)).toBeInTheDocument();
    expect(options()).toEqual([]);
    expect(screen.queryByText(/No doc matches/)).toBeNull();
  });

  it("lists the recent docs under an empty query, with key and title", async () => {
    open({ recentDocs: docs.slice(0, 2) });
    const recent = await screen.findByRole("group", { name: "Recent" });
    expect(
      within(recent)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["DOC-1Onboarding guide", "DOC-2Untitled"]);
  });

  it("moves the highlight with the arrows and opens the highlighted doc with Enter", async () => {
    const { user, onSelect } = open({ recentDocs: docs });
    await screen.findByRole("combobox", { name: "Search docs" });
    expect(selected()).toHaveTextContent("DOC-1");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(selected()).toHaveTextContent("DOC-3");
    expect(field()).toHaveAttribute("aria-activedescendant", selected().id);
    await user.keyboard("{ArrowDown}");
    expect(selected()).toHaveTextContent("DOC-1");
    await user.keyboard("{ArrowUp}{Enter}");
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("d3");
  });

  it("highlights the row under the pointer and opens it on click", async () => {
    const { user, onSelect } = open({ recentDocs: docs });
    await screen.findByRole("combobox", { name: "Search docs" });
    await user.hover(screen.getByRole("option", { name: /DOC-3/ }));
    expect(selected()).toHaveTextContent("DOC-3");
    await user.click(screen.getByRole("option", { name: /DOC-3/ }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("d3");
  });

  it("shows the matches of a query, first one highlighted", async () => {
    const { user } = open({ recentDocs: docs });
    await screen.findByRole("combobox", { name: "Search docs" });
    await user.keyboard("release");
    expect(screen.queryByRole("group", { name: "Recent" })).toBeNull();
    expect(options()).toHaveLength(1);
    expect(selected()).toHaveTextContent("DOC-3Release checklist");
  });

  it("says when nothing matches, and Enter does nothing", async () => {
    const { user, onSelect } = open();
    await screen.findByRole("combobox", { name: "Search docs" });
    await user.keyboard("zzz{Enter}");
    expect(screen.getByRole("status")).toHaveTextContent("No doc matches “zzz”.");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("closes on Escape and forgets the query", async () => {
    const { user, onOpenChange, onText } = open();
    await screen.findByRole("combobox", { name: "Search docs" });
    await user.keyboard("rel{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onText).toHaveBeenLastCalledWith("");
  });

  it("neither says nothing matches nor runs an old row while the query is being read", async () => {
    const onSelect = vi.fn();
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      onTextChange: vi.fn(),
      onSelect,
      text: "release",
      loading: true,
    };
    const user = userEvent.setup();
    const view = render(<DocSearchDialog {...props} hits={[]} />);
    await screen.findByRole("dialog", { name: "Search docs" });
    expect(screen.queryByText(/No doc matches/)).toBeNull();

    // The rows of the query before this one stay, but Enter must not open one of them.
    view.rerender(<DocSearchDialog {...props} hits={[docs[0]!]} />);
    await user.type(field(), "{Enter}");
    expect(onSelect).not.toHaveBeenCalled();

    view.rerender(<DocSearchDialog {...props} loading={false} hits={[]} />);
    expect(screen.getByText(/No doc matches/)).toBeInTheDocument();
  });
});
