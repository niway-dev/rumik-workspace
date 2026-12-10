import { lazy } from "react";
import { createFileRoute, notFound } from "@tanstack/react-router";

// The screen pulls in the whole editor (about 2 MB). `import.meta.env.DEV` is a build-time constant,
// so a production build drops the dynamic import and the editor never reaches the bundle.
const MarkdownRoundTrip = import.meta.env.DEV
  ? lazy(() => import("../../components/markdown-round-trip"))
  : () => null;

/**
 * Dev screen for the Markdown <-> editor round trip. It needs no account, so it sits outside
 * `_authenticated`, and it is a 404 in a production build.
 */
export const Route = createFileRoute("/dev/markdown")({
  beforeLoad: () => {
    if (import.meta.env.PROD) throw notFound();
  },
  component: MarkdownRoundTrip,
});
