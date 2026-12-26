/**
 * The web's Connected accounts address for a workspace, where a member connects a GitHub account.
 * The desktop only shows the synced login, so it points there instead of embedding a form.
 */
export function accountsUrlOf(webUrl: string, slug: string | null): string {
  const base = webUrl.replace(/\/+$/, "");
  return slug === null ? base : `${base}/w/${slug}/settings/accounts`;
}

/**
 * The web's settings address of one team (members, join requests, labels, description). The
 * desktop's team overview points there for a lead or an admin.
 */
export function teamSettingsUrlOf(webUrl: string, slug: string, teamKey: string): string {
  return `${webUrl.replace(/\/+$/, "")}/w/${slug}/team/${teamKey}/settings`;
}
