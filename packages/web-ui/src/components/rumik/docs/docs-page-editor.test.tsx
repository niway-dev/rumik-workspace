import { render } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DescriptionEditorHandle } from "../description-editor-view";
import type { BlockMovePlanner } from "./block-move-port";
import { DocsPageEditor, type DocsPageEditorProps } from "./docs-page-editor";

// The view is covered by its own suites: here only what the page hands it is read.
const seen = vi.hoisted(() => ({ props: null as null | Record<string, unknown>, renders: 0 }));
vi.mock("../description-editor-view", () => ({
  DescriptionEditorView: (props: Record<string, unknown>) => {
    seen.props = props;
    seen.renders += 1;
    return <div data-testid="view" />;
  },
}));

beforeEach(() => {
  seen.props = null;
  seen.renders = 0;
});

const member = (id: string, displayName: string, status: string) => ({
  id,
  data: { displayName, status },
});

const noop = async () => ({ status: "saved" as const, rev: 1 });
const baseProps = (over: Partial<DocsPageEditorProps> = {}): DocsPageEditorProps => ({
  body: { rev: 1, content: { type: "doc", content: [{ type: "paragraph" }] } },
  onSave: noop,
  onReload: async () => null,
  onNotify: () => {},
  menus: { editorMenus: {}, onTagClick: vi.fn() },
  members: [],
  ...over,
});

const planner = (): BlockMovePlanner => ({
  availability: () => ({ enabled: false, reason: "test" }),
  capture: () => null,
  resolve: () => ({ ok: false, reason: "test" }),
});

describe("DocsPageEditor", () => {
  it("renders the page presentation with the doc defaults", () => {
    render(<DocsPageEditor {...baseProps()} />);

    expect(seen.props).toMatchObject({
      presentation: "page",
      heading: null,
      ariaLabel: "Doc body",
      noun: "doc",
    });
  });

  it("hands the view the menus, the host's planner and the editor handle", () => {
    const menus = { editorMenus: { providers: [] }, onTagClick: vi.fn() };
    const blockMovePlanner = planner();
    const ref = createRef<DescriptionEditorHandle>();
    render(<DocsPageEditor {...baseProps({ menus, blockMovePlanner })} ref={ref} />);

    expect(seen.props?.editorMenus).toBe(menus.editorMenus);
    expect(seen.props?.blockMovePlanner).toBe(blockMovePlanner);
    expect(seen.props?.editorHandleRef).toBe(ref);
  });

  it("has no planner unless the host injects one: block moves stay off", () => {
    render(<DocsPageEditor {...baseProps()} />);

    expect("blockMovePlanner" in (seen.props ?? {})).toBe(false);
  });

  it("calls the host's tag filter, whichever shape of call the view makes", () => {
    const onTagClick = vi.fn();
    render(<DocsPageEditor {...baseProps({ menus: { editorMenus: {}, onTagClick } })} />);
    const click = seen.props?.onTagClick as (tag: string, range?: unknown) => void;

    click("launch");
    click("roadmap", { tag: "roadmap", from: 3, to: 11 });

    expect(onTagClick).toHaveBeenNthCalledWith(1, "launch", { tag: "launch", from: -1, to: -1 });
    expect(onTagClick).toHaveBeenNthCalledWith(2, "roadmap", {
      tag: "roadmap",
      from: 3,
      to: 11,
    });
  });

  it("keeps the tag handler stable across renders", () => {
    const menus = { editorMenus: {}, onTagClick: vi.fn() };
    const { rerender } = render(<DocsPageEditor {...baseProps({ menus })} />);
    const first = seen.props?.onTagClick;

    rerender(<DocsPageEditor {...baseProps({ menus, readOnly: true })} />);

    expect(seen.props?.onTagClick).toBe(first);
  });

  describe("mention directory", () => {
    const directory = () =>
      seen.props?.mentionDirectory as (id: string) => { name: string } | undefined;

    it("resolves only members the replica lets this viewer see", () => {
      render(
        <DocsPageEditor
          {...baseProps({
            members: [
              member("m1", "Ana Ruiz", "active"),
              member("m2", "Ana Paused", "suspended"),
              member("m3", "Ana Gone", "removed"),
              { id: "m4", data: { displayName: "No status" } },
            ],
          })}
        />,
      );

      expect(directory()("m1")).toEqual({ name: "Ana Ruiz" });
      expect(directory()("m2")).toEqual({ name: "Ana Paused" });
      // A removed member, one with a broken row and one the replica never held are alike.
      expect(directory()("m3")).toBeUndefined();
      expect(directory()("m4")).toBeUndefined();
      expect(directory()("someone-else")).toBeUndefined();
    });

    it("is empty, not open, while the replica loads", () => {
      render(<DocsPageEditor {...baseProps({ members: undefined })} />);

      expect(directory()("m1")).toBeUndefined();
    });

    it("follows the rows when the replica changes, and is reused while it does not", () => {
      const members = [member("m1", "Ana Ruiz", "active")];
      const { rerender } = render(<DocsPageEditor {...baseProps({ members })} />);
      const first = seen.props?.mentionDirectory;

      rerender(<DocsPageEditor {...baseProps({ members, readOnly: true })} />);
      expect(seen.props?.mentionDirectory).toBe(first);

      rerender(<DocsPageEditor {...baseProps({ members: [member("m1", "Ana R.", "active")] })} />);
      expect(directory()("m1")).toEqual({ name: "Ana R." });
    });
  });
});
