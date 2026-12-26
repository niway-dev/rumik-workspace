import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";
import { rangeOf, retainVisible } from "./selection";
import { useIssueSelection, type IssueSelection } from "./use-issue-selection";

let selection: IssueSelection;
const onRefuse = vi.fn();

function Harness({
  blockedReason = null,
  unselectable = [],
  menu = false,
  onDocumentEscape,
}: {
  blockedReason?: string | null;
  unselectable?: string[];
  menu?: boolean;
  onDocumentEscape?: () => void;
}) {
  selection = useIssueSelection({
    app: "web",
    os: "other",
    resetKey: "team",
    enabled: true,
    blockedReason,
    canSelect: (id) => !unselectable.includes(id),
    onRefuse,
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDocumentEscape?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onDocumentEscape]);
  return (
    <div>
      {["a", "b", "c"].map((id) => (
        <div key={id} data-issue-row={id}>
          <button type="button">{id}</button>
        </div>
      ))}
      <input aria-label="field" />
      <textarea aria-label="area" />
      <div contentEditable suppressContentEditableWarning role="textbox" aria-label="editor">
        text
      </div>
      {menu ? <div role="menu" /> : null}
    </div>
  );
}

const ids = () => [...selection.ids].sort();
const show = (order: string[]) => act(() => selection.setOrder(order));
const focus = (name: string) => act(() => screen.getByRole("button", { name }).focus());

describe("rangeOf and retainVisible", () => {
  it("takes the ids between the anchor and the target in the order shown", () => {
    expect(rangeOf(["a", "b", "c", "d"], "c", "a")).toEqual(["a", "b", "c"]);
    expect(rangeOf(["a", "b"], null, "b")).toEqual(["b"]);
    expect(rangeOf(["a", "b"], "gone", "b")).toEqual(["b"]);
    expect(rangeOf(["a", "b"], "a", "gone")).toEqual([]);
  });

  it("keeps the same set when nothing is dropped", () => {
    const selected = new Set(["a"]);
    expect(retainVisible(selected, ["a", "b"])).toBe(selected);
    expect([...retainVisible(selected, ["b"])]).toEqual([]);
  });
});

describe("useIssueSelection", () => {
  it("skips what a filter took away when it selects a range", () => {
    render(<Harness />);
    show(["a", "b", "c", "d"]);
    act(() => selection.check("a", false));
    show(["a", "c", "d"]);

    act(() => selection.check("d", true));

    expect(ids()).toEqual(["a", "c", "d"]);
  });

  it("toggles the focused row with X and selects all with Mod+A, only what can be selected", () => {
    render(<Harness unselectable={["b"]} />);
    show(["a", "b", "c"]);

    focus("c");
    fireEvent.keyDown(document.activeElement!, { key: "x" });
    expect(ids()).toEqual(["c"]);
    fireEvent.keyDown(document.activeElement!, { key: "x" });
    expect(ids()).toEqual([]);

    fireEvent.keyDown(document.body, { key: "a", ctrlKey: true });
    expect(ids()).toEqual(["a", "c"]);
  });

  it.each(["field", "area", "editor"])("leaves X and Mod+A to the %s", (name) => {
    render(<Harness />);
    show(["a", "b"]);
    const target = screen.getByLabelText(name);
    act(() => target.focus());

    const typedX = fireEvent.keyDown(target, { key: "x" });
    const selectText = fireEvent.keyDown(target, { key: "a", ctrlKey: true });

    expect(ids()).toEqual([]);
    expect(typedX && selectText).toBe(true);
  });

  it("clears on Escape before anything else hears it", () => {
    const closeSomething = vi.fn();
    render(<Harness onDocumentEscape={closeSomething} />);
    show(["a"]);
    act(() => selection.check("a", false));

    fireEvent.keyDown(screen.getByRole("button", { name: "a" }), { key: "Escape" });
    expect(ids()).toEqual([]);
    expect(closeSomething).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole("button", { name: "a" }), { key: "Escape" });
    expect(closeSomething).toHaveBeenCalledTimes(1);
  });

  it("leaves Escape to an open menu", () => {
    render(<Harness menu />);
    show(["a"]);
    act(() => selection.check("a", false));

    fireEvent.keyDown(document.body, { key: "Escape" });

    expect(ids()).toEqual(["a"]);
  });

  it("clears and refuses with the reason while blocked", () => {
    const { rerender } = render(<Harness />);
    show(["a"]);
    act(() => selection.check("a", false));

    rerender(<Harness blockedReason="Draft mode" />);
    expect(ids()).toEqual([]);
    act(() => selection.check("a", false));

    expect(ids()).toEqual([]);
    expect(onRefuse).toHaveBeenCalledWith("Draft mode");
  });
});
