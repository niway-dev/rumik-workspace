/** `rumik guide`: about 400 tokens an agent reads once. Every command named here exists. */
export const GUIDE = `rumik - command line for Rumik, built for coding agents.
Add --json for deterministic JSON on stdout (warnings go to stderr). Exit codes: 0 ok, 1 error, 2 bad input, 3 auth/permission, 4 conflict.

SETUP    rumik auth login --url https://<deployment>.convex.site --key rmk_...   (or env RUMIK_URL + RUMIK_API_KEY)
CHECK    rumik doctor | rumik whoami | rumik context     (teams, statuses, labels, projects; errors list valid names)

WORKFLOW on an issue
 1. rumik issues list --team CORE --status-category unstarted
 2. rumik issues start CORE-11              claims the lease, saves .rumik/sessions/CORE-11.json
 3. rumik issues get CORE-11 --comments     the issue as Markdown
 4. rumik leases renew CORE-11              before the lease (default 15 min) ends
 5. rumik issues diff CORE-11               what people changed since you started; run it before writing back
 6. rumik issues update CORE-11 --status "In Review" --body-file description.md
 7. rumik comments add CORE-11 --body "..."; rumik leases release CORE-11
 Also: issues create, issues history, comments list, drafts publish <changesetId>.

DOCS     rumik docs list --team CORE | docs get DOC-3 --md | docs create --team CORE --title T --file f.md [--spec-for CORE-11]
         rumik docs update DOC-3 --file f.md | docs publish DOC-3 --team CORE
LOCAL    rumik docs checkout ./docs --team CORE   real .md files plus .rumik-checkout.json (edit only the .md files)
         rumik docs status ./docs                 modified | new | deleted | invalid (with the line and construct)
         rumik docs push ./docs [--dry-run]       one request per file; exit 4 = conflict, nothing overwritten, see .rumik-conflicts/<KEY>/

IMPORT   LINEAR_API_KEY=lin_api_... rumik import linear NIW2-890 NIW2-891 --team CORE [--dry-run]
         rumik import linear --from-team ENG --team CORE [--include-closed]   issues + comments; safe to run twice; no publish scope = drafts

MARKDOWN (the editor's dialect; anything else is refused with its line number, nothing is sent)
 1. No raw HTML, footnotes or reference-style links/images: write [text](url).
 2. Tables are GFM without alignment (no :---:), no row longer than the header.
 3. Callouts are > [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION], upper case, no table inside.
 4. Task lists are - [ ] / - [x] on every item (never mixed or numbered); code fences carry only a language.
 5. No YAML frontmatter in issue bodies (docs --file strips it); link items with [[CORE-11]] or [[DOC-3]].

Every write has an operationId, so a retry is safe. A key without the publish scope writes private drafts.`;
