# File attachments: video, PDF and a pluggable file store

- **Status:** proposed (2026-12-17), strengthened after one independent review; round 3 reuses Kaipu's R2 adapter. Tracker: [NIW2-989](https://linear.app/niway/issue/NIW2-989).

## Summary (one minute)

Members drop images, videos and PDFs onto a doc or an issue. A drop indicator shows where the file
will land, and the file becomes a block at that spot: video plays in the native `<video>` player,
and a PDF shows as a card. Bytes move behind a `FileStorage` port with two adapters. Convex storage
is the default, so anyone can run Rumik with zero extra setup. Cloudflare R2 is selected by one
deployment variable, so hosted Rumik (rumik.dev) pays no egress. Each row records its store, and
old rows keep working. A per-plan storage quota, reserved before every upload, protects the hosted
bill, and agents read attachments through a signed URL.

## What changes

| Thing            | Today                                     | After                                                                                                                                                                      |
| ---------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accepted types   | PNG, JPEG, GIF, WebP                      | the same, plus MP4, MOV, WebM, PDF (no SVG, no archives)                                                                                                                   |
| Size limits      | 10 MiB per file                           | images 10 MiB, video 100 MiB (20 MiB on Convex storage if the layer 2 spike fails), PDF 20 MiB                                                                             |
| Where bytes live | Convex `_storage` only                    | a `FileStorage` port: `ConvexFileStorage` (default) or `CloudflareR2FileStorage`                                                                                           |
| Upload           | an unsized Convex upload URL              | a sized request that reserves quota and creates the `pending` row first; on R2, a 5-minute PUT to `files/<id>` signed for size, type and SHA-256, that can never overwrite |
| Serving          | signed HMAC route, whole file, `200`      | Convex: the same route, answering `Range` with `206`; R2: a presigned GET signed for the hour                                                                              |
| In the editor    | inline images, no drop indicator          | a drop indicator, plus a `fileBlock` (video player or PDF card) in docs and issues                                                                                         |
| Agents           | see `attachment:<id>` and cannot fetch it | `attachments.get` returns metadata and a signed URL                                                                                                                        |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Why                                                                                                                                                                                                                                                                                                                                                                      | Reopen when                                                                       | Lands in          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------------- |
| 1   | The accepted set is fixed: PNG, JPEG, GIF, WebP, MP4, MOV, WebM, PDF. The type comes from the bytes through a bounded parser: an ISO-BMFF `ftyp` box whose major or compatible brand is in an MP4/MOV allowlist (AVIF, HEIF and others share `ftyp` and are refused), an EBML header whose DocType is `webm` (Matroska is refused), and `%PDF-`. This rewrites the recorded _"type from the first bytes"_ decision in place; its reopen signal (video accepted) is met                                                                                                                                                                            | A short allowlist we can identify and serve safely. _Rejected:_ SVG (it carries script); zip and arbitrary files (Safe Browsing flags a host that serves malware); a 4-byte magic number alone (it cannot tell MP4 from AVIF or WebM from Matroska)                                                                                                                      | Members need a type outside the set and it can be served from an isolated origin  | issues            |
| 2   | Limits are by weight only: images 10 MiB, video 100 MiB, PDF 20 MiB, 25 files of any kind per root. No duration check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Bytes drive the bill. _Rejected:_ a duration limit (it needs the `moov` box, often at the end of the file)                                                                                                                                                                                                                                                               | The per-workspace quota makes the per-root count redundant                        | issues            |
| 3   | Bytes sit behind a `FileStorage` port (`createUpload`, `head`, `readPrefix`, `delete`, `readUrl`). Adapters: `ConvexFileStorage` (default) and `CloudflareR2FileStorage`. The schema is a union: a legacy row has `storageId` and no `store` and reads as Convex; a new row has `store` and `key`. `sha256` stays required: on R2 the client sends it and R2 verifies it on write                                                                                                                                                                                                                                                                 | Zero setup for anyone who reproduces Rumik, zero egress for the hosted bill, and no data migration: existing rows stay valid. A third adapter (S3, others) is one file and one PR. _Rejected:_ R2 only (BYOC would need a second provider); replacing required fields (it breaks existing rows)                                                                          | A third store is actually needed                                                  | issues            |
| 4   | `ATTACHMENT_STORE` (`convex` by default, or `r2`) picks the store for **new** uploads only; reads follow each row's store. A missing R2 variable with `ATTACHMENT_STORE=r2` fails uploads with a configuration error and leaves reads of Convex rows working                                                                                                                                                                                                                                                                                                                                                                                      | Switching the variable never breaks a stored file                                                                                                                                                                                                                                                                                                                        | Real data must move between stores                                                | env-config        |
| 5   | `CloudflareR2FileStorage` is our own adapter on `aws4fetch` (a small maintained SigV4 library), ported from Kaipu's `createR2Storage` (`niway-dev/kaipu-record`, `packages/infra-storage/src/r2-storage.ts`), not `@convex-dev/r2`. The owner confirmed this in round 3                                                                                                                                                                                                                                                                                                                                                                           | Kaipu's adapter already does what the component cannot: signs `Content-Length`, `Content-Type`, `If-None-Match` and the SHA-256, sets the expiry, and its spike proved each refusal against real R2. _Rejected:_ `@convex-dev/r2` (signs only bucket and key); UploadThing (a hosted third vendor with its own bill, against the zero-setup default); hand-written SigV4 | `aws4fetch` stops working in the Convex runtime                                   |
| 6   | An R2 upload is Kaipu's upload ticket: a presigned PUT to `files/<attachmentId>` that signs the declared `Content-Length`, `Content-Type`, `x-amz-checksum-sha256` and `If-None-Match: *`, valid 5 minutes. R2 refuses a body of another length or digest, and refuses any second write to the key with `412`. `finalize` checks size and checksum with HEAD, sniffs bytes 0 to 11 with a ranged GET, and only then marks the row `attached`                                                                                                                                                                                                      | Bytes cannot change after `finalize`, so no staging key, copy or lifecycle rule is needed. The client hashes the file before uploading (`crypto.subtle.digest`, the whole file in memory: 100 MiB at most). _Rejected:_ a staging key promoted by copy (round 2; one more R2 write per upload, and `If-None-Match` already blocks the replay)                            | R2 drops conditional or checksum PUTs on presigned URLs                           |
| 7   | Serving keeps "revoked within 2 hours". R2 rows: `resolveUrls` returns a presigned GET of `files/<id>`, signed with the start of the hour as the signing date and valid until the end of the next hour, so every call in the same hour returns the same URL; it is served from the R2 origin, not rumik.dev. Convex rows: the existing HMAC route answers `Range` with `206` and `Content-Range` (at most 8 MiB per response), and a request with no `Range` gets the whole file as `200` only when it fits one response. This rewrites the recorded _"bytes only through the signed route"_ decision: a short-lived presigned URL is allowed too | Safari and WKWebView play MP4 only with `206`. A different origin keeps a hostile file away from our cookies. _Rejected:_ `storage.getUrl` (never expires)                                                                                                                                                                                                               | Class B reads near the free tier (then a Worker with the Cache API goes in front) | issues            |
| 8   | The Convex `206` route is gated by a spike on a deployed backend: seeking to the last 8 MiB of a 100 MiB file must stay inside the 64 MiB runtime memory. If it fails, the Convex store caps video at 20 MiB (one in-memory slice is enough) and R2 keeps 100 MiB                                                                                                                                                                                                                                                                                                                                                                                 | Convex's `Blob.slice` reads the stream up to the offset and may retain the bytes before it (verifier evidence: `udf-runtime/src/09_file.ts`)                                                                                                                                                                                                                             | Convex documents a ranged storage read                                            | issues            |
| 9   | Quota is reserved before the upload. `generateUploadUrl` takes the declared size and type, checks the per-type limit, the 25-per-root count and, when `STORAGE_QUOTA_ENFORCED` is `"true"`, the plan quota, then creates the `pending` row and adds its bytes to the workspace counter, all in one mutation. `finalize` reconciles the counter to the real size or releases it on refusal. Garbage collection releases expired reservations. The counter measures the logical bytes of rows, not bytes physically still in R2                                                                                                                     | Concurrent uploads cannot all pass the same check, because Convex serializes conflicting mutations on the counter row. _Rejected:_ counting at `finalize` (races)                                                                                                                                                                                                        | The counter is hot enough to need sharding                                        | usage-and-quotas  |
| 10  | Plans are configuration: `free` 512 MB (Notion's free figure), `pro` 250 GB (Jira Standard's), `enterprise` unlimited, in decimal units, in one table in code. `workspaceQuotas` gains `plan`; no row reads as `free`                                                                                                                                                                                                                                                                                                                                                                                                                             | The hosted bill needs a cap that differs by plan, and a BYOC server must inherit no cap. Hosted plans stay at the market's level, not above it: Rumik encourages members to run their own Convex backend. _Rejected:_ enforcing whenever a row exists                                                                                                                    | A billing system becomes the source of the plan                                   | usage-and-quotas  |
| 11  | One block node, `fileBlock`, in docs and issues. In Markdown it is a paragraph that holds only `[name](attachment:<id>)`. The view picks `<video controls preload="metadata">` or a PDF card from the row's `contentType`. One reference extractor covers image and `fileBlock` nodes, so claims, orphaning, the draft and changeset refusal and OT reconciliation treat every attachment alike. `dropcursor` is turned on, and the file lands at the block boundary                                                                                                                                                                              | An issue description is already ProseMirror, so one node and one drop path serve both. _Rejected:_ a Jira-style list (a second claim path); image syntax for video; an inline PDF iframe (Chrome hides its viewer under `CSP: sandbox`, WebKitGTK has none)                                                                                                              | Members ask for a separate file list on issues                                    | docs-bank, issues |
| 12  | Uploading and reading bytes stay online-only. Offline, a `fileBlock` shows the file name from its Markdown link and "Needs a connection" (no size: the size lives in the row, not the body)                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The recorded _"images need a connection"_ decision holds                                                                                                                                                                                                                                                                                                                 | Its own reopen signal                                                             | issues            |
| 13  | The desktop CSP gains `media-src` for `blob:`, the member's Convex site and the R2 host, and `img-src` gains the R2 host. The R2 bucket's CORS allows PUT from the web origin and the desktop origins                                                                                                                                                                                                                                                                                                                                                                                                                                             | Without them, media is blocked on desktop only (`default-src 'self'` today) and the browser PUT fails                                                                                                                                                                                                                                                                    | A Worker in front of R2 serves from rumik.dev                                     | desktop-tauri     |
| 14  | Agents read through `POST /agent/v1/attachments.get` (scope `read`, a `content` function in `AGENT_ROUTES` and the catalog). It returns metadata and the same signed URL a member gets, only for an `attached` or `orphaned` row whose root the key can read. A missing, `pending`, foreign or unreadable attachment is the same `NOT_FOUND`. Agents still never upload                                                                                                                                                                                                                                                                           | Agents see `attachment:<id>` today and cannot fetch the bytes                                                                                                                                                                                                                                                                                                            | Agents need to attach evidence (a later layer, a new scope)                       | agents            |

