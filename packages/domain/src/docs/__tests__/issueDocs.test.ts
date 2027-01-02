import { describe, expect, it } from "vitest";
import {
  addIssueDocs,
  MAX_ISSUE_DOC_IDS,
  removeIssueDoc,
  stopUsingIssueDocAsSpec,
  setIssueDocAsSpec,
} from "../issue-docs";

describe("addIssueDocs", () => {
  it("makes the first document the spec when the issue has none", () => {
    expect(addIssueDocs({}, ["d1"])).toEqual({ specDocId: "d1" });
  });

  it("makes the first of several added documents the spec and the rest attachments", () => {
    expect(addIssueDocs({ specDocId: null, docIds: [] }, ["d1", "d2", "d3"])).toEqual({
      specDocId: "d1",
      docIds: ["d2", "d3"],
    });
  });

  it("appends to the documents of an issue that already has a spec", () => {
    expect(addIssueDocs({ specDocId: "s", docIds: ["d1"] }, ["d2", "d3"])).toEqual({
      docIds: ["d1", "d2", "d3"],
    });
  });

  it("appends without promoting when there is no spec but documents exist", () => {
    expect(addIssueDocs({ specDocId: null, docIds: ["d1"] }, ["d2"])).toEqual({
      docIds: ["d1", "d2"],
    });
  });

  it("drops duplicates, skips attached documents and returns null when nothing is new", () => {
    const state = { specDocId: "s", docIds: ["d1"] };
    expect(addIssueDocs(state, ["d1", "d2", "d2", "s", "d3"])).toEqual({
      docIds: ["d1", "d2", "d3"],
    });
    expect(addIssueDocs(state, ["d1", "s"])).toBeNull();
    expect(addIssueDocs(state, [])).toBeNull();
  });

  it("allows 20 documents through docIds and refuses more", () => {
    const twenty = Array.from({ length: MAX_ISSUE_DOC_IDS }, (_, index) => `d${index + 1}`);
    expect(addIssueDocs({ specDocId: "s", docIds: twenty.slice(0, 19) }, ["d20"])).toEqual({
      docIds: twenty,
    });
    expect(() => addIssueDocs({ specDocId: "s", docIds: twenty }, ["d21"])).toThrow(RangeError);
    expect(() => addIssueDocs({}, ["s", ...twenty, "d21"])).toThrow(RangeError);
    expect(addIssueDocs({}, ["s", ...twenty])).toEqual({ specDocId: "s", docIds: twenty });
  });
});

describe("setIssueDocAsSpec", () => {
  it("moves an attachment to the spec and demotes the old spec in one patch", () => {
    expect(setIssueDocAsSpec({ specDocId: "s", docIds: ["d1", "d2"] }, "d2")).toEqual({
      specDocId: "d2",
      docIds: ["s", "d1"],
    });
  });

  it("sets a spec when there was none", () => {
    expect(setIssueDocAsSpec({ specDocId: null, docIds: ["d1", "d2"] }, "d2")).toEqual({
      specDocId: "d2",
      docIds: ["d1"],
    });
    expect(setIssueDocAsSpec({}, "d1")).toEqual({
      specDocId: "d1",
    });
  });

  it("is null when the document already is the spec or is empty", () => {
    expect(setIssueDocAsSpec({ specDocId: "s", docIds: ["d1"] }, "s")).toBeNull();
    expect(setIssueDocAsSpec({ specDocId: "s" }, "")).toBeNull();
  });

  it("refuses to overflow docIds when demoting the old spec", () => {
    const twenty = Array.from({ length: MAX_ISSUE_DOC_IDS }, (_, index) => `d${index + 1}`);
    expect(setIssueDocAsSpec({ specDocId: "s", docIds: twenty }, "d1")).toEqual({
      specDocId: "d1",
      docIds: ["s", ...twenty.slice(1)],
    });
    expect(() => setIssueDocAsSpec({ specDocId: "s", docIds: twenty }, "new")).toThrow(RangeError);
  });
});

describe("stopUsingIssueDocAsSpec", () => {
  it("keeps the former spec attached as the first attachment", () => {
    expect(stopUsingIssueDocAsSpec({ specDocId: "s", docIds: ["d1", "d2"] })).toEqual({
      specDocId: null,
      docIds: ["s", "d1", "d2"],
    });
    expect(stopUsingIssueDocAsSpec({ specDocId: "s" })).toEqual({
      specDocId: null,
      docIds: ["s"],
    });
  });

  it("refuses to exceed the docIds cap", () => {
    const twenty = Array.from({ length: MAX_ISSUE_DOC_IDS }, (_, index) => `d${index + 1}`);
    expect(() => stopUsingIssueDocAsSpec({ specDocId: "s", docIds: twenty })).toThrow(RangeError);
  });

  it("is null when there is no spec", () => {
    expect(stopUsingIssueDocAsSpec({})).toBeNull();
    expect(stopUsingIssueDocAsSpec({ specDocId: null, docIds: ["d1"] })).toBeNull();
  });
});

describe("removeIssueDoc", () => {
  it("removes the spec without promoting anything", () => {
    expect(removeIssueDoc({ specDocId: "s", docIds: ["d1"] }, "s")).toEqual({ specDocId: null });
  });

  it("removes an attachment and keeps order", () => {
    expect(removeIssueDoc({ specDocId: "s", docIds: ["d1", "d2", "d3"] }, "d2")).toEqual({
      docIds: ["d1", "d3"],
    });
  });

  it("clears docIds with an empty list when the last attachment leaves", () => {
    expect(removeIssueDoc({ specDocId: "s", docIds: ["d1"] }, "d1")).toEqual({ docIds: [] });
  });

  it("is null for a document not on the issue", () => {
    expect(removeIssueDoc({ specDocId: "s", docIds: ["d1"] }, "d2")).toBeNull();
    expect(removeIssueDoc({}, "d1")).toBeNull();
  });
});
