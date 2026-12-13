import { lazy } from "react";
import { createFileRoute, notFound, redirect } from "@tanstack/react-router";

// Like `/dev/markdown`: the screen pulls in the editor, and `import.meta.env.DEV` is a build-time
// constant, so a production build drops the dynamic import and the editor never reaches the bundle.
const DocsOtSpike = import.meta.env.DEV
  ? lazy(() => import("../../components/docs-ot-spike/docs-ot-spike"))
  : () => null;

type Search = { workspaceId?: string; docId?: string };

/**
 * Dev screen of the Layer 7.0 spike. Unlike `/dev/markdown` it needs a Convex session (the
 * guarded functions), so it checks `isAuthenticated`, and it is a 404 in a production build.
 */
export const Route = createFileRoute("/dev/docs-ot-spike")({
  validateSearch: (search: Record<string, unknown>): Search => ({
    ...(typeof search.workspaceId === "string" ? { workspaceId: search.workspaceId } : {}),
    ...(typeof search.docId === "string" ? { docId: search.docId } : {}),
  }),
  beforeLoad: ({ context, location }) => {
    if (import.meta.env.PROD) throw notFound();
    if (!context.isAuthenticated) {
      throw redirect({ to: "/auth/login", search: { redirect: location.href } });
    }
  },
  component: Screen,
});

function Screen() {
  const { workspaceId, docId } = Route.useSearch();
  if (workspaceId === undefined) {
    return (
      <p style={{ padding: 16 }}>
        Add ?workspaceId=&lt;workspace id&gt;&amp;docId=&lt;id&gt; to the URL.
      </p>
    );
  }
  return <DocsOtSpike workspaceId={workspaceId} docId={docId ?? "spike"} />;
}