## Layers

| #   | Goal                                                                                                                                                                                                                                                                                                                                                | Criteria                                 | Risk      | Depends on |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------- | ---------- |
| 1   | The `FileStorage` port and both adapters, the schema union, `ATTACHMENT_STORE` and the R2 variables in the Convex env contract, sized `generateUploadUrl` that creates the `pending` row, the R2 upload ticket (ported from Kaipu), the hour-signed R2 GET, garbage collection through the port, and the R2 host in the desktop CSP and bucket CORS | AC1, AC2, AC3, AC4, AC5, AC6, AC19, AC20 | 🔴 High   | —          |
| 2   | The new types (bounded brand and DocType parser) and per-type limits; the deployed `206` spike, then `Range` on the Convex route or the 20 MiB fallback; the original file name and `Content-Disposition`; `media-src` in the desktop CSP                                                                                                           | AC7, AC8, AC9, AC10, AC21                | 🔴 High   | 1          |
| 3   | The per-plan quota and the reserved byte counter, with the operator's view of files and bytes per workspace                                                                                                                                                                                                                                         | AC11, AC12, AC13                         | 🟡 Medium | 1          |
| 4   | `fileBlock` in the dialect and both editors, the shared reference extractor (claims, orphaning, draft refusal, OT reconciliation), the video player, the PDF card, the drop indicator and upload progress                                                                                                                                           | AC14, AC15, AC16, AC17, AC22             | 🟡 Medium | 2          |
| 5   | The agent read route `attachments.get`                                                                                                                                                                                                                                                                                                              | AC18                                     | 🟢 Low    | 1          |

