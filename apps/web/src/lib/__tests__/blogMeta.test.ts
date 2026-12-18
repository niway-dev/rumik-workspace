import { describe, expect, it } from "vitest";
import { pickFeatured, readingTimeMinutes } from "../blog-meta";
import { appHref } from "../site";

describe("blog-meta", () => {
  it("estimates reading time with a 1-minute floor and strips fenced code blocks", () => {
    expect(readingTimeMinutes("")).toBe(1);
    const words = Array.from({ length: 440 }, () => "rumik").join(" ");
    expect(readingTimeMinutes(`${words}\n\`\`\`ts\nconst x = 1;\n\`\`\``)).toBe(2);
  });

  it("picks an explicitly featured post before falling back to the newest post", () => {
    const posts = [
      { id: "newest", data: { featured: false } },
      { id: "pinned", data: { featured: true } },
    ];
    expect(pickFeatured(posts)?.id).toBe("pinned");
    expect(pickFeatured([posts[0]!])?.id).toBe("newest");
    expect(pickFeatured([])).toBeUndefined();
  });
});

describe("appHref", () => {
  it("normalizes slashes between the app origin and route path", () => {
    expect(appHref("/auth/login", "https://app.rumik.dev/")).toBe(
      "https://app.rumik.dev/auth/login",
    );
    expect(appHref("auth/signup", "http://localhost:3004")).toBe(
      "http://localhost:3004/auth/signup",
    );
  });
});
