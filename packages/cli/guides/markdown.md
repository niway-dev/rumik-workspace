# rumik guide markdown

Descriptions and documents are Markdown. The CLI converts them before sending; anything the editor
cannot hold is refused with its line number and nothing is sent. Fix that line, never work around
it. `rumik import linear` is the exception: it repairs a Linear description (`rumik guide import`).

Comments are not converted or checked: they are sent as written. The app shows bold, italic, inline
code, links, lists and mentions in a comment; a heading, table or callout there loses its formatting
and raw HTML shows as text.

1. No raw HTML (`<br>`, `<details>`, comments, or a placeholder such as `<date>`), footnotes or
   reference-style links. Write `[text](url)`.
2. Tables are plain GFM: no alignment colons (`:---:`), no row longer than the header.
3. No bold, italic or link around inline code: a code span takes no other mark.
4. Callouts are upper case: `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`.
   `[!note]` and `[!INFO]` fail. No table inside a callout.
5. Link issues and documents with backlinks: `[[CORE-11]]`, `[[DOC-3]]`, `[[CORE-11|label]]`. Lower
   case keys stay plain text. No YAML frontmatter in an issue body.

Check a folder of files before sending them:

```bash
rumik docs status ./docs
```