## Open questions

- Layer 1 checks first that `aws4fetch` signs with a fixed date (its `datetime` option) inside a Convex query; if not, `resolveUrls` signs in an action and caches the URL per row and hour.

## Out of scope

Transcoding and Cloudflare Stream; server thumbnails and posters (the browser's first frame is the
poster); inline PDF rendering (pdf.js); resumable or multipart uploads; uploads offline or into
drafts; files next to the desktop `.md` mirror; a desktop byte cache; agent uploads; an S3 adapter
(the port allows it in a separate PR); migrating existing Convex rows to R2; storage use on BYOC
servers.

## Failures this must protect against

- A client that never calls `finalize`: garbage collection deletes the `pending` row's object and
  releases the reservation.
- A PUT larger, of another type or with other bytes than declared: R2 rejects it, because length,
  type and SHA-256 are signed.
- A PUT replayed within its 5 minutes after `finalize`: R2 answers `412`; the served bytes never change.
- A file whose bytes do not match an accepted type (HTML or SVG renamed `.mp4`, AVIF, Matroska, a
  truncated container): refused, deleted, never served.
- Two uploads racing for the last free bytes: one reservation wins and the other is refused.
- An R2 delete that fails after its row is gone: retried idempotently by garbage collection (R2
  answers `404` on a second delete, which counts as done).
