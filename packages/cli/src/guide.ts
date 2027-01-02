import { GUIDE_TOPICS } from "./guides";

/** `rumik guide`: about 400 tokens an agent reads once. Every command named here exists. */
export const GUIDE = `rumik - CLI for Rumik. Add --json for deterministic JSON (warnings on stderr).
Exit codes: 0 ok, 1 error, 2 bad input, 3 auth/permission, 4 conflict.

SETUP    rumik auth login --key rmk_...   (Cloud; --url <site> for other servers; or RUMIK_URL and RUMIK_API_KEY; RUMIK_URL=cloud means Cloud)
CHECK    rumik doctor | rumik whoami | rumik context --json     (teams, statuses, labels, projects; errors list valid names)
CAN I?   rumik capabilities   run it before telling a person something cannot be done
REPO     rumik link --team CORE [--project P] [--queue S] [--agents-md]   writes rumik.json; with it, omit --team
WORKSPACE --workspace <slug> names another workspace; linked, pass neither it nor --profile; unlinked with several, ask or use it

WORKFLOW
 1. rumik issues next --start   (unlinked: --team CORE --status "Ready for Agent work")   claims and prints next issue, saves .rumik/sessions/<workspace id>/<KEY>.json
 2. rumik leases renew CORE-11              before lease ends
 3. rumik issues finish CORE-11 --status "In Review" --comment "..."   exit 4 = people changed it: issues diff CORE-11 --accept, repeat
 Also: issues start <KEY>, issues get <KEY> --comments, issues update, issues list --status <name>, issues history, comments add, leases release, drafts publish <changesetId>.

DOCS     rumik docs list --team CORE | docs get DOC-3 --md | docs create --team CORE --title T --file f.md [--spec-for CORE-11]
         rumik docs update DOC-3 --file f.md | docs publish DOC-3 --team CORE
LOCAL    rumik docs checkout ./docs --team CORE | docs status ./docs | docs push ./docs [--dry-run]   real .md files; exit 4 = conflict

IMPORT   LINEAR_API_KEY=lin_api_... rumik import linear ENG-12 --team CORE [--dry-run]
         rumik import linear --from-team ENG --team CORE [--include-closed]   read guide import first: a second run repairs nothing

MARKDOWN (descriptions and docs; anything else is refused with its line number, nothing is sent; comments are not checked)
 1. No raw HTML, footnotes or reference links/images: write [text](url).
 2. Tables are plain GFM: no alignment (:---:), no row longer than the header.
 3. No bold, italic or link around \`code\`: a code span takes no other mark.
 4. Callouts are upper case: > [!NOTE], [!TIP], [!IMPORTANT], [!WARNING], [!CAUTION] (no table inside).
 5. Link issues and docs with backlinks [[CORE-11]] or [[DOC-3]]; no YAML frontmatter in issue bodies.

NEW      rumik issues create --team CORE --title T --body-file d.md --comments-file c.json
PROJECTS rumik projects list | projects create --name "P"   unknown --project: ask the person, never drop it; docs have no project
STATUSES rumik workflow show --team CORE --json; rumik workflow apply --team CORE --preset agentic [--dry-run]
SKILL    rumik skill install [--target claude|codex|cursor|agents|all]
KEYS     drafts:write makes private drafts, publish writes live. Never edit the desktop .md mirror or use convex run shortcuts.

Retries are safe.

TOPICS   rumik guide <topic>: ${GUIDE_TOPICS.join(", ")}`;
