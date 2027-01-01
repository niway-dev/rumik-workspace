import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CommentMarkdown } from "./comment-markdown";

const people = [{ id: "m1", label: "Ana Ruiz" }];

describe("CommentMarkdown", () => {
  it("renders bold, italic, code and lists", () => {
    const { container } = render(
      <CommentMarkdown body={"**bold** _it_ `code`\n\n- one\n- two\n\n1. first"} />,
    );
    expect(container.querySelector("strong")).toHaveTextContent("bold");
    expect(container.querySelector("em")).toHaveTextContent("it");
    expect(container.querySelector("code")).toHaveTextContent("code");
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelectorAll("ol li")).toHaveLength(1);
  });

  it("renders raw HTML as text, never as elements", () => {
    const { container } = render(
      <CommentMarkdown body={'<script>alert(1)</script> <img src=x onerror="boom()"> <b>hi</b>'} />,
    );
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.textContent).toContain("<b>hi</b>");
  });

  it("opens http links safely and drops script links", () => {
    render(<CommentMarkdown body={"[docs](https://example.com) [bad](javascript:alert(1))"} />);
    const link = screen.getByRole("link", { name: "docs" });
    expect(link).toHaveAttribute("href", "https://example.com");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    expect(screen.getByText("bad")).toBeInTheDocument();
  });

  it("renders a member mention as a mention, not a link, using the current name", () => {
    const { container } = render(
      <CommentMarkdown body="[@Ana R.](rumik-member:m1) please look" people={people} />,
    );
    const mention = container.querySelector('[data-mention="person"]');
    expect(mention).toHaveTextContent("@Ana Ruiz");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("keeps the stored name for a member that is not in the list", () => {
    const { container } = render(<CommentMarkdown body="[@Gone](rumik-member:zz)" />);
    expect(container.querySelector('[data-mention="person"]')).toHaveTextContent("@Gone");
  });

  it("renders the typed @username of a known person as a mention, and no other", () => {
    const { container } = render(
      <CommentMarkdown
        body={"Ask @Ana.Ruiz. Not @nobody, `@ana.ruiz` or me@ana.ruiz #launch"}
        people={[{ id: "m1", label: "Ana Ruiz", username: "ana.ruiz" }]}
      />,
    );
    const mentions = [...container.querySelectorAll('[data-mention="person"]')];
    expect(mentions.map((mention) => mention.textContent)).toEqual(["@Ana Ruiz"]);
    expect(container).toHaveTextContent(
      "Ask @Ana Ruiz. Not @nobody, @ana.ruiz or me@ana.ruiz #launch",
    );
  });

  it("renders [[Title]] as a document chip and #tag as a tag chip, but not inside code", () => {
    const { container } = render(
      <CommentMarkdown body={"see [[Launch spec]] #bug and `[[no]] #no`"} />,
    );
    expect(container.querySelector('[data-mention="document"]')).toHaveTextContent("Launch spec");
    expect(container.querySelector('[data-mention="tag"]')).toHaveTextContent("#bug");
    expect(container.querySelector("code")).toHaveTextContent("[[no]] #no");
    expect(container.querySelectorAll("[data-mention]")).toHaveLength(2);
  });

  it("does not turn headings or images into elements", () => {
    const { container } = render(<CommentMarkdown body={"# Big\n\n![x](https://e.com/a.png)"} />);
    expect(container.querySelector("h1")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("Big");
  });

  it("renders an accented tag as one chip", () => {
    const { container } = render(<CommentMarkdown body="needs #Diseño-final now" />);
    expect(container.querySelector('[data-mention="tag"]')).toHaveTextContent("#Diseño-final");
  });
});