- The unreferenced-object sweep must never delete an object whose upload is in flight: the row is
  written before the ticket is signed, so a key with no row is always safe to delete.
- Switching `ATTACHMENT_STORE` must not break a row stored before the switch, including a legacy row
  with no `store` field.
- A revoked member keeps a URL for at most 2 hours, the same bound as today.
- `Range` edge cases on the Convex route: open-ended, suffix (`bytes=-500`), past the end (`416`),
  several ranges (answer the first).
- A 100 MiB seek on the Convex route that exceeds the runtime memory: blocked by the spike in
  layer 2 before the route ships.
- The desktop CSP or bucket CORS missing the R2 host: images and videos stay blank, or uploads fail,
  on one platform only.
- HEVC video (some macOS recordings) uploads but does not play in Chrome or WebKitGTK: the block
  falls back to the download card instead of a broken player.

## Acceptance criteria

- [ ] **AC1** With no `ATTACHMENT_STORE` set, upload, finalize, serve and garbage collection behave as today; the existing attachment tests pass with only the sized `generateUploadUrl` call changed.
- [ ] **AC2** With `ATTACHMENT_STORE=r2`, the bytes go from the client to `files/<id>` through a PUT signed for the declared size, type and SHA-256, with `If-None-Match: *`, expiring in 5 minutes; no Convex function receives the bytes.
- [ ] **AC3** `finalize` on an R2 upload refuses a size or checksum mismatch or bytes of an unaccepted type, deletes the object and the `pending` row, and releases the reservation. A second PUT to the key gets `412`.
- [ ] **AC4** `resolveUrls` returns, for an R2 row, the same presigned GET for calls seconds apart in the same hour and a different one after the hour boundary, and the URL expires at the end of the next hour.
- [ ] **AC5** A row stays readable after `ATTACHMENT_STORE` changes, in both directions.
- [ ] **AC6** Daily garbage collection deletes expired `pending` and `orphaned` rows in both stores, releases their bytes, retries a failed R2 delete, and removes `files/` objects with no row.
- [ ] **AC7** MP4 and MOV (allowed brands), WebM (DocType `webm`) and PDF are accepted; SVG, HTML, zip, AVIF, HEIF, Matroska, a truncated container and an `.mp4` name on other bytes are refused.
- [ ] **AC8** Per-type limits hold at `generateUploadUrl` and again at `finalize`: an image over 10 MiB, a video over 100 MiB (or 20 MiB under the decision 8 fallback) and a PDF over 20 MiB are refused.
- [ ] **AC9** The Convex file route answers a valid `Range` with `206`, `Content-Range` and at most 8 MiB, an unsatisfiable range with `416`, and a request with no `Range` with a complete `200` when the file fits one response.
- [ ] **AC10** A video at the Convex store's limit plays and seeks to its end in Chrome, the macOS desktop webview and the Linux desktop webview, and an R2 video does the same.
- [ ] **AC11** With `STORAGE_QUOTA_ENFORCED="true"`, an upload that would push the workspace past its plan's quota is refused at `generateUploadUrl` with `QUOTA_EXCEEDED` naming the limit, and two concurrent requests for the last free bytes produce one success and one refusal.
- [ ] **AC12** With the variable unset, no quota is read or enforced.
- [ ] **AC13** The byte counter equals the sum of the sizes of the workspace's rows after uploads, refusals, abandoned reservations, orphaning and garbage collection (test).
- [ ] **AC14** `[demo.mp4](attachment:<id>)` alone in a paragraph round-trips through `markdownToProsemirror` and `prosemirrorToMarkdown` as a `fileBlock`, and a link inside text stays a link.
- [ ] **AC15** Dragging a file over a doc or an issue description shows the drop indicator between blocks, and the file lands at that position.
- [ ] **AC16** A video `fileBlock` renders `<video controls preload="metadata">`; a PDF renders a card with name, size, Open and Download; a video that cannot play falls back to the card.
- [ ] **AC17** Offline, after an app restart, a `fileBlock` shows the name from its link and "Needs a connection", and a drop shows the existing notice.
- [ ] **AC18** `attachments.get` returns metadata and a signed URL for an attached attachment the key can read; a missing scope is `FORBIDDEN`; a missing, `pending`, other-workspace, other-team, personal-draft or revoked-key case is the same `NOT_FOUND`; the route is in `AGENT_ROUTES` and the catalog.
- [ ] **AC19** A row written before this change (with `storageId`, no `store`, with `sha256`) is served, claimed, orphaned and collected correctly.
- [ ] **AC20** A missing R2 variable with `ATTACHMENT_STORE=r2` fails uploads with a configuration error while Convex rows stay readable.
- [ ] **AC21** The deployed spike records peak memory for a tail seek on a 100 MiB file; the PR states which branch of decision 8 shipped.
- [ ] **AC22** A `fileBlock` is claimed, orphaned, refused in a private draft or changeset, and reconciled after a live session exactly as an image is; a `fileBlock` naming another root's attachment is `VALIDATION`; the 25-per-root count includes it.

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

