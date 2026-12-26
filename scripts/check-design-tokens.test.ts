import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  countLiterals,
  EXCEPTIONS,
  findProblems,
  measure,
  readBaseline,
} from "./check-design-tokens";
import { readSources } from "./check-overlay-contracts";

const FILE = "packages/web-ui/src/components/rumik/card.tsx";
const count = (code: string) => countLiterals(FILE, code);

test("the repository matches its baseline", () => {
  const cwd = join(import.meta.dir, "..");
  expect(findProblems(readSources(cwd), readBaseline(cwd), EXCEPTIONS)).toEqual({
    higher: [],
    lower: [],
    stale: [],
  });
});

test("counts literal colors, in every form", () => {
  expect(count(`({ color: "#fff", boxShadow: "0 0 2px rgba(0,0,0,.3)" })`)).toEqual({ color: 2 });
  expect(count(`<path fill="white" stroke={"#1A2b3C80"} />`)).toEqual({ color: 2 });
  expect(count(`({ backgroundColor: "color-mix(in oklab, black 10%, transparent)" })`)).toEqual({
    color: 1,
  });
});

test("tokens, anchors, comments and masks are not colors", () => {
  expect(
    count("({ color: v5.ink, b: `color-mix(in srgb, ${v5.live} 18%, transparent)` })"),
  ).toEqual({});
  expect(count(`<a href="/docs#add">&#39;</a> // #fff\n{/* rgba(0,0,0,.5) */}`)).toEqual({});
  expect(count(`({ maskImage: "linear-gradient(0deg, #000, transparent 66%)" })`)).toEqual({});
  expect(count(`({ backgroundImage: "linear-gradient(#111, transparent)" })`)).toEqual({
    color: 1,
  });
});

test("#000 is exempt in a mask only, not in a gradient you can see", () => {
  expect(
    count(`({
      WebkitMaskImage: "linear-gradient(90deg, transparent, #000 50%)",
      maskImage: { default: "linear-gradient(#000, transparent)", [NARROW]: "none" },
    })`),
  ).toEqual({});
  expect(count(`({ backgroundImage: "linear-gradient(#000, transparent)" })`)).toEqual({
    color: 1,
  });
});

test("an anchor or an element id that looks like hex is not a color", () => {
  expect(count(`<a href="#cafe" /><use xlinkHref={"#bad"} /><path fill="url(#a1b)" />`)).toEqual(
    {},
  );
  expect(count(`({ href: "#add", mask: "url('#fade')" }); el.querySelector("#fab")`)).toEqual({});
  expect(count(`<a href="#cafe" style={{ color: "#cafe" }} />`)).toEqual({ color: 1 });
});

test("a JSX value ends at its own brace or quote, not at the end of the tag", () => {
  expect(count(`<text fontSize={11} width={100} height={20} />`)).toEqual({ fontSize: 1 });
  expect(count(`<rect borderRadius="8px" data-gap="4px" zIndex={2} tabIndex={0} />`)).toEqual({
    borderRadius: 1,
    zIndex: 1,
  });
});

test("a value split over lines is read whole", () => {
  expect(
    count(`({
      fontSize: compact
        ? "11px"
        : "13px",
      zIndex: open
        ? 40
        : 1,
      lineHeight: "20px",
    })`),
  ).toEqual({ fontSize: 2, zIndex: 2 });
  expect(count(`({\n  color: on\n    ? "white"\n    : v5.ink,\n})`)).toEqual({ color: 1 });
});

test("a named color counts in a ternary, a condition or a shorthand, in any case", () => {
  expect(count(`({ color: active ? "White" : v5.ink })`)).toEqual({ color: 1 });
  expect(count(`<path stroke={on ? v5.ink : "red"} fill="Tomato" />`)).toEqual({ color: 2 });
  expect(count(`({ color: { default: v5.ink, ":hover": "crimson" } })`)).toEqual({ color: 1 });
  expect(
    count(`({ border: "1px solid red", boxShadow: "0 0 0 2px BLACK, inset 0 1px 0 white" })`),
  ).toEqual({ color: 3 });
  expect(count("({ outline: `2px solid ${on ? v5.acc : 'blue'} red` })")).toEqual({ color: 2 });
  expect(
    count(`({ a: "RGB(0 0 0)", b: "#ABCDEF", c: "Color-Mix(in srgb, White 8%, x)" })`),
  ).toEqual({
    color: 3,
  });
});

