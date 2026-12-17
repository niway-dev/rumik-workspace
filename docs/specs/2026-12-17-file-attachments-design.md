# File attachments: video, PDF and a pluggable file store

- **Status:** proposed (2026-12-17). Tracker: [NIW2-989](https://linear.app/niway/issue/NIW2-989).

## Summary (one minute)

Members drop images, videos and PDFs onto a doc or an issue. A drop indicator shows where the file
will land, and the file becomes a block at that spot: video plays in the native `<video>` player,
and a PDF shows as a card. Bytes move behind a `FileStorage` port with two adapters. Convex storage
is the default, so anyone can run Rumik with zero extra setup. Cloudflare R2 is selected by one
deployment variable, so hosted Rumik (rumik.dev) pays no egress. Each row records its store, and
the two stores coexist. A storage quota per plan (free, pro, enterprise) protects the hosted bill,
and agents read attachments through a signed URL.

## What changes

| Thing            | Today                                     | After                                                                                                            |
| ---------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Accepted types   | PNG, JPEG, GIF, WebP                      | the same, plus MP4, MOV, WebM, PDF (no SVG, no archives)                                                         |
| Size limits      | 10 MiB per file                           | images 10 MiB, video 100 MiB, PDF 20 MiB                                                                         |
| Where bytes live | Convex `_storage` only                    | a `FileStorage` port: `ConvexFileStorage` (default) or `CloudflareR2FileStorage`                                 |
| Serving          | signed HMAC route, whole file, `200`      | Convex: the same route, answering `206` to `Range`; R2: a presigned GET that expires at the end of the next hour |
| In the editor    | inline images, no drop indicator          | a drop indicator, plus a `fileBlock` (video player or PDF card) in docs and issues                               |
| Cost guard       | an upload rate limit                      | plus a per-plan storage quota and a byte counter per workspace                                                   |
| Agents           | see `attachment:<id>` and cannot fetch it | `attachments.get` returns metadata and a signed URL                                                              |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                             | Why                                                                                                                                                                                                                                                                                                               | Reopen when                                                                       | Lands in          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------- |
| 1   | The accepted set is fixed: PNG, JPEG, GIF, WebP, MP4, MOV, WebM, PDF. The type comes from magic bytes (`ftyp` at byte 4, `1A45DFA3`, `%PDF-`); the client's type is ignored. This rewrites the recorded _"type from the first bytes"_ decision in place (its reopen signal, video accepted, is met)                                                                                                  | A short allowlist we can sniff and serve safely. _Rejected:_ SVG (it carries script); zip and arbitrary files (Safe Browsing flags the host that serves malware)                                                                                                                                                  | Members need a type outside the set, and it can be served from an isolated origin | issues            |
| 2   | Limits are by weight only: images 10 MiB, video 100 MiB, PDF 20 MiB, 25 files per root. No duration check                                                                                                                                                                                                                                                                                            | Bytes drive the bill. _Rejected:_ a duration limit (it needs the `moov` box, often at the file's end)                                                                                                                                                                                                             | The per-workspace quota makes the per-root count redundant                        | issues            |
| 3   | Bytes sit behind a `FileStorage` port (`createUpload`, `head`, `readPrefix`, `delete`, `readUrl`). Adapters: `ConvexFileStorage` (default) and `CloudflareR2FileStorage`. A row stores `store` and an opaque `key` instead of `storageId`                                                                                                                                                            | Zero setup for anyone who reproduces Rumik, and zero egress for the hosted bill. A third adapter (S3, others) is one file and one PR. _Rejected:_ R2 only (BYOC would need a second provider); a big-bang move (rows from both stores coexist)                                                                    | A third store is actually needed, or Convex adds zero-egress storage              | issues            |
| 4   | `ATTACHMENT_STORE` (`convex` by default, or `r2`) picks the store for **new** uploads only; reads always follow the row's `store`. Existing Convex rows on hosted Rumik stay where they are (test data, no migration)                                                                                                                                                                                | Switching the variable never breaks a stored file                                                                                                                                                                                                                                                                 | Real data must move between stores                                                | env-config        |
| 5   | The R2 adapter wraps the official `@convex-dev/r2` component behind the guarded wrappers, as `prosemirror-sync` and `presence` already are; the client never reaches `components.r2`                                                                                                                                                                                                                 | The owner chose the maintained component over a hand-written SigV4 signer. `attachments` stays the source of truth; the component's own metadata is not read by our code. _Rejected:_ our own signer                                                                                                              | The component cannot cap size or blocks the serving rules                         | issues            |
| 6   | Serving keeps "revoked within 2 hours". Convex rows: the existing HMAC route, now answering `Range` with `206` and `Content-Range` in slices of at most 8 MiB. R2 rows: a presigned GET from `resolveUrls`, expiring at the end of the next hour, served from the R2 origin. This rewrites the recorded _"bytes only through the signed route"_ decision: a short-lived presigned URL is allowed too | Safari and WKWebView play MP4 only with `206`. The R2 origin is not rumik.dev, so a hostile file cannot reach our cookies. _Rejected:_ `storage.getUrl` (never expires)                                                                                                                                           | Class B reads near the free tier (then a Worker with the Cache API goes in front) | issues            |
| 7   | One block node, `fileBlock`, in docs and issues. In Markdown it is a paragraph that holds only `[name](attachment:<id>)`. The view picks a `<video controls preload="metadata">` or a PDF card (name, size, Open, Download) from the row's `contentType`. The drop indicator (`dropcursor`) is turned on, and the file lands at the block boundary                                                   | An issue description is already ProseMirror, so one node and one drop path serve both, and the Markdown reads as a plain link outside Rumik. _Rejected:_ a Jira-style list (a second claim path); image syntax for video; an inline PDF iframe (Chrome hides its viewer under `CSP: sandbox`, WebKitGTK has none) | Members ask for a separate file list on issues                                    | docs-bank, issues |
| 8   | A storage quota per plan: `free` 1 GiB, `pro` 100 GiB, `enterprise` unlimited, in one config table in code. `workspaceQuotas` gains `plan` (no row reads as `free`). A per-workspace byte counter covers `pending`, `attached` and `orphaned` rows. It is enforced in `generateUploadUrl` only when `STORAGE_QUOTA_ENFORCED` is `"true"`                                                             | The hosted bill needs a cap that differs by plan, and a BYOC server must inherit no cap, as with the usage ladder. _Rejected:_ enforcing whenever a row exists                                                                                                                                                    | A billing system becomes the source of the plan                                   | usage-and-quotas  |
| 9   | Uploading stays online-only, and so does reading bytes. Offline, a `fileBlock` shows its name, size and "Needs a connection"                                                                                                                                                                                                                                                                         | The recorded _"images need a connection"_ decision holds                                                                                                                                                                                                                                                          | Its own reopen signal                                                             | issues            |
| 10  | Agents read through `POST /agent/v1/attachments.get` (scope `read`): metadata plus the same signed URL a member gets. An attachment the key cannot read is `NOT_FOUND`. Agents still never upload                                                                                                                                                                                                    | Agents see `attachment:<id>` today and cannot fetch the bytes                                                                                                                                                                                                                                                     | Agents need to attach evidence (a later layer, a new scope)                       | agents            |

## Layers

| #   | Goal                                                                                                                                                                                                                                                                                                                                                                                                                            | Criteria                     | Risk      | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------- | ---------- |
| 1   | The `FileStorage` port and both adapters. `attachments` stores `store` + `key`. `ConvexFileStorage` keeps today's behavior. `CloudflareR2FileStorage` uploads through a presigned PUT, `finalize` checks size with HEAD and sniffs bytes 0 to 11, the garbage collector deletes through the port, and `resolveUrls` returns a presigned GET for R2 rows. `ATTACHMENT_STORE` and the R2 variables are in the Convex env contract | AC1, AC2, AC3, AC4, AC5, AC6 | 🔴 High   | —          |
| 2   | The new types and limits, `Range` (`206`) on the Convex route, the original file name on the row, and `Content-Disposition`                                                                                                                                                                                                                                                                                                     | AC7, AC8, AC9, AC10          | 🟡 Medium | 1          |
| 3   | The per-plan storage quota and the byte counter, with the operator's view of files and bytes per workspace                                                                                                                                                                                                                                                                                                                      | AC11, AC12, AC13             | 🟡 Medium | 1          |
| 4   | `fileBlock` in the dialect and in both editors: the Markdown round trip, the video player, the PDF card, the drop indicator and upload progress                                                                                                                                                                                                                                                                                 | AC14, AC15, AC16, AC17       | 🟡 Medium | 2          |
| 5   | The agent read route `attachments.get`                                                                                                                                                                                                                                                                                                                                                                                          | AC18                         | 🟢 Low    | 1          |

## Open questions

- Pro's storage quota: 100 GiB is a placeholder; the owner sets the number.
- Whether `@convex-dev/r2` can sign an exact `Content-Length`, and whether its `getUrl` runs inside a
  query. Layer 1 checks both first. If it cannot sign the size, the cap is enforced after the upload
  (HEAD, then delete), and the failure below covers the window.

## Out of scope

Transcoding and Cloudflare Stream; server thumbnails and posters (the browser's first frame is the
poster); inline PDF rendering (pdf.js); resumable or multipart uploads; uploads offline or into
drafts; files next to the desktop `.md` mirror; a desktop byte cache; agent uploads; an S3 adapter
(the port allows it in a separate PR); migrating existing Convex rows to R2; storage use on BYOC
servers.

## Failures this must protect against

- A presigned PUT that is not size-bound lets a client store up to 5 GB before `finalize` refuses
  it. The URL must expire within minutes, the object must be deleted on refusal, and objects no row
  holds must be swept within 24 hours.
- A file whose bytes do not match an accepted type (HTML or SVG renamed `.mp4`) is refused and
  deleted, and never served.
- Switching `ATTACHMENT_STORE` must not break a row stored before the switch.
- R2 credentials missing while `ATTACHMENT_STORE=r2`: uploads fail with a clear configuration
  error, and reads of Convex rows keep working.
- A revoked member keeps a presigned URL for at most 2 hours, the same bound as today.
- `Range` edge cases on the Convex route: open-ended, suffix (`bytes=-500`), past the end (`416`), and
  more than one range (answer `200` with the whole slice limit, or one range).
- An HTTP action reading a 100 MiB blob must not exceed the runtime's memory (the `206` slice must
  not load the whole file).
- The byte counter drifts if a delete or a refusal skips it. Every path that creates or deletes an
  object updates it in the same mutation, and a repair job can recount.
- The desktop CSP must allow the R2 host in `img-src` and `media-src`, or images and videos stay
  blank on desktop only.
- HEVC video (the macOS default for some recordings) uploads but does not play in Chrome or
  WebKitGTK; the block falls back to a download card instead of a broken player.

## Acceptance criteria

- [ ] **AC1** With no `ATTACHMENT_STORE` set, upload, finalize, serve and garbage collection behave as today, and the existing attachment tests pass unchanged except for the `storageId` to `store` + `key` rename.
- [ ] **AC2** With `ATTACHMENT_STORE=r2`, a new upload lands in R2: the bytes go from the client to R2 through a presigned PUT, and no Convex function receives them.
- [ ] **AC3** `finalize` on an R2 object refuses a file over its type's limit or with unknown magic bytes, deletes the object, and records no row.
- [ ] **AC4** `resolveUrls` returns, for an R2 row, a presigned GET whose expiry is the end of the next hour, and the URL is identical for two calls in the same hour.
- [ ] **AC5** A row with `store: "convex"` stays readable after `ATTACHMENT_STORE` changes to `r2`, and the reverse.
- [ ] **AC6** The daily garbage collector deletes expired `pending` and `orphaned` rows in both stores, and removes R2 objects that no row holds and that are older than 24 hours.
- [ ] **AC7** MP4, MOV, WebM and PDF are accepted by magic bytes; SVG, HTML, zip and an MP4 extension on other bytes are refused.
- [ ] **AC8** The limits hold per type: an image over 10 MiB, a video over 100 MiB and a PDF over 20 MiB are refused.
- [ ] **AC9** The Convex file route answers a valid `Range` with `206`, `Content-Range` and at most 8 MiB, an unsatisfiable range with `416`, and a request with no `Range` with `200`.
- [ ] **AC10** A 100 MiB MP4 stored in Convex plays and seeks in Chrome and in the macOS desktop webview.
- [ ] **AC11** With `STORAGE_QUOTA_ENFORCED="true"`, `generateUploadUrl` refuses an upload that would push the workspace past its plan's quota, with a `QUOTA_EXCEEDED` error that names the plan's limit.
- [ ] **AC12** With the variable unset, no quota is read or enforced.
- [ ] **AC13** The byte counter equals the sum of the workspace's row sizes after uploads, refusals, orphaning and garbage collection, checked by a test.
- [ ] **AC14** `[demo.mp4](attachment:<id>)` alone in a paragraph round-trips through `markdownToProsemirror` and `prosemirrorToMarkdown` as a `fileBlock`, and a link inside text stays a link.
- [ ] **AC15** Dragging a file over a doc or an issue description shows the drop indicator between blocks, and the file lands at that position.
- [ ] **AC16** A video `fileBlock` renders a native `<video controls preload="metadata">`; a PDF renders a card with name, size, Open and Download; a video that cannot play falls back to the card.
- [ ] **AC17** Offline, a `fileBlock` shows its name, size and "Needs a connection", and a drop shows the existing notice.
- [ ] **AC18** `attachments.get` returns metadata and a signed URL for an attachment the key can read, and `NOT_FOUND` for one it cannot.

---

## Discussion log

### Round 1: architect's proposal (2026-12-17)

**Kind and path.** Feature, architectural: new file types, new nodes in the Markdown dialect and
new agent routes, and it reopens two recorded decisions.

**What the repo already says.**

- One attachment pipeline for issues and docs: Convex file storage, `finalize` sniffs the first 12
  bytes, 10 MiB and 25 per root, `pending` → `attached` → `orphaned`, a daily garbage collector
  ([issues](../features/issues.md#attachments), [docs-bank](../features/docs-bank.md#images-in-a-doc-layer-72)).
- Bytes are served only by the signed route `GET /files/v1/<id>?exp&sig` (1 to 2 hours). Today it
  returns the whole blob with no `Range` (`convex/lib/fileRoutes.ts:61`).
- Two recorded decisions are touched. _"The type comes from the first bytes"_ reopens when SVG or
  video is accepted, and that signal is met. _"Never serve through `getUrl`"_ reopens only for
  share-by-link; that signal is not met, and the proposal keeps the decision.
- Offline uploads are refused (recorded decision); kept.
- Agents never upload (`requireMemberActor`), and they read `![alt](attachment:<id>)` with no way
  to fetch the bytes.
- Correction to the premise: an issue description already has blocks. It is the same ProseMirror
  editor, and a dropped image already lands where it is dropped.
- The drop indicator is off: `dropcursor: false` in `packages/markdown/src/schema.ts:38`.

**State of the art.**

| Product | Images                                          | Video                                    | PDF and others | Player                    |
| ------- | ----------------------------------------------- | ---------------------------------------- | -------------- | ------------------------- |
| GitHub  | 10 MB                                           | 100 MB; MP4, MOV, WebM; recommends H.264 | 25 MB          | native `<video>`, inline  |
| Linear  | 10 MB on the free plan, unlimited on paid plans | in the Markdown                          | same           | inline                    |
| Notion  | 5 MB on the free plan, 5 GB on paid plans       | same                                     | same           | video block or file block |

Three technical facts outweigh the benchmark:

1. Safari and WKWebView (the macOS desktop) do not play MP4 without `206` responses carrying
   `Content-Range`. Our route returns `200` with the whole file.
2. Convex HTTP action responses are capped (20 MiB in most sources, 100 MiB on one docs page), and
   the runtime has about 64 MB of memory.
3. Cost on BYOC (these figures were not checked against the official page): Starter includes 1 GB
   of storage and 1 GB of egress a month, so a 50 MB video viewed 20 times uses up the month's
   egress. Pro includes 100 GB of storage and about 50 GB of egress. R2 costs about $0.015 per
   GB-month and charges nothing for egress.

**Options proposed** (the recommended option first):

1. Types and limits. (a) MP4, MOV and WebM up to 50 MiB, PDF up to 25 MiB, images 10 MiB, all
   checked by magic bytes; the client measures duration and warns past 60 s; the server enforces
   size only. (b) 100 MiB like GitHub. (c) Transcoding (rejected: Convex cannot run ffmpeg).
2. Serving video. (a) The signed route answers `206` through `blob.slice`, about 8 MiB per
   response, after a spike. (b) Redirect to `storage.getUrl` (leaks a permanent URL). (c) R2 with
   presigned URLs, behind a port.
3. Markdown. (a) A paragraph holding only a link becomes a `fileBlock`, and the view picks a player
   or a card from `contentType`. (b) Image syntax for video. (c) Raw `<video>` HTML. No inline PDF
   iframe: Chrome does not show its PDF viewer under `CSP: sandbox`, and WebKitGTK has no viewer.
4. Issues. (a) The same inline `fileBlock` as docs. (b) A Jira-style list. (c) A hybrid.
5. Offline. (a) Online only. (b) Files written next to the `.md` mirror, in a later layer.
   (c) A desktop byte cache, deferred.
6. Agents. (a) Read only through `attachments.get`. (b) Agent uploads, in a later layer.

**Proposed layers:** 0 a spike (`206`, webview playback, PDF under `sandbox`); 1 the server;
2 the dialect and editor; 3 the agent read route; 4 later work.

**Gaps and their defaults:** 50 MiB with a warning past 60 s; the 25-per-root limit counts every
kind; no generic files; storage use on BYOC out of scope; a video poster from
`preload="metadata"`.

### Round 1: owner's reply (2026-12-17, translated)

- Since we run our own public Rumik for people who do not want to set up their own Convex account,
  would migrating to Cloudflare R2 be better? The owner thinks so, for all documents: PNG, SVG,
  PDF, MP4 and so on. Review the proposal: it is simply a service swap, Convex file storage versus
  Cloudflare file storage, and later AWS S3 and others. Research an architecture that does not
  produce a gigantic bill.
- Offline uploads stay refused.
- Limits: images 10 MB, video 100 MB, PDF 20 MB. The classic native video player.
- On Safari needing `206`: how is it fixed?
- Starter egress: understood.
- Types and validation: all defaults.
- Serving: if it is the best option, go ahead.
- Markdown `fileBlock`: OK. Everything else: defaults.
- Duration: "It is not about time but about weight." No duration limit.
- 25 per root counting every kind: is it reasonable?
- Zip: could it be safe? Not sure; keep only a base set of the file types we need.
- Storage use: out of scope for now, but on public Rumik it is useful to see how many files are
  uploaded.
- Video poster from `preload="metadata"`: yes.
- Record the whole answer and the reply in a doc; every detail will be discussed.

### Round 2: architect's answer (2026-12-17)

**Is it just a service swap?** Mostly, but not in the code or the bill. A port makes the code swap
cheap. The bill does not swap: S3 charges about $0.09 per GB of egress, so the problem R2 solves
comes back with S3. Seven places differ between stores, and the port must name them:

1. **Upload shape.** Convex hands out a one-time POST URL. R2 and S3 use a presigned PUT, and R2
   has no POST policy, so there is no `content-length-range`. The size cap is enforced by signing
   the exact `Content-Length` the client declares, after the server checks it against the type's
   limit, and again by a HEAD in `finalize`.
2. **Metadata.** Convex `_storage` gives size and SHA-256 for free. R2 gives size and ETag from
   HEAD; SHA-256 only if the PUT signs `x-amz-checksum-sha256`.
3. **Sniffing.** Convex reads the blob. R2 does a ranged GET of bytes 0 to 11 (one Class B read).
4. **Serving.** A presigned GET on the S3 endpoint supports Range natively. It cannot use a custom
   domain and cannot add our headers (`CSP: sandbox`, `nosniff`). The file is served from
   `*.r2.cloudflarestorage.com`, a different origin from rumik.dev, so a hostile file cannot reach
   our cookies. That isolation is stronger than the header.
5. **Cache stability.** SigV4 signs a date. If the server fixes the signing time to the start of
   the hour and the expiry to the end of the next hour, every reader in the same hour gets the same
   URL. The browser cache and the query cache keep working, as with today's HMAC route.
6. **Garbage.** Convex deletes through `storage.delete`. R2 needs `DeleteObject` (free) for rows,
   plus an occasional bucket listing (Class A) to find objects no row holds. A lifecycle rule
   aborts unfinished multipart uploads.
7. **Configuration.** The R2 store needs an account id, a bucket and a scoped key in the Convex
   environment (`.env.schema`, Infisical), the desktop CSP must allow the R2 host in `img-src` and
   `media-src`, and the schema replaces `storageId: v.id("_storage")` with `store` + `key`.

**How the `206` problem is fixed.** With R2, a presigned GET answers `Range` with `206` and
`Content-Range` by itself, so the media element can seek. Convex storage stays on BYOC servers,
where the signed route must answer `206` (about 8 MiB per response, `blob.slice`).

**The SOTA piece.** Convex publishes an official R2 component, `@convex-dev/r2`. It handles
`generateUploadUrl` (a presigned URL), a direct client upload and `syncMetadata`, with a
`checkUpload` callback for authorization.

**Where a gigantic bill would come from, and the guard for each:**

| Driver                  | Convex storage                              | R2                                               | Guard                                                                             |
| ----------------------- | ------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------- |
| Egress (views)          | about $0.12 per GB past the included amount | $0                                               | R2 on hosted Rumik                                                                |
| Storage                 | about $0.03 per GB-month                    | $0.015 per GB-month, first 10 GB free            | a per-workspace storage quota, per-type size caps, the garbage collector          |
| Reads (range requests)  | one function call per request               | Class B $0.36 per million, first 10 million free | hourly-stable URLs, so cached bytes are not refetched                             |
| Writes (uploads)        | function calls                              | Class A $4.50 per million, first 1 million free  | the existing `attachmentUploads` rate limit                                       |
| Abuse (fill the bucket) | bounded by the plan                         | **no hard spend cap**                            | the quota, the rate limit, Cloudflare billing notifications                       |
| Media services          | none                                        | none                                             | no Cloudflare Stream or transcoding (they charge per minute stored and delivered) |

Illustrative model (invented figures, not measured): 1,000 workspaces averaging 500 MB is 500 GB
stored, and 5 TB of views a month. On R2: about $7 storage, $0 egress, and about 1.3 million Class
B reads (inside the free tier). On Convex: about $12 storage plus about $600 egress. Egress is
about 98% of the Convex bill, and that is the item R2 removes.

**Answers to the reply's questions.**

- **25 per root.** Reasonable as an abuse guard. With 100 MiB videos one issue can hold up to
  about 2.5 GB, so the count does not bound cost: the per-workspace storage quota does. Keep 25.
- **Zip.** A zip is not executable, and we never unpack it, so a zip bomb cannot hurt the server.
  The risk is distribution: rumik.dev, or the R2 host, serving malware gets flagged by Safe
  Browsing. Agreed: a fixed base set, no archives.
- **SVG.** An SVG can carry script. Shown through `<img>` its script does not run, but opening it
  directly would. Default: out of the base set.

**Round 2 questions:** (1) R2 for hosted Rumik, Convex for BYOC, S3 as a future adapter? (2) Adopt
`@convex-dev/r2` or write our own signer? (3) The free quota, for example 1 GiB? (4) Migrate the
existing Convex images on hosted Rumik? (5) SVG out?

### Round 2: owner's reply (2026-12-17, translated)

- The difference is huge: migrate now. Add a new store port so R2 can be used. By default
  everything stays on Convex, so anyone can reproduce Rumik easily; the owner saves costs on the
  hosted deployment with R2.
- S3 is for whoever needs it; the owner does not. Only define the implementation interface, so
  adapters like "UploadFileCloudflareR2" and "UploadFileConvexStorage" exist and others can be added
  later, even in a separate PR.
- SVG: ignore it. Zip: go (no archives).
- Quota: yes, and it must be configuration that tells plans apart: free, pro, enterprise, and so on.
- Own signer: "I don't see much sense in our own one": use `@convex-dev/r2`.
- 1 GiB free to start: fine.
- No migration: the existing files are tests.
- SVG out: yes.

## References

- GitHub, attaching files: https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/attaching-files
- GitHub Enterprise 3.20 limits table: https://docs.github.com/en/enterprise-server@3.20/get-started/writing-on-github/working-with-advanced-formatting/attaching-files
- Linear pricing: https://linear.app/pricing
- Notion file storage limits: https://www.notion.com/help/file-storage-limits-in-notion
- Convex, serving files: https://docs.convex.dev/file-storage/serve-files
- Convex limits: https://docs.convex.dev/production/state/limits
- Convex pricing: https://www.convex.dev/pricing
- Convex R2 component: https://www.convex.dev/components/cloudflare-r2 and https://cdn.jsdelivr.net/npm/@convex-dev/r2@0.10.2/README.md
- R2 pricing: https://developers.cloudflare.com/r2/pricing/
- R2 presigned URLs (S3 endpoint only, no POST): https://github.com/cloudflare/cloudflare-docs/blob/production/src/content/docs/r2/api/s3/presigned-urls.mdx
- Presigned PUT has no size cap unless Content-Length is signed: https://dev.to/urios/your-presigned-put-url-for-a-200-kb-avatar-also-accepts-3-gb-1ige
- R2 Workers API (range, onlyIf): https://developers.cloudflare.com/r2/api/workers/workers-api-reference/
- WebKit, `206` and `Content-Range` for media: https://bugs.webkit.org/show_bug.cgi?id=229413