### Verifier review (2026-12-17, gpt-6.1-sol, high effort, on dc59f50f)

Eleven findings, all accepted after checking the code: R2 upload not size-bound or replay-safe with
the component (blocker; decisions 5 and 6); hourly-stable URLs not possible with the component's
`getUrl` (decision 7); quota without reservations races (blocker; decision 9, confirmed:
`generateUploadUrl` takes no size, `model/attachments.ts:91`); R2 deletion not atomic with the
counter (decision 9, failures); `blob.slice` may not be memory-safe for a 100 MiB tail seek
(blocker; decision 8 spike and fallback); non-image files had no claim lifecycle (decision 11,
confirmed: `collectImageSources`, `model/attachments.ts:229`); the desktop CSP has no `media-src`
(decision 13, confirmed); "no migration" conflicted with required `storageId` and `sha256`
(decision 3 union); `ftyp` and EBML signatures alone do not identify the allowlist (decision 1);
the agent permission matrix was underspecified (decision 14, AC18); offline size had no durable
source (decision 12 relaxed).

### Round 3: owner's reply (2026-12-17, translated)

- "Own one, comma: I see little sense in using `@convex-dev/r2`. Have one generated. We already had
  it somewhere in our csdev19 or niway repositories. It is direct." Repositories like UploadThing
  implement an end-to-end solution: signed URLs and upload.
- On Pro's quota: "does it look fine against the competition?"

### Round 3: architect's answer (2026-12-17)

- Found: `niway-dev/kaipu-record` has `createR2Storage` on `aws4fetch`, with upload tickets that
  sign length, type, SHA-256 and `If-None-Match: *`, and a spike (`r2-ticket-spike.ts`) that proved
  against real R2 that a wrong length, a wrong checksum and an overwrite (`412`) are refused, and
  that `Range` GET works. Decision 5 ports it; decision 6 drops the staging copy, because the
  overwrite refusal already makes the bytes immutable; `sha256` stays required.
- UploadThing is a hosted service: bytes and billing go to a third vendor, and every reproducer
  would need its key. It does not fit the zero-setup default, and the R2 path it would save is
  already written and tested in Kaipu.
- Competition (free / first paid tier, total storage): Notion 512 MB free; ClickUp 60 MB free and
  unlimited on paid; Jira 2 GB free, 250 GB Standard, unlimited Premium. Rumik free 1 GB sits
  between Notion and Jira. Recommended Pro: 250 GB, which costs at most about $3.75 a month per full
  workspace on R2 at $0.015/GB-month. Quotas use decimal units, as Kaipu's plan table does, so the
  product page and the enforced number agree.

### Round 4: owner's reply (2026-12-17, translated)

- "Perfect, we have it all well designed then." UploadThing was only shown as reference
  implementation code, not as a dependency.
- "Leave it at 512 MB to match Notion, and Pro 250 GB. With that we are good. Our plan must be
  reasonable because we encourage people to use their own Convex backend." Decision 10 records it.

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
