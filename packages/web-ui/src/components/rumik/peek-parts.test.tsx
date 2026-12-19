import { act, cleanup, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChipPicker } from "./chip-picker";
import { IssueDateFields } from "./issue-date-fields";
import { IssuePeekHeader } from "./issue-peek-header";
import { peekPriorityOptions } from "./issue-peek/peek-options";
import { IssueSubIssues, type SubIssue } from "./issue-sub-issues";
import { useSheetPresence } from "../ui/sheet-presence";
import { getPeekLayout, PEEK_LAYOUT_STORAGE_KEY } from "../../lib/peek-layout-preference";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("ChipPicker, property variant", () => {
  const options = [
    { value: "", label: "No assignee" },
    { value: "m1", label: "Ada" },
    { value: "m2", label: "Grace" },
  ];

  it("shows the muted label of the none choice and picks from the popup", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <ChipPicker
        variant="property"
        label="Assignee"
        value=""
        options={options}
        onChange={onChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Assignee: No assignee" });
    expect(trigger).toHaveTextContent("No assignee");
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Ada" }));
    expect(onChange).toHaveBeenCalledWith("m1");
  });

  it("summarizes a multiple pick as the first value and a count", () => {
    render(
      <ChipPicker
        variant="property"
        multiple
        label="Labels"
        emptyText="No labels"
        value={["m1", "m2"]}
        options={options}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("combobox", { name: /Labels:/ })).toHaveTextContent("Ada +1");
  });

  it("says so when a multiple picker has nothing picked", () => {
    render(
      <ChipPicker
        variant="property"
        multiple
        label="Labels"
        emptyText="No labels"
        value={[]}
        options={options}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("combobox", { name: /Labels:/ })).toHaveTextContent("No labels");
  });

  it("shows the priority glyph bare inside the pill, with no frame of its own", () => {
    render(
      <ChipPicker
        variant="property"
        label="Priority"
        value="1"
        options={peekPriorityOptions()}
        onChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Priority: Urgent" });
    const glyph = within(trigger).getByLabelText("Priority: Urgent");
    expect(glyph.parentElement).toHaveAttribute("aria-hidden", "true");
    expect(glyph.parentElement?.parentElement).toBe(trigger);
  });

  it("does not open when disabled", async () => {
    const user = userEvent.setup();
    render(
      <ChipPicker
        variant="property"
        disabled
        label="Assignee"
        value=""
        options={options}
        onChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Assignee: No assignee" });
    expect(trigger).toBeDisabled();
    await user.click(trigger);
    expect(screen.queryByRole("option")).toBeNull();
  });
});

describe("IssueDateFields, chip variant", () => {
  it("shows both dates on one line and pairs them with Start and Due", () => {
    render(
      <IssueDateFields variant="chip" startDate="2026-12-01" dueDate={null} onChange={vi.fn()} />,
    );
    expect(screen.getByText("Start")).toBeInTheDocument();
    expect(screen.getByText("Due")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Due date/ })).toHaveTextContent("None");
  });
});

