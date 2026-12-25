# Desktop startup: what we measured and decided

- **Date:** 2026-12-24. Code audit item `C-M5-10`.
- **Decision:** the recorder panel loads only its own code. Do not split the main app's screens yet.

## The question

Does the desktop app load too much JavaScript at startup, and is splitting it worth the work?

## What we learned

Measured on an Apple M5 with production builds in Playwright WebKit 26.0 (the closest stand-in for the macOS app), signed out.

| Finding                                               | Key figure (WebKit)                           | What it means                                                                                        |
| ----------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| The recorder panel loads the whole main app           | 3,431 kB of JavaScript; 988 kB when separated | It runs code it never uses, because `main.tsx` imports the app before checking which window it is in |
| Separating the panel makes it paint sooner            | 96 to 42 ms                                   | A small gain, once per app run: the panel is hidden and reused after its first open                  |
| Separating it may slow the main window slightly       | 97 to 101 ms                                  | Close to the noise of the measurement, and not noticeable                                            |
| Loading heavy screens on demand helps the main window | 94 to 67 ms                                   | About 27 ms, too little to justify the extra loading and error states today                          |

All the code ships inside the app, so splitting it saves parsing and running time, not downloads.

## What we decided

- **Load each window's entry on demand from `main.tsx`.** It is a small change that removes work the panel never needed.
- **Do not load screens on demand yet.** Every heavy screen would need a loading state, an error state and preloading.

## When to look again

- Startup feels slow in the packaged app, or on Windows or an older computer.
- The main window's JavaScript grows well past today's 3.4 MB.

Start with Notes, Issues, Docs, Sprints and Settings. The first three share the text editor, which leaves the startup code only when all three load on demand. Issues and Sprints share the date picker in the same way. Keep dictation and the recorder bridge in `DesktopShell`, so recording works before Notes is opened.

## How to measure again

```bash
cd tools/parity-harness
bun run bench:startup
```

## Not verified

The packaged app was not timed. Rust startup, the keychain, SQLite and a signed-in session add time that these figures leave out.
