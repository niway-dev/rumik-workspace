import { afterEach, describe, expect, it } from "vitest";
import { guardNativeContextMenu } from "../native-context-menu";

let remove = () => {};
afterEach(() => {
  remove();
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

const at = (selector: string) => document.querySelector(selector)!;

const nativeMenuOpens = (selector: string) =>
  at(selector).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));

const render = (dev: boolean) => {
  document.body.innerHTML = `
    <div id="row"><span id="title">Sign in</span></div>
    <p id="prose">Copy <strong>this</strong> line</p>
    <input id="input" />
    <textarea id="textarea"></textarea>
    <div contenteditable="true"><p id="editor">Draft</p></div>
    <div contenteditable="false" id="reader">Read only</div>
  `;
  remove = guardNativeContextMenu({ dev, root: document });
};

const select = (selector: string) => window.getSelection()!.selectAllChildren(at(selector));

describe("the webview's own context menu in a release build", () => {
  it("is suppressed on a plain row and on a non-editable block", () => {
    render(false);

    expect(nativeMenuOpens("#row")).toBe(false);
    expect(nativeMenuOpens("#title")).toBe(false);
    expect(nativeMenuOpens("#reader")).toBe(false);
  });

  it.each(["#input", "#textarea", "#editor"])("stays in %s", (selector) => {
    render(false);

    expect(nativeMenuOpens(selector)).toBe(true);
  });

  it("stays on selected text, and nowhere else while text is selected", () => {
    render(false);
    select("#prose");

    expect(nativeMenuOpens("#prose")).toBe(true);
    expect(nativeMenuOpens("#title")).toBe(false);
    expect(nativeMenuOpens("#row")).toBe(false);
  });
});

describe("in a dev build", () => {
  it("is left alone everywhere, for Inspect", () => {
    render(true);

    expect(nativeMenuOpens("#row")).toBe(true);
    expect(nativeMenuOpens("#input")).toBe(true);
  });
});