describe("IssuePeekHeader", () => {
  it("shows the position and steps with the previous and next buttons", async () => {
    const user = userEvent.setup();
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    render(
      <IssuePeekHeader
        position={{ index: 1, total: 5 }}
        onPrevious={onPrevious}
        onNext={onNext}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Position in the list")).toHaveTextContent("2 / 5");
    await user.click(screen.getByRole("button", { name: "Previous issue" }));
    await user.click(screen.getByRole("button", { name: "Next issue" }));
    expect(onPrevious).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("disables a step with no target and hides what the app cannot do", () => {
    render(
      <IssuePeekHeader position={{ index: 1, total: 1 }} onNext={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "Previous issue" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "Full page" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
  });

  it("copies the link, renders the menu slot and closes", async () => {
    const user = userEvent.setup();
    const onCopyLink = vi.fn();
    const onClose = vi.fn();
    render(
      <IssuePeekHeader position={null} onCopyLink={onCopyLink} onClose={onClose}>
        <button type="button">Issue actions</button>
      </IssuePeekHeader>,
    );
    expect(screen.queryByLabelText("Position in the list")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(onCopyLink).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Issue actions" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close peek" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("switches the device-wide peek layout from Full page and the side/modal pair", async () => {
    globalThis.localStorage.removeItem(PEEK_LAYOUT_STORAGE_KEY);
    const user = userEvent.setup();
    render(<IssuePeekHeader position={null} onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Side peek" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Center modal" }));
    expect(getPeekLayout()).toBe("modal");
    expect(screen.getByRole("button", { name: "Center modal" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(screen.getByRole("button", { name: "Full page" }));
    expect(getPeekLayout()).toBe("full");
    // Pressed again, Full page goes back to the side peek.
    expect(screen.getByRole("button", { name: "Exit full page" })).not.toHaveAttribute(
      "aria-pressed",
    );
    await user.click(screen.getByRole("button", { name: "Exit full page" }));
    expect(getPeekLayout()).toBe("side");
    expect(globalThis.localStorage.getItem(PEEK_LAYOUT_STORAGE_KEY)).toBe("side");
  });

  it("hides the layout controls when asked", () => {
    render(<IssuePeekHeader position={null} hideLayoutControls onClose={vi.fn()} />);
    expect(screen.queryByRole("group", { name: "Open as" })).toBeNull();
  });
});

describe("IssueSubIssues", () => {
  const issues: SubIssue[] = [
    {
      id: "a",
      token: "ENG-2",
      key: "ENG-2",
      title: "Wire the form",
      statusName: "Done",
      statusCategory: "completed",
    },
    {
      id: "b",
      token: "ENG-3",
      key: "ENG-3",
      title: "Add tests",
      statusName: "In Progress",
      statusCategory: "started",
    },
    {
      id: "c",
      token: null,
      key: "DRAFT",
      title: "Unsynced child",
      statusName: "Todo",
      statusCategory: "unstarted",
    },
  ];

  it("counts only the completed children in the heading", () => {
    render(<IssueSubIssues issues={issues} onOpen={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Sub-issues · 1 of 3" })).toBeInTheDocument();
  });

  it("lists each child by its status glyph and title, without its key", () => {
    render(<IssueSubIssues issues={issues} onOpen={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Add tests/ })).toBeInTheDocument();
    expect(screen.queryByText("ENG-3")).not.toBeInTheDocument();
  });

  it("opens a child by its token and disables one that cannot open", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<IssueSubIssues issues={issues} onOpen={onOpen} />);
    await user.click(screen.getByRole("button", { name: /Add tests/ }));
    expect(onOpen).toHaveBeenCalledWith("ENG-3");
    expect(screen.getByRole("button", { name: /Unsynced child/ })).toBeDisabled();
  });

  it("renders nothing without children", () => {
    const { container } = render(<IssueSubIssues issues={[]} onOpen={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("useSheetPresence", () => {
  it("is mounted at once when it starts open", () => {
    const { result } = renderHook(() => useSheetPresence(true));
    expect(result.current.mounted).toBe(true);
  });

  it("keeps the panel mounted while it leaves, then unmounts it", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => useSheetPresence(open), {
      initialProps: { open: true },
    });
    rerender({ open: false });
    expect(result.current.mounted).toBe(true);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current.mounted).toBe(false);
  });

  it("ends the leave when the panel's own transition finishes", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => useSheetPresence(open), {
      initialProps: { open: true },
    });
    rerender({ open: false });
    const panel = document.createElement("aside");
    act(() => {
      result.current.onTransitionEnd({ target: panel, currentTarget: panel });
    });
    expect(result.current.mounted).toBe(false);
  });

  it("mounts when it opens later", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ open }) => useSheetPresence(open), {
      initialProps: { open: false },
    });
    expect(result.current.mounted).toBe(false);
    rerender({ open: true });
    expect(result.current.mounted).toBe(true);
  });
});
