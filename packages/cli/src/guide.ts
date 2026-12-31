/** `rumik guide`: about 400 tokens an agent reads once. Every command named here exists. */
export const GUIDE = `rumik - command line for Rumik, built for coding agents.
Add --json for deterministic JSON (warnings on stderr). Exit codes: 0 ok, 1 error, 2 bad input, 3 auth/permission, 4 conflict.

SETUP    rumik auth login --key rmk_...   (Cloud; add --url <site> for other servers; or both RUMIK_URL and RUMIK_API_KEY; --profile wins)
CHECK    rumik doctor | rumik whoami | rumik context --json     (teams, statuses, labels, projects; errors list valid names)

WORKFLOW on an issue (agree -> set status -> take next)
 1. rumik issues next --team CORE --status "Ready for Agent work" --start   claims next unleased issue, saves .rumik/sessions/<KEY>.json
 2. rumik issues get CORE-11 --comments     issue as Markdown
 3. rumik leases renew CORE-11              before 15 min lease ends
 4. rumik issues diff CORE-11               what changed since start; run before writing back
 5. rumik issues update CORE-11 --status "In Review" --body-file description.md
 6. rumik comments add CORE-11 --body "..."; rumik leases release CORE-11
 Also: issues list --team CORE --status <name>, issues history, comments list, drafts publish <changesetId>.

DOCS     rumik docs list --team CORE | docs get DOC-3 --md | docs create --team CORE --title T --file f.md [--spec-for CORE-11]
         rumik docs update DOC-3 --file f.md | docs publish DOC-3 --team CORE
LOCAL    rumik docs checkout ./docs --team CORE   real .md files plus .rumik-checkout.json (edit only the .md files)
         rumik docs status ./docs                 modified | new | deleted | invalid (with the line and construct)
         rumik docs push ./docs [--dry-run]       one request per file; exit 4 = conflict, nothing overwritten, see .rumik-conflicts/<KEY>/

IMPORT   LINEAR_API_KEY=lin_api_... rumik import linear NIW2-890 NIW2-891 --team CORE [--dry-run]
         rumik import linear --from-team ENG --team CORE [--include-closed]   issues + comments; safe to run twice; no publish scope = drafts

MARKDOWN (the editor's dialect; anything else is refused with its line number, nothing is sent)
 1. No raw HTML, footnotes or reference-style links/images: write [text](url).
 2. Tables are plain GFM: no alignment (:---:), no row longer than the header.
 3. No bold, italic or link around \`code\`: a code span takes no other mark.
 4. Callouts are upper case: > [!NOTE], [!TIP], [!IMPORTANT], [!WARNING], [!CAUTION] (no table inside).
 5. Link issues and docs with backlinks [[CORE-11]] or [[DOC-3]]; no YAML frontmatter in issue bodies.

SKILL    rumik skill install [--target claude|codex|cursor|agents|all]   teaches your agent all of this

NEW WORK rumik issues create --team CORE --title T --body-file d.md --comments-file c.json
         rumik docs create --team CORE --title T --file spec.md --spec-for CORE-12   (spec.md holds [[CORE-12]]: both link each other)

WORKFLOW rumik workflow show --team CORE --json; rumik workflow apply --team CORE --preset agentic [--dry-run]

PERMISSIONS  drafts:write makes private drafts, publish writes live. Never edit the desktop .md mirror or use convex run shortcuts.

Retries are safe (apply converges); a key without publish writes private drafts.`;
