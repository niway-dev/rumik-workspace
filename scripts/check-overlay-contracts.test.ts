import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  contractSources,
  countSites,
  EXCEPTIONS,
  findProblems,
  readSources,
} from "./check-overlay-contracts";

const FILE = "packages/web-ui/src/components/rumik/share.tsx";
const TEST = "packages/web-ui/src/components/rumik/share.test.tsx";
const contract = (file: string) => `expectOverlayContract({ source: "${file}" });`;

test("the repository's overlays all have a contract", () => {
  expect(findProblems(readSources(join(import.meta.dir, "..")), EXCEPTIONS)).toEqual([]);
});

test("counts shared, hand-made and hook-driven overlays", () => {
  expect(countSites("<DialogContent /><PopoverContent side='top' />")).toBe(2);
  expect(countSites(`<div role="menu" /><ul role={"listbox"} />`)).toBe(2);
  expect(countSites("const l = useKeyboardLayer<HTMLDivElement>({ open })")).toBe(1);
  expect(countSites(`useKeyboardLayer({ open }); <div role="dialog" />`)).toBe(1);
});

test("does not count selectors, comments or other roles", () => {
  expect(countSites(`document.querySelector('[role="dialog"]')`)).toBe(0);
  expect(countSites(`// <DialogContent />\n/* role="menu" */ <div role="group" />`)).toBe(0);
});

test("a new overlay without a contract fails, and a contract settles it", () => {
  const files = new Map([[FILE, "<DialogContent /><DropdownMenuContent />"]]);
  expect(findProblems(files, {})).toHaveLength(1);
  files.set(TEST, contract(FILE));
  expect(findProblems(files, {})).toEqual([
    `${FILE}: draws 2 overlay(s), 1 with a keyboard contract.`,
  ]);
  files.set(TEST, contract(FILE) + contract(FILE));
  expect(findProblems(files, {})).toEqual([]);
});

test("only a test that runs the contract counts", () => {
  expect(contractSources(`const source = "${FILE}";`)).toEqual([]);
  expect(contractSources(contract(FILE))).toEqual([FILE]);
  expect(contractSources(`${contract(FILE)} readFileSync("${TEST}");`)).toEqual([FILE]);
  expect(contractSources(`expectOverlayContract(row);\n  [\n    "${FILE}",\n  ],`)).toEqual([FILE]);
});

test("a stale exception or contract fails", () => {
  const files = new Map([[TEST, contract(FILE)]]);
  expect(findProblems(files, {})).toEqual([`${FILE}: 1 contract(s) name a file that is gone.`]);
  files.set(FILE, "<div />");
  expect(findProblems(files, { [FILE]: { sites: 1, reason: "gone" } })).toEqual([
    `${FILE}: its exception is out of date.`,
  ]);
});

test("a glob or a URL in a string does not hide the code after it", () => {
  const code = `const a = "apps/*/src"; const b = 'https://x.dev'; <DialogContent /> /* end */`;
  expect(countSites(code)).toBe(1);
});
