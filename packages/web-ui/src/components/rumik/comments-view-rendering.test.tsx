import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { CommentsViewProps, CommentViewItem } from "./comments-view";

const counts = vi.hoisted(() => ({ markdown: 0 }));

vi.mock("./comment-markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./comment-markdown")>();
  const React = await import("react");
  return {
    ...actual,
    CommentMarkdown: (props: Parameters<typeof actual.CommentMarkdown>[0]) => {
      counts.markdown += 1;
      return React.createElement(actual.CommentMarkdown, props);
    },
  };
});

import { CommentsView } from "./comments-view";

const comment = (index: number): CommentViewItem => ({
  id: `c-${index}`,
  authorName: `Author ${index}`,
  createdLabel: "2m ago",
  edited: false,
  deleted: false,
  body: `**Comment body ${index}** with [@Ana](rumik-member:m1)`,
});

describe("CommentsView render isolation", () => {
  it("typing 10 characters in the composer re-renders none of 20 existing CommentMarkdown bodies", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn<CommentsViewProps["onSend"]>(async () => {});
    const comments = Array.from({ length: 20 }, (_, index) => comment(index));
    counts.markdown = 0;

    render(<CommentsView comments={comments} onSend={onSend} newId={() => "op-1"} />);
    expect(counts.markdown).toBe(20);

    const box = screen.getByLabelText("Add a comment");
    await user.type(box, "abcdefghij");
    expect(box).toHaveValue("abcdefghij");
    expect(counts.markdown).toBe(20);
  });
});