test("a color word in copy or data is not a color", () => {
  expect(
    count(`({
      title: "The red button",
      background: "Runs in the green room",
      color: tone === "green" ? v5.live : v5.ink,
      label: "Orange",
    })`),
  ).toEqual({});
});

test("counts sizes and radii set in pixels, in conditions too", () => {
  expect(count(`({ fontSize: "13px" }); <text fontSize={11} />`)).toEqual({ fontSize: 2 });
  expect(
    count(`({ fontSize: { default: "16px", "@media (max-width: 760px)": "13px", [NARROW]: 12 } })`),
  ).toEqual({ fontSize: 3 });
  expect(
    count(`({ borderRadius: 999, borderTopLeftRadius: "8px", borderStartEndRadius: 4 })`),
  ).toEqual({ borderRadius: 3 });
  expect(count(`({ fontSize: compact ? "11px" : "13px" })`)).toEqual({ fontSize: 2 });
  expect(count("({ fontSize: `${compact ? 12 : 14}px` })")).toEqual({ fontSize: 2 });
  expect(count("({ borderRadius: `${radius}px` })")).toEqual({});
});

test("a token, zero, a share or a relative size is not a literal", () => {
  expect(
    count(`({ fontSize: typeScale.ui, borderRadius: radii.control, lineHeight: "20px" })`),
  ).toEqual({});
  expect(count(`({ borderRadius: "50%", fontSize: "0.9em", borderTopRadius: 0 })`)).toEqual({});
  expect(count(`<Glyph fontSize={size * 0.5} borderRadius={"0px"} />`)).toEqual({});
});

test("counts numeric layers and raw fields", () => {
  expect(count(`({ zIndex: 40 }); ({ zIndex: { default: 1, ":focus": -1 } })`)).toEqual({
    zIndex: 3,
  });
  expect(count("({ zIndex: layers.popover })")).toEqual({});
  expect(count("<input /><select></select><textarea\n rows={2} /><inputs />")).toEqual({
    field: 3,
  });
  expect(countLiterals("a.ts", `const html = "<input />";`)).toEqual({});
});

test("primitives, tests and other work's folders are left out", () => {
  const files = new Map(
    [
      "packages/web-ui/src/components/ui/input.tsx",
      "packages/web-ui/src/components/rumik/card.test.tsx",
      "apps/desktop-tauri/src/features/issues/__tests__/harness.tsx",
      "apps/desktop-tauri/src/features/settings/general.tsx",
    ].map((file) => [file, `({ color: "#fff" })`] as const),
  );
  expect(measure(files, {})).toEqual({});
});

test("a new literal fails, and a removed one fails until the baseline is lowered", () => {
  const files = new Map([[FILE, `({ color: "#fff", zIndex: 2 })`]]);
  const baseline = { [FILE]: { color: 1 } };
  expect(findProblems(files, baseline, {}).higher).toEqual([`${FILE}: zIndex went from 0 to 1.`]);
  files.set(FILE, "({ color: v5.ink })");
  expect(findProblems(files, baseline, {}).lower).toEqual([`${FILE}: color dropped from 1 to 0.`]);
  files.delete(FILE);
  expect(findProblems(files, baseline, {}).lower).toHaveLength(1);
});

test("an exception takes out only what it names, and a stale one fails", () => {
  const files = new Map([[FILE, `({ a: "#111", b: "#222" })`]]);
  const one = { [FILE]: { counts: { color: 1 }, reason: "data" } };
  expect(measure(files, one)).toEqual({ [FILE]: { color: 1 } });
  expect(measure(files, { [FILE]: { reason: "the whole file" } })).toEqual({});
  files.set(FILE, "<div />");
  expect(findProblems(files, {}, one).stale).toEqual([`${FILE}: its exception is out of date.`]);
  expect(findProblems(new Map(), {}, one).stale).toHaveLength(1);
});
