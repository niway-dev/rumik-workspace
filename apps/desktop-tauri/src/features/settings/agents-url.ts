/**
 * The web's Settings → Agents address for a workspace. Agents and their keys are web-only in 8a: the
 * desktop shows where to go, never a form. Without a slug (the workspace row is not here yet) it is
 * the web's root, which lands on the same workspace picker.
 */
export function agentsUrlOf(webUrl: string, slug: string | null): string {
  const base = webUrl.replace(/\/+$/, "");
  return slug === null ? base : `${base}/w/${slug}/settings/agents`;
}
