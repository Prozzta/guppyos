# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

> **The fork line.** From here up, entries are this fork's (Prozzta/guppyos) independently
> versioned 1.1.x releases, taken from their GitHub release notes (published releases begin at
> v1.1.79). The fork is based on upstream
> v0.4.5 (below). Earlier 1.1.x releases are described on the
> [releases page](https://github.com/Prozzta/guppyos/releases).

## [1.1.109] — 2026-12-01

**Automatic wakes reach a Claude agent in its fullscreen view again, and workers hired onto a new floor start on their own.**
Rollback: 1.1.108 (reinstall).

### Fixed

- **A wake is no longer refused because the terminal has mouse tracking on.** 1.1.108 runs
  terminals on the bundled OpenConsole, which passes Claude's fullscreen mouse mode through, so
  every automatic wake to a fullscreen Claude agent was refused (PROVENANCE_INELIGIBLE
  MOUSE_TRACKING). A wake is now refused only while a mouse button is held in that terminal (a
  drag), and goes through once it is released. Mouse reports from a real click, drag, hover or
  wheel count as the human's own input, like a key. (MOUSE-TRACKING-WAKE-REFUSE-109)
- **A worker hired onto a new floor starts on its own.** Workers hired from imported JSONs sat
  idle until god typed into each terminal. A fresh worker (Claude, or a Codex that takes its
  protocol from its developer instructions) now gets one start-up prompt on its command line, the
  way god gets its orientation. A resumed worker, or a command line that itself resumes, runs
  headless or carries a prompt, is left alone. The worker's goal now reaches it at SessionStart
  even before the roster lists it, and the bundled md-* skills name Guppy.
  (NEWFLOOR-STARTUP-MAIL-109)

### Please check (live, on this release)

- **Wakes reach a fullscreen agent:** with a Claude agent in its fullscreen view, send it mail and
  confirm it wakes; hold a mouse drag in its terminal and confirm the wake waits for the release.
- **A new floor starts itself:** hire workers from an imported JSON on a new floor and confirm each
  one starts working without anyone typing into its terminal.

## [1.1.108] — 2026-11-29

**Mail and the memory ledger no longer pause the app on a large hive, the heavy-job slot goes to the agent it was meant for, and background saves on Windows are no longer lost while a file is being read.**
Rollback: 1.1.107 (reinstall).

### Fixed

- **Mail about the card an agent is working on wakes it at once.** A status mail (inform or agree)
  that answered nothing the agent had asked was held for up to 30 minutes, even when it named the
  card the agent was working on. A go-ahead for a test slot, sent as a reply to another agent's
  mail, sat held for 30 minutes that way. Mail now wakes the agent when it names a card that the
  board shows as that agent's and in progress. Other status mail is held as before.
  (FLOOR-INBOX-HOLD-DELAYS-BENCH-GO-108)
- **`heavy next <agent>` hands the slot to an agent that is not in the queue.** The name used to
  matter only once the agent asked for the slot itself, so a slot that came free with nobody
  queued stayed free and the agent was not told. Now the slot is reserved for the named agent for
  5 minutes when it comes free, or at once when it is already free, and the agent is woken with a
  "HEAVY SLOT FREE" notice. It gets the whole machine, and goes ahead of the queue. If it does not
  start its job in time the slot passes on and it is told. Agents in the queue are served as
  before. (FLOOR-INBOX-HOLD-DELAYS-BENCH-GO-108)
- **A background save is no longer lost when something is reading the file (Windows).** The async
  writers (write-behind files, capacity, the task ledger guard) published with a plain rename, which
  Windows refuses while a reader holds the file open. They retried for about 200 ms and then gave up:
  with a reader holding the file for 300 ms, 20 of 20 writes failed. They now use the same POSIX
  rename as the sync writers, run on a worker thread so the main thread never waits for it: 20 of 20
  land, with no retry. The plain rename stays as the fallback.
- **A mail ledger save never writes the whole file on the main thread while another save of it is
  still running.** Ledger saves already run off the main thread (tmp file, then rename). The one
  exception was a save that found an older write of the same file still under way, for example the
  last save of a ledger that was just reset or moved to a new home. That save wrote the whole file
  on the main thread, which for god's ledger (3.4 MB) held the app for about 20 to 30 ms. It now
  waits one coalesce period and tries again, so it starts after the older write ends and lands
  after it. Quit, reset and home change still write synchronously, as before.

- **A script that starts Electron now waits for the heavy-job slot.** The lock judged a call by its
  command line, so `node repro.cjs` looked light even when the script started a hidden Electron run.
  Two such runs went ahead while another agent held the slot. The heavy preload now watches what
  every agent node process actually starts. Before the first child whose executable is
  electron(.exe) (not ELECTRON_RUN_AS_NODE), it asks for the slot once and keeps it until the process
  exits. This covers spawn, exec, execFile, fork, spawnSync and execFileSync. Inside the agent's own
  held run (a suite) it shares that run's slot at once. Inside a light run (a single test file) it
  waits, and the single-file run stays counted. A single test file that starts no Electron stays
  light. Not covered: Electron named only inside a shell line, which the command-line classifier
  still reads.

- **A DEV build that refuses to start (exit 97) no longer crashes on the way out.** When the live
  isolation check found DEV paths overlapping Stable, Guppy called `app.exit(97)` inside its
  whenReady startup callback. Electron 45 can crash tearing down from inside a startup callback
  (0xC0000005; 1 in 3000 runs of the same shape on a loaded machine). The exit now runs one loop
  turn later, with the same code 97 (0 in 3000). The single-instance refusal (exit 96) runs before
  ready and was measured clean (0 in 3000), so it is unchanged.

- **A reserved heavy slot now stays reserved for the agent that was told about it.** When a suite
  or an install had to wait, Guppy told the agent "HEAVY SLOT FREE" once the slot was its turn.
  If that agent also had a test process of its own waiting, that process took the slot a few
  milliseconds later and used up the reservation. When it ended, the slot went to the next agent,
  and the suite the agent had been told to run was refused again (seen three times in a row). The
  reservation now survives the agent's own test processes and is used only by the call the agent
  makes for it, so another agent's install or suite waits until then.
  A single test file started by a script (`node mut.cjs`, `bash x.sh`) no longer waits for the
  slot either: it runs at once, like a single file typed directly. This is limited to one such
  run at a time per agent; a second one alive at the same time, a run of several files and a whole
  suite still wait. (HEAVY-RESERVATION-BIND-108)

- **The Electron native-module check no longer crashes now and then as it exits.** The test that
  loads every native module under Electron 45 ended with `app.exit()` the moment the app was
  ready. About once in a thousand runs on a busy machine, Electron then crashed in its own
  shutdown (0xC0000005), and the check failed even though every module had loaded. The crash
  happens with no native module loaded at all, so it is in Electron, not in our modules. The check
  now quits normally, which does not crash. Guppy's own quit was tested the same way and was not
  affected. (ELECTRON-EXIT-AV)
- **Two more short freezes while mail is being delivered are gone.** After delivering a message,
  Guppy moved the sender's file into its sent folder and waited for the disk before doing anything
  else; one such move was seen holding the app for half a second. And when it saved the list of
  memory keys, it built the whole file's text in one go, which takes longer as the list grows.
  The move now happens in the background while the delivery pass waits for it (the same for a
  repeated message that is set aside and for a rejected file), and the key list
  is built and written in small pieces. A delivered message is still never delivered twice or
  lost, and the saved key list is the same file, byte for byte. (LAG-SYNC-FS-TAIL-108)
- **Three more short freezes on a slow disk are gone.** Once a second, when Guppy wrote a row to
  its log, it first asked the disk whether the log file had been deleted, and waited for the
  answer (seen holding the app for 0.6 s). Before delivering a message it asked the disk whether
  the recipient has an inbox, and waited (0.25 s). And when it added up the lifetime cost it
  listed the cost-ledger folder and waited (0.2 s). All three questions are now asked in the
  background. Log rows are still written at once, in order, and none is lost or written twice:
  if the log turns out to have been deleted, the rows written while the question was open are
  written again into the new file. The log still rotates at 8 MB. One difference: if the log has
  been deleted and Guppy is killed before the answer arrives, the rows written while it waited
  are lost with the deleted file (before, only rows from the second before the check were).
  (LAG-SYNC-FS-LOG-108)
- **The claims drill's key reader no longer crashes now and then as it exits.** The drill reads its
  key through a small windowless Electron app that called `app.exit()` straight from Electron's
  "ready" callback, before Electron had finished starting up. About once in a hundred fast runs on a
  busy machine, Electron then crashed in its own shutdown (0xC0000005 or 0xFFFF7002), which
  replaced the reader's real exit code. It now exits one event-loop turn later, once startup is
  done, with the same exit code (0, 4 or 5). (E45-EXIT-KEYUNWRAP-108)
- **Mail arrives and fleet status updates without pausing the app on a long mail history.** For
  every message it delivered, Guppy searched an agent's whole mail record to check whether the
  message was already there. On every status update, it searched that record again to count what
  was still waiting. With a few thousand records, each search took more than half a second. Guppy
  now keeps both answers up to date as mail changes, so each check takes about the same time
  however long the history is. The answers are exactly the same as before. (LAG-LEDGER-SCANS-108)
- **Each mail change no longer gets slower as an agent's mail history grows.** Every time a message
  was delivered, read or closed, Guppy copied the agent's whole mail record before changing one
  entry: about 1 ms per change at 4,200 records, on the thread that draws the window. Now each new
  version of the record shares the previous one and stores only what changed, so a change costs the
  same at any size. Older versions are never changed, and the record reads exactly as before.
  (LAG-LEDGER-DRAFT-COPY-108)
- **A large mail backlog no longer freezes the app for up to a second at a time.** When an agent
  had many messages waiting, Guppy decided which of them could wait quietly by reading through
  whole mail records again for every single message, on every check. It now reads each mail
  record once per check, however many messages are waiting. Which messages wake an agent and
  which wait is unchanged. (LAG-QUIET-PENDING-108)
- **A damaged memory ledger no longer freezes the app about once a minute.** When an agent's
  memory ledger failed its integrity check (for example, it no longer reached the last point
  Guppy had recorded for it), Guppy read and checked the whole ledger again every time anything
  asked about it, including its own once-a-minute check. On a large ledger that held the app for
  up to a second and a half each time. Guppy now checks a damaged ledger in full once and keeps
  that result for as long as the ledger files, the recorded point and the key are all unchanged.
  Any change to any of them is a full check again. The ledger stays read-only and the alert is
  unchanged; a healthy ledger was already handled this way. (LAG-CLAIMS-READ-108)
- **A terminal closed right after it starts always reports that it ended.** On a busy machine, a
  terminal killed before it had printed anything could be left with no end reported at all, so
  Guppy kept waiting for it until a time limit ran out. The terminal library closes its data pipe
  one second after the program ends, and under load that could land in the instant between the
  pipe starting to connect and finishing, which is the one moment nothing was listening for it.
  Guppy now watches that moment and reports the end itself, once. (PTY-LATE-READY-EXIT-107)
- **The data-repair notice no longer redraws itself every two seconds.** The notice that warns
  about a damaged hive file checks for news every two seconds, and it redrew on every check even
  when there was nothing to show. It now redraws only when the list of problems changes. (This
  was also one of two late redraws that made the app-shallow-selector test fail now and then on a
  busy machine; the other was the agent panel's first width measurement, which the test now waits
  for by name.)
- **Archiving an agent, and other registry and task saves, are no longer lost.** A save that
  landed while Guppy was re-reading the same file in the background failed with a Windows
  "permission denied" and was silently dropped: closing an agent's tab could leave it unarchived,
  with its mail neither bounced nor set aside. Guppy now replaces the file in a way Windows allows
  even while it is open (a reader still gets the old file, whole), and if that is not available it
  stops at once instead of freezing the app for its retries.
- **Terminals never fall back to an unpatched terminal library.** node-pty ships ready-made Windows
  binaries beside the ones Guppy builds from its patched source, and it used them without a word
  whenever the built ones did not load. That would have dropped the protection against killing a
  program that reused a closed terminal's process id. Guppy now loads the built binaries only and
  says why if they do not load, and the ready-made Windows ones are no longer packaged. A release
  build is checked for this: `node tools/patch-node-pty-root-handle.cjs --packaged <app folder>`.
- **The test runner's start gate never lets one file too many through.** The runner lets only a few
  test files load at once. On a busy machine a waiting file could clear the wrong start slot: it
  saw a slot held by a file that had ended, and removed it a moment after another file had taken
  it. One file more than the limit then loaded at the same time, and a full run could fail on it.
  A waiting file now clears only the holder it saw, never a newer one.
  (TEST-GATE-SLOT-TAKEOVER-107)

### Please check (live, on this release)

- **No pauses with a busy floor:** with several agents running and mail flowing, confirm that the
  window stays responsive (no freezes of half a second or more while mail is delivered).
- **Mail wakes the agent on its own card:** send a status mail that names a card an agent is
  working on, and confirm the agent wakes at once instead of up to 30 minutes later.
- **Archiving sticks:** close an agent's tab, restart Guppy, and confirm the agent stays archived.

## [1.1.107] — 2026-11-17

**Agent terminals colour what they recognise, and the terminal font is picked in Settings from four bundled faces.**
Rollback: 1.1.106 (reinstall).

### Added

- **Terminal pattern colouring.** Agent terminals now recognise paths, git IDs,
  statuses, errors, roster names, URLs and semantic versions without altering
  the pty output. An all-default-foreground error line is coloured as a whole, while a line
  containing ANSI foreground colours keeps those cells untouched.
- **Colours toggle in the Terminal section.** Settings, General, Terminal has a switch,
  "Colour recognizable output", directly under the font list. It is on by default.
- **Pick the terminal font in Settings.** Settings, General, Terminal has a Font list:
  JetBrains Mono, Martian Mono, Cascadia Mono or Atkinson Hyperlegible Mono. JetBrains Mono is
  now the default. The choice applies to every open terminal at once, with no restart, and is
  remembered the next time Guppy starts. The font list is no longer in the terminal header,
  which keeps its size buttons.
- **Two more terminal fonts: Cascadia Mono and Atkinson Hyperlegible Mono.** Both ship with the
  app, unmodified and with their OFL licences, so nothing is downloaded. All four fonts keep the
  whole-pixel character cells from 1.1.106, so text is not clipped or overlapped in any of them.
- **Relative paths are coloured.** A name with an extension is coloured as a path back to the
  nearest space, bracket or quote: `src/app.ts`, `docs/notes.md:12` and `README.md` all colour.
  A span with a slash or backslash is a path with any extension; a bare name needs a known file
  extension. Names in the Node.js style (Node.js, Vue.js, Next.js and similar) are left plain,
  as are domain names. Line and column suffixes such as `:12:5` and `(339,12)` are part of the
  path, and a full stop or comma that ends a sentence is not. The extension and domain lists
  are vendored from MIT-licensed data, so nothing new is installed.

### Fixed

- **A commit ID is coloured only as a whole word.** An ID inside a longer word (for example
  `claudeeb75033b`) was partly coloured. It now needs a word boundary on both sides.
- **A version followed by a full stop is coloured.** "Released in 1.1.107." now colours the
  version; `1.1.107.4` is still not taken as a version.

### Please check (live, on this release)

- **Terminal font:** pick each of the four fonts in Settings, General, Terminal, and confirm
  that every open terminal changes at once, that no characters overlap, and that the pick
  survives a restart.
- **Colours:** turn the colours switch off and on, and confirm that relative paths, commit IDs
  and versions are coloured, and that Node.js-style names stay plain.

## [1.1.106] — 2026-11-16

**Closing an agent terminal can no longer kill an unrelated program, the terminal font is fixed on Electron 45, and Guppy makes no font requests.**
Rollback: 1.1.105 (reinstall).

### Fixed

- **Closing a terminal kills only that terminal's processes.** On Windows, closing or restarting
  an agent terminal killed its processes by process id. If the terminal's shell had already
  exited, Windows could have given that id to another program, and the kill could reach it. Guppy
  now holds the terminal's own process from the moment it starts (node-pty hands over its process
  handle), so the id cannot be reused while any kill might still name it. Every kill path checks
  that the id still belongs to that terminal, including node-pty's own clean-up after a close.
- **A terminal closed very early no longer fails.** Closing an agent terminal before its first
  output could raise an error, or try to connect to a pipe that was already gone (ENOENT). Both
  cases now close quietly.
- **Terminal text is no longer clipped or overlapped.** The 1.1.105 terminal font was measured
  wrongly on Electron 45. The terminal now uses the bundled Martian Mono (then Consolas, then
  monospace), with whole-pixel cells that are never narrower than a character.
- **A floor can no longer lose its team on disk.** A first write that held only god could replace
  the saved team. It is now refused.
- **A second Guppy that lost the instance lock writes nothing**, at start or on quit, and does not
  run the startup orphan sweep.
- **Claims:** the derived-claims writer stops on a read-only ledger instead of retrying, and a
  failed background worker no longer stalls the queue behind it.

### Added

- **Codex agents finish what they started.** When a Codex agent ends its turn while a request is
  still owed, Guppy continues it (at most 8 times per chain), and a Codex continuation waits up to
  5 minutes.
- **The Blob looks around.** Its eyes follow the cursor, a hovered ring slot, and the text field
  while you dictate. The overlay, the tray icon and notifications share one mood, the tray is idle
  at rest, and Blob faces can be saved as images.

### Changed

- **Every UI font is bundled.** Guppy no longer requests fonts from the internet.
- **Faster main process on big floors.** Watch and integrity checks, and the router's catch-up for
  missed changes, now run asynchronously instead of blocking the main thread.
- **Installing from source** rebuilds only node-pty for Electron and patches node-pty during
  install (`npm ci`). A worktree check (`tools/worktree-setup.cjs --check`) names a missing or
  unpatched native build before the tests run.

### Please check (live, on this release)

- **Terminals:** open and close several agent terminals, including one closed straight after
  opening. Confirm that nothing else on the PC closes and no error appears.
- **Terminal font:** confirm that the terminal text is sharp and that no characters overlap.
- **Codex:** give a Codex agent a build request and confirm that it carries on past planning.

## [1.1.105] — 2026-11-13

**Guppy no longer freezes at startup on a large hive, runs on Electron 45, and the claims ledger can be created from Settings.**
Rollback: 1.1.103 (reinstall). 1.1.104 could freeze at startup on a large hive.

### Fixed

- **Startup no longer freezes on a large hive.** 1.1.104 could freeze for many seconds at start on
  a hive with tens of thousands of handled messages and a large claims ledger. It re-read every
  handled message and the whole ledger on the main thread, in long blocks. Startup now reads only
  what changed since the last run. The claims work (claim status, the search index, the legacy
  import and the derived claims) runs in short slices or in a background worker thread. If the
  worker cannot run, Guppy does the same work the old way and logs it. On a test hive ten times the
  size of the one that froze, no pause after startup was longer than about 0.6 s.
- **Large floors stay responsive.** Messages and Inbox read only new mail, in short slices off the
  main thread, and Threads shows "Loading conversations…" until the first answer. The task list is
  one cached view. The usage check looks only at the transcripts and Codex rollouts that changed.
- **Plans with no 5-hour limit now show their weekly capacity instead of "Capacity unknown".**
  Some Claude plans report only a weekly limit. The capacity strip used to look for a 5-hour figure,
  find none and say "Capacity unknown". Now it shows the weekly figure, with its pie, in the strip,
  the provider details and the agent usage line. If the plan reports a 5-hour limit again, the strip
  goes back to showing it. Before the first live reading after a restart, it still says unknown.
- **The agent roster no longer redraws itself every 5 seconds.** Its background check for task
  badges and waiting messages redrew the whole roster strip on every check, even when nothing had
  changed. Now it redraws only when the answer changes.

### Added

- **Settings > General > Startup health.** A read-only line with the result of the last start.
  For the first 2 minutes after the window opens, Guppy watches its own main thread. Any pause of a
  quarter of a second or more counts as a slow moment and is written to the log with what was
  running.
- **Create the claims ledger from Settings.** Settings > Memory & Knowledge > Claim ledger >
  "Create claims ledger" imports each agent's legacy memory, one idle agent at a time. Busy agents
  are recorded and retried on the next request, and nothing is deleted. Progress is shown while it
  runs.
- **Settings > Blob.** The Blob has its own tab, with a link to a five-minute set-up guide, the Groq
  API key (shared with the Voice tab) and the overlay settings.

### Changed

- **Guppy runs on Electron 45** (was 32). Terminal paste, the clipboard and the native modules
  were moved to it.
- **Building from source needs Node 24 LTS** (`.nvmrc`, `engines` and CI). Node 20 is end of life.
  Settings > Prerequisites > "Build from source" checks for Node 24.

### Security

- **The file guard checks where an open file really is.** It compares the opened file's actual
  location with the allowed folders, not only the requested path. It refuses files with more than
  one hard link, and it compares paths folder by folder, so a name that starts with ".." is no
  longer refused by mistake.
- **The installed app's Electron fuses are set at build time.** The app loads only from its
  checked app archive, and the release build does not accept Node inspector arguments.

### Please check (live, on this release)

- **Startup:** start Guppy on your own hive and confirm the window answers at once. Then open
  Settings > General > Startup health after 2 minutes and check that it reports no slow moments.
- **Claims ledger:** in Settings > Memory & Knowledge > Claim ledger, run "Create claims ledger"
  and confirm the progress line finishes and agents' memory still answers.
- **Terminal paste:** right-click paste and Ctrl+V in an agent terminal.

## [1.1.104] — 2026-11-11

**The Guppy Blob: an on-screen helper with hold-to-talk dictation into any app, Guppy can keep running in the tray, and Settings checks what building from source needs.**
Rollback: 1.1.103 (reinstall).

### Added

- **The Guppy Blob.** An optional always-on-top blob you can drag anywhere. Click it for a ring of
  actions: record message, invisible and close; screenshot, record meeting and screen are shown
  as coming soon. Turn it on in Settings > General > Blob, where you can also set its show/hide
  hotkey and hide the Blob, or Guppy's own windows, from screen shares. It stays on screen when a
  monitor is removed or the layout or DPI changes, and it recovers once if its window crashes.
  Off by default.
- **Hold-to-talk dictation (Windows).** Hold Ctrl+Alt+Space in any app and the Blob shows that it
  is listening. Release, and the transcript (Groq speech-to-text, using the Groq key in
  Settings > Voice) is typed into the field you were in. If you switched windows before it
  finished, nothing is typed and the Blob says so. A microphone error shows at once. Clips run
  from 0.3 s to 120 s, up to 25 MB. Off by default (Settings > General > Blob).
- **Keep Guppy running in the tray on close (Windows).** With Settings > General > "Keep running
  in the tray when closed" on, closing the window hides Guppy in the notification tray, and the
  primary window stays reachable from the tray (Open Guppy, Show Blob, Quit Guppy). Agents keep
  running and using tokens while hidden, and the PC does not sleep on its own until you quit
  Guppy from the tray. Off by default.
- **Settings > Prerequisites: "Build from source".** An opt-in group that checks what this PC
  needs to build Guppy itself: Node 20, a Python that node-gyp can find, and the VS 2022 C++
  build tools with Spectre-mitigated libraries. Each missing item shows the exact command to copy;
  nothing installs on its own. The essential prerequisites are unchanged.

### Changed

- **Building from source is pinned to Node 20**, matching CI (`.nvmrc` and `engines`). Node 26's
  PGO build broke the native modules (better-sqlite3).
- **Docs:** the README, the MIT LICENSE and the release, telemetry and contribution docs from
  `main` are carried into this release.

### Fixed

- Test-only: the path-containment tests run on Windows without the symlink privilege (they cover
  junctions), and several wiring pins were fixed so the suite passes on a clean install.

### Please check (live, on this release)

- **Tray:** turn on "Keep running in the tray when closed", close the window, and confirm Guppy
  stays in the tray. Open Guppy from the tray (click and menu), use Show Blob, then Quit Guppy
  from the tray and confirm it exits.
- **Dictation:** with a Groq key in Settings > Voice and dictation on, hold Ctrl+Alt+Space in
  another app, speak, release, and confirm the text is typed into the focused field.
- **Blob overlay:** enable it, drag it, open the ring, toggle invisible, and check hide-from-shares.

## [1.1.103] — 2026-10-30

**New floors get the claims ledger with no setup, search sees a first claims sync while it runs, and replies no longer race the startup mail catch-up.**
Rollback: 1.1.102 (reinstall).

### Changed

- **The claims ledger is on by default for new floors.** A floor created on 1.1.103 builds its
  mail-cards index and its derived claims at first start, with no manual step, and keeps both
  current. If the floor's project folder is a git repo, its commits feed the ledger too. A plain
  folder works from mail alone, and its commits are picked up once the folder becomes a repo.
  Settings shows the repo the ledger reads. Floors made before 1.1.103 keep their settings. At
  every start, each floor indexes any mail it has not indexed yet, so the first start after the
  upgrade can take longer on a floor with a lot of history.
- **`memory get <key|card-id>`** returns the current value of a key or a card as a field. After
  it come the competing values and the superseded ones, each with what replaced it.
  `memory search` adds `--exact` and `--newest`, and `memory history` accepts the ids that `get`
  prints. The memory tools are also offered over MCP.
- **Agents start one fresh conversation after this install.** The protocol text injected into
  sessions now names `memory get`, so each affected session starts a new conversation the first
  time it starts on 1.1.103. Identity, memory, inbox and ledger are kept.

### Fixed

- **A floor's first claims sync is searchable while it runs.** A first sync (or one after a
  reset) used to apply every derived claim in a single step at the end, so search found none of
  them for minutes. It now applies whole claims in slices, and search sees the first slice within
  seconds. A sync that stops part-way resumes where it left off and embeds only what is missing.
- **Replies sent during the startup mail catch-up are linked, not bounced.** A reply that arrived
  while the catch-up was still reading the hive could miss its parent. It is now delivered as
  written and linked once the catch-up settles, with rows kept in arrival order.
- **The derived claims link commits, done mails and card status more carefully.** Fixes cover
  merge and cherry-pick commits, branches cut after a merge, a commit subject naming another
  card, superseded cards, and slow backfills on large boards. Accuracy validation is in progress;
  the last sealed test did not meet its 0.90 bound.

## [1.1.102] — 2026-10-24

**Heavy jobs are held to half the PC, closing a terminal ends everything it started, and Codex agents keep out of your own Codex folder.**
Rollback: 1.1.101 (reinstall).

### Changed

- **Heavy jobs are hard-capped at 50% of the PC's CPU, on by default.** The Windows option that
  limited heavy jobs to half the processors is replaced by a hard cap at 50% of the whole
  machine's CPU rate. Every processor stays visible, so tools that size themselves from the
  processor count are no longer squeezed onto half of them. The new **Heavy jobs CPU cap** switch
  in Settings is on by default and applies at once to jobs already running; turning on the old
  half-processors option carries over as on. If a heavy job runs inside another job that refuses
  the cap, its terminal says that the cap was not applied, and the command still runs.
- **The Settings hero card follows the current release.** The card and its "full changelog" link
  read from the latest release (or the repository's default branch), found when the card
  refreshes, instead of a fixed branch that was no longer kept up to date. Offline, it shows its
  last copy or the built-in text. A failed refresh is not retried for an hour, and redirects are
  followed over https only.

### Fixed

- **Closing an agent's terminal ends every process it started.** On Windows, closing a terminal
  shut its console first, so processes that ran outside that console (such as Antigravity's inner
  process, or a detached helper) kept running. The app now ends the whole process tree first, and
  tries again if anything survives, before it closes the console. Quitting the app finishes any
  close still in progress.
- **Codex agents no longer point into your own Codex folder.** Each Codex agent's settings are
  copied from your own Codex config. In regular builds, the copy kept paths into your own
  `~/.codex` (the Node REPL MCP server's home and trusted paths, and the plugin marketplace
  source). Every such path now points into the agent's own Codex home, in every build.

## [1.1.101] — 2026-10-24

**Settings changes no longer undo each other, the main process reads its files far less, and test runs that open windows wait their turn.**
Rollback: 1.1.100 (reinstall).

### Changed

- **Config, registry and task reads are served from memory.** The app kept re-reading
  `config.json`, the agent registry and `tasks.json` from disk many times a minute (about 2,900
  config reads a minute during a heavy run). Each is now read once and kept until the file
  changes: the app's own writes refresh it at once, and an edit from outside the app is picked up
  within a second. Every change that reads, edits and writes a file still reads it fresh, so an
  edit made meanwhile is kept.
- **A filtered test run that opens app windows waits for the heavy slot.** A test run filtered to
  a few files is now judged by the files it picks, as running those files directly is. If any of
  them starts the app's test window (directly or through a helper), the run waits for the heavy
  slot. Before, only a filter matching 20 or more files did. This applies to `npm test`,
  `npm run test*` and the test runner itself, called by any path, including a network share.

### Fixed

- **Turning on a second MCP server no longer turns off the first.** In one visit to the settings
  panel, enabling a second MCP server reverted the first one. Each toggle now changes only its
  own server.
- **Toggling the knowledge graph keeps its folder.** Turning the knowledge graph on or off no
  longer erases its root folder setting.
- **The auto-compact toggle and Schedules no longer undo each other.** Changing auto-compact in
  Settings, or a schedule in Schedules, could put back the other's earlier state, or a schedule's
  last-run time. Each now changes only its own schedule. Registering or removing a project
  likewise changes only that project, so a project added meanwhile is kept.

## [1.1.100] — 2026-10-23

**The heavy-job lock judges commands correctly, heavy jobs hand over cleanly, and a new floor starts empty.**
Rollback: 1.1.99 (reinstall).

### Added

- **Name the next heavy-job holder (`heavy next <agent>`).** The agent holding the heavy slot, an
  agent with the slot reserved, or god can say who goes next, and the slot passes to that agent
  when the job ends.

### Changed

- **A broad test filter counts as the full test suite.** A test run filtered by a word that matches
  20 or more test files now waits for the heavy slot. This applies whether the filter is given to
  `npm test` (including with `--prefix`) or to the test runner directly, and from any folder.
  Before, a broad filter ran light next to another agent's suite.
- **The lock sees through more ways of starting a heavy command.** It now catches a node script
  that starts the suite, a PowerShell loop over a list of commands, and a command wrapped in
  brackets or backticks. It also catches a command kept in a variable and a script written just
  before it runs. It knows the shell a Codex agent's command runs in.
- **A running heavy job keeps its slot.** A job the app last saw running is renewed at the hour
  instead of being freed while it still runs. A reserved slot that lapses puts its owner back in
  the queue once. `heavy status` says where the asking agent stands.
- **`heavy release` from the holder works.** When the held job has ended, the slot is freed and
  the next agent is let in at once. While the job still runs, the release is refused and the job
  is named. Before, it answered "nothing to release" while the slot showed as held.
- **A release keeps every earlier release's notes.** Building a release now fails if a released
  section of this changelog was dropped or edited, as happened to the 1.1.98 heading in the first
  1.1.99 build.

### Fixed

- **A new floor starts with only its own god.** A new floor no longer brings back the last floor's
  agents. Any agents it set aside are saved in the new floor's `roster-backups/` folder. A fresh
  home from Settings now keeps your display preferences, such as theme and terminal font.
- **Light commands are no longer held as heavy.** A script under `/tmp` in Git Bash, a PowerShell
  line that only sets a variable, and a loop variable in a PowerShell `foreach` no longer wait for
  the heavy slot. A command that runs a single test file, or adds a git worktree, stays light.
- **No duplicate turn after a Codex stop.** A message a Codex agent was shown when it stopped now
  counts as delivered, so it is not typed into the agent a second time.

## [1.1.99] — 2026-10-22

**The window stays smooth while agents work, a new floor knows its tools, and fewer wakes get stuck.**
Rollback: 1.1.98 (reinstall).

### Added

- **A new floor knows the floor tools (NEW-FLOOR-KNOWHOW).** The per-agent compaction window, the
  claims ledger, the fleet settings and the floor commands are now written into what Guppy ships
  (the protocol, the command list and the coordinator's start-up notes), so a fresh floor no longer
  depends on what older agents happen to remember.
- **God can settle a typed-over wake (GTC term rule).** When an agent is held because a wake may
  have been typed over, the coordinating agent can now rule "send again" or "already handled" from
  the terminal, instead of the agent waiting until you click. The ruling names the exact hold it
  answers, so it cannot settle a newer one by mistake.
- **A test run started by a Codex agent cannot be started twice.** The related-tests runner keeps a
  status file and refuses a second copy while the first is alive, and Codex agents are told that
  their 30-second command limit does not mean the run was killed.

### Changed

- **Saving agent activity no longer freezes the window (UI-CRAWL).** The activity and capacity
  records are written in the background instead of on the window's own thread, and closing the app
  still saves the latest copy.
- **Quiet mail waits until it matters (QUIET-HOLD-ACT).** Only unsolicited notes are held back; a
  reply someone asked for, or a message that relays your words, wakes the agent at once.
- **Codex session files stay small (CODEX-ROLLOUT-SIZE).** A long Codex session's log file is rotated
  safely instead of growing past 100 MB, which also stops the antivirus rescanning it on every
  line.

### Fixed

- **Agents wrongly shown as typed over.** A wake sent right after the app starts is no longer judged
  typed over when there was no screen to look at, the hold clears once the mail is delivered, and a
  key you press always wins over the app's own check.
- **Read-only log scans no longer wait behind a heavy job.** A path held in a shell variable, or a
  plain folder, is no longer mistaken for a program that needs the heavy slot.
- **Test runs leave no PowerShell files behind.** PowerShell started by a test gets a temp folder of
  its own, and folders left by a killed run are cleaned up later.

## [1.1.98] — 2026-10-22

**Agent mail arrives without anyone typing, heavy jobs share the machine fairly, and cost figures are right.**
Rollback: 1.1.97 (reinstall).

### Added

- **A stall watcher records every app freeze (STALL-WATCH).** Each time the window stalls, the app
  writes down how long and what it was doing, so the typing lag can be traced to its real cause.
- **An alert when an agent's wakes keep being refused (WAKE-REFUSAL-STUCK).** Mail that cannot be
  delivered for a long time now raises a notice instead of waiting in silence.
- **Unexpected agent exits are logged (PTY-EXIT).** The exit record keeps the last screen lines,
  with tokens, keys and PEM blocks blanked out.
- **A crashed app window recovers by itself (ELECTRON-VIEW-SELF-HEAL).**

### Changed

- **Heavy jobs take turns in a real queue.** A finished job frees its slot at once (it used to stay
  locked for 30 to 40 seconds or until a timeout), waiting jobs are no longer dropped after an
  hour, and short commands are no longer mistaken for heavy ones.
- **The task board is split into smaller files (TASKS-JSON-SPLIT).** A small change no longer
  rewrites one 1.45 MB file.
- **Fewer redraws.** Parts of the window no longer redraw when nothing changed.
- **Hooks never call a paid model.** The hidden background memory tidy-up (about $0.30 to $0.70 a
  day) is gone, and the app enforces that hooks run without a model.
- **Old release work folders are pruned (`npm run cut:prune`),** and test runs remove their
  temporary files. The folders had grown by about 21 GB a day.
- **Only the coordinator marks a card done**, and only once its work is merged.
- **Installer builds run through one script (`npm run cut:win`)** that installs, builds and checks
  the native modules the same way every time.

### Fixed

- **Wakes typed but never sent.** A wake left sitting in an agent's message box is now sent or
  cleared.
- **Mail held behind a stale "loading" label.** A resumed Codex agent whose screen kept an old
  `model: loading` header now takes mail once its own status line shows.
- **Dwight stopping mid-task** after sending an in-between update.
- **Cost figures.** Missing price rows made some costs about 3 times wrong, and the fleet view's
  dollar totals read too low.
- **The Slack and webhook listeners listen only on this PC**, no longer on the whole network, and
  internal hooks no longer carry access tokens they do not need.
- **Codex agents** no longer drop typed messages or mouse clicks, and show their activity on the
  fleet view.
- **Messages with a blank subject, wakes sent to the wrong group, and a loop guard that did not
  count.**
- **A cancelled test run always restores the code it changed**, and the suite passes with the
  half-cores setting.

## [1.1.97] — 2026-10-19

**Your message box types into the agent's terminal when the agent is ready; agent wakes can too.**
Rollback: 1.1.96 (reinstall), or per feature by config (below).

### Added

- **The message box sends through the agent's terminal (GTC M3).** A message you queue for an
  agent is typed into its terminal once the agent's own hooks say it is idle (never a guess from
  the screen), with nobody typing and no picker or draft in the way. It is confirmed by the
  agent's own prompt hook. If the text does not reach the prompt row, nothing is sent and the
  item is dropped with a note; Send-now skips only the idle wait. Config `messageBoxPath: 'owner'`
  keeps the old path for this release.
- **Agent wakes through hook readiness and a confirmed typed send (GTC M4), opt-in.** With config
  `wakePath: 'term'`, inbox wakes and boot prompts are typed only when main's hook state says the
  agent is idle, and count as delivered only on the provider's own confirm (Claude's prompt hook,
  Codex's sentinel, Antigravity's PreInvocation); nothing is retried blindly. `stopContinue` per
  provider lets a Stop hook carry waiting mail into the same turn. The screen check only shadows
  these sends and decides nothing. The default stays `wakePath: 'owner'`, the 1.1.96 path.
- **Release cuts gate on identity and on every mutant runner.** Each cut now runs
  `scripts/verify-packaged-identity.cjs` on the built app and requires every
  `test/tools/*-mutants.cjs` runner to kill all its mutants at the cut commit.

### Changed

- **Test runs start without a load burst (LOAD-BURST).** The test runner lets at most a quarter of
  the cores' worth of test files load at once and records each file's start. The first minute's
  median load time halves (2.4 s to 1.2 s; p95 12.4 s to 5.8 s) at the same wall time. Three
  fixed sleeps in the test rigs became waits on the real event, with failures that name what
  they waited for.
- **A loop over a test glob is a heavy job (HGL196).** `for f in test/*.test.cjs; do node --test
  "$f"; done`, a computed file list or many repeated runs counts as a suite and takes a slot.
  Writing the file names out keeps a short loop light.

### Fixed

- **Installers no longer carry native build leftovers (BLU).** 91 node-pty build files (MSBuild
  projects, linker intermediates and logs) shipped in 1.1.95 and 1.1.96, 30 of them holding the
  build machine's user folder. Only node-pty's 5 runtime files ship now.
- **An Antigravity Stop in the middle of a tool chain keeps the tab working.** The hook stream to
  the window dropped `fully_idle`, so the tab went idle while the agent was still running.
- **Four guarantees GTC M4 had broken are back.** A blocked Stop runs the compact-health watcher
  and the session observers again (autocompact pilot). Idle still means idle, quiet mail stays
  quiet, and every boot-submit outcome keeps its row, now pinned on the new lines.
- **Mutant runners that had gone inert kill again.** inbox-wake (5 mutants inert since about
  2026-09-24) is 36/36, the Antigravity runner is 32/32 again, and the capacity runner (6 mutants
  inert since before 1.1.95) kills all 198. Each re-anchored mutant breaks the same behaviour on
  its current line.

## [1.1.96] — 2026-10-19

**Heavy jobs are counted where they really run, and god's screen reading survives a busy start.**
Rollback: 1.1.95 (reinstall).

### Added

- **Test processes ask for a heavy-job slot themselves.** Every agent's Node processes load a
  small preload that, in a test process, checks with the app before any test runs. A test run
  the agent's own command shows (`node --test` of named files) stays light. A run hidden inside
  a script, an alias or a computed command counts as a heavy job: it takes a slot, shares its
  agent's slot, or waits in the queue. If the app cannot be reached, the run goes ahead and one
  log row says so.
- **Antigravity usage choices on the Floor tab:** 3P 5H, 3P Weekly, Gemini 5H and Gemini Weekly
  beside the budget. The line names the family, and clicking it opens that family's detail.

### Changed

- **The hidden screen copy survives a busy app start.** On 1.1.95 it switched itself off about
  6 seconds after start, so god's `term read` found no screen. Its cost is now measured, not
  estimated, and judged only over a full window, never in the first 30 seconds or 20 seconds
  after an agent starts. If it does switch off, it comes back after 1, 2, 4 and up to 30
  minutes.
- **The screen check can read the hidden copy.** The setting `screenGateSource` (default
  `renderer`) can be set to `mirror`. If the copy cannot answer, the check falls back to the
  visible terminal and logs why.
- **Commands that start with a shell keyword are classified** (`if`, `then`, `do`, `{` and
  similar), so a heavy command inside them is counted.
- **Memory notes answer faster under disk load.** The per-line disk flush runs off the request
  path. A note is still acknowledged only after it is on disk.

### Fixed

- **File requests from the window are limited to agent folders.** The app's file list, read and
  write requests refuse any folder that is not an agent folder it knows.
- **`npm ci` builds inside agent shells.** node-pty's winpty build called two batch files by a
  bare name, which fails when `NoDefaultCurrentDirectoryInExePath` is set (as in Claude Code's
  shells). Both calls are now qualified, and the install checks it.
- **A release has one path: the verified local build.** The GitHub Release workflow no longer
  publishes on a tag push. It runs only by hand, as a dry build.

## [1.1.95] — 2026-10-18

**God can read and drive any agent's terminal.** Rollback: 1.1.94 (reinstall).

### Added

- **`term`: god's direct channel to agent terminals.** The coordinating agent (god) can read an
  agent's live screen (`term read`), type text (`term type`), type and press Enter (`term send`)
  and press named keys (`term keys`). Only god can use it. It is checked on every request, and
  the command and its address are given to god's terminal alone. Each action is logged with
  its text clipped and the screen before and after. Text is sanitised before it is written:
  escape sequences are stripped, and other control characters are refused. Text that could open a
  menu instead of being typed (starting with `?`, `!` or `/`) is refused unless god passes
  `--raw`. A Codex send waits longer before its Enter for long text, so the text arrives first.
- **A hidden copy of every terminal's screen**, kept in the app as the terminal's output arrives,
  so god's reading does not depend on an open tab. It never answers the program running in the
  terminal. If keeping it costs more than 2% of the app's time, it switches itself off and logs
  that it did.

### Changed

- **God's typing counts as a person's.** An automatic wake is never typed over god's text. A wake
  held because of god's keys counts as delivered once god's send starts a turn, and is sent again
  once god clears the line. A wake held because of a person's keys also counts as delivered once
  the agent reports a prompt submitted after god's send. That
  link is inferred from timing, not proven, and the log row says so (`god-send`). A `/model`
  switch god types sticks, as one typed by a person does.
- **More log rows for diagnosis:** the terminal modes 5 and 30 seconds after each start, a
  comparison of the hidden screen copy with the visible terminal's reading, and the copy's cost
  every 10 minutes. They stay in the local `log.jsonl`.

## [1.1.94] — 2026-10-18

**A third hotfix: quiet agents are woken after a restart.** Rollback: 1.1.93 (reinstall).

### Fixed

- **A resumed Claude agent that stayed quiet after a restart was never woken (1.1.93).** Guppy
  reads each agent's screen from a hidden terminal. A tab that had never been opened kept the
  default 80x24 size, while the agent drew for 100x30, so the prompt's border lines wrapped and the
  prompt was not recognised. The screen was read again only when new output arrived, so a quiet
  agent stayed unrecognised until someone opened its tab, and every wake to it was refused. The
  hidden terminal is now sized to match the agent and redrawn, and the startup reading is retried
  with no output (1 to 30 seconds, bounded). The prompt check itself is not loosened.
- **A wake typed during the resume could open Claude's help panel (1.1.93).** An agent was
  treated as ready on the first screen it drew, during the resume replay. A wake whose whole text
  is `?` opens Claude's shortcuts help instead of being typed, and one starting with `!` enters
  shell mode. A Claude agent is now treated as ready only once its session has started and its
  output has been quiet for 1.5 seconds. A wake that is a lone `?` or starts with `!` is refused
  untyped and stays queued, and staged text always goes out in one write.

### Changed

- **Refusal log rows carry more context.** A refused wake now logs the last 8 screen rows, each
  clipped to 160 characters, and what kind of character its text starts with. Startup readings are
  logged again when the screen changes. Privacy: those 8 rows can include conversation text, and
  they stay in the local `log.jsonl`.

## [1.1.93] — 2026-10-18

**A second hotfix: Claude wakes are sent again.** Rollback: 1.1.90 (reinstall); 1.1.91 and
1.1.92 both hold Claude wakes.

### Fixed

- **Wakes to Claude agents were typed but never sent (1.1.92).** Guppy typed the wake into the
  prompt, then checked that the prompt held only its own text before pressing Enter. Claude
  echoes typed text at the terminal cursor; in live sessions it lands on the separator cell, so
  the staged wake reads with no space after the prompt mark (`❯You have new hive mail …`). The check
  did not accept that, so it never pressed Enter, and every wake was held. The prompt mark now
  counts with or without the space. A row that reads like a menu option (`❯1. Yes`) is still
  refused, and a person's own text in the prompt is still never sent.

## [1.1.92] — 2026-10-18

**A hotfix: messages reach Claude agents again.** Rollback: 1.1.90 (reinstall); 1.1.91 has the
defect this release fixes.

### Fixed

- **Inbox wakes and message-box messages to Claude agents were all held (1.1.91).** The check
  that lets Guppy type only into an empty prompt it recognises did not know Guppy's own context
  line (`ctx 42k/1000k (4%)`) under the Claude prompt, so it never recognised the prompt and held
  every message. It now allows that line, and only that line; a menu or a list under the prompt
  is still refused. When the check does hold a message, the log now says what it saw (for example
  `startup:UNKNOWN:footer-row:…`) instead of a bare `startup:no-composer`.

## [1.1.91] — 2026-10-18

**Guppy never types over your draft, a stalled wake comes to the floor, heavy jobs can leave the
PC to you, and Antigravity wakes are confirmed.** Rollback: 1.1.90 (reinstall).

### Added

- **Two CPU options for heavy jobs (Settings, beside "Heavy jobs at once").** "Heavy jobs at
  background priority" runs every process of a heavy job below normal priority, so your own apps
  come first. "Heavy jobs on half the processors" keeps every heavy job on the lowest-numbered half
  of the logical processors. Both apply at once, to jobs already running too. Limitation: Codex and
  Antigravity agents that ask before running commands are not limited, and Settings says so.

- **Held mail shows as held.** An agent's inbox reads "inbox 1 (held until 06:53)" instead of a
  bare count that looks stuck.

### Changed

- **Guppy types only into an empty prompt it recognises.** For Claude and Antigravity too, as
  already for Codex: automatic typing (a wake, a nudge) goes only into a composer Guppy recognises
  as empty, and it waits rather than type over or beside a person's unsent draft. A person's keys
  count as theirs, so a model or effort you choose in the terminal is kept across restarts (Codex
  and Antigravity used to drop it).

- **Prompt suggestions are off for agents.** Claude Code no longer draws its guess at the next
  prompt into an agent's input box, where it read as text already typed.

- **Antigravity wakes are confirmed.** After a wake is typed, Guppy checks that the turn really
  started, as it already did for Codex, and Claude's wake waits for its screen to go quiet first.

- **The wake nudge stays short.** It lists the 8 oldest mail ids, then "and N more", instead of a
  list that wrapped past the screen.

- **Open asks close themselves.** An open ask closes when its card's work is over, and one left
  open for a day is shown with one-click actions.

- **Done cards are hidden on the CARDS tab** until you ask for them.

### Fixed

- **Wakes no longer stall for hours.** Guppy's own unsent wake text is no longer read as a
  person's draft. A hold that outlives the wake it held is rechecked by itself. Any wake stalled
  for 5 minutes, or refused 3 times because the terminal never went quiet, is put to the floor
  as a decision.

- **Mail redelivered after a lost Stop reaches the agent.** When Antigravity or Codex never
  reported the end of a turn, the mail it was given is offered again once, instead of waiting for
  ever behind a wake still marked in flight. A person typing during that wake no longer causes a
  second delivery.

- **The app no longer freezes for up to 10 seconds** while it recovers a renderer that ran out of
  memory.

- **Echo checks allow for a busy PC.** The check that typed text reached the prompt now gives the
  text and its erase their own time, so a loaded machine no longer reads as a failed wake.

- **Stopping an isolated agent never deletes through a link.** Removing its worktree first unlinks
  any junction or symlink inside it, so the folder it points to (such as your repository's
  node_modules) is left alone.

- **A damaged ~/.claude.json or settings.json is left as it is.** Guppy no longer rewrites a file
  it cannot parse, and an empty file never replaces the last good backup.

- **"Refresh models" updates the model buttons** listed below it in Settings > Agents & Models.

- **A development build no longer passes its OpenAI and Codex keys** (OPENAI_API_KEY,
  CODEX_API_KEY, CODEX_ACCESS_TOKEN) on to the agents it starts.

### Internal

- **Test runs:** every test file runs in its own job, which kills everything the file started
  when the file ends, so a timing test is no longer disturbed by leftovers. A few timing-sensitive
  tests were made robust under load.

- **Repository tidy:** single-fix tests are folded into feature folders, the packaged-run tool is
  split up, and unused upstream sample images are removed.

## [1.1.90] — 2026-10-17

**A CARDS tab to review every card, possible duplicates in the claim ledger, and AGY usage back on
the capacity bar.** Rollback: 1.1.89 (reinstall).

### Added

- **The CARDS tab (Command Center).** Every card on the board as a review card: its status and how
  long it has had it, the assignee, what it depends on, the latest result, the notes timeline and
  the questions asked of you, newest activity first, with search and an assignee filter; done cards
  are hidden until you ask for them. Nothing on the tab changes a card: the card's detail opens
  read-only, and the one open question that waits on you for a blocked card links to ASK ME, where
  it is answered. The Requests tab is hidden.

- **Possible duplicates in the claim ledger panel.** Per agent, live claims that name the same card
  or share a key are grouped, newest first. "Keep this one" marks the others replaced by it (it can
  be reverted), and "keep all" keeps them side by side. Each asks for a confirmation, a large group
  starts with nothing ticked, and nothing is ever replaced on its own.

### Changed

- **A new memory note is checked against the agent's related claims.** The note is offered the
  claims it may replace, and a card note that meets a live claim with the same key must say whether
  it replaces it or stands apart before anything is written. Until the claims are warm after
  start-up, only a bounded set is compared, and the comparison stays warm across new notes, so a
  first note on a large ledger takes a few seconds (it took 37 s or more). Card names such as
  WAKE-155 are recognised as cards.

### Fixed

- **AGY usage is back on the capacity bar.** agy 1.4.0 reports its quota under a scoped key, which
  the bar dropped; it now reads it.

- **The heavy-job lock sees more of the commands that run a heavy job.** It now reads PowerShell
  script blocks, iex and Invoke-Expression, -EncodedCommand, Start-Job and Invoke-Command
  -FilePath, sourced and ./ scripts, node scripts without an extension, nested bash -c, powershell
  -File, batch files, UTF-16 scripts and wrappers such as nohup, time and Start-Process. Most code
  it cannot read is held as heavy, and a Codex tool event that names no tool no longer gets through.

## [1.1.89] — 2026-10-16

**The claim ledger in Settings, a warning when a working agent goes silent, and a sharper, steadier
TES bridge.** Rollback: 1.1.88 (reinstall).

### Added

- **The claim ledger panel (Settings > Memory & Knowledge).** It sets the ledger level, shows each
  agent's claims with status badges, filters and search, explains why a claim is believed from its
  history, reverts a step, takes your own preferences (400 characters at most) and exports an
  agent's ledger. Every change is an appended event, except the purge: a Human-only step behind a
  typed word and a confirmation dialog that removes a claim from the ledger and its backups. An
  interrupted purge is finished or dropped the next time the ledger is read.

- **A working agent that goes silent is now flagged.** When an agent's turn is open but no hook has
  arrived for 15 minutes and no tool call is in progress, god gets one decision item, and the live
  roster, fleet.json and the agent's card show "silent" with how long. A tool call open for more
  than an hour shows as "tool open". Nothing is stopped, woken or restarted.

### Fixed

- **The heavy-job lock no longer lets a heavy job through when its script is written in the same
  call.** A script the lock cannot read yet is treated as heavy until it can be read, a script made
  from a heredoc earlier in the command is judged by that text, and a background job held only for
  such a script is released once it reads light.

- **The TES station keeps its proportions and stays sharp.** The scene is fitted to the hull's own
  frame without stretching, and a desk or console drawn in front of someone walking behind it no
  longer turns sharp against the rest of the floor.

- **Thought clouds point at the head, and their text is sharp on both floors.** The tail now ends
  over the agent's head (in 1.1.88 it was up to 41 px to the left), and the text is drawn at its
  real size on the screen instead of being scaled with the room.

- **A mail channel degrade no longer lasts for good.** When it was for missing hooks, the agent's
  own hooks bring it back at its next wake; a respawn restores it in every case (Codex: the spawn
  after the one that applies it). A restored agent's next automatic resume starts a fresh session.

- **Selecting an agent no longer makes the station scene jump up and settle back.**

- **The startup graphics log row no longer reports software compositing before the GPU has reported.**
  It is written once Chromium has heard from the GPU process (CPU only at once), and says unknown,
  never software, when no report comes within 10 s. It also carries Chromium's raw status.

- **A memory search while the memory engine indexes no longer times out on a busy machine, and a
  failed memory request is now logged.** While it indexes (a claims sync after a ledger raise, a
  backfill, a changed note), a search gets 1 s instead of 250 ms. A search whose caller has already
  given up is not run. Every degraded memory reply (timed out, expired, worker exited,
  unavailable) writes a `native-memory-degraded` row to log.jsonl, at most one a second per
  reason, and a reply that comes too late writes a `native-memory-late-reply` row saying where the
  time went.

- **The first memory search after a quiet spell no longer times out loading the model.** A search
  gets the short warm budget only once the embedding model is really loaded: after a search, or
  when the memory engine says it loaded the model. A status, wake-up or backfill reply no longer
  counts, and an idle unload or a restarted memory worker makes the next search cold again.

## [1.1.88] — 2026-10-16

**A Graphics setting, a Requests badge that counts what is open, and a TES bridge that blinks,
talks and sits properly.** Rollback: 1.1.87 (reinstall).

### Added

- **Graphics setting (Settings > General): Auto, GPU or CPU only.** Auto uses the GPU when one is
  available and falls back to the CPU; GPU asks for it; CPU only draws in software. The choice
  applies app-wide from the next start, and a "Rendering:" line shows what the app is really using,
  a software fallback included. Restart asks first when agents are running and says how many.

- **The TES bridge panels and the bottom agent cards blink while agents work.** The chair consoles
  light up green and cycle while their agent works at the desk, glow amber when idle and go dark
  when the seat is empty, as the bridge viewer does; a card's status dot blinks on the same rule.

### Fixed

- **'starting up' no longer hangs over an agent once it is up.** A restored or newly hired agent
  carries its boot note ('starting up') only until its first settled liveness reading, which now
  replaces the note with idle (or working). Before, only a tool call, a Stop or a compaction
  replaced it, so an agent with nothing to do said 'starting up' for minutes, and one whose
  first turn sent none of those kept saying it.

- **The TES bridge crew speak their own lines.** The pack's `lines.json` (named in its manifest
  under `"text"`) now reaches the floor: a chat is a bit of bridge gossip or a cheer, a wander stop
  an errand or idle thought, and the coffee beats come from the pack too. 1.1.87 shipped the file
  but nothing read it, so the bridge only said the generic lines, which stay for packs without one.

- **The TES bridge crew talk to each other.** The pack's exchanges (two to four lines, as plain
  arrays or `{lines, roles}` naming the station that says each line) now play as alternating clouds
  between the two people, a beat apart: when two idle crew stop to chat (they now stand long enough
  to finish), and every 20-40 s between two of the bridge crew wherever they are. An exchange that
  names the speakers' stations is preferred, and only the Captain says the Captain's lines.

- **TES status clouds come and go.** Since 1.1.87 a cloud hung over every head all the time. Now a
  change (a new tool or action) shows one for about four seconds, then it fades; a further change
  waits 30 s, and a state that lasts shows again every 20-40 s. Compacting and looping show at
  once; 'needs you', crashed and stuck stay up until they clear; a place in the heavy-job queue
  comes and goes like work; an idle cloud never shows, and the boot note ('starting up') never
  shows at all. The crew's own lines still come as they happen. Off the station floors nothing
  changed: the office floor draws its clouds byte for byte as 1.1.87 did.

- **TES clouds sit just above the head, seated or standing, and neighbours no longer tower.** A
  cloud now hangs from the sprite as drawn, so a seated person's cloud keeps the same small gap
  over the head as a standing one; at the Speck desks 1.1.87 floated them 16-30 px higher. Two
  clouds that would overlap now slide apart sideways first, each still over its own head with its
  tail pointing down at it, and only what that cannot part is lifted.

- **The Requests badge counts only asks that are still open.** An ask now closes on a reply to it,
  on a done or refuse that cites it or answers in its conversation, when its card is done, or when
  a later ask supersedes it; agents can also close or withdraw an ask by hand. A request must now
  name its card. On the first start the app replays sent mail once, so the asks handled long ago
  leave the badge (84 on one floor).

- **On the TES bridge, chairs are solid for every walk.** A crewmate walks plain floor to the seat's
  approach spot, then a short seat step takes them into the chair, and getting up is the same step
  back. Before, sitters walked straight through their own chair, so some seemed to sit from behind.

- **The TES floor is drawn at a whole number of device pixels and fills its pane.** Every art pixel
  is an even block at any size or zoom, easing included; the hull runs on to the pane's edges, and
  on any axis the art fills, panning never shows the backdrop past it. The floor also draws again
  only what changed between frames, which cuts the GPU process's work on software rendering.

- **The claims briefing at startup is fast again.** With a large ledger it took over 4 s (each line
  was counted again for every line added), past the hook's 5 s limit once startup load was added,
  so it was not printed. The note that some claims were left out now always shows, and a briefing
  that arrives before the hook gives up is no longer logged as missed.

- **A hand edit to memory.md stays searchable while the app runs.** For an agent whose claims
  ledger replaced memory.md in search, new bullets are now taken into the ledger as they are
  written, not only at the next start.

## [1.1.87] — 2026-10-15

### Added

- TES floor: the mail envelope now flies between crew members (the office floor always had it).

### Fixed

- **TES floor avatars now stay at their desks while a live agent is working.** The station floor
  now projects the liveness classification before synchronising its crew, and refreshes when that
  classification changes even if the agent roster did not.

- **On the TES bridge, the crew no longer walk over the Speck console or through other chairs.**
  Each seat is entered from its approach side: Cpt Kerk from the front of his chair, the Speck and
  crew seats from behind. A crewmate walks plain floor to that spot, then takes one short step in
  across their own chair only, and gets up the same way. A theme pack can name a seat's side with
  `"approach"` in its manifest.

- **TES now shows thought clouds and brief crew speech.** The station floor reuses the Office's
  bubbles, follows liveness-derived activity, and keeps those live overlays animating even while
  its static map cache is settled.

- **TES crew now visibly go for coffee.** Coffee runs always happened on the station floor, but
  nothing showed them. Now a crew member carries a mug in hand, leaves it at their station, and
  says a short line when brewing ("brewing a fresh one", or "a quick refill" with their own mug)
  and when they sit down to sip.

- **TES floor walls stay crisp after resizing.** The floor now uses whole device pixels and keeps
  its lower hull running past the bottom edge instead of leaving a background strip, and it follows
  a UI zoom or a move to another monitor.

- **An agent running a heavy job in the background, or waiting for the heavy-job slot, no longer
  shows as idle.** Its card, the agent panel, the office and TES floors and the LIVE ROSTER line read
  "suite in background 3m" (working, at its desk), "queued for heavy slot #2" or "heavy slot
  reserved until 06:26Z" (waiting, at its desk, not off on a coffee run), and fleet.json gives each
  agent its place in the lock. Display only: messages still go to these agents at once, and they
  are still woken when their slot frees. On the TES floor a coffee run cut short this way (or by
  going back to work) ends at once: a mug carried for a refill is put back empty, not full, and
  the brewing line goes with the run.

- **An agent that leaves the heavy-job queue without a slot is now told.** A waiter dropped after
  an hour without asking again, and an agent whose reserved slot lapsed unused, used to hear
  nothing, though it had been told to wait for a notice, and the stale waiter stayed listed as
  queued until a slot next freed. It now leaves the queue on the hour, and each gets a short
  notice ("HEAVY QUEUE LEFT" or "HEAVY SLOT LAPSED") saying to run the job again to queue again.

### Removed

- **munderdifflin:// links no longer open Guppy; use guppy://.** The old scheme was an alias
  from 1.1.83 to 1.1.86. On Windows the installer and the uninstaller delete its old link
  handler, but only when it opens a Guppy.exe.

## [1.1.86] — 2026-10-14

**The app icon is Speck, and on a TES floor the app names TES's orchestrator.** Rollback: 1.1.85
(reinstall).

### Changed

- **The app icon is Speck,** TES's look-builder preset, in place of Michael: the window, taskbar,
  installer, toolbar logo and favicon. He is rendered from the pack's own art, pixel for pixel.
- **On a TES floor, the app's text names TES's orchestrator.** The command center, task board,
  voice controls, schedules, trigger history, setup, settings and onboarding used to say
  "Michael"; on a theme-pack floor they now use the orchestrator's name. The Office reads exactly
  as before.
- **On a TES floor, Add Agent and Edit Agent show only TES's look builder.** The Office
  character picker and its identity controls are hidden there, and a new hire starts as "Crewmate".
- **New tagline:** "Boldly code where no team has coded before. Your AI crew, on duty 24/7."

## [1.1.85] — 2026-10-14

**Theme packs, starting with TES: a project can have its own floor, chosen per project, and
switching it keeps every agent.** Rollback: 1.1.84 (reinstall).

### Added

- **Theme packs, starting with TES.** A project can use a theme pack (its own map, stations and
  looks) instead of the office. You choose it when you create a project, or later in the theme
  picker. Packs are offered whether or not the TV-show offices are switched on. A new project
  created with a pack starts with the pack's orchestrator as god.
- **Each agent has a look per theme.** A look builder edits it, and the agent's portrait follows
  the project's theme.

### Changed

- **Each project remembers its own theme, and switching it keeps every agent.** A switch changes
  only how the floor looks: no agent, roster entry or god name is reset.
- **The agent card always shows the agent's name.** When the name would be cut short, the status
  chip shrinks to its colour dot. The status is in the dot's tooltip.
- **The stations floor is capped at 30 fps,** as the office floor is.
- **"Create new config" now asks you to choose a theme (The Office or TES) and needs an empty
  folder.** "Open existing config" is unchanged.
- **The TES floor redraws only what moves.** It now uses no more CPU than the Office floor, and its
  camera settles in about the same time on slow and fast machines.
- **The TES floor is centred and framed to its own shape.** By default the floor area takes the
  ship's proportions and the ship fills it; the empty hull below the deck may run off the bottom.
  A sidebar width you set yourself is kept, and double-clicking the divider goes back to the default.

### Fixed

- **Idle agents no longer loop on coffee.** After a coffee break an agent rests 3-5 minutes
  before the café calls it again. One idle agent used to fetch about 14 coffees in 10 minutes.
- **A project keeps its theme setting when its pack is missing from a build.** The floor shows
  the office until the pack is back.

## [1.1.84] — 2026-10-08

**Automatic compaction for every Claude agent, and the claims ledger, switched on for one agent
(Jim) as a two-day trial.** Every other agent keeps its memory exactly as before. Rollback: 1.1.83
(reinstall).

### Added

- **The claims ledger (trial: Jim only).** An agent at the `writer` level keeps its durable facts
  as dated, signed claims, with a history of each fact. It also keeps a readable `memory.md`
  export of them for rollback. `memory search` marks a replaced fact as `prior`, and one that is
  possibly replaced as `prior?`. Claude receives its working set when a session starts. The level
  is set per agent (`off`, `shadow`, `reader`, `writer`), and this build ships with every agent
  `off` except Jim.

### Changed

- **Every Claude agent compacts at 150k tokens.** This is the god pilot from 1.1.81, rolled out to
  all agents. Settings: `claudeAutoCompactWindow` (`"off"` gives Claude's own default). An
  agent's own `autoCompactWindow` still wins. Codex agents are unchanged.
- **A repeated message is delivered once.** An exact repeat within 10 minutes is archived, not
  delivered again, and the sender is told.
- **Memory sources and rooms sort the same way on every machine.** The order no longer depends on
  the system locale.

### Fixed

- **The memory rollover undoes its archive write if the rewrite of `memory.md` fails,** and it
  logs the failure.
- **The heavy-job lock recognises more ways of starting a test suite or a benchmark.** This
  covers ad-hoc node scripts, preloads, node value flags, Codex execs, PowerShell and cmd
  quoting, and redirects. A long run can no longer slip past the queue.
- **A stuck window is reported with the frame that was stuck.**
- **A hook reply cut off before it reached the agent counts as not delivered,** so the mail is
  offered again.

## [1.1.83] — 2026-10-03

Smaller contexts for the hive's agents, and the last pieces of the Guppy rename. Rollback: 1.1.82
(reinstall).

### Changed

- **Hive agents start lighter:** each Claude agent now leaves out the built-in tools, skills and
  claude.ai connectors its role has never used (about 3k tokens per request for god, 7k for the
  others). Settings: `claudePromptTrim` false turns this off.
- **Long mail to god is shortened:** a message from another agent over about 2,000 characters
  arrives as its first ~1,500 characters plus where the full message is. Mail from you and from
  the app itself always arrives whole. Settings: `godMailCapChars` (0 turns it off).
- **After a compaction, an agent is reminded of its cards in progress and the mail it still owes
  an answer**, and the app logs whether its open mail and cards came back, so the earlier
  compaction can be judged safely.
- **Hire links now use guppy:// .** Links you shared with munderdifflin:// still open.
- **Guppy.exe now shows as Guppy in Task Manager.**
- **The release files are named Guppy-*.** Each release also carries the installer under its old
  Munder-Difflin-* name, so the download link in 1.1.81 keeps working.

### Fixed

- **Updates can download only what changed again.** The installer kept the copy it compares
  against in the old munder-difflin-updater folder, where the updater no longer looked, so every
  update downloaded in full and each install left about 218 MB behind. It is now kept where the
  updater looks, and the old copy is removed. (The update to 1.1.83 itself is still a full
  download.)
- **Requests that are already done close by themselves** on the Requests tab, when the card they
  name is done, the agent has answered in the same conversation, or the release it names has
  shipped; never by age alone. Old asks from before 1.1.83 that were already handled were closed
  once.
- **The effort level you choose for a Claude agent (/effort) is kept** after a restart, and
  follows a new default model.
- **Codex agents can use the one-step board update** (card, message and memory in one call): they
  now get their own working address for it.

## [1.1.82] — 2026-10-03

**Munder Difflin is now called Guppy.** Only the app's name changes: your agents, their names,
the office floor, history and settings all stay. Rollback: 1.1.81 (reinstall; your old data is
still there).

> **Updating from 1.1.81 works as usual, from inside the app.** The update installs over the old
> app. Your Start menu and desktop shortcuts become "Guppy" and keep working. On its first start,
> Guppy copies your data (settings, agents' setup, history) from the old Munder Difflin folder
> into its own Guppy folder. The old folder is left as it was, so nothing is lost and reinstalling
> 1.1.81 still works.

### Changed

- **The name.** The window, the installer, the Start menu, shortcuts, the settings card, What's
  new, update notices, dialogs, notifications and the voice assistant's answer to "what version
  is this" all say Guppy.
- **Links to the original project's website are removed.** The app no longer shows the original
  project's "Pro" announcement, its Founders' Wall offer, or links to its blog posts about open
  models. Those advertised a product and a site that are not part of this app. The original
  project is still credited in the README and the licence.
- **Slack setup steps** now suggest naming your Slack app "Guppy". A Slack app you already made
  under another name keeps working; there is nothing to redo.
- **New installs suggest a `~/Guppy` folder** for the app's home during setup (it was
  `~/HarnessAgents`). If you already set the app up, your folder stays exactly where it is.

### Fixed

- **Checking Claude's model list no longer leaves a claude process running.** The app starts
  Claude Code briefly to read its list of models, then stops it. It used to send the stop and
  move on without checking, so a busy machine could be left with a claude process. Now it makes
  sure the process has ended, tries once more if not, and writes to the log if one survives.

### Good to know after updating

- **The first start copies your data once**, so it may take a few seconds longer. If the copy
  fails, that run uses the old folder and the next start tries again; nothing is lost. Changes
  made in Guppy afterwards are not copied back to the old folder.
- **The program folder keeps its old name**, `Munder Difflin`, with `Guppy.exe` inside. Only new
  installs get a `Guppy` program folder.
- **Shortcuts:** the Start menu and desktop "Munder Difflin" shortcuts are replaced by "Guppy"
  ones. If you had deleted the desktop shortcut, the update puts a Guppy one back; delete it
  again if you don't want it.
- **Taskbar pins:** a taskbar pin is re-aimed at Guppy; if Windows removed it during the update,
  pin Guppy again. A pin of a portable copy is not changed.
- **Open at login:** if Munder Difflin was set to open at login, Guppy takes that over on its
  first start.
- **The old data folder and update cache stay on disk**, untouched
  (`%APPDATA%\munder-difflin`, `%LOCALAPPDATA%\munder-difflin-updater`). Reinstalling 1.1.81
  still finds all its data. Delete them by hand once you are happy with Guppy.
- **Don't run an old 1.1.81 copy (such as the portable build) at the same time as Guppy.** The
  two now use different data folders, so nothing stops both from starting, and both would drive
  the same agents.

### Not changed

- Hire links (`munderdifflin://…`) you have shared still open.
- The download files on the releases page keep their old names in this release
  (`Munder-Difflin-1.1.82-…`), so the download link in 1.1.81 still finds them.

## [1.1.81] — 2026-10-03

**A release about cost: agents re-read much less on every step, are woken less often, and keep
their bookkeeping to one command. God's start-up message is sent the reliable way, and agents
waiting for a test slot are told when it is theirs.** Rollback: 1.1.80 (reinstall).

> **Every agent starts one fresh conversation after you install this.** Their names, memory,
> inboxes and task cards are kept; only the long running chat starts over, small. This happens
> once, because the instructions every agent gets have changed (they now name the `ledger`
> command). At the 1.1.77 install only god started fresh; this time every agent does.

### Changed

- **Fewer wake-ups for messages that need no answer.** Before, every message woke the agent it
  was for, even "for your information" notes, and each wake-up re-reads the agent's whole
  conversation. On 2 October about half of all mail wake-ups carried only such notes. Now an
  informational note (an `inform` or `agree` that asks for no reply) waits until the agent's next
  turn, at most 30 minutes. Anything that needs action still wakes at once:
  - requests and questions;
  - results (`done`);
  - an answer to something the agent itself asked;
  - mail from you, the floor digest or the harness;
  - any note marked `"wake": "now"`.

  Nothing is dropped, only delayed. Settings key `quietMailHoldMin` (minutes; 0 turns it off).
- **Long command output is trimmed before an agent reads it.** A build or test log can be tens of
  thousands of characters, and an agent re-reads it on every later step. Now a successful command's
  output over 1,500 characters reaches the agent as a short version, and the full output is kept on
  disk with its path shown, so the agent can open exactly the part it needs. The short version
  keeps the outcome, every error and warning line, the first lines and the last lines (where test
  summaries are).
  - Commands that read something (grep, cat, sed, head, tail, jq, git diff/show/log) get 6,000
    characters.
  - God gets 6,000 for everything.
  - Failed commands are not trimmed this way.
  - An agent can end a command with `#full` to see all of its output.
  - Settings key `toolOutputCap` (0 turns it off; an agent's own value wins).
- **One command for an agent's bookkeeping.** Updating a task card, sending a message and noting
  something in memory often took more than one step, and each step re-read the whole
  conversation. The new `ledger` command does all three in one step. The app checks everything
  before writing anything, and running the same step twice never does it twice. The message is
  given in a file or piped in, never typed into the command line, so text in a message can no
  longer be run as a command by accident.
- **God compacts its own conversation sooner (a pilot).** God's conversation used to grow to 300k
  to 500k before anything shortened it, and every step re-read all of it. Claude Code now
  summarises god's conversation by itself once it passes about 150k. Replayed on god's real
  sessions, this would have used about 40 to 48% less. Each compaction is written to the log, so
  the pilot can be judged. Settings key `godAutoCompactWindow` ("off" turns the pilot off). Other
  agents are unchanged for now.
- **Agents waiting for a test slot are told when it is theirs.** Only one heavy job (a test suite,
  a build, an install) runs at a time. A second agent used to be told "later" and had to keep
  checking; one even waited on its own slot for 10 minutes. Now it is put in a queue. When a slot
  frees up, it is held for the first agent in line for 5 minutes, and that agent is told.
- **Cards waiting for a release are not reported as stale or as load.** A task card that only
  waits for an install no longer shows up as stale or makes its owner look busy.

### Fixed

- **God's start-up message is sent the reliable way.** Since 1.1.80 the app waited for Claude Code
  before typing god's start-up message. But Claude Code shows a long typed message as "[Pasted text
  #1]", so the app could not confirm it. The message is now handed to Claude Code when it starts
  (on its command line), so nothing has to be typed. If god's command-line tool first has to be
  installed, nothing is typed into the installer either.
- **A memory note could be lost while memory was being tidied.** The app shortens a long memory
  file in the background, which takes a few seconds. A note written during those seconds was
  overwritten. Now a note added meanwhile is kept, and any other change stops the tidy-up for that
  round.

### For measuring

- `scripts/reads-measure.cjs` reports, per agent and day, how many requests each agent made, how
  much it re-read, its largest steps, the cost of tool output and of each compaction. It reads the
  agents' transcripts and changes nothing. The 2 October baseline: 640M tokens re-read over 2,515
  requests.

## [1.1.80] — 2026-10-02

**A hotfix release about agents that could not be reached and lists that went stale: a resumed
Codex agent gets its messages again, god's start-up message is really sent, and the Claude model
list comes from Claude Code itself.** Rollback: 1.1.79 (reinstall).

### Fixed

- **A resumed Codex agent received nothing.** Once a Codex chat has a name (after its first
  turn), Codex shows it at the end of the line under the chat box: `model effort · folder · chat
  name`. The app read the last part as the folder, did not recognise it, and so never decided that
  Codex was ready: every message waited, and so did text typed into the box under the terminal. The
  app now finds the folder anywhere on that line. It also accepts Codex's own record that this
  chat has started (written after any trust, login or update screen), logs what it saw when it
  holds a message at start-up, and, when it does hold one, tells you to click the agent's terminal
  and type a short message there.
- **God's start-up message could sit in the chat box unsent until you pressed Enter.** The app
  typed it while Claude Code was still loading, so the Enter became a new line. The app now waits
  until Claude Code reports that its session has started, and counts the message as sent only when
  Claude Code reports that it received it. If it did not, the app presses Enter once more, but only
  if its own text is still there and you have not typed since. If that does not work either, it
  stops and shows a notice saying what to do.
- **Scrolling back in History could freeze the whole window.** The list measured each message a
  few pixels short, so scrolling made it jump back and forth until the view gave up and went
  blank (your agents kept running). The list now measures correctly and keeps its own place. If a
  view does hit an error, it shows "Try again" (or reloads the window and says so) instead of going
  blank, and the error is written to the log.

### Changed

- **Refresh models now lists Claude's models from Claude Code itself**, the same list `/model`
  shows, the way Codex and Antigravity are listed. It costs nothing (no tokens), works with your
  normal Claude login, and the app never reads your credentials or keeps any account details. If
  Claude Code is not signed in, the row says so ("not signed in: open Claude Code and run /login").
  The other problems are named in plain words too (not found, timed out, needs an update). A stored
  Anthropic API key is used for the list only when Claude Code is not installed.

### For maintainers

- **`scripts/worktree-reaper.cjs`** lists old release, fix and audit worktrees, build folders and
  logs in a work folder, and with `--apply` removes them. It keeps anything changed in the last
  24 hours, the release in progress, the two newest shipped versions, unsaved or unpushed work,
  repositories and anything in use. By default it only lists.

## [1.1.79] — 2026-10-02

**A release about choices that stick and messages that cannot vanish: a model you pick for an
agent stays picked, Codex's own questions are named and left to a person, god no longer drags a
huge old conversation into every step, and a hook reply that never reached an agent is no longer
counted as delivered.** Workers do not start fresh; god may (see below). Rollback: 1.1.78 (reinstall).

### Fixed

- **A message could be marked delivered although the agent never saw it.** On a very busy machine
  a hook helper could give up after its 5 seconds while the app still counted the reply as on time
  (found by the release test run). The helper now tells the app how long it had already been
  running, so such a reply counts as late and the message is sent again with the "re-delivered"
  marker; and a helper that gives up first takes a reply that has already arrived. This covers every
  helper program (Antigravity, Gemini and Grok agents, Codex's hooks, Claude's first step of a
  session). Not covered yet: Claude's other steps (the app's local web connection) and Codex's MCP
  connection have the same weakness, but only when a reply takes over 30 seconds; that fix needs a
  confirmation from the agent's side and is planned (MAIL-POSITIVE-RECEIPT).
- **A model (and Codex effort) you choose for an agent now survives restarts.** A `/model` switch
  made just before an automatic message could be recorded as the app's own automatic choice, which
  the app may later undo. Codex's reasoning effort is now remembered with the model, can be picked in
  Edit Agent, and shows on the card ("model · effort"); a "keep" button makes an automatic choice
  yours.
- **Codex's own questions are named, and never answered by the app.** When a Codex agent is
  stopped by one of Codex's popups (rate limits, update, model migration, usage limit, approval),
  the notice and the message box now say what Codex is asking, with a plain hint. The app never
  types into such a question, presses Enter or Esc, or erases it: a person answers it.

### Changed

- **god starts fresh, with a handoff, instead of resuming a costly session.** At start, god resumes
  its previous conversation only when that is cheap; it starts fresh when the last request carried
  over 150,000 tokens, the prompt cache has expired (over an hour idle), the Claude CLI version
  changed, or god's model changed. A fresh god gets its standing lessons, the floor digest and the
  board status at once, sized to fit beside the roster and its mail. Workers are unchanged.
- **god's start-up reading is lighter:** the floor digest and board status, not the whole board.
- **The token figure on an agent card is now billed-equivalent:** cache reads count 0.1x and cache
  writes 2x (1.25x when known to be 5-minute), so a cheap cache-heavy agent no longer looks like the
  most expensive one. The tooltip says so; the bar and the caps still use raw tokens.

### Good to know

- **Workers do not start fresh.** god may start fresh once, with the handoff: if, when you install,
  its conversation is past 150,000 tokens, it has been idle for over an hour, or Claude Code was
  updated. Otherwise it resumes as usual.
- New log rows: `god-startup-fresh`, `god-startup-resume`, `god-handoff-armed`,
  `god-handoff-delivered`, `god-handoff-dropped`, `model-pin-kept`; Codex popups appear as
  `codex-popup:<title>` in screen-check rows.
- **Rollback to 1.1.78:** no mail is lost. Effort choices are no longer applied (the model stays),
  god resumes as before, the card shows raw tokens, and the hook helpers go back to the 1.1.78
  timing.

## [1.1.78] — 2026-10-02

**A reliability release: messages to a Codex agent no longer get stuck where nobody sees them,
agent cards say "working" when the agent is working, and the board stops raising false alarms
at startup.** Nobody starts fresh. Rollback: 1.1.77 (reinstall).

### Fixed

- **A Codex agent could stop receiving messages after its terminal was resized.** The app types
  into a Codex terminal only once it has confirmed Codex is past its startup screens, and a resize
  could erase the evidence it was waiting for. It now checks the screen right after start-up and
  also accepts the agent's own end of turn, so the hold no longer happens.
- **A message you type is no longer stuck behind an automatic one** (such as an automatic
  `/compact`) that the screen check is holding back.
- **The "isn't getting messages" notice goes away by itself** as soon as messages flow again, and
  you can dismiss it. It is now in plain words, with the technical reason on a details line.
- **An interrupted automatic message no longer waits for ever.** If the app's message to an agent
  was interrupted (for example by the agent finishing its turn at the same moment), the app now
  looks at the terminal again about once a minute: if the chat box is clean it retries by itself,
  and if its own text is still in the chat box it erases it first. It never types over anything a
  person wrote. After 5 minutes it tells you in plain words what to do, and god gets it as a
  decision.
- **Codex messages wait for the end of the turn to finish drawing** (about three quarters of a
  second of quiet) before typing, which removes the cause of those interruptions. Messages you
  send yourself are not delayed.
- **Codex no longer stops an agent to ask about switching models.** At 90 % of a usage limit Codex
  opened an "Approaching rate limits" question that an agent cannot answer, and messages piled up
  behind it (Dwight: about 9 hours). The app now turns that question off in each Codex agent's own
  settings copy (from its next start); your `~/.codex/config.toml` is not touched.
- **Agent cards, the side list and the message box say "working" while the agent is working.**
  They used to show "idle" between tool steps. The card also shows the tool that has been running
  longest.
- **No more false "assignee down" flags at every start.** Workers are briefly archived and restored
  when the app starts; the board now waits 5 minutes before flagging that, and still flags an
  agent that does not come back. A flag is also no longer raised twice at start-up.

### Good to know

- **Nobody starts fresh.** No instructions changed. No session-clearing script.
- New log rows: `interference-self-released`, `held-interfered-alert`, `held-interfered-recheck` and
  `wake-interfered`; screen-check refusals now record what the screen showed.
- **Rollback to 1.1.77:** no mail is lost. Held automatic messages then wait for a person again,
  cards go back to showing idle between tool steps, and Codex's rate-limit question can come back.

## [1.1.77] — 2026-10-01

**A floor-overview release: god gets a written board summary, every agent row shows whether the
agent is really working, and a few reliability fixes.** god starts fresh once, at its first
automatic resume after this install; nobody else does. Rollback: 1.1.76 (reinstall).

### Changed

- **god reads a written summary of the floor.** The app now writes `board-status.md` and
  `floor-digest.md` in the hive folder, and wakes god with "Floor: N decision(s)" when cards need a
  ruling. A card marked `"parked": true` is held on purpose and does not wake god. Cards that sit
  still are flagged as stale, but not before 6 hours after this install. god's instructions changed
  to point at these files, so god starts a fresh conversation once, at its first automatic resume
  after the install (its identity, memory, inbox and mail are kept). Workers are not affected.
- **The hourly ops standup now ships switched off** (you can still turn it on in the Command
  Center), and the old heartbeat is retired; an old heartbeat mission is removed from the settings
  once.
- **Duplicate task ids.** A board write that would add a duplicate id is refused. A duplicate made
  by hand is reported (banner and digest), never changed, and every reader uses the first copy.
- **A status chip on every agent row** in the Command Center: busy, idle, on hold, suspect, stuck,
  crashed, exited or unknown, with how long. Hover it for the evidence (last terminal output, hook,
  turn end, and so on). It is computed from what the app already sees and uses no model tokens.
  Depending on the state it offers **inspect**, **restart & continue** (a crashed or exited agent)
  or **re-offer mail** (an agent the stuck-agent recovery has given up on). Nothing happens without
  your click.
- **Codex plugins are off for hive Codex agents.** Codex could spend about a minute at startup
  retrying a plugin sync and then call a public archive in the background; hive agents use neither.

### Fixed

- The agent status line no longer shows raw `HTTP/1.0 200 OK` text when the app answers slowly.
- Stopping an agent right after it starts no longer leaves a hidden console process behind.
- An agent whose context compaction finished out of order is no longer treated as stuck for
  10 minutes.
- The Codex screen check is stricter about leftover text after an erase, and a key you press
  during that check is always treated as yours.
- Replies written with `inReplyTo`, or with the act `reply`, `answer` or `ack`, are linked to the
  request they answer. A message with an unknown act is returned to its sender instead of being
  delivered unclear.
- The machine-wide heavy-job lock (one test suite, build or install at a time) holds the slot when
  its process check fails, counts only the job's own processes, recognises Codex commands and
  releases after a Codex job ends.

### Good to know

- **Install while the floor is idle.** Only god starts fresh. No session-clearing script.
- New files the app writes in the hive folder: `board-status.md`, `floor-digest.md`, and
  `state/task-meta.json`, `state/board-flags.json`, `state/digest-woken.json`.
- **Rollback to 1.1.76:** no mail is lost. The floor summary files stop updating, the status chip
  and Codex plugin setting go, and god may start fresh once more (with the 1.1.76 instructions).

## [1.1.76] — 2026-10-01

**A reliability release: the floor keeps going on a busy machine, and Codex agents get safety checks.**
Nobody is started fresh by this install, except in two cases (see Start fresh). Rollback: 1.1.75 (reinstall).

### Changed

- **Codex agents are only typed into when their screen is ready.** Before an automatic message is
  typed, the app checks that Codex shows its normal empty prompt; if not, nothing is typed. After
  typing, before Enter, it checks that the prompt holds exactly that message; if not, the text is
  already typed but Enter is NOT pressed: it is erased (Ctrl-U, checked) and the message is offered
  again later. On a slow machine it waits up to about 10 seconds first. It never presses Enter on a screen it
  could not check, nor a second time just because Codex is slow. A Codex agent that refuses messages
  for 5 minutes raises an alert. Codex agents no longer check for updates at startup.
- **A stuck agent with mail waiting recovers by itself.** An agent left marked "working" after its
  turn ended (10 minutes of silence, or a Codex turn its own log shows as finished) has the turn ended
  and its mail offered again through the normal path. Never while it waits for you.
- **Codex project settings need your OK.** A Codex agent whose project has a `.codex` folder with
  hooks, MCP servers or rules is not started until you click **Allow this folder** (in the notice at
  the top right, or **Allow this folder and start** in Add Agent). One OK covers the project and its
  worktrees; Settings lists allowed folders with a **Withdraw** button. Folders you trust in your own
  Codex settings start with a warning. With such a folder present, only Codex 0.157.1 is started.
- **Codex safety.** Every Codex agent runs without Codex's background service (`--no-daemon`), even
  when its version cannot be read; Codex agents cannot open git credential windows; the link from
  the agents' Codex folders to your own Codex install is removed (only the link).
- **Start fresh.** A new "start fresh" button next to "restart & continue" on every agent row. An
  automatic resume of a Claude session from older instructions now starts fresh; a resume you ask for
  is always honoured. Sessions from 1.1.75 count as current, so nobody restarts at this install,
  with two exceptions that start fresh at their first automatic resume: god when "god may spawn
  agents" is ON, and an agent with a mail-channel override (it reads its own mail files). Neither
  applied on our floor at the cut (2026-10-01).
- **A busy machine no longer reinstalls a CLI.** A CLI check that times out or fails is "could not
  check": retried, never remembered, never an install. Setup says so; a spawn is refused with "retry".
  An agent that could only start by losing all but the first line of its instructions is refused.

### Good to know

- **Install while the floor is idle.** No session-clearing script; no fresh start except the two
  cases under Start fresh.
- After the first start, a Codex notice may ask you to allow a project's `.codex` folder: read the
  file list before allowing.
- **Rollback to 1.1.75:** no mail is lost. Codex `.codex` folders load silently again, the Codex
  screen checks and stuck-agent recovery are gone, and a busy machine can again trigger a CLI
  reinstall. Your allowed-folder list is kept (unused) for a later upgrade.

## [1.1.75] — 2026-09-30

**The app now handles the mail: agents get each message's text directly and never read or move inbox files.**
Rollback: 1.1.74 (reinstall).

### Changed

- **Agents no longer read, list or move mail files.** Each new message's text arrives directly in
  the agent's context at the start of its next turn, and during a turn if it arrives while the agent
  is working. The instructions telling agents to "move handled files to inbox/.done" are gone.
- **The app files handled mail itself.** It keeps its own record of every message (delivered, shown
  to the agent, seen in a completed turn, replied where a reply is expected). When the turn that saw
  a message finishes, the app moves the message into `inbox/.done` itself.
- **Exact inbox counts.** The counts in the app come from that record instead of guesses based on
  files.
- **A requests tab.** Every request still waiting for a reply is listed, until the reply arrives.
- **Mail to an agent you or god archived bounces back to the sender** instead of sitting unread.
  An agent that crashed, or was not restored yet after a restart, keeps receiving its mail and sees
  it once it is back.
- **An archived agent's unread mail is set aside, not lost.** It moves to `inbox/.undelivered` and
  is listed once for you to decide on (for example meredith's old messages). Restoring the agent
  brings its mail back into its inbox.
- **Some providers still read their own mail:** gemini, grok, opencode, pi and cursor keep reading
  their inbox files themselves. The app files their mail when it can prove the turn ended;
  otherwise they keep today's rule.

### Good to know

- **"Acted" means seen in a completed turn, not done.** Replies are tracked separately (the
  requests tab).
- If an agent's mail stops reaching it through its hooks, it switches to reading its files itself
  and you get an alert. For a Codex agent the alert says to respawn it to restore mail delivery.
- **A message that has to be offered again is always typed again.** When a message is shown to an
  agent but the app cannot confirm the agent saw it, the app offers it again (up to three times in
  all). Each new offer now gets a new request, so it is typed into the agent every time. During
  testing of this release, the third offer could reuse an earlier request and be skipped without
  being typed, delaying the message by about five minutes. This only affected the new mail
  handling; 1.1.74 was not affected.
- **Mail whose "seen" check keeps failing no longer waits five minutes.** When the app cannot
  confirm twice that an agent saw a message, the third offer is confirmed on timing alone. During
  testing of this release (layer b) that third offer could wait about five minutes on an idle agent,
  because the second failed check had used up the immediate retry. It is now offered at once. Only
  the new mail handling was affected; 1.1.74 was not.
- **A slow hook no longer switches an agent to reading its own files.** When a hook answered late,
  the app could wrongly decide the agent never got its mail and switch it to reading its files
  after three such wakes. Late answers now count only toward re-offering the message.
- **An agent can no longer get stuck "busy" after a very short turn.** When an agent's turn
  started and finished before the app had confirmed the prompt it typed, the app could keep the
  agent marked busy and hold back all later mail to it (Codex usually recovered after about a
  minute; Claude could stay stuck until its next turn). This was not new in 1.1.75 (it dates back
  to 1.1.53, so 1.1.74 has it too); it was found while testing this release and is fixed.
- **An agent whose hooks stop reaching the app entirely is switched to reading its files after
  about five minutes or more, not at once.** The switch waits for three wakes, and after two
  unanswered wakes the app waits five minutes before the third. This is accepted.
- **Codex agents no longer stop at "Trust this folder?".** Each Codex agent's own settings copy now
  trusts exactly that agent's working folder, never a parent folder, so Codex starts without the
  question nobody can answer. Your own Codex settings file is not changed, and a folder you have
  already trusted or distrusted there keeps your choice. When a trusted folder has its own
  `.codex/config.toml` that sets sandbox, approval, tool-server or hook settings, the app logs a
  warning; the agent's own sandbox and approval settings still apply.
- **A resumed session keeps its old instructions (known limitation).** An agent whose session is
  resumed after the upgrade keeps the instructions it started with until the session is replaced,
  so it may still move its mail files the old way. Mail stays correct: the app tolerates an agent
  that moves files, and never counts a move as handled. The only cost is some lost savings until the
  session rotates. God broadcasts the new rule once after install. A fix is planned for 1.1.76.
- **Rollback.** Reinstall 1.1.74. No messages are lost: handled mail is already in `.done`, and
  unhandled mail is still in `inbox/`. At worst, a message that was mid-turn is handled twice. God
  broadcasts one reminder, "move your mail again", because agents may have noted the new rule in
  their memory. The broadcast text is: "1.1.74 restored: move handled mail to inbox/.done again".
  After a rollback, mail to an archived agent waits in its inbox again instead of bouncing (the
  archived bounce is a 1.1.75 change), "acted = seen" no longer applies, and mail already set aside
  in `inbox/.undelivered` stays there until you move it back.
- **Installing (as for the last releases): stop Claude Code's background service first.**
  1. Quit the app.
  2. In a terminal, run `claude daemon status`, then `claude daemon stop --any`.
     If that fails, stop it by its process id: `taskkill /PID <pid> /T` (the pid is shown by
     `claude daemon status`).
  3. Start 1.1.75.

## [1.1.74] — 2026-09-28

**A damaged task board, agent list or settings file is never silently wiped or reset any more; a banner names it.**
Rollback: 1.1.73 (reinstall).

### Fixed

- **No more silent data loss from a damaged file.** If the hive's task board (tasks.json), its agent
  list (registry.json) or the app's settings (config.json) could not be read, the app used to treat
  it as empty and the next save overwrote it: tasks, agents or settings were lost. Now the app
  refuses to save over a damaged file, keeps a copy of it next to the original, and shows a banner
  in the window naming the file, so it can be repaired. Until then the floor shows what it safely
  can, and changes that would use the damaged file are refused.
- **Saves can no longer be cut off halfway.** The app writes these files to a temporary copy and
  swaps it in, so a crash or power loss leaves the old version or the new one, never a half-written
  file. If another program briefly holds the file open, the app retries.

### Good to know

- A file that is simply missing (for example on a fresh install) is still created as before.
- **Installing (as for the last releases): stop Claude Code's background service first.**
  1. Quit the app.
  2. In a terminal, run `claude daemon status`, then `claude daemon stop --any`.
     If that fails, stop it by its process id: `taskkill /PID <pid> /T` (the pid is shown by
     `claude daemon status`).
  3. Start 1.1.74.

## [1.1.73] — 2026-09-28

**A "Refresh models" button brings every model picker up to date, and the app no longer freezes on reset, on moving its home folder, or when adding PDFs.**
Rollback: 1.1.72 (reinstall).

### Added

- **Settings -> Agents & Models -> "Refresh models".** Only when you press it (nothing is looked up at launch), one button asks each installed agent program
  which models it offers (Antigravity, Codex, OpenCode; Claude only when you have stored your own
  Anthropic API key) and updates every model picker. Nothing is looked up unless you press it; until
  then, and for any program that cannot list its models, the built-in list is used. A model an agent
  uses that is no longer offered is marked in the picker.
- **A per-agent Codex compaction setting (for trials).** An operator can give one Codex agent a
  different "compact the conversation at" limit (40,000 to 200,000 tokens); without it, the default of
  120,000 is used.

### Fixed

- **No more freezes from waiting on helper programs.** Reset and "Change home folder" stopped each
  agent terminal one at a time and waited for each, which froze the window for about a quarter of
  a second per agent (longer on a busy machine). Importing PDFs into the knowledge graph also froze
  it while each file was converted. Both now run in the background, and nothing the app does on its
  main thread waits for another program any more. While a reset or move is in progress, no new
  agent can start.
- **Release notes are included in the app.** The notes the voice assistant reads ("what's new")
  were never packaged. They are now, and it reads the two newest releases.

### Good to know

- Refreshing the Codex list runs `codex debug models` as you, so Codex may update its own cache
  in your Codex folder.
- A program you install by hand is found the next time you start an agent or press Refresh.
- **Installing (as for the last releases): stop Claude Code's background service first.**
  1. Quit the app.
  2. In a terminal, run `claude daemon status`, then `claude daemon stop --any`.
     If that fails, stop it by its process id: `taskkill /PID <pid> /T` (the pid is shown by
     `claude daemon status`).
  3. Start 1.1.73.

## [1.1.72] — 2026-09-28

**An agent held at its usage limit is no longer stuck there after the limit resets, and new agents start on each CLI's own default model.**
Rollback: 1.1.71 (reinstall).

### Fixed

- **A held agent recovers by itself after its usage limit resets.** After a reset the app sends the
  agent one short test message to get a fresh usage reading. If that message produced no turn, the
  agent stayed held for hours. The app now tries again after 10, 20, 40 and 80 minutes, then every
  2 hours, until a fresh reading arrives; any fresh reading ends it at once. When a test message
  produces no turn, the hive log records why (the terminal's last line, with anything that looks
  like a key or token removed).

### Changed

- **New agents start on the CLI's own default model.** When you add an agent, "CLI default" is
  preselected for every provider, and Settings has a "CLI default" choice. Existing agents keep the
  model they have. The saved Claude default model is cleared once by this update (the old value is
  written to the hive log); the orchestrator's model is not changed. A model you pick afterwards is
  kept.

### Added

- **The app records what its window is doing if its memory suddenly doubles.** It writes one
  diagnostic row naming the busiest functions and saves a CPU profile (the newest 10 are kept in the
  app's data folder, under renderer-profiles). This does not change how the app behaves.

### Good to know

- **Installing (as for 1.1.70 and 1.1.71): stop Claude Code's background service first.**
  1. Quit the app.
  2. In a terminal, run `claude daemon status`, then `claude daemon stop --any`.
     If that fails, stop it by its process id: `taskkill /PID <pid> /T` (the pid is shown by
     `claude daemon status`).
  3. Start 1.1.72.

## [1.1.71] — 2026-09-28

**The app's window no longer goes white when an agent reaches its usage limit.**
Rollback: 1.1.70 (reinstall).

### Fixed

- **No more white screen when an agent is held.** When an agent was on hold (for example, its
  provider's usage limit was reached) or when delivery was paused for the whole floor, the
  agent's card asked the app for its status again on every redraw, thousands of times a second.
  The window ran out of memory within a minute and went white, and every restart of the window
  did the same until the hold ended. The card now asks once and keeps the answer, and updates
  arrive as before.

### Changed

- **Hive agents always run in their own terminal.** Claude Code's background mode (`/background`,
  `--bg`, agent view) is turned off for hive agents, because a background session runs with the
  settings of whichever agent started the background service and could act under the wrong
  agent's identity.

### Good to know

- **Installing (as for 1.1.70): stop Claude Code's background service first.**
  1. Quit the app.
  2. In a terminal, run `claude daemon status`, then `claude daemon stop --any`.
     If that fails, stop it by its process id: `taskkill /PID <pid> /T` (the pid is shown by
     `claude daemon status`).
  3. Start 1.1.71.
- If an agent stays held after its usage limit has reset, give it one turn by typing in its
  terminal; the fresh reading clears the hold.

## [1.1.70] — 2026-09-28

**Quitting the app no longer crashes, and a new HISTORY tab shows each agent's conversation.**
Rollback: 1.1.69 (reinstall).

### Fixed

- **Quitting the app no longer crashes.** The crash at the very end of a quit came from a race
  inside the terminal library (node-pty) on Windows: a terminal's exit notice could still be
  delivered while the terminal was being torn down. 1.1.68 made the app wait for its terminals
  before quitting, which made the crash rarer but did not remove it. The race is now fixed in the
  terminal library itself (a backport of the upstream node-pty fix #922), which is built into the
  app.
- **An agent is never restarted into another agent's conversation.** When two agents worked in
  the same folder, the conversation an agent would resume after a restart could switch to
  another agent's, every half minute, and usage could be counted against the wrong agent. An
  agent's own hooks now decide which conversation is its own; a restart never resumes a
  conversation another agent owns, and usage is counted for the agent that ran it. This also
  holds for Claude Code's background sessions, which can run with another agent's settings: each
  agent's start-up hook now names the agent itself.
- **A model you switch inside an agent's terminal is kept.** When you change an agent's model
  with `/model` in its terminal, the agent now starts on that model again after a restart. When
  the agent's CLI falls back to another model by itself, the panel shows that model marked
  `[auto]`, and it is not kept: the next start uses the model you chose.
- **The agent panel shows the model the agent really runs**, not only the one it was started
  with.
- **Codex configs stay valid** when the user's own Codex config writes its `[tui]` or `[features]`
  settings on one line (`tui = { ... }`) or as dotted keys (`tui.something = ...`).
- **The test suite no longer fails on a busy machine.** Tests that depended on how fast the
  machine was now check what the code does instead; the full suite passes with 0 failures.

### Added

- **A read-only HISTORY tab beside TERMINAL.** It shows an agent's conversation as its provider
  recorded it (Claude, Codex or Antigravity), from the provider's own transcript. It is bounded:
  it shows the most recent part first, and "Load older" fetches more.
- **Codex agents are woken with a short line.** A Codex agent with new mail is now woken with one
  short line instead of a long nudge, so its conversation is not filled with repeated
  instructions.

### Good to know

- **Before starting 1.1.70, stop Claude Code's background service** (it can keep old agent
  sessions running with the wrong agent's settings):
  1. Quit the app.
  2. In a terminal, run `claude daemon status`, then `claude daemon stop --any`.
     If that fails, stop it by its process id: `taskkill /PID <pid> /T` (the pid is shown by
     `claude daemon status`).
  3. Start 1.1.70.
- On the first start after updating, a conversation that two agents both claimed is resumed by
  neither of them; each starts on its own previous conversation, or fresh. You can restart an
  agent with its session id (Add Agent) to continue a specific conversation.
- Antigravity runs some model ids as a different model without saying so: an agent set to
  "Gemini 3.5 Flash" is actually run as "Gemini 3.8 Flash (High)". The agent panel shows the model
  it really runs.

## [1.1.69] — 2026-09-28

**Codex agents' usage readings stay current again, and resizing a Codex terminal no longer floods it.**
Rollback: 1.1.68 (reinstall).

### Fixed

- **Codex agents' usage allowance stays up to date.** The app reads a Codex agent's remaining
  allowance from the conversation file Codex is writing. On Windows that file's "last changed"
  time can stay at its creation time while it grows, so after the first reading the app saw
  "unchanged" and stopped updating; an agent with several conversation files could also be read
  from an older one. The app now reads the conversation of the session that is actually running,
  and notices new readings when the file grows.
- **Resizing a Codex terminal no longer re-sends its whole conversation.** When Codex runs in its
  inline mode (a setting in the user's own Codex config), every resize of its terminal re-printed
  the entire conversation: about 1.1 MB per resize on a long conversation. The hive's own copy of
  each agent's Codex config now caps that at the last 50 rows (about 35 KB per resize). Codex's
  history stays in the terminal's scrollback, and the user's own Codex config is never changed.
- **A hidden terminal no longer resizes its agent.** Changing the font size while a terminal was
  hidden sent the agent a resize to a zero-sized grid; it now waits until the terminal is shown.

### Good to know

- A Codex setting written on one line as `tui = { ... }` is kept as it is in the hive's copy.
- If a Codex agent's hooks run for 5 minutes without a single usage reading, the app writes one
  `capacity-codex-no-reading` row to the hive log, so a silent failure is visible.

## [1.1.68] — 2026-09-28

**Agents keep their "how I work" lessons in front of them again, and quitting the app no longer crashes.**
Rollback: 1.1.67 (reinstall).

### Fixed

- **Agents no longer lose their working lessons when their memory is split.** 1.1.65 moved the
  older part of a large memory.md into an archive and told agents to read only the newest notes.
  Their hard-won method lessons ("cite only pages you opened", "commit only under the repo
  identity", ...) were in the older part, so they were archived and never read again; one agent's
  research quality dropped sharply. Now each memory.md has a section at the top,
  **`## How I work (standing lessons)`**, that is never archived:
  - it is kept word for word at the top whenever the file is split;
  - agents read it at the start of every task, and `memory wake-up` shows it in full;
  - agents put new method lessons there (as bullets or `###` subheadings; a `##` heading ends the
    section).
  An empty section is added to each agent's memory.md the next time it starts; an existing one is
  kept as it is.
- **Quitting the app no longer ends in a crash.** On every quit, a terminal's exit notice arrived
  after the app had already started shutting down, which crashed it at the very end (and left a
  crash report). The app now waits for every terminal to finish closing first (at most 1.5
  seconds).

### Added

- `memory status` lists each agent's lessons section: how many lessons, its size, or that it is
  missing or empty.

### Good to know

- Lessons already moved into an archive are not moved back automatically: each agent will be
  asked to move its own lessons into the new section.

## [1.1.67] — 2026-09-28

**If the app's window runs away with memory, the app now brings it back by itself instead of freezing.**
Rollback: 1.1.66 (reinstall).

### Fixed

- **A runaway window no longer has to be killed by hand.** On 27 September the part of the app
  that draws the window grew from 250 MB to almost 3 GB in two minutes and froze; the app only
  noted it in its log, and the app had to be killed. Now the app checks every 15 seconds. When
  the window is over 1.5 GB on two checks in a row, the app itself restarts the window's view.
  This works even when the view is frozen. The agents keep running throughout, and their
  terminals come back. The "restored" note says it was because of memory.
- **It cannot loop.** A second runaway within two minutes replaces the window; a third stops and
  offers to quit, as with a crash.

### Added (to find the cause next time)

- When the window's memory doubles, the app takes a quick, time-limited look at what inside it is
  growing (script memory versus page elements) and logs it. It never delays the recovery.
- Once a minute the app logs how much output each agent terminal received, how often it was
  resized, and the app's own memory, so a flooded terminal or a resize loop is visible at once.

The cause of the 27 September spike itself is still being investigated; this release contains it.

## [1.1.66] — 2026-09-28

**Antigravity agents can write files and run commands again in a new conversation.**
Rollback: 1.1.65 (reinstall).

### Fixed

- **An Antigravity (AGY) agent in a new conversation could only read.** Since 1.1.55 the app starts
  an AGY agent as its own custom agent, and agy gives a custom agent only a few basic tools
  (read a file, search the web) unless the agent lists the tools it needs. An agent that kept
  resuming an older conversation still had everything, so nobody noticed. 1.1.65 started each
  agent's conversation fresh, and from then on Phyllis could read her inbox but could not write a
  reply, move a message or save a file; she answered only in chat. The agent now lists the
  tools a hive agent needs (run commands, read, write and edit files, search, read web pages, manage
  tasks). It still starts idle, and the hooks still fire.
- **A conversation from before this fix is not resumed automatically.** agy fixes a conversation's
  tools when it is created, so an old conversation stays read-only forever. When the app restores
  or revives an AGY agent whose conversation predates the fix, it starts a fresh one (the hive log
  says `antigravity-thread-rotated`, reason `agy-toolset`). A session id you type, and
  "Restart & Continue", still resume exactly that conversation.

### Tests

- **The test suite now passes completely on Windows.** The 8 tests that had always failed here
  were written for Mac/Linux: a Mac-style path, a multi-line shell script, a Mac/Linux-only socket,
  and a way of faking the home folder that Windows ignores (so 4 of them read the real
  `~/.claude`). They now test the same behaviour correctly on every platform; the few checks that
  only exist on Mac/Linux are skipped on Windows with the reason, and have a Windows twin where
  Windows behaves differently. From this release the release gate is **0 failures**.
- A live check for AGY (`test/tools/agy-tools-gate.cjs`) runs the real agy in a sealed test home
  and fails the release if a new conversation cannot run a command and write a file, or does
  not start idle.

## [1.1.65] — 2026-09-27

**Codex agents cost far fewer tokens: they start a fresh conversation each day, read a short memory digest, and keep less of each tool output.**
Rollback: 1.1.64 (reinstall).

### Fixed

- **Codex agents no longer drag their whole history into every request.** The app resumed each
  Codex agent's same conversation forever. One agent's conversation had run for 12 days (133 MB),
  and every request re-sent about 158,000 tokens, most of it old wake-up messages that Codex keeps
  even when it compacts. Now an automatic resume starts a **fresh conversation** when the old one
  began before today or has grown past 20 MB. The agent keeps its identity, memory and inbox. A
  typed session id, "Restart & Continue" and a model change still resume the same conversation.
  Each fresh start writes a `codex-thread-rotated` row to the hive log. Antigravity agents get the
  same rule.
- **Agents no longer read their whole memory.md at every task.** The protocol now asks for the
  `memory wake-up` digest or a `memory search` (or only the last lines of memory.md), and still
  reads every inbox message.

### Changed

- **Large memory files are split.** When an agent starts and its memory.md is over 32 KB, the
  older part moves to `memory-archive-<date>.md` next to it; memory.md keeps its header and at
  least the newest 12 KB. Nothing is lost: the archive is still found by `memory search`.
- **A shorter wake-up line** (150 characters instead of 370).
- **Codex agents compact earlier** (at about 120,000 tokens instead of about 230,000), and they are
  told not to print whole files.

### Added

- **Codex tool output cap** (Settings → Agents & Models). How much of each command or tool output
  a hive Codex agent keeps in its conversation: 1,000 to 10,000 tokens, default 4,000, or Off. A
  longer output keeps its beginning and its end, with a "…N tokens truncated…" marker in between.
- **"Hive Codex agents inherit my Codex plugins"** (Settings → Agents & Models), **off by default**.
  Off: hive Codex agents start without the plugins in your Codex config (browser, computer use,
  documents, pdf, ...), which keeps every request smaller. On: they get your plugins as before.

Both settings apply to a Codex agent at its next start. They change only the hive agents' own
Codex configs; your own `~/.codex/config.toml` is never changed.

### Good to know

- **On the first start of 1.1.65, every Codex agent whose conversation began before today starts
  a fresh one.** Its identity, memory and inbox carry over; what was only in the old conversation
  does not. Use "Restart & Continue" on an agent if you need its old conversation once more.
- **Memory files over 32 KB are split** the next time each agent starts (see above).

## [1.1.64] — 2026-09-27

**The app window recovers by itself if its view crashes, and a crash now leaves a local dump.**
Rollback: 1.1.63 (reinstall).

### Fixed

- **A crashed view no longer leaves a white window.** In 1.1.62 the part of the app that draws
  the window crashed once and nothing replaced it: the window stayed white for hours while the
  agents kept working unseen. Now the app brings the view back on its own:
  - the first crash reloads the window after half a second;
  - a second crash within two minutes replaces the window, and it keeps every agent terminal;
  - a third crash within two minutes stops, and a dialog lets you quit.
  The agents keep running throughout. A restored view opens straight on your agents, not on the
  hive picker, and shows a short "restored" note. Terminal history from before the crash is not
  shown again.
- **The app can always be quit.** If the window's view is gone, quitting asks in a native dialog
  instead of waiting on the view.

### Added

- **Local crash dumps.** If the view crashes, a crash dump is saved in the app's own folder, never
  sent anywhere, so the cause can be found. The newest three are kept, and the crash's log row
  names its dump.
- **Memory notes for the view.** Once a minute the app notes how much memory the view and the
  graphics process use, in memory only. The last ten readings go into the crash row, and a log
  row is written only if the view passes 1.5 GB or doubles in size.

## [1.1.63] — 2026-09-27

**Agents keep their context across a quick restart, start-up no longer freezes, and you can pick which update to install.**
Rollback: 1.1.62 (reinstall).

### Fixed

- **A quick restart no longer costs a Claude agent its context.** A resumed Claude reports its
  first start-up numbers under a new, empty session id, and the app saved that id as the one
  to resume next time. A restart before the agent's first turn then started it fresh. Such an
  id now only fills an empty slot, or one whose transcript exists; the previous id is kept, and
  if the saved id has no transcript the app resumes the previous one. Either way it writes a
  `resume-miss` row to the hive log.
- **No more ~5 s freeze about 30 s after every start.** Codex and Antigravity agents have no
  Claude usage data, so the app looked for their usage in the Claude transcripts of their
  folder, reading and parsing all of them (over 500 MB here) twice and finding nothing. Agents
  that are not Claude agents now never read Claude transcripts, on any path.
- **Stuck Codex wake-ups after a restart.** When the app restored a healthy saved usage reading
  for a Codex agent, the agent's next hook re-read the same line and tied the agent to a pool
  still marked "unconfirmed", so every automatic wake was held. A healthy restored reading no
  longer does that; a restored reading that shows a real limit still holds, so a restart can't
  clear a real limit.

### Added

- **Choose which update to install.** When more than one newer version is published, the
  version badge and Settings → Updates show them all in a drop-down, the latest selected, with
  each version's own notes. In Settings the latest downloads inside the app as before; an older
  version downloads its installer. The check still makes no extra network requests, and a
  failed or oversized fallback check is now logged instead of silently showing nothing.
- **Boot-prompt logging.** Each attempt to send an agent's start-up prompt writes a
  `boot-submit` row (its outcome and reason, each Enter sent, and any error), so an orientation
  that never went out can be traced. Nothing about how the prompt is sent has changed.
- **Capacity diagnostics.** A `capacity-bind` row records which usage pool an agent is tied to,
  and a held wake-up's log row now says why it was held.

## [1.1.62] — 2026-09-27

**Codex wake-ups are checked properly, and the app measures its own start-up.**
Rollback: 1.1.61 (reinstall).

### Fixed

- **A Codex wake line is no longer sent twice.** Codex's input box drops characters it cannot
  show, and it dropped the dash in the wake line, so the app's check never recognised its own
  unsent line: it could decide the line had gone out when it had not, and type it a second
  time. The check now ignores characters an agent's screen drops, and the wake line uses only
  plain characters.
- **The Codex send check is sturdier when the machine is busy.** The app now wants to see the
  line gone twice in a row (for up to 2.5 s) before it counts it as sent, and Codex's Enter
  waits a little longer for longer text (about 1.2 s for a wake line, at most 2 s).
- **The memory engine no longer starts the moment the app opens.** The Memory panel only asks
  a running engine for its status; until the first search, or 30 s after start, it reads
  "starts on first use" (as in 1.1.58).

### Added

- **A start-up timing log.** For the first 60 s after it starts, the app writes compact
  `startup-timing` rows to the hive log: how long the main process was blocked each second,
  window tasks of 50 ms or more, how much output each terminal sent each second, and markers
  (window ready, each agent start, its first output and first drawing, each terminal opening,
  the memory engine starting). A final row names the worst second and the longest task. The
  rows hold numbers and agent ids only, never terminal content, and logging stops after 60 s.

## [1.1.61] — 2026-09-27

**Codex agents get their mail, and God's remote control no longer eats your first line.**
Rollback: 1.1.60 (reinstall).

### Fixed

- **Codex agents now actually receive their inbox wake-ups.** The app typed the wake line and
  pressed Enter 140 ms later; Codex treats a fast burst of text as a paste, and an Enter that
  soon becomes a new line in its input box instead of sending. Wake lines piled up unsent until
  someone pressed Enter by hand. Codex now gets its Enter 800 ms after the text (measured on
  Codex 0.157.1: 140-200 ms never sent, 300 ms and more always did).
- **The app checks that a Codex wake-up really went out.** After the Enter it reads Codex's
  input box: if the text is still there it presses Enter once more, and if that does not work
  either it stops and shows a hold on the agent's card instead of typing again.
- **A wake line left unsent is never typed a second time.** The app now reads the whole input
  box, not just the cursor's line, so it sees its own unsent text and presses Enter on it (or
  holds it for you if anyone touched it).
- **Mail that failed to wake an agent twice is no longer forgotten.** It is logged and offered
  again after 5, 10, 20, then every 30 minutes.
- **God's Remote Control no longer swallows the first thing you type.** It is switched on when
  God starts, instead of by typing `/remote-control` into a session that may already be
  connected (whose reconnect dialog took your next line), and automatic typing waits while
  that dialog is on screen.

### Added

- **The Codex version is logged** when the app starts and each time a Codex agent starts, with
  an extra log line when it changes, so a Codex update is visible.
- **Codex agents start with `--no-daemon`** when the installed Codex supports it (0.157 and
  later), keeping each agent on its own in-process server.

## [1.1.60] — 2026-09-27

**Agents' memory command is `memory`, and it now actually reaches the memory engine.**
Rollback: 1.1.59 (reinstall).

### Fixed

- **Agents' memory searches reach the app's memory engine again.** In 1.1.59 an agent's
  terminal got two PATH settings, and Git Bash used the one without the app's memory command,
  so `mempalace` ran a copy installed on the machine instead (which found nothing). Each agent
  terminal now gets exactly one PATH, with the app's memory command first.

### Changed

- **The command is `memory`:** `memory search "<query>"`, `memory wake-up` and
  `memory status`. Agents' instructions, the hive protocol and the capabilities skill say so.
  Restarted agents pick it up; the old `mempalace` command is no longer provided by the app.

### Removed

- **Everything left of MemPalace in the app:** the "Delete old MemPalace data" button, the
  one-time stop of its background process, and every mention in the app, its tests and its
  docs (the changelog keeps its history).
- **Files older versions generated that nothing reads:** on start the app deletes
  `hive/memory-engine.json`, each agent's `.gitignore` that is exactly the list older
  versions wrote (an edited one is kept), and the retired `embeddingModel` setting.

## [1.1.59] — 2026-09-27

**MemPalace is removed: the built-in memory engine is the only memory.** Rollback: 1.1.58
(reinstall; there is no switch back to MemPalace inside 1.1.59).

### Removed

- **MemPalace and everything around it.** The app no longer runs the MemPalace indexer, its
  resident background process (about 800 MB to 1.6 GB of memory), or Python at all. The uv and
  MemPalace rows are gone from Prerequisites, and so is the "Search language" model choice in
  the Memory panel.
- **The memory-engine mode file.** `hive/memory-engine.json` (legacy, shadow, native,
  fallback-legacy) no longer does anything. A leftover one is ignored and noted once in the
  event log.

### Changed

- **The memory engine is always on** (turn it off in Settings or the Memory panel). Before,
  every install without that mode file quietly used MemPalace, or had no memory search at all
  when MemPalace was not installed.
- **Agents keep their commands.** `mempalace search`, `mempalace wake-up` and `mempalace
  status` still work, answered by the memory engine; `memory.md` and agents' notes are indexed
  automatically, with no mine step.
- **An agent never reaches a different `mempalace`.** If the app cannot put its own command
  first, the agent simply gets no memory instructions, rather than a MemPalace you may have
  installed yourself.
- **The Memory panel, Command Center search and the voice assistant** ask the memory engine
  directly. The panel shows Off, Unavailable (and why), or how many notes are indexed.
- **Reset and moving the home folder** wait for the memory engine to stop before they delete
  or copy anything. Reset now also deletes the memory index; a move no longer copies the old
  MemPalace folder.

### Added

- **"Delete old MemPalace data (N MB)"** in the Memory panel, shown while any is left on disk.
  It is never automatic: it asks first, shows what it removes, and deletes all of it or nothing
  (a file still in use is reported, and nothing is removed). Your agents' memory is kept.
- **On the first start, an old MemPalace background process** that an earlier version left
  running on this hive's palace is stopped once, and the event log says so.

### Fixed

- **The heavy-job lock no longer blocks light commands.** A single test file with `2>&1`, an
  edit script fed through a heredoc, or a `git fetch` counted as a whole test suite. Redirects,
  heredoc bodies, `#` comments and `$(( ))` arithmetic are now read correctly, and real heavy
  jobs still take the slot.

## [1.1.58] — 2026-09-27

**Quitting no longer freezes the window.** Rollback: 1.1.57.

### Fixed

- **Quitting no longer freezes the window.** While the app shut down, it stopped each agent's
  processes and the memory service one at a time and waited on each, which could keep the window
  frozen long enough for Windows to report the app as not responding. It looked like a crash on
  quit. The window now closes straight away, and the clean-up runs in the background with a time
  limit of a few seconds.
- **Windows shutdown and sign-out no longer wait on the running-terminals prompt.** The app now
  shuts its agents down and closes by itself, so a PC restart is not held up and no agent
  processes are left behind.
- **No more brief stutters when an agent is archived, restarted or respawned.** The last step of
  stopping an agent's processes no longer pauses the window (about half a second to a second and
  a half each time on Windows).
- **A full reset and a home-folder move wait for the memory service to stop** before they delete
  or copy its files, so neither can leave a half-deleted or half-copied memory palace behind.

### Added

- **Hangs and crashes are now logged.** The event log records how long each window took to load,
  when a window stops or starts responding, when a window's page process or a helper process dies
  unexpectedly, and how long each step of quitting took. A slow start or a freeze can now be
  measured instead of pieced together afterwards.

## [1.1.57] — 2026-09-26

**Two Settings fixes.** Rollback: 1.1.56.

### Fixed

- **Settings shows what you saved when you reopen it.** Every control read the value it had when
  the app started, so a change (for example "Heavy jobs at once") looked lost on reopen, although
  it was saved and already in effect. Settings now reads the current settings each time it opens.
- **Dropdowns are readable in the dark theme.** They showed white text on a white list. In both
  themes they now match the other inputs, so in the light theme they are cream instead of white.

## [1.1.56] — 2026-09-26

**Talk is removed from the main app while it is rebuilt as a separate build.** In 1.1.55 it slowed
the whole app, most of all in the split view. Everything else in 1.1.55 stays. Rollback: 1.1.55.

### Removed

- **Talk** (the conversation view beside Michael's terminal). No Talk code runs: no transcript
  tailing, no conversation store, no clean-up sweep, and no Talk panel. The Michael view is the
  terminal again, and the message-queue composer works as before 1.1.55.
- **Your Talk history is left untouched.** The private conversation files that 1.1.55 wrote to the
  app's data folder (`threads`) are not read, moved or deleted. The standalone Talk build can use
  them later, or you can delete the folder yourself.
- Archiving an agent no longer mentions Talk history, because nothing removes it.

### Unchanged

- Everything else in 1.1.55: mid-turn mail notices, the heavy-job lock and its setting, AGY and
  Codex agents starting idle, the native memory wake-up, and the wake fixes.

## [1.1.55] — 2026-09-26

**Agents hear about new mail mid-turn, take turns with the machine's heavy jobs, and the Human
gets a Talk view of the conversation with Michael.** Wakes are more reliable, Antigravity
and Codex agents start without a turn of their own, and an early `mempalace wake-up` on the
native memory engine (still shipped off) no longer meets an empty index. Rollback: 1.1.54.

### Added

- **Talk: the Human's conversation with Michael as a conversation.** A view beside the terminal
  that shows the Human's turns and Michael's replies (Claude and Codex), including the questions
  Michael asks, with the terminal still one click away. Its history is private to the app (never
  in the hive), capped at 8 MB per agent, restored newest first and read a page at a time; it
  survives archiving an agent and is deleted only when the Human retires that agent, which the
  close dialog says.
- **Mail that arrives during a turn is announced during that turn.** When a message lands in an
  agent's inbox while it is working, the agent is told at its next tool call (the sender, the
  subject and the id, a handful at most), so it reads it before it sends or finishes rather than
  after. A message can say which earlier message it **supersedes**, and the notice says so.
- **One heavy job at a time, enforced by the app.** An install, a build, a packaging run, a full
  test suite or a benchmark now takes a slot before it starts. When the slots are taken, the
  agent is told who holds them and to carry on with light work. Settings → Autonomy & Budgets →
  **Heavy jobs at once** (Off, 1, 2, 3, 4, 6 or 8; default 1). A slot is freed when the job ends: the
  tool's own end, a watcher that checks every 20 s for the job's processes, the agent's terminal
  closing, or after 60 minutes at most. The holders are shown in `fleet.json`.
- **Antigravity and Codex agents start idle, with their instructions.** Each AGY agent is
  launched as its own custom agent carrying its hive instructions, and Codex agents receive
  them as developer instructions. Both wait for work instead of starting a turn on their own.
- **An early `mempalace wake-up` no longer meets an empty index** (native memory engine,
  when it is on): the app starts the engine about 30 s after launch, indexes each agent's own
  notes first, and a wake-up waits up to 5 s for them.

### Fixed

- **Wakes that stuck on a line that was never sent.** When a provider left our wake text sitting
  unsent in its input box, the app now sends it, but only when it can prove the text is its own
  and no one has typed since. A stale Codex "task complete" is no longer taken as proof that a
  wake started.
- **Wake text in a narrow terminal** that wraps over several lines is read correctly.

### Unchanged

- **The native memory engine still ships off** (legacy by default), and the palace is never
  touched.

## [1.1.54] — 2026-09-26

**A built-in replacement for the MemPalace search that agents run. It ships off: after the
update everything runs exactly as in 1.1.53, and it is turned on in stages.** Source `4854278b`;
rollback: 1.1.53, or `fallback-legacy` inside 1.1.54.

### Added

- **A native memory engine inside the app.** One background worker, started only on the first
  memory request, holds the engine:
  - SQLite full-text and vector search;
  - one bundled embedding model (all-MiniLM-L6-v2), pinned by SHA-256 and never downloaded.

  It indexes each agent's `memory.md` and top-level notes into its own disposable file in the
  app's data folder.
- **A `mempalace` shim for agents,** with 4 modes set in `<hive>/memory-engine.json`:
  - `legacy`: the default, and what a missing file means;
  - `shadow`: the Python CLI still answers, and the engine gets a redacted comparison with no text;
  - `native`: the engine answers, with no Python;
  - `fallback-legacy`: an immediate emergency brake.
- **A staged rollout:** legacy → shadow → a per-cohort quality gate on real shadow queries →
  native. An opt-in, dated review window supports the labelling. Its file stays in the app's
  data folder, never in the hive, and is deleted after labelling.
- **Measured on frozen copies:**
  - over 373 real queries, every cohort's 95% lower bound is above zero (overall NDCG@5 +20.7
    points, recall@10 +32.5);
  - end-to-end warm p95 is about 127 ms (cmd) and 166 ms (bash), against about 1,750 ms for the
    Python CLI;
  - the index is 10.6 MB, against an 80 MB palace.

### Unchanged

- **The palace is never touched.** The engine never opens or changes the MemPalace store, and
  legacy mining is unchanged, so a rollback finds the palace current.
- **MemPalace and its Python CLI are still required** until the cutover to `native`.

## [1.1.53] — 2026-09-26

**Cuts the antivirus load of every hive message: no hive git, a status line that starts no
processes, and a log written without rescans. Also stops agents getting stuck "active".** Source
`79ee6b91`; rollback: 1.1.52.

### Changed

- **The Claude status line starts no processes.** It used to launch about 4 processes on every
  refresh. It is now a small script that Claude's own shell reads in, posting to the app over
  local HTTP (3.9 → 0 processes, 199 → 55 ms). The gauge looks the same.
- **No git in the hive.** The app no longer commits, initialises or maintains a git repository in
  the hive folder (it was about 2 commits per message, each around 59 processes plus antivirus
  scans). An existing `hive/.git` is left untouched.
- **The log is written without rescans.** `log.jsonl` and `cost-ledger.jsonl` stay open instead
  of being opened and closed for every row (at 74 MB each open was rescanned for about 0.4 s; a
  row now costs about 0.01 ms). Both roll over at 8 MB; an existing oversize file is kept whole as
  `*.legacy-*.jsonl` and never deleted. The wake machinery logs only changes: about 4.5 rows per
  message instead of 27.

### Fixed

- **Agents no longer stuck "active".** A leftover AGY "running" status just after its Stop no
  longer re-opens the turn, and an early "idle" is applied a moment later instead of being
  dropped. A wake that was typed but never became a turn within 60 s (Codex) is announced once
  more; nothing is typed twice, since unsent text still on the prompt holds the wake for a person.
  Mail an agent was told about but left in its inbox is announced once more when it goes idle.

### Added

- **Ask Me cards.** An agent's question shows as a card with its options, the recommended one
  marked, and the answer goes back to the agent.

## [1.1.52] — 2026-09-26

**Removes the freeze when agents message each other, fixes MemPalace's memory spikes and bloated
palace, and starts far fewer processes for agent hooks.** Source `595dd3b5`; rollback: 1.1.51.

### Fixed

- **No freeze when a message moves between agents.** Every routed hive message ended in a
  `git commit` on the app's main thread, which froze the app for 1.7–3 s each time. Commits now
  run in the background (the freeze went from about 2.1 s to about 11 ms), and messages that
  arrive close together share one commit.
- **Less typing lag.** The Floor-tab dispatch box no longer redraws the whole dashboard on each
  keystroke (−60% work per key). The private roster note is saved when you pause, click away,
  close it or quit, so it is never lost.
- **Codex agents return to idle.** The app reads Codex's own record of when a turn finished and
  ignores late events from a turn that has already ended.
- **MemPalace memory spikes.** A bloated palace (673 MB for about 30 MB of content) is rebuilt
  from its own database, verified row for row, and swapped in; the old palace is kept as a backup
  until a later launch. Mines are judged by the daemon's job state, so the ~850 MB daemon is no
  longer restarted in a loop, and quitting mid-mine leaves nothing running. Every step is logged
  to `log.jsonl`.
- **AGY hooks actually run.** AGY had been rejecting the app's whole hook list over a format
  detail, so AGY agents got no gate, no steer and no end-of-reply signal. Operator steers now
  reach AGY on its documented injection point.

### Changed

- **Far fewer processes for agent hooks.** Claude hooks post to the app over local HTTP (about
  1 ms, down from about 450 ms and two processes per hook). Codex tool hooks go through an in-app
  endpoint, and AGY's after-tool and status-line hooks through a tiny batch file. If the listener
  is down, agents fall back to the old hooks.

## [1.1.51] — 2026-09-25

**Fixes the Codex terminal reloads and the remaining lag that grew with activity.** Source
`94753c4e`; rollback: 1.1.50.

### Fixed

- **Codex terminals no longer reload when you use the agent controls.** Codex replays its whole
  history on any terminal resize. Confirmation notes, status text and the message-box header used
  to grow and shrink next to the terminal; each click on stop / block tools / allow tools cost
  two full replays. They now float or stay on one line, so the terminal's grid stays still.
- **No more whole-app redraw per output line.** Agent updates that changed nothing re-rendered
  the entire app. They are now skipped: renderer CPU −60% while watching a streaming agent, −55%
  with 6 busy agents.
- The open-terminal error no longer blocks the operator controls, and it clears after 4 s.

### Changed

- **Scrollback 100,000 → 10,000 lines per terminal.** Memory growth from Codex replays went from
  +450 MB to +70 MB.

## [1.1.50] — 2026-09-25

**Fixes the renderer/GPU lag that remained after the 1.1.49 main-thread fix.** Source
`eb214f33`; rollback: 1.1.49.

### Fixed

- **Office floor frame budget.** The floor redrew at the display's refresh rate (165 fps
  measured) on a 2× canvas. It is now capped at 30 fps: idle renderer 40% → 10%, GPU 26% → 5% of
  a core.
- **No more Codex transcript replays on queued messages.** The pending-message list floats over
  the terminal instead of resizing it, and pty resizes are coalesced: 11 messages to a busy agent
  caused 27 replays before and 0 now.
- **Batched terminal output.** Pty output reaches the renderer in a few messages instead of one
  per ~170-byte chunk (a 3.26 MB burst: 20,683 messages → 197). Keystroke echo is still sent
  immediately.

## Fork milestones (1.1.45 – 1.1.109)

> Moved here from the README. This is the shape of the fork line, milestone by milestone; the
> dated entries above and the [releases page](https://github.com/Prozzta/guppyos/releases) have the detail.

The fork moved in small, independently audited milestones — each proven in an isolated
Dev build (fully separate identity, data, hive and hooks, demonstrably unable to touch
the Stable install) before it went anywhere near the running floor, with upstream kept
as a **patch library**: individual upstream fixes come in by `git cherry-pick`, never
wholesale merges. The shape of the line, as evidence for the three ideas in the README's
[Why this fork exists](./README.md#why-this-fork-exists):

- **The wake path** — mailbox wakes made edge-triggered, then bridged (1.1.46) so a
  delivered hive message wakes its recipient directly: the floor advances without a
  heartbeat and without a human nudging stuck agents, and a stall watchdog names any
  guard that wedges a wake instead of failing silently.
- **The capacity safety seam** (promoted to the floor in v1.0.45, surfaced in the UI in
  1.1.45) — the per-provider subscription-allowance tracking, admission, input
  provenance, and single main-owned fail-closed submit path behind the first idea above,
  shaped throughout by dated human rulings.
- **The scheduler delta gate** — the no-change-standup fingerprint and the
  heartbeat-off-by-default cost analysis behind the second idea, shipped with the
  measured numbers.
- **Memory condensation that cannot lose memory** (1.1.47) —
  condense rebuilt on headless `claude --print` with double-validated structured
  output; a verify-don't-trust gate that rejects any rewrite that doesn't round-trip
  byte-for-byte, backed by lossless backups and an atomic swap; bounded splitting so an
  oversized section converges across passes instead of wedging; and packaged release
  canaries (a cold-boot wake gate and a real-model condense gate) that exercise the
  actual installer artifact, not the dev build.
- **Models and the Antigravity provider** (1.1.48) — current Claude models (Opus 5.5,
  Fable 5.1, verified against the CLI's own registry), per-agent model persistence,
  message-router robustness, the Antigravity provider integration (two never-merged
  capacity pools, a default-closed global-config guard, native-lifecycle wake
  coordination closing the false-active stall), and a committed hand-mutant gate.
- **Performance, measured** (1.1.49–1.1.51) — a log that grew forever and a whole-file
  read of it that froze the main thread (reads 460× faster, log rows −91% with every
  wake event kept); the office-theme floor capped at 30 fps (renderer 40% → 10% of a core
  idle); batched terminal output; and no more Codex transcript replays from terminal
  resizes (27 replays for 11 queued messages → 0).
- **A floor that doesn't stall itself** (1.1.52) — hive commits
  moved off the main thread (a ~2.1 s freeze per routed message → ~11 ms); agent hooks
  delivered to the app without starting processes (~450 ms → ~1 ms per Claude hook);
  memory mining judged by the old indexer's job state, with a bloated index (673 MB for
  ~30 MB of content) rebuilt, verified row for row and swapped in automatically; and
  Antigravity hooks that actually load, so gates, steers and end-of-turn signals reach
  AGY agents.
- **Less work for the antivirus** (1.1.53) — no git in the hive at
  all (about two commits per message, each about 59 scanned processes, gone); a Claude
  status line that starts no processes (3.9 → 0 per refresh); `log.jsonl` and the cost
  ledger kept open and rolled over at 8 MB instead of rescanned on every row (~0.4 s →
  ~0.01 ms), with wake logging cut to the rows that record a change (27 → 4.5 per
  message); an active turn that needs the provider's confirmation, so an agent can no
  longer be stuck "active" by a stale status or a swallowed Enter; and the Ask Me cards.
- **Memory search without Python** (1.1.54) — a native engine in the
  app replaces the Python memory CLI agents ran (warm end to end ~127 ms against ~1,750 ms;
  better ranking on every cohort of 373 real, labelled queries, NDCG@5 +20.7 points). It
  shipped off: legacy by default (the Python CLI still required until the cutover), then a
  staged rollout with an immediate `fallback-legacy` brake. The old index was never touched.
- **Mail mid-turn, one heavy job at a time, and Talk** (1.1.55) — an
  agent is told about mail that arrives while it works, at its next tool call; installs,
  builds, full suites and benches take a slot (default one at a time, set in Settings), so
  agents stop loading the machine all at once; the Human reads the conversation with
  the god agent (Michael, in the office theme) in a Talk view beside the terminal; AGY
  and Codex agents start idle with their instructions; and wakes left unsent in a
  provider's input box are recovered.
- **Talk taken out of the main app** (1.1.56) — it slowed the whole
  app, most of all in the split view, so it is being rebuilt as a separate build. Everything
  else in 1.1.55 stays, and Talk's history files on disk are left untouched.
- **Settings fixes** (1.1.57) — Settings shows what you saved when
  you reopen it (every control read its value from app start), and dropdowns are readable
  in the dark theme and match the other inputs in both themes.
- **Quitting without a freeze** (1.1.58) — quitting no longer
  freezes the window (the clean-up runs in the background, time-limited), a Windows
  shutdown or sign-out closes the app without the running-terminals prompt, small stutters
  when an agent is archived or restarted are gone, and hangs and crashes are now logged.
- **The Python memory CLI removed** (1.1.59) — the built-in memory engine is the only
  memory and is always on (no Python, no background indexer); the heavy-job lock no longer
  blocks light commands.
- **The `memory` command** (1.1.60) — agents' memory searches reach the memory engine again
  (one PATH per agent terminal, with the app's command first); the command is `memory`, and
  the old engine's last traces are gone from the app.
- **Codex wake-ups that arrive** (1.1.61) — Codex gets its Enter after its
  paste window and the app checks the wake line really went out (never typing it twice); mail
  that failed to wake an agent is retried with a backoff; God's Remote Control is switched on at
  start instead of typed, so it no longer eats the first line.
- **Start-up measured** (1.1.62) — the first 60 s of every start are
  logged as timing rows (main-process stalls, slow window tasks, per-terminal output, agent
  markers), the memory engine waits until it is first used, and Codex's wake check ignores
  characters its screen drops, so a wake line is never sent twice.
- **Restarts that keep context** (1.1.63) — a quick restart resumes a
  Claude agent's real session instead of a new empty one, non-Claude agents never read Claude
  transcripts (no more start-up freeze), a healthy restored Codex reading no longer holds its
  wake-ups, and the update check lists every newer version to choose from.
- **A view that comes back** (1.1.64) — if the window's view crashes, the
  app reloads it (or replaces the window, keeping every agent terminal), opens straight on the
  agents, saves a local crash dump, and can always be quit.
- **Leaner Codex agents** (1.1.65) — a Codex agent starts a fresh
  conversation each day (or past 20 MB) instead of resuming one forever, agents read a memory
  digest instead of their whole memory file, large memory files are archived, and Settings has a
  tool output cap (default 4,000 tokens) and a plugins choice (off by default).
- **Antigravity agents that can act** (1.1.66) — a new Antigravity
  conversation gets its tools (run commands, write and edit files) again, a live check guards it,
  and the Windows test suite passes with 0 failures.
- **A window that recovers from a memory runaway** (1.1.67) — the app
  restarts its own view when it passes 1.5 GB twice in a row, even when frozen, while the agents
  keep running, and logs what it needs to find the cause.
- **Lessons that stay put** (1.1.68) — each agent's `## How I work (standing
  lessons)` section is never archived and is read at every task start, and quitting no longer
  crashes at the end.
- **Codex readings that keep up** (1.1.69) — Codex agents' usage allowance
  updates again on Windows, and a resize no longer re-sends a Codex agent's whole conversation.
- **A clean quit and a history view** (1.1.70) — quitting no longer crashes
  (the terminal library's race is fixed at its source), a read-only HISTORY tab shows each agent's
  conversation, and a model you switch in an agent's terminal is kept after a restart.
- **A window that stays up when an agent is held** (1.1.71) — an agent at
  its usage limit no longer turns the window white, and hive agents always run in their own
  terminal.
- **Holds that clear themselves** (1.1.72) — an agent held at its usage
  limit recovers after the reset on its own, and new agents start on each CLI's own default model.
- **No waiting on helper programs** (1.1.73) — reset, moving the home folder and
  importing PDFs never freeze the window, and "Refresh models" updates every model picker.
- **Files that are never silently wiped** (1.1.74) — a damaged task board,
  agent list or settings file is kept and named in a banner instead of being overwritten.
- **The app handles the mail** (1.1.75) — Claude, Codex and Antigravity agents get each
  message's text in their context; the app files handled mail itself and lists open requests.
- **A floor that keeps going under load** (1.1.76) — the floor keeps moving on a busy machine,
  and Codex agents get safety checks.
- **A floor overview** (1.1.77) — god gets a written board summary, and every agent row shows
  whether the agent is really working.
- **Codex mail that is seen** (1.1.78) — messages to a Codex agent no longer get stuck where
  nobody sees them, agent cards say "working" when the agent is, and the board stops raising
  false alarms at start-up.
- **Choices that stick** (1.1.79) — a model picked for an agent stays picked, Codex's own
  questions are left to a person, and on most hook paths a reply that never reached an agent is
  no longer counted as delivered.
- **Agents that can be reached** (1.1.80) — a resumed Codex agent gets its messages again,
  god's start-up message waits for Claude Code to be ready, and the Claude model list comes from
  Claude Code itself.
- **Cheaper steps** (1.1.81) — agents re-read much less on every step, are woken less often and
  keep their bookkeeping to one command (`ledger`); an agent waiting for a test slot is told
  when it is theirs.
- **Munder Difflin becomes Guppy** (1.1.82) — only the name changes: agents, history and
  settings are copied into the new Guppy folder, and the old folder is left as it was.
- **Smaller contexts** (1.1.83) — the hive's agents carry smaller contexts, and the last pieces
  of the rename are done.
- **Automatic compaction** (1.1.84) — every Claude agent compacts its conversation
  automatically, and the claims ledger starts as a trial with one agent.
- **Theme packs** (1.1.85) — a project can have its own floor, chosen per project, starting
  with TES; switching it keeps every agent.
- **Speck** (1.1.86) — the app icon is Speck, and on a TES floor the app names TES's
  orchestrator.
- **A TES crew that behaves** (1.1.87) — crew stay at their desks while they work, no longer
  walk over the console or through other chairs, show thought clouds and go for coffee, and the walls
  stay crisp after a resize.
- **A Graphics setting and a bridge that talks** (1.1.88) — Settings
  chooses Auto, GPU or CPU only; the Requests badge counts only open asks; the TES crew speak
  the pack's own lines to each other, and the floor fills its pane at whole device pixels.
- **The claim ledger in Settings** (1.1.89) — Settings shows and edits
  each agent's claims, a working agent that goes silent is flagged, and the TES station keeps its
  proportions with thought clouds that point at the head.
- **A CARDS tab** (1.1.90) — the Command Center shows every card for
  review without changing it, the claim ledger groups possible duplicates, and AGY usage is back
  on the capacity bar.
- **Guppy keeps its hands off your draft** (1.1.91) — automatic typing
  goes only into an empty prompt it recognises, a stalled wake is brought to the floor, heavy
  jobs can run at background priority or under a hard CPU cap, and Antigravity wakes are
  confirmed.
- **Wakes reach Claude agents again** (1.1.92) — a hotfix: the prompt
  check recognises Guppy's own context line under the Claude prompt, so messages are delivered.
- **Wakes are sent again** (1.1.93) — a second hotfix: Guppy recognises
  its own typed wake in the Claude prompt and presses Enter on it.
- **Quiet agents are woken after a restart** (1.1.94) — a third hotfix: a
  resumed Claude agent that stays quiet is recognised as ready without anyone typing, and a wake
  waits until the resumed session has settled.
- **God drives agent terminals directly** (1.1.95) — the coordinating agent
  can read any agent's live screen, type into it and send, so a stuck agent can be cleared
  without a person at the keyboard.
- **Heavy jobs counted where they really run** (1.1.96) — a test run
  started from a script is counted by its test processes, so it waits its turn like any other
  heavy job, and the hidden screen copy now survives a busy app start.
- **Messages typed where the agent can take them** (1.1.97) — your message
  box sends straight into the agent's terminal once its own hooks say it is idle, and agent wakes
  can do the same (opt-in); test runs start without a load burst, and installers no longer carry
  native build leftovers.
- **Mail that arrives, a fair heavy queue, honest costs** (1.1.98) — agent
  wakes are no longer typed and left unsent or held behind a stale "loading" label, heavy jobs take
  turns in a queue that frees at once, wrong cost figures are corrected, the network listeners
  stay on this PC, and a stall watcher records every app freeze.
- **A smoother window, floors that know their tools** (1.1.99) — saving
  agent activity no longer freezes the window, a new floor ships with the floor tools written down,
  god can settle a typed-over wake without you, agents are no longer wrongly shown as typed over,
  Codex session files stay small, and quiet mail waits until it matters.
- **A heavy lock that judges commands right** (1.1.100) — a broad test filter
  waits for the heavy slot like the full suite, light commands are no longer held, heavy jobs hand
  the slot over cleanly, a new floor starts with only its own god, and a release can no longer drop
  an earlier release's notes.
- **Settings that keep each other's changes** (1.1.101) — turning on one MCP
  server no longer turns off another, the knowledge-graph toggle keeps its folder, auto-compact and
  Schedules no longer undo each other, the app reads its config, registry and task files from
  memory, and a test run that opens app windows waits for the heavy slot.
- **Heavy jobs held to half the PC, clean terminal closes** (1.1.102) — heavy
  jobs are hard-capped at 50% of the PC's CPU by default, closing an agent's terminal ends every
  process it started, Codex agents no longer reach into your own Codex folder, and the Settings
  hero card follows the current release.
- **Claims ledger on for new floors** (1.1.103) — a floor created on 1.1.103
  builds its claims ledger at first start with no setup, search sees a first claims sync while it
  runs, and replies no longer race the startup mail catch-up.
- **The Guppy Blob, dictation and tray mode** (1.1.104) — an optional
  on-screen Blob with an action ring, hold Ctrl+Alt+Space to dictate into any app, Guppy can keep
  running in the tray on close, and Settings checks what building from source needs.
- **No startup freeze on large hives, Electron 45** (1.1.105) — startup reads
  only what changed and moves the claims work into slices and a worker thread, Guppy runs on
  Electron 45, and the claims ledger can be created from Settings.
- **Terminal kills bound to their own process** (1.1.106) — Guppy holds
  each terminal's process from its start, so no kill can reach a reused process id; the terminal
  font is fixed on Electron 45, and every UI font is bundled.
- **Terminal colours and fonts in Settings** (1.1.107) — agent terminals
  colour paths (relative ones too), commit IDs, versions and errors without changing the pty
  output, and the terminal font is picked in Settings from four bundled faces.
- **No pauses from mail and memory on a large hive** (1.1.108) — mail
  delivery, the mail ledger and a damaged memory ledger no longer hold the app on a long history,
  the heavy-job slot reaches the agent it was reserved for, and background saves survive a reader.
- **Wakes reach fullscreen agents, new floors start themselves** (1.1.109, the current release) —
  a wake waits only for a held mouse drag instead of being refused under mouse tracking, and
  workers hired onto a new floor get a start-up prompt and their goal.

Every milestone carries a dated human acceptance and evidence tag in the fork's
internal mission ledger; this section keeps only the shape.

## [0.4.5] — 2026-08-22

**The release that fixes the things you trusted and were quietly wrong.** Cost reporting was off
by more than half after a restart, semantic memory never worked on Apple Silicon, and agents
could not talk to each other reliably. All three are fixed, alongside weekday scheduling,
clickable paths in terminal output, one editor instead of two, and 23 community pull requests.

### Added

- **Weekday scheduling for triggers.** A trigger can run at a time of day on chosen weekdays
  rather than only on a fixed interval, and the schedule is DST safe.
- **Every path in terminal output is clickable.** Markdown opens the preview, source and config
  open in the IDE, and images, archives and anything we cannot honestly render are revealed in
  Finder or Explorer instead of being opened. A path token is never handed to the OS "open with
  default app" call, so a printed `installer.dmg` cannot become an execution.
- **Manual updates download on click,** with install steps for the platform you are on. The
  title-bar badge is always the manual path, auto-update stays in Settings, and the badge says
  `latest` once a check confirms you are current.
- **The first run after an update shows that release's page.**
- **A hero card at the top of Settings** with your version, your plan, and a way back to the
  release notes.
- **A 1:1 hold** that tells Michael to leave an agent alone.
- **Editable agent names,** and Michael can choose a worker's avatar and accent when he hires.
- **Gemini CLI and Cursor Agent** join the engine list.
- **Edit an agent from inside focus mode,** next to its name.

### Added

- **`update_applied` telemetry.** The app now reports, once, on the first start after its own
  version changes: `update_applied { from_version, to_version }`. Auto-update health was the one
  thing we had no way to see — a release is delivered in place, and the only evidence we had was
  installs that happened to show events on two versions. `from_version` is `unknown` for an
  install that predates the event, so the first release carrying it is measurable rather than
  silent for a cycle. Both values are version strings; nothing new about you is collected, the
  same opt-outs apply, and [`TELEMETRY.md`](TELEMETRY.md) lists it like every other event.
  A `via` property says whether the app's own updater installed it (`auto`), something else moved
  the version (`manual`), or there was no update log to read (`unknown`) — read from the update
  log the app already keeps, so it works for installs updating from a version released before
  this one. A restart the user asked for that then quietly installed nothing counts as `manual`,
  not `auto`, because the log names which build started next.

### Fixed

- **Cost is reported over the app's lifetime, not since the last restart.** The telemetry counter
  reset on every launch while the session id stayed the same, so the floor under reported spend
  by 59 percent. It is now folded from the ledger, with a separate session figure alongside it.
- **Semantic memory works on Apple Silicon.** CoreML overflowed the quantized embedding graph,
  every vector came back NaN, and chroma rejected every upsert. Embeddings are pinned to CPU
  on macOS.
- **Agent-to-agent messaging is reliable.** A main-process watchdog wakes an idle worker sitting
  on an undrained inbox, stale nudges no longer fire at an inbox that has since been drained,
  mail to an id with no inbox is bounced and logged rather than dropped, the per-agent steer
  queue is capped, webhook dispatch is atomic, and `PROTOCOL.md` refreshes on boot.
- **Restart to update no longer sticks** when a running agent makes the app refuse to quit.
- **Focus mode survives a restart,** the close button no longer drops you to the sidebar, and the
  focused terminal refits when the roster changes.
- **Terminals follow the window theme.** Running TUIs are told when the theme flips, OSC colour
  queries are answered, and Crush and OpenCode are handed the theme at spawn.
- **A partial ANSI escape carries across pty chunks** instead of printing as garbage.
- **Windows agent processes quit when the app does.**
- **Buttons in a squeezed row no longer paint over their neighbours,** and the sidebar header
  drops its button labels before it drops the agent's name.

### Changed

- **One editor.** The fullscreen file overlay is gone. Markdown, source and images all open in
  the IDE, whose git rail is now collapsed by default and carries a git mark.
- **The renderer runs inside Chromium's sandbox.**

### Thanks

All 23 of these community pull requests landed in this release:

- [#157](https://github.com/chaitanyagiri/munder-difflin/pull/157) [@gpechieu](https://github.com/gpechieu): inherited Claude Code session markers are stripped from an agent's PTY env
- [#158](https://github.com/chaitanyagiri/munder-difflin/pull/158) [@gpechieu](https://github.com/gpechieu): semantic memory works on Apple Silicon again: embeddings are pinned to CPU on macOS
- [#159](https://github.com/chaitanyagiri/munder-difflin/pull/159) [@gpechieu](https://github.com/gpechieu): reliable spawn, teardown and floor cards for the workers Michael hires
- [#165](https://github.com/chaitanyagiri/munder-difflin/pull/165) [@rajpreetcodes](https://github.com/rajpreetcodes): a `~` in the harness home folder resolves, so setup cannot die on ENOENT
- [#171](https://github.com/chaitanyagiri/munder-difflin/pull/171) [@KrushanPatel](https://github.com/KrushanPatel): CONTRIBUTING.md matches the platforms the app actually supports
- [#175](https://github.com/chaitanyagiri/munder-difflin/pull/175) [@rekcilyssup](https://github.com/rekcilyssup): a main-process watchdog wakes an idle worker sitting on an undrained inbox
- [#176](https://github.com/chaitanyagiri/munder-difflin/pull/176) [@FenjuFu](https://github.com/FenjuFu): Gemini CLI joins the engine list
- [#177](https://github.com/chaitanyagiri/munder-difflin/pull/177) [@TTAWDTT](https://github.com/TTAWDTT): each agent's live context-window occupancy shows in the roster
- [#178](https://github.com/chaitanyagiri/munder-difflin/pull/178) [@gpechieu](https://github.com/gpechieu): a god-hired worker gets a floor card, and it archives when the worker dies
- [#179](https://github.com/chaitanyagiri/munder-difflin/pull/179) [@kdahal7](https://github.com/kdahal7): `statAbs` expands `~`, so a path resolves the same way on every platform
- [#181](https://github.com/chaitanyagiri/munder-difflin/pull/181) [@TTAWDTT](https://github.com/TTAWDTT): webhook dispatch goes through an atomic add, so a stale ledger cannot overwrite it
- [#184](https://github.com/chaitanyagiri/munder-difflin/pull/184) [@TTAWDTT](https://github.com/TTAWDTT): the per-agent steer queue is capped, which bounds memory on a stalled agent
- [#185](https://github.com/chaitanyagiri/munder-difflin/pull/185) [@hyperstream-pro](https://github.com/hyperstream-pro): mail to an id with no inbox is bounced and logged instead of dropped
- [#186](https://github.com/chaitanyagiri/munder-difflin/pull/186) [@BUGHUNTER-SACHIN](https://github.com/BUGHUNTER-SACHIN): tests cover the Notifications and Stop idle-detection branches
- [#187](https://github.com/chaitanyagiri/munder-difflin/pull/187) [@hyperstream-pro](https://github.com/hyperstream-pro): a stale inbox nudge no longer wakes an agent against an inbox that is already empty
- [#190](https://github.com/chaitanyagiri/munder-difflin/pull/190) [@swarnendu19](https://github.com/swarnendu19): agent names can be edited after spin-up
- [#199](https://github.com/chaitanyagiri/munder-difflin/pull/199) [@amey-op](https://github.com/amey-op): the Antigravity queue no longer wedges for 30 seconds
- [#203](https://github.com/chaitanyagiri/munder-difflin/pull/203) [@lifelmy](https://github.com/lifelmy): the Crush config env points at the agent's own directory
- [#210](https://github.com/chaitanyagiri/munder-difflin/pull/210) [@chaitanyagiri](https://github.com/chaitanyagiri): the art licence claims are true again, Modern Interiors is bought
- [#214](https://github.com/chaitanyagiri/munder-difflin/pull/214) [@pontusm](https://github.com/pontusm): Windows agent processes quit when the app does
- [#219](https://github.com/chaitanyagiri/munder-difflin/pull/219) [@chaitanyagiri](https://github.com/chaitanyagiri): engine availability is checked before Michael's engine is committed
- [#226](https://github.com/chaitanyagiri/munder-difflin/pull/226) [@chaitanyagiri](https://github.com/chaitanyagiri): the floor reports lifetime spend, not spend since the last app restart
- [#227](https://github.com/chaitanyagiri/munder-difflin/pull/227) [@scy73](https://github.com/scy73): the renderer runs inside Chromium's sandbox

## [0.4.4] — 2026-08-18

**Windows agents can finally talk to each other** — and the first run stops silently failing.
Two bugs made the core product not work on the platform that accounts for roughly half of all
downloads, and a third meant a brand-new install never started the services that carry messages
between agents. Alongside them: a rebuilt dark mode, a Skills browser, a Prerequisites page, and
release notes that can carry their own designed page.

### Fixed

- **Agent-to-agent messaging on Windows.** The hive protocol reaches an agent as a multi-line
  command-line argument. A `.cmd` cannot go to `CreateProcess`, so any non-`.exe` target ran via
  `cmd.exe /d /s /c "…"`, and cmd.exe cuts an argument at its first newline — taking the block
  that names `inbox/` and `outbox/` with it. Agents booted, rendered, looked healthy, and had no
  idea they could message anyone. Prompt-carrying spawns now decode the npm shim and launch its
  real interpreter with an argv array; anything undecodable falls back to the previous behaviour.
- **Windows OpenCode specifically.** `opencode-ai`'s bin is a compiled binary, so npm writes an
  interpreter-less shim that the first fix did not model — it returned null for every Windows
  OpenCode install and fell back to the truncating path. Direct-executable shims are now handled,
  and the previously silent fallback logs the target it could not decode.
- **A fresh install never started its hive services.** `bootstrapHiveServices()` early-returns
  while `harnessHome` is null, which is exactly the state a first run boots in; onboarding then
  set the home without re-bootstrapping. The message router, hook server, telemetry collector and
  mission scheduler stayed dead for the whole session — mail never moved and agents never
  reported. Now bootstrapped on the `null → set` transition.
- **The setup wizard could not be finished.** `~/HarnessAgents` persisted with a literal `~` and
  died on `ENOENT: mkdir`; the folder field also never pre-filled, because it read
  `window.process.env.HOME`, which is always undefined under `contextIsolation`. An empty folder
  now fails at step one instead of after step four, and the panel no longer overflows a short
  screen.
- **"Restart & Continue" had nothing to resume.** The live session id is now recorded from a
  second source, so continuing works even when a hook never lands.
- **Dark mode was unreadable in a specific way.** `ink-300` measured 1.73–2.09:1 against every
  surface, and it is the structural token — 187 uses, 93 as 1px borders — so every control's edge
  was invisible and the UI read as flat grey. Now 3.4–4.0:1, on a softer ground with warm
  off-white text. The selected Command Center tab measured 1.55–1.87:1 (near-white on a light
  accent); a new `--cth-on-accent` token takes it to 7.0–8.5:1.
- **OpenCode ran a model you might not own.** It preselected a BYOK slug and silently fell back
  when the key was absent, while every surface kept reporting the model it had asked for.
- Terminal copy strips the CLI's quote rail and agent terminals run in UTF-8; dictation pastes
  what was just said; task-ledger mutations are atomic; a frozen context reading no longer
  re-fires `/compact` hourly; one odd message id no longer silences an agent's wake nudge; the
  cost ledger stays out of the hive's git history; a root cwd no longer resolves to the projects
  directory; the office floor stops rendering when nobody is looking at it.
- Agent selection is visible on every card including Michael's — it used to be drawn in each
  agent's own accent and was invisible on the one card that was always framed.

### Added

- **Skills** — installed skills across Claude Code, OpenCode and Codex with scope precedence,
  plus a browsable catalog of 227 with search, category and publisher filters, install and
  uninstall. Installs are bounded and containment-checked; uninstall refuses anything that is not
  a `SKILL.md` folder inside a managed root.
- **Prerequisites** (Settings) — live status for uv, git, Node, MemPalace and every agent engine,
  with real paths, platform-correct install commands, and a button that asks Michael to fill the
  gaps.
- **Release drops** — a release body can carry an authored HTML page, rendered in a sandboxed
  iframe (`sandbox=""` + `default-src 'none'`) as a centered modal.
- **Settings hero card** — version, plan, sponsor and a way to reopen the release notes, with its
  contents fetched from `docs/hero.json` so they can change without a build.
- IDE image preview (PNG/SVG/markdown embeds), agent-named title, real shortcut hints.
- The update notification says what changed, and asks for a star at most once ever.
- Grok 4.6 in the model picker.
- Dictation setup guidance behind an info mark on the voice button, including that Groq is free.
- `pause` and `halt` explain what they do on hover.
- Fullscreen gained `open` (terminal at the agent's cwd) and `✕` (end + archive), and its roster
  cards now show model, project and a context gauge.

### Changed

- One card size for every agent; Michael is distinguished by surface, not by a heavier border.
- Command Center tabs wrap when docked and scroll in fullscreen; the `commands` tab was removed.
- Prerequisites moved out of the Command Center into Settings — it is machine-wide state, not
  something about the agent whose terminal you are reading.

### Thanks

Community fixes in this release: [@gts-47](https://github.com/gts-47) (#129, #130,
#131, #132, #133, #134, #143, #144) and [@baziyer](https://github.com/baziyer) (#142).

## [0.4.3] — 2026-08-13

**A new brand mark: Michael's portrait replaces the "MD" tile.**
The logo is now the character the product is about, drawn in the app's own pixel art on the brand
yellow. It is authored as pure vector (`docs/logo.svg`) and every raster is generated from that
one source by `tools/make-logo.cjs`, so the site, the app and all three platform icons can no
longer drift apart. Appearance only — no functional change.

### Changed
- **Logo replaced everywhere** — `build/icon.{svg,png,ico,icns}`, `docs/logo.svg`,
  `docs/logo.png`, `docs/logo-light.png`, the site header and favicon, the in-app toolbar and
  window icon, and the README header.
- **App icons are natively multi-resolution** — `.icns` spans 16→1024 with the macOS drop shadow;
  `.ico` carries 16/32/48/64/128/256. Previously both were built around a single 1024px raster.
- **Site CTA buttons are brighter by default.** `.btn.primary` drew its fill from `--accent`,
  which also colours accent *text* and so must stay dark enough to read on a white page — the
  light theme's `#E5A00D` made the download button read brown. Fills now use dedicated
  `--accent-fill` / `--accent-fill-hover` tokens, starting at the old hover colour.
- **The Product Hunt thumbnail** (`docs/media/ph-thumbnail-240.gif`) sits on the brand yellow
  instead of a pale tint, matching the new mark.

### Added
- `tools/make-logo.cjs` — generates the SVG plus every PNG, the `.ico` and the `.icns` from the
  sprite in `src/renderer/src/scene/office/portraitArt.ts`. No external image tooling.
- `docs/favicon-32.png` and `docs/apple-touch-icon.png` — native-size icons, so browsers stop
  downsampling a 512px portrait.

### Fixed
- `docs/llms.txt` advertised 0.4.1 two releases after the fact. `tools/check-release-links.cjs`
  now checks it, so it cannot silently drift again.
- README version badge and status note had been stuck at 0.4.0 since two releases ago.

## [0.4.2] — 2026-08-13

**Anonymous usage stats — documented, opt-out, and off in forks.**
The project previously had zero insight into whether anyone launches the app or which features
get used. This release adds a minimal, anonymous product-analytics layer (PostHog), governed by
a public contract: [TELEMETRY.md](TELEMETRY.md) lists every event and property, and the code
enforces that list as a hard allowlist.

### Added
- **Anonymous usage events** (`src/main/analytics.ts`): `first_run`, `app_launched`,
  `agent_spawned` (engine name only), `feature_used` (fixed enum, once per session), and
  `session_ended` (coarse duration bucket). Common properties are app version, OS, and CPU
  arch — nothing else. No prompts, transcripts, file paths, repo names, or identifiers of any
  kind; events are PostHog *anonymous events* (`$process_person_profile: false`), keyed by a
  random install UUID that lives in the app's user-data dir.
- **Consent surfaces**: a "Share anonymous usage stats" toggle on the final onboarding step and
  in Settings → General (`telemetryEnabled`, default on = opt-out). The standard `DO_NOT_TRACK`
  env var is respected unconditionally.
- **[TELEMETRY.md](TELEMETRY.md)** — the complete public contract, linked from the README.

### Note
The PostHog key is injected only in release CI (`POSTHOG_KEY` secret). **Building from source or
forking the repo produces a build with no key, and the entire analytics module is a no-op** — a
fork never sends events anywhere.

## [0.4.1] — 2026-08-13

**The app says what the site says.**
The former upstream site described Munder Difflin as a clone of you that works around the clock; the app
still called it a "GOD agent." This release closes that gap. Wording only — no behaviour changes.

### Changed
- **Michael is your clone.** Onboarding refers to him as your clone throughout, and his card on
  the floor now carries a **BOSS** tag instead of **GOD** — he's the boss of the agents, you're
  still the boss of him.
- **Onboarding leads with the product, not the feature list.** The first screen opens on "a clone
  of you, working 24/7"; step 2 is "your clone's engine."
- **The engine card names all ten engines.** It had advertised three (Claude Code, Antigravity,
  Codex) since before seven more shipped — Grok, Kimi, Qwen, OpenCode, Crush, pi and Copilot are
  now named too.
- **Site copy fixes.** A misspelled "requrired" in the hero, `cli` → `CLI`, a pricing FAQ that
  named plans ("Basic"/"Pro") the pricing table doesn't sell, and an interactive demo card that
  claimed a clone ran on Cursor — which is not one of the supported engines.
- **README back in sync.** It listed nine engines (Qwen was missing in four places) and still
  reported v0.3.8.

### Note
The `god` agent id, the hive folder layout, and message routing are **unchanged**. Existing hives,
memory, and running agents carry over as-is; there is nothing to migrate.

## [0.4.0] — 2026-08-12

**The brand grew up — and the landing page with it.**
Munder Difflin now looks like one product everywhere: a yellow "MD" mark, matching app icons on
every platform, and a rebuilt upstream site that shows the real app instead of describing it.

### Added
- **Real app screenshots on the landing page.** The Add Agent dialog, the memory panel, and
  Settings → Autonomy & Budgets — captured from the actual app, not mockups.
- **A live demo video in the hero.** The old static home-screen shot is now a looping screen
  recording of the office floor with a live agent terminal.
- **Clone-to-clone chat and encrypted-wire visuals** with request-a-demo contact points for the
  Teams features.

### Changed
- **New app icon.** The dock/taskbar icon is now the yellow "MD" tile on every platform
  (macOS .icns with proper margins and shadow, Windows .ico, Linux .png), matching the in-app
  logo and the site favicon.
- **Landing page defaults to bright (light) mode.** Dark stays one click away and remembered.
- **Landing accent is yellow again** — bright amber in light mode, gold in dark — applied across
  buttons, diagrams, the Pokédex-style floor sim, and the pricing cards.
- **Pricing reframed around the two services** — Private Cloud (a dedicated sandbox VM per clone)
  and Private Network (E2E-encrypted clone-to-clone wire) — with a team-size slider.
- **Social previews refreshed.** New Open Graph card and copy that match the current product.

## [0.3.9] — 2026-08-11

**Ask the app whether it's up to date.**
Settings → General now names the running version, says whether it is the latest, and offers one
button that states what it does. Shipped now because 0.3.8 needs to reach people who already
installed it.

### Added
- **Check for updates, in Settings.** A block at the top of **Settings → General** that always
  answers "am I on the latest?": the version you're on, whether a newer one exists, and a single
  button — **Check for updates** → **Download v0.4.0** → **Restart to update** — plus the verbatim
  error when a check fails. It shares the status stream, the reducer and the state machine with the
  toolbar chip, so the two can never disagree about what is installed; only the wording differs,
  because a chip that must stay quiet when everything is fine is no use to someone who opened
  Settings to ask.

### Changed
- **Fullscreen roster avatars are larger.** They were rendered at 1× — an 18-pixel figure — and the
  tile width was free to grow past that, so a wider roster just padded the same small sprite.
  Portrait size now moves in half-sprite steps and the art is drawn at the tile's width.

### Removed
- **The usage-limit hold, entirely.** Shipped in the first v0.3.8 tag; it did not release. Agents
  held behind a limit stayed held — the stated reset never arrived, and the manual **resume now**
  button returned them to the held state instead of draining their queue. Delivery behaves as it
  did in 0.3.7. `rateLimit.ts`, `limitGate.ts`, `useLimitWatch.ts`, the banner, the Settings
  section, the config keys and their IPC are all gone, along with the compaction gate that had been
  layered on top of them.

## [0.3.8] — 2026-08-11

**Memory condensation works for the first time.**
The harness had been reading Claude Code transcripts from a directory that has not existed for
months, so the summarizer never had anything to summarize — and nothing errored, because an absent
directory reads as "no transcripts yet". That is the headline fix. Behind it, a run of things that
had been quietly costing tokens or hiding in plain sight: compaction firing on two schedules at
once, a commit history that rendered no commit messages, and buttons whose labels were invisible in
dark mode.

### Added
- **Triggers hub.** Schedules, inbound webhooks, context rules and peer messaging now share one
  home in Settings, with a history of what fired and what it did.
- **Collapsible panels.** The IDE's git rail folds away to give the file tree its height back, and
  the fullscreen roster folds for a full-width terminal. Both remember the choice.
- **The OpenAI key can be set where voice is explained.** Settings → Voice now carries the field
  itself, names the model it pays for (`gpt-realtime-2.1`), and the disabled Talk button links
  straight to it.

### Fixed
- **Claude Code transcripts were read from a directory that has not existed for months.**
  `projectDir()` built the pre-2026 project key — leading slash dropped — while Claude Code dashes
  every non-alphanumeric character. Nothing errored, because every caller reads an absent directory
  as "no transcripts yet", so memory condensation had never once succeeded: a long run of
  `condense-abort`s and zero successes, each failed attempt still writing a full backup first. The
  offline usage reconciler and cross-cwd session-resume read and wrote the same wrong path. Found
  and diagnosed by [@gts-47](https://github.com/gts-47).
- **Compaction ran on two schedules at once.** The hourly ops standup carried an `autoCompact`
  flag that the context trigger was supposed to have replaced, so a default install requested
  compaction on both cadences — and turning the trigger off left the standup compacting anyway.
  There is now one control, and its off-switch is honest.
- **Duplicate `/compact` messages piled up in the queue** and fired together, each answering
  "nothing to compact" after the first had done the work. One pending compaction per agent is now
  enforced in the message store, where no caller can route around it.
- **The commit history is legible.** It rendered through a library that positions rows at a fixed
  64px regardless of the spacing it draws the graph at (rows overlapped), reserves 500px for the
  graph regardless of available width (text was squeezed into the remainder and wrapped), and
  never displayed the commit subject at all. It is now drawn directly and fits any panel width.
- **Disabled buttons were unreadable, and icons vanished on dark buttons.** Disabled fills swapped
  to a mid surface while the label kept its inverted colour — roughly 1.4:1 in dark mode. Icons
  were painted in the same token as a primary button's fill, so the arrow on **Send** was
  invisible whenever it was enabled.
- **Two scrollers that never scrolled** — the IDE's changed-file list and the per-commit file list.
  `overflow: auto` inside a capped column sizes to its content without `flex: 1`, so it overflowed
  the cap rather than reaching its own scroll threshold.
- **Codex hooks stopped timing out after 1s.** Codex reads `timeout` as seconds and normalises it
  with `.max(1)`, so the `timeout: 0` sentinel copied from Claude's config meant *one second*, not
  "no timeout" — every Codex worker logged a failed SessionStart hook.
- **Every download link on the release page 404'd.** They carried a version-pinned filename that
  stopped resolving four releases ago; mac downloads fell from ~118 to single digits. The release
  gate now refuses to ship links that don't resolve.
- **A tooltip clipped by the agent dock**, and the missing-key notice that overflowed the agent
  card.

### Changed
- Scheduled auto-compact is held while any provider is rate-limited: `/compact` is a model call,
  and sending it into a capped CLI spends a rejected attempt *and* parks a `/compact` ahead of
  your real backlog.

## [0.3.7] — 2026-08-08

**Auto-update, fixed.**
It never ran. Not once, in any packaged build, since it shipped in v0.3.4 — and the app had no
way to tell you so.

### Fixed
- **The native updater actually runs.** `electron-updater` is CommonJS and exposes `autoUpdater`
  through a lazy `Object.defineProperty` getter, which Node's `cjs-module-lexer` cannot see. So
  `await import('electron-updater')` produced a namespace with no `autoUpdater` export — only
  `.default.autoUpdater` — and destructuring it yielded `undefined`. The first line of setup threw
  `TypeError: Cannot set properties of undefined (setting 'autoDownload')` into a `catch` that
  silently latched notify-only mode for the whole session. Every packaged build from v0.3.4 to
  v0.3.6 could therefore only ever offer "open the releases page". Invisible in development,
  because the whole path sits behind `app.isPackaged`.
- **Updater failures are no longer swallowed.** Every error is emitted to the renderer *and*
  appended to `updater.log` in the app's data folder. The old `catch` discarded the message, which
  is precisely why the bug above survived three releases.
- **A single blip no longer disables updates for the session.** The notify-only downgrade is
  per-check now, not a permanent latch, and a re-check can never clobber an already-staged update.

### Added
- **The toolbar version is an update control.** Next to the logo it shows `checking…`,
  `vX.Y.Z ready to install` (click to download), live download progress, and **restart to update**
  (click to apply). With nothing pending, a click runs a manual check — the app previously only
  checked 30 seconds after launch and then every six hours, with no way to ask.
- **`update-available` and `download-progress` are surfaced**, so a multi-minute download is
  visible instead of looking like nothing happened. New `update:download` and `update:current` IPC:
  one-click download, and a reloaded window pulls the current state instead of waiting for the next
  tick.
- **9 tests** over the update state model (`src/shared/updateState.ts`), covering the rule that bit
  here — a re-check must never wipe a staged "restart to update" — and that the underlying error
  reaches the UI.

### Changed
- **Website, README and release notes trimmed.** The landing page drops the demo-video section and
  dark mode; the README's 48-row feature table becomes a scannable grouped list; `RELEASE.md` leads
  with the current release instead of stacking every prior one in full.

> **Upgrading from v0.3.5 or v0.3.6?** Those builds carry the broken updater and cannot fetch this
> fix themselves — install v0.3.7 manually once. From v0.3.7 onward, updates arrive on their own.

## [0.3.6] — 2026-08-08

**A machine with nothing installed on it can now run agents.**
Every fix in this release is about the same failure: the app assumed the user's machine
already had things on it — a shell to expand `~`, a `node` on PATH, an npm to install
with — and when it didn't, agents died with a bare exit code and no explanation. Plus a
long-standing office bug where the floor went blank and never came back.

### Fixed
- **`~/dev/foo` no longer fails with "cwd does not exist".** Only a shell expands `~`;
  Node treats it as a literal directory, so a typed `~/…` path failed every existence
  check and the agent never spawned. `~` is now expanded once at ingestion, so the
  registry only ever stores an absolute cwd — which also repairs existing `~` entries
  that had been reading as "not absolute" forever.
- **Hooks stopped silently dying with exit 127.** Agent CLIs run hooks through `sh -c`
  with a bare `PATH=/usr/bin:/bin:/usr/sbin:/sbin` — nvm's node isn't there, so every
  hook payload was lost: no live status, no Stop→inbox drain, no session ids. Every hook
  shim now runs under the Node the app already bundles.
- **`node` is on every agent's PATH.** An MCP server declared as `node ./server.js`, a
  provider CLI that shells out, a `.cjs` an agent wrote itself — all died with 127 on a
  machine with no system node. The bundled runtime is now *appended* to the agent's PATH,
  never prepended, so anyone with their own node keeps their own version.
- **The office floor comes back after losing its GPU context.** Chromium caps live WebGL
  contexts and silently evicts the oldest — always the office, since it starts first,
  once enough agent terminals are open. Pixi reported nothing, so the floor simply went
  blank until you restarted the app. It now detects the loss and rebuilds the scene.
- **God no longer messages agents that no longer exist.** A live roster of the floor is
  pushed into the orchestrator's context on session start and on every prompt, instead of
  relying on it to re-read `fleet.json` — which is why it went stale across restarts.

### Added
- **Node and npm install themselves when they're missing.** Selecting an engine on a
  machine with no Node used to print `npm install -g …` and run it anyway, so the user
  watched `npm: command not found` scroll past. The app now fetches the latest Node LTS
  straight from nodejs.org, verifies it against the official `SHASUMS256.txt` before
  anything executes, installs it visibly in that agent's terminal, and then installs the
  CLI. If you already have Node 20 or newer, it is left completely alone.
- **An honest dead end instead of a doomed command.** When no installer can succeed, the
  banner names the missing piece and runs nothing at all.

## [0.3.5] — 2026-08-06

**The queue always has an escape hatch, and the app updates itself for the first time.**
A fast-follow to 0.3.4: one real workflow fix, a sidebar polish pass, and the first
release your installed app can pick up on its own — 0.3.4 installs get the
"v0.3.5 downloaded — Restart to update" toast instead of a trip to the website.

### Fixed
- **Queued messages are never stuck again.** Pausing floor-wide auto-delivery (the
  Command Center switch) used to hold every queued message with no explanation and no
  manual override. Each queued row now grows a **send now** link while the floor is
  paused: it moves that message to the front and bypasses *only* the pause gate —
  idle/draft/picker safety and delivery acknowledgement all still apply, so it types in
  the moment the terminal is genuinely free ("sending when free…" until then). The
  composer also says why nothing is moving: "held — delivery paused floor-wide", with
  the full story (and where to resume) on hover.

### Changed
- **Compact Command Center header.** At sidebar width the old header wrapped its
  display-font title onto three lines, stacked "runs the floor" word-per-line, and let
  the two wide toolbar buttons crush everything else. Now: single-line **COMMAND
  CENTER** title + "Michael runs the floor" subtitle (both ellipsize), and the floor
  delivery toggle compressed to ▶ `auto` / ⏸ `paused` with the full explanation in its
  tooltip. The queue header's "clear all" no longer wraps either.

### Notes
- **First auto-updated release.** 0.3.4 introduced the updater; 0.3.5 is the first
  version it delivers. Running 0.3.4 apps download this in the background and prompt
  "Restart to update" (never restarting on their own). 0.3.3 and older have no updater —
  grab this one from the release repository and you're on the train.

## [0.3.4] — 2026-08-06

**The queue you can trust, a Michael who actually knows the floor, and an IDE that shows
you everything.** A community release: the headline terminal/queue/roster reliability wave
is by [@gts-47](https://github.com/gts-47) (Vyapak Goyal), with major fixes by
[@qschmick](https://github.com/qschmick) ([#110](https://github.com/chaitanyagiri/munder-difflin/pull/110),
[#111](https://github.com/chaitanyagiri/munder-difflin/pull/111),
[#112](https://github.com/chaitanyagiri/munder-difflin/pull/112),
[#114](https://github.com/chaitanyagiri/munder-difflin/pull/114)). Plus four new
first-party features — **voice Michael with live floor context + full app control**,
**markdown previews** (IDE and ⌘-click in any terminal), **git history / branch compare /
safe checkout** in the IDE, and a **redesigned six-tab Settings** — alongside **xAI Grok
and Kimi Code as first-class engines**, **auto-update from GitHub releases**, a
**professional type + color recalibration with full-app dark mode**, and a **scheduled
auto-compact switch (default off)**.

### Added (v0.3.4 feature wave)
- **Talk mode grows up: live context + full control.** Michael's voice session now opens
  with a compact per-agent floor snapshot (status, engine, context fill, breaker, inbox,
  in-flight tasks) and receives silent "(Floor update: …)" notes as things change mid-call
  — most "what's happening" questions need zero look-ups. New read tools: `get_floor_state`
  (precise live-floor JSON) and `get_app_info` (app version + release notes — "what's new
  in this version?" finally has an answer). New voice verbs behind the same safety spine:
  **resume** (the missing undo for pause/halt), auto-delivery pause/resume, tool gating,
  delete task, archive/unarchive, **clear an agent's context** (queued through every
  delivery gate; allowed on god behind confirm), **create schedules**, and **change
  settings** from a strict main-side allowlist (secrets and dangerous keys refused
  outright; behavior-changing keys echo old→new and require the distinct confirm word).
  Model bumped to gpt-realtime-2.1.
- **Markdown previews everywhere agents write them.** Markdown files in the IDE get a
  **code | split | preview** switch with live re-render as you type; **⌘-click any `.md`
  path an agent prints in its terminal** to open a rendered preview instantly (edit toggle
  + "open in IDE" escalation included). Rendering is safe by construction for untrusted
  agent output — no raw-HTML pipeline exists, links never navigate the app, and remote
  images stay blocked.
- **Git time-machine in the IDE.** The left rail becomes **CHANGES · HISTORY · COMPARE**:
  a clickable commit graph (topologically ordered, all worktree branches, paginated) where
  picking a commit lists its files and opens per-file Monaco diffs; branch compare with
  ahead/behind counts and PR-style or literal modes; and **guarded checkout** — jump to
  any commit or branch, refused automatically when the tree is dirty or an agent is
  actively working in it. The slim git status panel also returns as a per-agent sidebar tab.
- **Settings, redesigned into six tabs** — General · Agents & Models · Autonomy & Budgets ·
  Connections · Voice · Memory & Knowledge. The default agent model, autonomy mode,
  keep-Mac-awake, explain-things-simply, and the full circuit breaker (hard-stop included)
  all get real controls for the first time; dead display-only rows are gone; Danger Zone
  became a red row in General. Plus config truth fixes: Knowledge Graph genuinely defaults
  off, and the Free Flow toggle no longer shows OFF while the feature is on.

### Added
- **Auto-update.** Packaged builds check GitHub releases on boot and every ~6 hours, download the new
  version in the background, and show a small "restart to update" toast — installation is always your
  click; the app never restarts on its own. Installs that can't self-update (the Windows portable exe)
  get a notify-only toast linking the release page. Settings → General → **Auto-update** turns the
  whole thing off. (Auto-update starts working for users **on 0.3.4+**; 0.3.3 and earlier have no
  updater — grab this release from the site once more.)
- **xAI Grok, a first-class agent engine** (`grok`) — worker *and* orchestrator-eligible. Grok's
  lifecycle events are Claude-compatible but camelCase on the wire; an AGENT_ID-scoped hook adapter
  (`installGrokHooks`) normalizes them into the hive's contract, so live status, guarded inbox
  delivery, and operator gates all work. `grok [PROMPT]` takes the protocol positionally and
  `--resume` continues a session. *(gts-47)*
- **Kimi Code engine** (`kimi`) — spawn Kimi workers with `--auto` autonomy and the K3/K2.7 model
  aliases. No hook bridge yet, so routed mail bounces to the god rather than silently dropping. *(gts-47)*
- **Scheduled auto-compact switch — default OFF.** The dedicated compact-maintenance schedule (v0.3.2)
  now ships disabled: scheduled `/compact` is opt-in. Flip it in Settings → General → **Scheduled
  auto-compact** or the Schedules tab (which keeps its interval picker and its warning when off).
  Existing installs keep whatever state they already chose. Scheduled compaction is now also
  **provider-aware** — each engine gets its own compact command instead of Claude's only. *(founder decision + gts-47)*
- **Fullscreen agent roster rail.** The horizontal tab bar ran out of room past a handful of agents and hid the operator controls; it's replaced by a left rail — `+ agent` pinned at the top, god agents ungrouped above everything, workers bucketed under repository headers, restore-team and its dismiss chips pinned at the bottom. An isolated agent's cwd is its own git worktree, so a new `mainRepoRoot` helper follows a linked worktree back to its main checkout (cached per cwd) and groups key on the absolute repo root, so two checkouts with the same name stay separate. Notes render on the row (one line per bullet) instead of behind a hover popover, the note editor becomes a textarea so Enter makes a new bullet instead of dropping every bullet but the first, pause/halt/steer come back in fullscreen, god agents render the full Command Center, and drag-to-reorder carries over (confined to an agent's own repository group). The destructive kill button is gone.
- **`typing` badge — see why a queue is held.** A message queue held by your own unsent text on an agent's prompt used to look identical to an idle agent with nothing to do. Agent cards and the fullscreen roster now show a **"your draft"** badge whenever you have unsubmitted text on that agent's prompt. It's derived at render from the same check the delivery gate uses, so the badge can never disagree with the reason nothing is being delivered.
- **[`docs/message-queue.md`](./docs/message-queue.md)** — the delivery contract: who may type into an agent's terminal, when, and what automation is never allowed to do to your text.
- **Remote Control sessions are named after the agent** ([#81](https://github.com/chaitanyagiri/munder-difflin/pull/81)). claude.ai / the mobile app now shows "Michael", "Jim", … instead of `<hostname>-<random>`, so a floor full of RC sessions is finally tellable-apart. *(gts-47)*
- **Roster shared between dev and a packaged build.** The roster (agents + notes + queues + selection) mirrors to a file beside the hive (`src/main/roster.ts`), so the dev build and the installed app see the same team; localStorage remains the per-origin fallback. Restore-team also runs **in parallel**, fires **on open**, and each restorable agent gets its own ✕ dismiss. *(gts-47)*
- **Fable 5 + Sonnet 5** in the Claude model picker (Fable 5 is the new default model). The two "default" entries — the harness's configured default vs the CLI's own — are now labeled distinctly in every picker, and every Claude option names a real model. *(gts-47)*
- **New test suites** — queue delivery, terminal automation + recovery, roster persistence, provider config/automation, codex remote, agent env, and PID release (`npm run test:focused` + `test/proc-kill.test.cjs`). *(gts-47, qschmick)*

### Changed
- **One gate for every automatic writer.** The queue kept breaking because two loops each decided for themselves when it was safe to type into a terminal. The inbox-wake nudge now enqueues like scheduled `/compact` already did, so a single drain loop owns every "is this terminal free?" decision — idle, off cooldown, past boot grace, delivery not paused, no user draft in the way.
- **Automation never destroys or closes what you own.** A draft block lasts half an hour rather than a minute, a picker block half an hour rather than three minutes, and when either expires delivery simply types *after* whatever is on the line (the two fuse into one prompt). Wiping the line first, and sending Escape at an open picker, are both gone — deleting text is worse than garbling one prompt, and we can't verify that Escape closed anything. Both keys remain on the composer's own button, where you asked for them.
- **Terminal zoom scales the whole pane.** Cmd +/- moved out of `PtyTerminalView` into a shared subscribable module, so it now scales the message composer and the roster along with the terminal instead of leaving them pinned at sizes tuned for a 14" display.
- **Changing an agent's model within the same provider resumes its session** instead of starting fresh (best-effort — an agent with no recorded session still gets its model changed). The Command Center picker is now **cross-provider** (switch an agent between engines from one dropdown).
- **Codex resume actually resumes.** Codex has no `--resume` flag — it resumes via the `codex resume` subcommand — and its rollout transcript + sqlite index live together in a per-agent `CODEX_HOME`. Respawns now use the subcommand, and resuming by a pasted session id points `CODEX_HOME` at the agent home whose state DB actually indexes that session (a stray rollout copy without an index can't be opened). Codex workers also get **Codex Remote**: the app-server daemon is started under the agent's isolated home so the thread shows up in ChatGPT mobile. *(gts-47)*
- **Restore team runs in parallel** and the login-shell capture is memoised, so rebuilding a roster no longer serialises one shell probe per agent. Agents are added in roster order rather than completion order.

### Fixed
- **Blank terminal pane where typing does nothing.** Three causes, which is why every single-cause fix only half-worked. (a) WebGL is now a lease taken on attach and released on detach — a browser allows only ~16 live contexts and silently discards the oldest past that cap, so restoring a team blew the cap and Chromium killed a background terminal's renderer while its pty, buffer and subscription stayed healthy. (b) `requestInitialPtyRedraw` latches only once the redraw actually succeeds, instead of burning the terminal's one chance on a failed fire-and-forget IPC. (c) The needs-repaint marker is cleared only after the refresh returns, so a throw no longer discards the last record that the terminal needed repainting.
- **Message queue silently stopped delivering to an agent.** (a) Only a *bare* command opens a picker — `/model` prompts you to choose, `/model sonnet` applies the argument and returns to the prompt; first-token matching latched the block on both and the submitting Enter couldn't clear it. (b) The picker block now expires like the draft block does, so a picker closed in a way we can't observe no longer wedges the queue for the rest of the session. (c) `lineBuf` moved onto the pool entry and is reset everywhere `inputDirty` is — as a closure variable it survived a draft clear, so the next keystroke recomputed the block from text that had just been deleted.
- **Phantom drafts blocked delivery against text that didn't exist.** `inputDirty` is inferred by counting keystrokes, and a TUI that swallows keys for its own UI leaves it set while the prompt is visibly empty. The prompt is now read from xterm's rendered buffer (cursor row, prompt chrome stripped) — deliberately one-directional: the screen can only *clear* a phantom draft, never invent one, because being wrong the other way would type over something you really wrote.
- **A queued message could be typed into an open picker and acked as delivered.** Clearing the input line no longer clears the picker latch — Ctrl-U kills the input line, it does not close a menu — so automation is no longer told the prompt is free while a picker still owns it.
- **A model or command change died on reload.** `updateAgent` now persists when a durable field changes (volatile run-state fields — status, action, progress, context counters — still skip the write, so a burst of terminal output doesn't rewrite storage).
- **The roster stopped spawning `git rev-parse` on every chunk of terminal output** — failed and in-flight repo lookups are cached, so an agent outside a repo is looked up once.
- **Killed processes actually die** ([#110](https://github.com/chaitanyagiri/munder-difflin/pull/110)). Every explicit kill was a bare node-pty `proc.kill()` — one SIGHUP to the direct child only, so a TUI that traps SIGHUP lived on and its children (MCP servers, helper daemons) reparented to PID 1 and kept running for the machine's uptime. Every kill path now routes through `ensureKilled`: a grace signal, then SIGKILL of the whole process group (POSIX) / `taskkill /T /F` (Windows). *(qschmick)*
- **Circuit-breaker false-positive storm on idle/compacting agents** ([#109](https://github.com/chaitanyagiri/munder-difflin/issues/109) → [#112](https://github.com/chaitanyagiri/munder-difflin/pull/112)). Compaction and inbox-ack token bursts no longer read as looping. *(qschmick)*
- **Shell-capture fencing.** The interactive login shell used for PATH/`which` capture runs the user's rc files, which are free to print (zsh's "Restored session: …" plugin chatter was being prepended to every agent's PATH). Capture output is now fenced between markers, with a multi-line sanity check before a PATH is trusted. *(gts-47)*
- **Fullscreen surfaces notes and modals** (they stacked under the overlay); **an un-echoed keystroke no longer reads as an empty prompt**; **expired automation blocks are acted on** instead of typed through. *(gts-47)*

### Performance
- **~350× faster warm usage reads** — an incremental per-file transcript cache replaces re-reading every transcript on each poll ([#111](https://github.com/chaitanyagiri/munder-difflin/pull/111)). *(qschmick)*
- **Spawns stopped freezing the app.** Command resolution is memoized (with on-disk revalidation) and the login-shell PATH is captured once per session — each interactive-shell launch cost ~1s of blocked main thread, paid twice per spawn, ×N on a team restore ([#114](https://github.com/chaitanyagiri/munder-difflin/pull/114) + gts-47's equivalent, merged). *(qschmick + gts-47)*

## [0.3.3] — 2026-07-03

**An IDE on the floor, and a seventh engine.** Two headliners: a **built-in Monaco IDE** — the
VS Code editor engine in a full-window overlay, with a git CHANGES rail, side-by-side diffs vs
HEAD, a file tree, editor tabs, and Cmd/Ctrl+S save — and **GitHub Copilot CLI** as a first-class
agent engine, the project's **first community-contributed provider**
([PR #101](https://github.com/chaitanyagiri/munder-difflin/pull/101) by
[@anxkhn](https://github.com/anxkhn)).

### Added
- **Built-in Monaco IDE panel.** A title-bar **IDE** button toggles a full-window IDE overlay
  (matching the existing fullscreen-overlay pattern — the office floor, terminals, and voice UX are
  untouched). Left rail: a **git CHANGES list** (click a file → read-only **side-by-side diff vs
  HEAD**) plus the reused workspace **file tree** (click → edit). Right: **editor tabs** with
  dirty-state dots, save, and close; **Cmd/Ctrl+S** saves the active tab. The workspace root
  snapshots from the selected/god/first agent cwd. Monaco is **fully self-hosted** —
  electron-vite-safe bootstrap with bundled `?worker` imports and `loader.config({ monaco })`, no
  CDN — themed to the harness's light palette, and **all fs/git access goes through main-process
  IPC** (`git:diff` + preload bridge; the renderer holds no fs/git access)
  (`src/renderer/src/ide/*`, `src/main/git.ts`).
- **GitHub Copilot CLI agent engine** (`copilot`, npm `@github/copilot`) — community-contributed.
  Registered as a provider preset driven in Copilot's documented non-interactive **print mode**:
  `copilot -p "<prompt>" -s --allow-all-tools --no-ask-user [--model <id>]`, with the auto-approval
  flags **gated by the floor auto-mode toggle** like every other engine. Includes a
  **`COPILOT_MODELS` picker** (Claude Sonnet 4.5 default · GPT-5.4 · auto), `--resume` session
  continuity (best-effort), voice-hire (`spawn`) support, binary inference for pasted commands, and
  the official `npm install -g @github/copilot` offered by the missing-CLI installer. Non-hiveAware
  by design: print mode exits per turn and exposes no hook bridge, so `canReceiveInbox` is `false`
  and routed mail bounces to the GOD orchestrator instead of silently dropping
  (`src/shared/agentProvider.ts`, PR #101 — thanks [@anxkhn](https://github.com/anxkhn)).
- **Agent-provider registry test.** A self-contained, framework-free test
  (`node test/agent-provider.test.cjs`) transpiles the shared registry and asserts provider
  selection, the copilot command shape, model/resume passthrough, and codex non-regression.

### Fixed
- **IDE: no silent loss of edits typed during an in-flight save.** Keystrokes entered while a save
  was still writing can no longer be dropped when the save completes.

## [0.3.2] — 2026-06-27

**Talk to Michael.** The headline is **Realtime Michael** — a low-latency **voice channel to the
GOD orchestrator**, running alongside the async terminal floor. Press **Talk**, and Michael listens,
answers, and *acts* in real time: he reads the hive (tasks, board, memory, agents, activity) and —
behind spoken **echo-back confirmation** for anything destructive — creates and assigns work,
dispatches agents, spawns and kills workers, and steers the floor, all attributed to a distinct
**michael-voice** actor that pings the GOD terminal. He greets you on connect, **speaks task
completions the moment they land** ("respond when done"), and runs under a live cost meter with a
hard spend cap and an idle auto-disconnect. It's **bring-your-own OpenAI key**: the key is decrypted
**main-only**, minted into short-lived ephemeral session tokens, and never reaches the renderer. Plus
**Slack hardening** (proactive posting off by default; no sends without an explicit thread), a
dedicated **auto-compact** maintenance schedule decoupled from missions, and **per-agent environment
metadata**.

> **Live verification note.** The realtime voice loop is **human-verified end-to-end** on a real
> OpenAI key — connect → mic → Michael answers via the read tools, and the full destructive action
> path (spoken echo-back confirm → spawn / kill / dispatch → the worker appears on the floor →
> completion spoken back) was exercised live. It requires **your own OpenAI key with Realtime API
> access**; without one the **Talk** button stays visibly disabled with a "needs OpenAI key" cue.

### Added
- **Realtime Michael — talk to the GOD orchestrator by voice.** A new low-latency realtime channel
  (OpenAI Realtime API over WebRTC) sits next to the async terminal. A **Talk** toggle (on Michael's
  card and in any fullscreen terminal) opens a mic session with EC/NS/AGC, semantic-VAD turn-taking +
  barge-in, and a device picker for both microphone and speaker. Michael runs his own persona and
  answers in a natural voice, with an `Off → Connecting → Listening → Responding → Working` state
  machine surfaced live on his card (`src/renderer/src/realtime/*`, `src/main/realtime.ts`,
  `RealtimeMichaelToggle.tsx`).
- **BYOK ephemeral-token mint.** The voice session authenticates with a **short-lived ephemeral
  client secret** minted main-side from your stored OpenAI key — the real key is decrypted main-only
  and never crosses IPC. The renderer's CSP allows the WebRTC SDP exchange to reach `api.openai.com`
  while keeping everything else locked down (`src/main/realtime.ts`, renderer `index.html` CSP).
- **Voice action set with tiered echo-back confirmation.** Michael can *do* things by voice — read
  tools (tasks / board / memory / agents / activity / cost) plus the full action set: create and
  assign tasks, dispatch agents, pause / steer / halt, spawn / hire, kill, and edit schedules. Every
  **destructive** verb is gated behind a spoken **echo-back confirmation** (a distinct confirm token,
  never a bare "yes"), with hard refusals for killing the GOD agent or targeting all agents at once
  (`src/renderer/src/realtime/actions.ts`, `src/main/realtimeActions.ts`).
- **"Respond when done" completion loop.** Voice-dispatched work reports back on its own: a
  main-process completion watcher detects when a dispatched task finishes (card → done or a done
  reply in the inbox) and **proactively pushes the event into the live session so Michael speaks it
  unprompted**, while a `CompletionToast` shows it on screen. If the session is closed, completions
  queue to a desktop notification and a "completions since last session" warm-start; a `wait_for`
  tool covers the block-until-done case (`src/main/realtimeCompletionWatcher.ts`,
  `CompletionToast.tsx`).
- **michael-voice as a distinct actor.** Actions taken by voice are attributed to a separate
  **michael-voice** identity in messages, the board, and the activity log, and notify the GOD PTY —
  so a voice-driven dispatch is auditable and never silently impersonates a worker.
- **Cost guard + idle auto-disconnect for voice sessions.** A live session cost HUD by the Talk
  toggle, a configurable **spend cap** that auto-disconnects when hit, and a configurable **idle
  auto-disconnect** (default 3 min, 30 s–10 min or Off) so a forgotten-open mic can't run up a bill
  (`src/renderer/src/realtime/cost*`, **Settings → AI Engines**).
- **Greeting on connect.** When a session goes live, Michael opens with a warm, rotating greeting
  ("Hi, what's up?", "Hey, how's it going?", …) instead of waiting in silence — best-effort and
  guarded so a not-yet-ready data channel never blocks a successful connect.
- **Conversational read-layer.** The voice read tools were reworked to actually answer hive
  questions: `get_memory` no longer dead-ends, and new agent/board tools plus an expanded persona let
  Michael talk through roster, tasks, and floor state naturally.
- **Voice read-layer over hive messages (read/brief-only).** Realtime Michael can now read message
  *content*, not just metadata: a `get_messages` tool returns a **full message by id, one mailbox, or
  the latest across the floor** to brief the operator. **All redaction is main-side** —
  `voiceMessages()` runs every `subject`/`body` through `redactSecrets()` before the result leaves
  the main process, so the renderer/voice layer only ever receives already-redacted bodies (no
  provider / Slack / GitHub / AWS / Google key, JWT, PEM private-key block, or `Bearer` token can
  leak) and holds **zero** redaction policy. Read-only: it adds no write/mutate path — voice writes
  still go through the separate confirm-gated action spine (`src/main/hive.ts` `voiceMessages` +
  `redactSecrets`, `src/renderer/src/realtime/{tools.ts,VOICE-MESSAGE-ACCESS.md}`,
  `test/voice-messages.test.cjs`).
- **Talk reachable from any fullscreen terminal.** The Talk toggle is no longer Michael-only chrome —
  it's reachable in any fullscreen terminal view (the toggle is global/session state, so it's correct
  everywhere), while the per-session cost HUD stays Michael-only (`FullscreenTerminal.tsx`).
- **OpenAI Realtime key — documented and gated.** **Settings → AI Engines** now documents the
  **OpenAI Realtime key** as its own requirement (the same OpenAI provider key, distinct from your
  Anthropic key; main mints a short-lived token from it per session). The Talk button shows a live
  enabled/disabled status and an inline **"needs OpenAI key"** cue when none is set, so connecting
  never lands on a silently-dead button (`RealtimeMichaelToggle.tsx`, `SettingsModal.tsx`,
  `AiEnginesSettings.tsx`).
- **Dedicated auto-compact maintenance schedule.** Auto-compaction is now a **persistent,
  configurable maintenance mission** of its own, decoupled from the standup mission it used to ride
  on (so editing standups can't silently drop it). It reappears disabled rather than vanishing, with
  a mandatory warning and a configurable interval in the **Schedules** tab, plus a migration
  (`src/main/schedules*`, `SchedulesTab`).
- **Per-agent environment metadata + cwd guard.** Each agent now carries queryable environment
  metadata with a working-directory validity guard, and a new agent-env query tool (`src/main/hive.ts`).

### Changed
- **"Voice" is now "Talk".** The voice feature is renamed **Talk** throughout, with a redesigned
  navigation: the GOD card pops with a dedicated **Talk** line, and the worker nav cards are
  compacted to make room (`src/renderer/src/components/*`).
- **Robust voice task-matching (findCard).** Resolving a task by voice is now tolerant of
  hyphens/punctuation, phrasing, and truncation: both the spoken phrase and the stored title are
  normalized, candidates are **scored** (exact / prefix / token-coverage / substring), and close
  matches trigger a spoken **"which one?"** disambiguation instead of silently mutating the wrong card
  (`src/main/realtimeActions.ts`, `test/realtime-findcard.test.cjs`).

### Fixed
- **Fullscreen agent modal now opens above the fullscreen view.** The Add-Agent modal launched from
  the in-fullscreen "+ agent" button rendered *behind* the fullscreen terminal (z-index 100 vs 250)
  and was non-interactive. It's lifted to the dialog tier (300) so it's on top and clickable, and the
  fullscreen Esc handler now closes the modal first instead of exiting fullscreen underneath it
  (`AddAgentModal.tsx`, `FullscreenTerminal.tsx`).
- **Voice `get_memory` no longer dead-ends.** The conversational read tools were fixed so memory
  lookups return usable answers instead of stalling the turn.

### Security
- **BYOK voice secret invariant.** The real OpenAI key is encrypted at rest and decrypted
  **main-only**; the renderer only ever sees a **short-lived ephemeral client secret** minted per
  session. The key never crosses IPC and is never logged. The voice read-layer reports **tokens, not
  dollars** (de-monetized chrome), and every destructive voice action is held behind spoken echo-back
  confirmation with hard refusals for killing the GOD agent or targeting all agents at once.
- **Slack: proactive posting off by default + explicit-thread guard.** App/voice Slack sends are now
  **off by default** behind a config flag + Settings toggle, and a request with no explicit
  channel+thread is **refused** rather than guessed — closing an unattended-broadcast path
  (`src/main/slack.ts`, Settings).

## [0.3.1] — 2026-06-22

Three more coding CLIs join the floor — **OpenCode**, **Crush**, and **pi.dev** — each usable as a
worker *and* as Michael, with **bring-your-own keys + local LLMs**. Plus two reliability fixes: the
sleep-frozen message router and Codex workers' filesystem permissions.

> **Live verification note.** The three engines are wired end-to-end and selectable as god, and
> their architecture (preset + bridge + payload contract) was reviewed line-by-line. Their bridges'
> *runtime* behavior needs real model calls, so the following are **on-device checks pending BYOK
> keys / a local LLM** (not runtime-proven here):
> 1. each bridge's **turn-end signal** actually fires — OpenCode `session.idle`, pi `agent_end`,
>    Crush's proxy-synthesized `Stop` — flipping the agent to *idle*;
> 2. **OpenCode local-LLM** happy path: pick `local/<id>` with a base-URL set and confirm a turn
>    completes (the injected config now registers the *selected* model id);
> 3. **Crush** routes through the proxy on an OpenAI-wire model (the default god is now
>    `openai/gpt-4o`) and Crush honors the partial `base_url` override;
> 4. the **auto-mode gate** holds (no `permission:allow` / `--yolo` when the floor toggle is off).
>
> Crucially, mail delivery does **not** depend on those signals: a new **provider-agnostic
> PTY-quiescence idle fallback** flips any silent-but-pinned-`working` agent to idle, so the
> provider-agnostic idle inbox-wake nudge drains a god even if a bridge's turn-end signal never
> fires. That backstop is the safety net under shipping all three as `canReceiveInbox:true`.

### Added
- **Three new selectable engines: OpenCode · Crush · pi.dev.** Each lands as a declarative
  `AgentProviderPreset` and appears automatically in the Add-Agent picker (worker) and the god
  engine picker (orchestrator). Each gets a **bridge** for live status + turn-end inbox-drain:

  | Engine | Identity | Bridge | Notes |
  |---|---|---|---|
  | **OpenCode** | `opencode` (anomalyco/opencode, TS) | **native plugin** (`session.idle`) | bundled per-agent plugin; no traffic interception; auto-approve via gated `OPENCODE_CONFIG_CONTENT` |
  | **Crush** | `crush` (charmbracelet, Go) | **proxy** (qwen-tier) | per-agent `CRUSH_GLOBAL_CONFIG` routes traffic through the loopback sidecar (Crush has no base-URL env) |
  | **pi.dev** | `pi` (earendil-works) | **hooks** (bundled extension) | `pi.on(event)` → HIVE_SOCK; extension auto-approves tools only when the floor is in auto mode |

- **BYOK + local-LLM config UI (Settings → AI Engines).** A new per-provider config surface: API
  keys for the backend model-providers (Anthropic / OpenAI / Google / OpenRouter / Groq) stored
  **write-only** in the encrypted secret broker (never read back to the renderer; materialized
  main-only at spawn), plus per-engine **local base-URL** + default-model fields
  (`HarnessConfig.providerBaseUrls` / `providerDefaultModels`). Pi/OpenCode/Crush/Qwen pick up the
  keys + endpoints at spawn; auto-mode stays gated behind the floor toggle, and each engine runs
  unsandboxed in auto mode (surfaced as a caveat).
- **Provider-agnostic idle backstop (PTY-quiescence fallback).** A floor-wide check flips any agent
  pinned `working` with no terminal output for a short window back to *idle* — so the idle
  inbox-wake nudge can always drain a non-Claude god even if its bridge's turn-end signal (Stop /
  `session.idle` / `agent_end`) never fires. This is the safety net under shipping all three engines
  as god-eligible (`canReceiveInbox:true`) while their bridges await on-device verification
  (`src/renderer/src/hooks/useHive.ts`).

### Fixed
- **Codex hive workers get full filesystem + auto-approval from spawn (parity with Claude).** A Codex-engine agent in auto mode launched with `-a never -s workspace-write`, whose sandbox scopes writes to the PTY cwd (the user's project). But a hive worker must also write to its agent folder at `<harnessHome>/hive/agents/<id>/` (move `inbox/` → `.done/`, append `memory.md`, drop outbox JSON, write deliverables) — a **different path tree from cwd**, which `workspace-write` blocked. So a freshly spawned Codex worker couldn't complete HIVE PROTOCOL housekeeping and reported "it does not have permissions … grant write permission to the agent folder." Codex's auto-mode flag is now `--dangerously-bypass-approvals-and-sandbox` — the documented equivalent of Claude's `bypassPermissions` / Antigravity's `--dangerously-skip-permissions` (skip all approval prompts **and** drop the OS sandbox), so a Codex worker has the same filesystem access and auto-approval as a Claude worker from the get-go (`src/shared/agentProvider.ts`; reference/copy updated in `src/shared/codexCommands.ts`, `OnboardingWizard.tsx`, `renderer/store/config.ts`). Claude/agy/antigravity behavior is unchanged.
- **Re-arm the hive message router on wake (god→worker delivery survives sleep).** The outbox→inbox router is a `setInterval` (`hive.routeOnce` every ~1.5s) that, like the always-on beats, freezes during true macOS system sleep. `onSystemResume()` already re-armed the mission scheduler, the fleet/breaker beats, and keep-awake on `powerMonitor` `resume`/`unlock-screen` — but it never re-armed the router. So after a long sleep (e.g. laptop closed overnight) the scheduler→god path recovered while **every agent's outbox silently stopped draining**: god→worker, worker↔worker, and broadcast mail piled up undelivered, and no `message` event was logged. The resume handler now re-arms the router (clear-then-set, idempotent) **and** immediately drains the accumulated backlog instead of waiting for the first post-wake tick; the renderer's idle inbox-wake nudge then wakes each parked recipient once its mail lands (`src/main/index.ts`). Verified by `scripts/verify-keepalive-catchup.mjs` (now also reproduces the pre-fix backlog stall and proves the re-arm + flush).
- **Open-source model quick-picks + local-setup guides in Add-Agent.** Hiring a worker on a local-capable CLI engine (OpenCode/Crush/pi.dev) now shows curated **OSS-model quick-picks** — a **Local** bucket (Mac-runnable Ollama tags: gpt-oss 20B/120B, Qwen3 30B-A3B/Coder, DeepSeek-R1 32B, Mistral Small, GLM-4.7-Flash, Llama 3.3 70B) and a **third-party OSS provider** bucket (BYOK: gpt-oss/Llama via Groq, DeepSeek-V4-Flash, GLM-4.6, Kimi K2.6, Qwen3-Coder via OpenRouter). Picking one fills the engine-correct slug (OpenCode `local/<tag>`, Crush/pi `ollama/<tag>`; provider slugs identical across engines) and rebuilds the command. Slugs are transcribed from a verified catalog — bleeding-edge frontier models are intentionally left out of code defaults. The Add-Agent help line and **Settings → AI Engines** local-setup area now hyperlink two how-to guides (run on open models · set up on a Mac Mini) (`src/shared/ossModels.ts`, `AddAgentModal.tsx`, `AiEnginesSettings.tsx`).
- **Crush no longer dies with `Unknown command` on spawn (the hive protocol now reaches it).** A Crush worker was launched as `crush --model <m> --yolo "You are …(the whole hive protocol)"` — the protocol passed as a positional arg. But bare `crush` is an interactive Bubble Tea TUI on a Cobra root command, which reads the first positional as a **subcommand**, so it aborted with `unknown command "You are…"`; the protocol never reached the model, the worker never learned it was a hive agent, and the PTY died. Crush has no `--prompt` flag and `crush run` is one-shot, so the protocol is now **typed into the TUI** instead: a new preset capability `seedDelivery:'type-into-tui'` makes the spawn drop the positional (`crush [--model m] [--yolo]`) and hand the protocol back as a `seedPrompt`, which the renderer types in as the worker's first turn after a boot-grace — through the **same per-pty write-chain as the inbox-wake nudge**, so the seed and a nudge can never jam onto one line. Covers fresh Crush spawns, restores, and Crush-as-Michael (`src/shared/agentProvider.ts`, `src/main/hive.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/hooks/useHive.ts`, `AddAgentModal.tsx`, `AgentStrip.tsx`, `store.ts`).
- **Auto restart-and-continue after a first-time engine-CLI install (no dead-end).** When an agent's engine binary (OpenCode/Crush/pi.dev/Codex/…) wasn't installed, the missing-CLI short-circuit ran the provider's installer in the PTY, then printed *"click restart & continue to launch the agent"* — but no such button exists for a not-yet-started agent, so the PTY just sat at `process exited (code 0)` and the agent dead-ended. Now, on a **clean install exit**, the PTY-exit handler auto restart-and-continues: it re-runs the *same* spawn into the *same* pty/window (carrying a `noAutoInstall` flag) so the freshly-installed CLI launches with no user click, and the renderer re-arms that terminal in place (clears the "process exited" line, re-enables input) via a new `pty:relaunch` signal. Provider-agnostic (every engine's installer path) and idempotent by construction — `noAutoInstall` guarantees the installer can never fire twice, and providers with no bundled installer (manual-hint-only) are never armed for relaunch. The install banner copy is now honest ("Installed — launching the agent…") (`src/main/index.ts`, `src/main/pty.ts`, `src/preload/index.ts`, `src/renderer/src/components/terminalPool.ts`).

## [0.3.0] — 2026-06-21

A platform release: the floor stops being Claude-shaped. **Selectable agent engines** make
every hire — and Michael himself — a pluggable engine (Claude Code / Antigravity / Codex /
local providers), each with its own **per-hire skills + MCP catalog** behind a consent UI. A
new **integrations registry + loopback secret broker** turns "connect a service" into a
write-only, registry-driven Settings flow. Michael can now **spawn an ephemeral worker straight
from Slack** — reply, then tear it down safely with worktree GC and token caps — surfaced in a
new **Workers tab**. Plus **temporal date-range skills** and a **worker capability catalog**, a
**Provider / Hive picker** in onboarding and add-agent, the **Agent Gallery** (the rebranded
Hiring Fair) with **six off-the-shelf hires**, feature-aware onboarding, and wake-reliability
hardening. Everything from v0.2.8 and earlier is included.

### Added
- **Selectable agent engines + per-hire capabilities.** A new engine abstraction (`agentProvider` + an `mcpCatalog`, mirrored across a 3-file config) makes the runtime behind each agent *pluggable* — Claude Code, Antigravity, Codex, or a **local provider** (a claw/qwen backend proxy bridge with default-MCP merge). Each hire carries its own **manifest** of allowed skills + MCP servers (a default-deny allowlist over the catalog), with **bundled skills** shipped via Electron `extraResources` (`resources/skills` → `<resources>/skills`) and a **consent UI** that surfaces every skill/MCP a hire wants before it can use it — untrusted hire input is reviewed, never auto-granted.
- **Swappable Michael (god) engine.** The orchestrator is no longer hard-wired to one CLI: `useHive` gains an engine-spawn path, Onboarding gains an **engine picker** for Michael, and a **change-engine flow** lets you re-home the god orchestrator onto a different engine without rebuilding the floor.
- **Integrations registry + loopback secret broker.** A declarative **integrations registry** (`src/shared/integrations.ts`) plus a **loopback secret broker** (`src/main/integrationBroker.ts`): secrets are **write-only** (set once, never read back into the renderer) and reached only through the broker over loopback. A **registry-driven Settings UI** (`IntegrationsRegistry`) renders each integration's config form from the spec — conformed to registry spec v1 — and a first wave of **declarative templates** (the canonical schema + initial YC-style templates) ships in the registry. The `integrations:*` surface is exposed to the renderer through a dedicated preload bridge.
- **God-triggered ephemeral Slack worker loop.** Michael can now **spawn an isolated worker directly in response to a Slack request** — the worker does the work, posts its reply back into the thread, and is then **torn down safely**. Lifecycle hardening adds **worktree garbage collection**, **token-cap wiring** per spawned worker, and a **teardown-safety gate** that refuses to auto-discard a worker's *unintegrated* work. The `pty:spawn` IPC handler was refactored into a reusable `spawnAgentCore` that underpins worker spawning, and a new **Workers tab** surfaces live ephemeral workers in the UI.
- **Temporal date-range skills + worker capability catalog.** A family of date-range skills (`today` / `yesterday` / `thisWeek` / `lastWeek` / `thisMonth` / `thisQuarter` / `thisYear` / `lastMonth` / `lastQuarter` / `lastYear` / `last7Days` / `last30Days` … plus an arbitrary-range `temporal` resolver backed by `temporal/when.mjs`) resolve a named window to concrete ISO dates without hand-math. A **worker capability catalog** lets each spawned worker read exactly which skills and brokered integrations it has and how to call them.
- **Provider / Hive picker UI.** A new `HivePicker` component plus a `ProviderLogo` set (real provider logos) appear in **onboarding** and the **add-agent** flow, so choosing the engine/provider for a hire is a first-class, visual step instead of a free-text command.
- **Agent Gallery + six off-the-shelf hires.** The community gallery is rebranded from *The Hiring Fair* to the **Agent Gallery**, and ships **six ready-made, off-the-shelf hires** you can browse, review, and spawn.
- **Feature-aware onboarding + a permissions & reliability step.** First-run onboarding now adapts to the features you have available and adds an explicit permissions & reliability step.
- **Visible engine-CLI installer.** When the engine binary for a chosen provider is missing, the installer now runs **visibly** instead of failing silently, so a first-time setup self-heals.

### Changed
- **The Hiring Fair → Agent Gallery.** The gallery is renamed throughout (landing page, in-app links, copy) to *Agent Gallery*; existing hire links and the `/hires/` path continue to work.
- **Add-Agent config IA rework + Command Center UX fixes.** The Add-Agent modal's configuration is reorganized around the new engine/capability model, with assorted Command Center UX cleanups.
- **VDE prototype (experimental).** An experimental Virtual Desktop Environment prototype lands behind the scenes, with a Groq chat-completion module (`src/main/groq.ts`) powering its AI assist.

### Fixed
- **Orchestrator delegates opportunistically to existing agents.** Michael now checks the live roster (active agents in `registry.json` + their state in `fleet.json`) before spawning, and prefers routing a task to an existing agent that already fits — above all when the request names one ("ask Pam…", "have Jim…") — instead of reflexively creating a new agent; he only spawns a fresh one when no existing agent is a sensible fit, and says that he checked. Encoded in both the floor orchestrator prompt and the Slack autonomous-request protocol (`src/main/hive.ts`, `src/main/index.ts`).
- **Auto-revive wedged terminals on wake.** A terminal that wedged while the machine slept is now detected and auto-revived when the machine wakes, instead of sitting dead until manually restarted.
- **Catch up missed schedules on wake (power keep-alive hardening).** Scheduled missions whose fire time elapsed while the machine was asleep are now caught up on wake rather than silently skipped (verified by `scripts/verify-keepalive-catchup.mjs`).
- **Worker stale-done guard.** A worker is now released only on a `done` authored *after* it was spawned, so a stale `done` from a prior life can no longer prematurely release or tear down a live worker.
- **Floor: "add agent" button stays on one line.** The add-agent button no longer wraps as the roster fills.
- **Voice button disabled with a tooltip when the Groq key is missing**, instead of failing on click.

### Security
- **Confined the `integrations:test` probe path.** The connectivity-test path for integrations is now constrained so it can't be turned into a secret-exfiltration or SSRF primitive — a brokered, bounded probe rather than an arbitrary outbound request driven by registry/secret input.

## [0.2.8] — 2026-06-15

A feature release: **shareable hires** — package a role-configured agent as a portable
manifest, share it as a file or host it in a gallery, and import it into any office with one
click. Plus **The Hiring Fair**, a community gallery of ready-made roles, and a hardened,
untrusted-input import pipeline.

### Added
- **Shareable hires (#70, #71).** A portable `munder-difflin/hire@1` JSON manifest describing a role-configured agent — name, sprite, provider, model, command flags, goal, capability tags, token budget. Two import paths, one pipeline: a `munderdifflin://hire?src=<https-manifest-url>` deep link (fetched and validated in the main process, queued, then pulled by the renderer on mount) and an *import hire…* button in the Add-Agent modal that reads a local manifest file. Either way the manifest only **pre-fills** the Add-Agent modal behind an "imported" banner; spawning stays an explicit human click — import never auto-spawns. Protocol registration ships for all three platforms (macOS `open-url`, Windows/Linux single-instance lock + cold-start argv forwarding), and packaged builds register the scheme via `electron-builder.yml`.
- **The Hiring Fair — community gallery** (`docs/hires/`, static, no build step, formerly served by the upstream GitHub Pages setup). Seed roles drawn from the cast (Pam writes docs, Dwight enforces QA, Jim reviews PRs, Creed audits security, Angela audits the office's own token spend, Stanley does the migrations nobody wants), each with a Claude Code / Antigravity / Codex provider toggle (per-provider variants generated from one base manifest), function filters matching the landing page, and a client-side validator identical to the app's alongside a JSON schema (`docs/hires/spec/`). Model suggestions are data-driven (`docs/hires/models.json`), so new models are a one-line update.

### Security
- **A hire manifest is untrusted input — defense in depth.** No auto-spawn and no executable field: `provider: "custom"` is rejected and the binary always comes from the user's local provider preset. Embedded CLI flags are gated by a **default-deny allowlist** (`SAFE_FLAG_NAMES`) — only known-harmless flags pass, nothing system-prompt/settings-related — replacing an earlier denylist that drifted as each CLI added flags. `model` is constrained to a safe charset (`MODEL_RE`), and a command-line quoter neutralizes `cmd.exe` metacharacters (`& | ^ < > ( ) % !`) on **every** spawn path — closing a Windows command-injection class (PoC `"model":"x&calc"`). The manifest fetch is https-only, manual-redirect with per-hop re-validation (kills redirect SSRF into `127.0.0.1` / `169.254.169.254`, including an IPv6-bracket bypass), streamed with a 64 KB byte cap (no trusting `content-length`), a 10s timeout, and ≤5 hops. The dependency-free validator (`src/shared/hire.ts`) is shared by the main process, the renderer, the gallery (`docs/hires/validator.js`), and the JSON schema, so all four stay in sync.

## [0.2.7] — 2026-06-13

A feature release: talk to your agents with your voice, an opt-in enterprise Knowledge
Graph, multi-window "floors", a richer message composer with file/image attachments, the
groundwork for TV-show office themes, and a redesigned landing page — plus composer and
fullscreen polish.

### Added
- **Free Flow voice dictation → message queue (now on by default).** Hold Option to talk; your speech is transcribed by Groq Whisper (`whisper-large-v3-turbo`) straight into the message composer. Gated on a Groq API key, which is encrypted at rest.
- **Enterprise Knowledge Graph v1 (now on by default).** A multimodal store of your own documents / policies / business context, with a CLI agents can query for ranked passages and full documents — so company-specific facts come from your data instead of guesses.
- **Multi-window "floors" (now on by default).** Open isolated office windows, each with its own set of agents and per-PTY routing.
- **Rich message composer — file & image attachments.** Attach files/images (via a "files" button or paste-to-attach), shown as removable chips above a taller, resizable input; you can send with attachments alone.
- **Restore agent sessions across restart, with Restart & Continue (#78).** Agents reattach their prior Claude conversation after an app restart: Michael resumes his session (the orientation prompt is skipped on a genuine resume), and a restored worker re-enters its *existing* worktree instead of re-isolating, so uncommitted work isn't lost. The recorded session transcript is seeded into the target cwd before `--resume` attaches (and `--resume` is only used when the transcript is actually present, so there are no broken resumes against a missing id), and the pooled terminal soft-resets in place — staying live and typeable across a model change or respawn, redrawn at its real fit-derived grid. A per-agent **Restart & Continue** button respawns the session on the same model with resume to redraw a garbled terminal, and Add Agent gains a "resume session" field that reattaches by session id (auto-filling the folder, falling back to a fresh session if the id isn't found).
- **Drag a file onto a terminal to inject its path (#79).** Dropping a file (an image, etc.) onto an agent's terminal now writes its absolute, shell-escaped path into the session — so Claude Code detects the image path in the prompt and attaches it — instead of Electron navigating to the dropped `file://` URL. Backed by `webUtils.getPathForFile` exposed from preload (Electron 32 removed `File.path`); only file drags are intercepted, so text/selection drags still fall through to xterm.
- **TV-show office themes — infrastructure (behind a flag, off by default).** A theme abstraction (`ThemeConfig` + registry/loader), a Settings theme picker with a destructive switch-flow, and the first themed map (Brooklyn-99 precinct). Ships dark via the `tvShowOffices` flag while the remaining maps land.
- **Live GitHub star count** next to the Star buttons on the landing page.

### Changed
- **Composer redesign.** A full-width input above a single tidy control bar (Delegate · Attach · voice · Send) — no dead space from a stacked side column.
- **Landing page redesign.** Bento layout for the #features and #why sections with new SVG illustrations; the #claude section refreshed for v0.2.7.

### Fixed
- **Fullscreen tab bar no longer clipped.** The fullscreen terminal's tab bar is un-clipped.
- **Slack double-ack (#).** A single Slack message delivered as both `app_mention` and `message.*` is now de-duplicated by `channel:ts`, so it's handled exactly once.

## [0.2.6] — 2026-06-10

A polish + reliability patch: the agent terminal renders correctly the moment it opens,
`npm run dev` no longer crashes on a missing sidecar, a Windows ConPTY crash is guarded,
the wall clock becomes a clickable closing-time control, the ASK ME board reads in the
memory font, and the Slack file download is host-pinned.

### Added
- **The office clock is interactive (#64).** The clock on the wall reads the real time, and clicking it opens the closing-time (graceful shutdown) flow.

### Fixed
- **Terminal no longer renders oversized/clipped when an agent boots.** xterm used to fit before its container had a real size and cached the character-cell metrics from before the web font (VT323) loaded, so the welcome banner overflowed and was clipped until you manually resized. The view now waits for a real size, re-measures and re-rasters the WebGL glyph atlas after the font loads, and lets the `ResizeObserver` drive the first fit — so it fits immediately on boot.
- **`npm run dev` no longer crashes on the missing Slack-trigger sidecar (#67).** The `.cjs` sidecar copy now runs as a vite `writeBundle` plugin, so both `dev` and `build` emit `out/main/slack-trigger.cjs` from one place. (v0.2.5 fixed only the packaged-build path, so a fresh clone's `npm run dev` still died at boot.)
- **Windows: node-pty ConPTY `AttachConsole` crash guarded (#65).** Companion to the Antigravity provider work — the main process no longer crashes when ConPTY fails to attach a console.
- **ASK ME reads in the memory font (#63).** The ASK ME board now uses VT323 instead of the chunky Pixelify Sans, matching the rest of the memory surfaces.

### Security
- **`downloadSlackFile()` host-pinned to Slack.** The Slack bot token is now only ever sent to `slack.com` / `*.slack.com` hosts — a defense-in-depth guard before the `Authorization: Bearer` header is attached (the URL is already Slack-issued + HMAC-verified, so this hardens against a future redirect/parsing change).

## [0.2.5] — 2026-06-10

A reliability + reach patch: a Windows-terminal regression fix, an agent-lifecycle
cleanup that ends the breaker inbox-flood, Slack requests that actually reply with
substance, a delegate toggle, six new tutorials/blogs, and an enriched landing diagram.

### Added
- **Delegate-to-agents toggle.** A toggle switch above the Send button in the god orchestrator's composer prepends a delegation instruction so a request fans out to available agents (and is handled one-by-one if none are free). God-only, default off.
- **AUTONOMOUS REQUEST PROTOCOL for Slack-origin requests.** Inbound Slack requests now run fully autonomously: god routes the request to the most-relevant agent, that agent does the work and **posts its substantive result back into the Slack thread itself**, then reports to god. It pauses only for high-severity actions (pushing to main, spawning infrastructure/paid services, deleting files it didn't create), and any decision it needs is asked as a numbered-options reply in the thread and correlated back by `thread_ts`.
- **Six new tutorials & blog posts** — webhook setup, the full Slack setup, deploying an automated PR-reviewer agent, deploying a blog-writer agent, why CLI agents are so powerful (and how the hive cuts token use), and why a mixed-capability swarm beats a clone army.
- **Enriched "how it works" landing diagram** — Slack / Webhook / Schedule triggers feeding the orchestrator, plus a band showing each agent in its own isolated local git worktree.

### Fixed
- **Windows agent terminals no longer die on Program-Files installs (#55).** `cmd.exe` is now invoked with a properly double-quoted command line (`/d /s /c`), so a Claude/node path containing a space (e.g. `C:\Program Files\…`) launches instead of splitting on the space.
- **Orphaned-agent lifecycle cluster (#56/#57/#58).** A stale agent entry with no live terminal no longer (a) re-writes a frozen cost-ledger row every ~30s, (b) trips the circuit breaker into an unclearable inbox-flood to the orchestrator, or (c) lingers un-archived — a startup migration archives no-PTY entries and the breaker now skips assistant/orphaned shells.
- **Slack replies are real answers, not empty confirmations.** Worker agents post the actual outcome into the thread; the orchestrator's auto-summary is now a fallback that never posts a bare "✅" with no content and skips threads already answered directly.

### Removed
- **Reverted the unfinished compact-protocol feature** — it was only half-wired (main-side committed, renderer-side unfinished) and broke the web typecheck. It will return fully wired in a later release.

## [0.2.4] — 2026-06-09

A multi-provider patch: Codex graduates to **full hive parity** via a native
lifecycle-hook bridge, the god orchestrator opens to its terminal by default, and a
handful of resilience fixes land.

### Added
- **Codex lifecycle-hook bridge — full hive parity.** Codex now joins the hive as a first-class, hive-aware provider: a native lifecycle-hook bridge maps Codex's events into the existing hook pipeline (live status + inbox-drain + outbox routing), and agy/codex dispatch is unified behind one path. Verified running hive-aware in bypass-permissions mode. (#47, #54)
- **Codex hook discovery via `config.toml [hooks]`.** The bridge registers through Codex's `config.toml [hooks]` surface rather than a bare `hooks.json`, matching how Codex actually discovers lifecycle hooks.

### Changed
- **God orchestrator opens to the Terminal sidebar by default.** Selecting the god agent no longer reopens a stale "ASK ME" tab — a leftover command-center tab request is cleared on select, so the panel mounts to its terminal default. The ASK ME tab is still one click away.
- **Landing + blog refreshed for multi-provider.** The landing page now presents Claude Code, Antigravity (Gemini), and OpenAI Codex as equal first-class providers (with a one-line mobile-friendly badge), and a grand v0.2.4 launch post + technical walkthrough replace the v0.2.3 posts.

### Fixed
- **Slack/webhook tunnel no longer crashes at load.** `tunnelmole` is ESM-only; a static `import` in the CommonJS-bundled Electron main process threw `ERR_REQUIRE_ESM`. It's now loaded via a dynamic `import()` inside `openTunnel()`, so the public ingress actually starts.
- **Heartbeat re-engages the god on an unread actionable inbox** — not only when the floor is quiet — so worker/human mail is drained promptly.
- **Slack done-summary stops retrying on terminal errors.** A permanently-failing post (e.g. the bot token missing `chat:write` → `missing_scope`) is now recorded and logged once instead of retrying every 5s and flooding the console; transient errors still retry.

## [0.2.3] — 2026-06-09

A multi-provider release: the floor is no longer Claude-only. Antigravity (Gemini)
and Codex agents become first-class hive participants, schedules get their own tab,
and the Slack / webhook ingress is moved off the flaky public tunnel.

### Added
- **First-class Antigravity (Gemini / `agy`) provider.** A worker can now run the Antigravity CLI as a full hive participant. Because `agy` has no Claude-style `--append-system-prompt`/`--settings` hooks, the hive identity + protocol ride in as the session's initial prompt, and a native `agy-hook` bridge normalizes Antigravity's lifecycle events into the existing hook pipeline so a Gemini worker gets the same live status + inbox-drain as Claude — on the subscription, no API key. (#54)
- **Schedules tab.** Recurring auto-dispatched missions (and the adaptive heartbeat) get their own Command-Center tab instead of an inline section. (#50)
- **Terminal work-order handoff for hookless providers.** A provider with no inbox-drain path now receives hive mail as a `WORK ORDER FROM HIVE` typed into its terminal, falling back to a god-bounce only if the renderer is unavailable. (#53)

### Fixed
- **Codex agents now follow the hive protocol and message back.** Codex spawned without the hive protocol or any hook, so it never read its inbox or wrote its outbox. Codex is now a non-hive-aware-but-inbox-capable provider: the protocol is injected as its initial (positional) prompt, its outbox is drained provider-agnostically by the router, and inbox mail reaches it via the renderer's idle inbox-wake nudge. Codex and Antigravity coexist in the provider union. (#47, #54)
- **Slack + webhook public URL no longer silently breaks.** The ingress used `localtunnel`/loca.lt, which now serves a browser interstitial that fails Slack's `url_verification` POST and breaks saved webhook URLs. Both `slack.ts` and `webhook.ts` now use **tunnelmole** (MIT, POSTs pass straight through), and a failed tunnel surfaces a real error instead of a silent "started" with no URL.

## [0.2.2] — 2026-06-07

A community polish release — almost entirely the work of @Gulum: a live context-window
gauge on every agent card, sharper terminals, correct Windows metering, and dispatch that
always routes through the god.

### Added
- **Live context-window gauge on each agent card.** A Claude Code statusLine pushes the session's exact token count and real context-window size after every response, so each agent card shows a precise live fuel gauge drawn from Claude Code itself instead of a transcript estimate. The gauge also zeroes the instant you send `/clear`, rather than briefly showing the previous session's full bar until the next response. (Thanks @Gulum — #12, closes #11.)
- **Per-session terminal theme toggle + Unicode 11 emoji widths.** Each terminal session can now switch its Claude theme independently, and emoji column widths follow Unicode 11 so wide glyphs stop nudging the cursor out of alignment. (The WebGL renderer, copy/paste, and `minimumContrastRatio` from v0.2.0 are kept as-is.) (Thanks @Gulum — #26.)
- **All human dispatch flows through the god.** Every Command Center dispatch now mails the god (`Task from the human`) instead of writing straight into a worker's inbox; the worker dropdown becomes a **suggested owner** (Michael still decides), so nothing skips the orchestrator. (Thanks @Gulum — #45, fixes #44.)
- **Dedicated context-window row on the monitor tab.** The Floor monitor's cumulative budget bar was being misread as a per-agent context gauge; a separate `ctx` context-window row now sits alongside it, so the live context window and the cumulative budget aren't confused. (Thanks @Gulum — #46.)

### Fixed
- **Windows usage meter no longer reads 0/0.** The transcript reconciler built the per-project directory name with the POSIX rule, but Claude Code on Windows encodes *every* non-alphanumeric character (including the drive colon), so the meter never found the transcript and always read 0 tokens / $0.00. (Thanks @Gulum — #34, fixes #10.)
- **Send-only assistant mail no longer black-holes.** Direct mail to the send-only prep assistant landed in an inbox nothing reads; the router now bounces it to the god (subject prefixed `[bounced …]`) instead of dropping it. (Thanks @Gulum — #33, fixes #32.)
- **Boot banner no longer stacks in scrollback.** `tryFit()` fired `resizePty` on every fit even when the dimensions were unchanged; redundant resizes are now skipped, so the boot banner stops re-stacking in the terminal history. (Thanks @Gulum — #8.)
- **Visible text-select cursor on the cream theme.** The hovering I-beam (an OS cursor that CSS color hints can't touch, drawn white by several Windows schemes) is now an inked I-beam with a halo, so it stays visible over the light terminal. (Thanks @Gulum — #39.)

### Acknowledgements
This release is almost entirely the work of @Gulum — thank you. Maintained by @chaitanyagiri.

## [0.2.1] — 2026-06-07

A small follow-up to v0.2.0 that makes the scheduler considerate of agents that are mid-task.

### Changed
- **Scheduled auto-compaction is queued, not forced.** The hourly ops-standup's terminal compaction is now enqueued per agent and delivered only when that agent is idle (deduped — at most one `/compact` pending at a time), so it compacts *between* steps instead of jamming a working terminal mid-step. The standup prompt now asks each agent to summarise its current task and next step, then resume from the same point after compacting.
- **Heartbeat is inbox-driven.** The floor heartbeat (`reengageGod`) no longer types directly into Michael's terminal; it drops its digest in his inbox, which the busy-aware inbox-wake delivers once he's idle.

### Docs
- Expanded the README roadmap (chat integrations, pluggable agent CLIs, realtime Michael).

## [0.2.0] — 2026-06-07

The observability and control release. v0.2.0 makes the fleet visible and keeps it in check — and it's a community release in the most literal sense: most of the work below came from external contributors. Huge thanks to everyone credited.

### Added
- **Command Center overhaul.** Michael's control surface was reworked into the place you actually run the floor from — the roster, dispatch, schedules, memory, and activity views now carry the new live signals (token budgets, telemetry, breaker state) without becoming a wall of numbers.
- **Per-agent token budgets + live fleet monitoring.** Every agent carries a token budget, and the floor monitors consumption live so a single agent can't quietly run the bill up.
- **Live OTel telemetry collector + per-model cost.** A built-in OpenTelemetry collector and a `UsageProvider` seam feed real usage in, with per-model cost attribution (interim transcript-backed stub behind the seam to start).
- **Fleet grid + per-agent tool-span waterfall.** A live grid of the whole fleet, plus a per-agent tool-span waterfall that shows what an agent spent its turn doing — which tool calls ran, in what order, for how long.
- **Agent-card context-window gauge.** The agent card's progress bar is repurposed into a context-window gauge so you can see at a glance how close each agent is to filling its context. (Thanks @Gulum — #12.)
- **Circuit breaker.** A steer → constrain → stop ladder plus a cost/runaway guard, fed by hook signals (repeated identical tool calls), an `onApiError` seam for error-storm trips, and budget config.
- **Scheduler heartbeat.** A heartbeat beat tracks each agent's last output (quiet/idle signals), enforces circuit-breaker policy, and adds spawn guardrails; the SCHEDULES view shows the heartbeat row plus last-fired / next-fired times. (Thanks @albozes — #2.)
- **Human-in-the-loop, mid-run.** A HITL gate, mid-run steer, and graceful stop all delivered through hook returns — approve, redirect, or cleanly halt an agent mid-turn instead of yanking it.
- **Durable SQLite persistence (Phase A).** A SQLite durable store persists window bounds and history, alongside a persisted `session_id` and a durable cost ledger (`cost-ledger.jsonl`) so cost and provenance survive restarts.
- **MemoryReflector — memory condensation.** The janitor's missing condense half: a reflector that condenses memory instead of only mining it, keeping the semantic store lean.
- **Configurable hive/memory home folder.** Point the hive and memory home at a folder of your choosing, with a safe move that relocates existing data.
- **One-click "Restore team."** After a harness restart, a single click brings back the last session's workers — no more re-adding agents one by one. (Thanks @Gulum — #16.)
- **Delete scheduled missions.** Scheduled missions now have a delete button. (Thanks @Gulum — #9.)
- **New avatar states.** A compacting state (on `PreCompact`) and a looping state (when the breaker engages) so the floor reflects what the control layer is doing.

### Fixed
- **Terminal contrast + HiDPI legibility.** A `minimumContrastRatio` floor and a tuned light palette (including dual fg/bg-legible green/yellow) keep text legible on coloured backgrounds across both the new and legacy terminal views.
- **Crisp, readable floor text.** A HiDPI canvas, bold bubbles, and a walk-flicker fix sharpen office-floor text; thought-cloud text now stays 1:1 when the window shrinks. (Thanks @Gulum — #20.)
- **Terminal no longer jumps to the top of history on first scroll**, and the viewport dead zone is gone (re-sync routed through xterm, not the DOM). (Thanks @Gulum — #8.)
- **Windows: keep the hive running behind the lock screen.** The hive no longer freezes when Windows locks — keep-awake plus no throttling. (Thanks @Gulum — #18.)
- **Live agent statuses** and **composer-draft fixes** for the message-queue composer. (Thanks @Gulum — #7, #27, #28.)
- **Palace writer-lock serialization** and **Windows named-pipe + mempalace detection** so the hook server and semantic memory work on Windows. (Thanks @Xileck.)
- **Per-PTY input serialization** so the boot sequence can't jam mid-spawn; restored `+x` on the `node-pty` spawn-helper so agents can spawn.
- **GOD orchestration tabs** are now scrollable; the title-bar settings button is a clear gear chip.
- **Global `defaultModel` wins over role tier** (an explicit per-agent pick still wins); cost-ledger row is fully snake_case for a 1:1 SQLite migration (#4).

### Acknowledgements
Reported / requested by the community: @JLAD75 (Windows hive router / `hooks.sock` — #1), @billrehm (Windows GOD-spawn error 193 — #22), @darrensheffield (uv-not-installed assumption — #30; macOS Gatekeeper — #29), @pdurlej (first-class Codex CLI provider request — #21), @wild-gobatz (agents showing idle until clicked — #3). Maintained by @chaitanyagiri.

## [0.1.9] — 2026-06-06

### Added
- **Hourly ops standup.** A built-in scheduled mission (enabled by default) where the GOD orchestrator reviews every agent — who's doing what, whether tasks are on track, and whether agents are still running — and **compacts each terminal's context** on the same hourly cadence to keep agents lean. Toggle it in the Command Center; a one-time migration seeds it into existing installs (and won't re-add it once deleted).

### Fixed
- **Agents exited on their own at a "Bypass Permissions mode" prompt.** Agents spawn with `--permission-mode bypassPermissions`, which on a fresh machine shows a one-time interactive "WARNING: Bypass Permissions mode … 1. No, exit / 2. Yes, I accept" prompt the terminal couldn't answer, so the agent exited code 1 within seconds. The harness now idempotently pre-accepts Claude Code's dangerous-mode warning (`skipDangerousModePermissionPrompt` / `skipAutoPermissionPrompt`) and per-folder trust before each spawn.
- **Blog cards.** The colored thumbnail tile sat flush against each card's bold border; it's now inset with padding for breathing room (desktop + mobile).
- **Windows: hook server + semantic memory.** The hook server now binds a named pipe on Windows (where Node IPC isn't a filesystem socket), and `mempalace` is detected via `where` + the standard `.exe` install locations so semantic memory works on Windows. POSIX behavior unchanged. (Thanks @Xileck — #4.)
- **Palace mining writer-lock collisions.** Mining is now serialized — a single writer at a time with a re-entrancy guard — fixing "palace is held by PID …" failures when multiple agents mined concurrently. (Thanks @Xileck — #5.)
- **MemPalace index noise.** Each agent's `.gitignore` is ensured before mining so `settings.json`, the cursor file, and raw inbox/outbox message JSON stay out of the semantic index — keeping recall and wake-up focused on real memory.

## [0.1.8] — 2026-06-05

### Fixed
- **Windows agent spawn.** Launching an agent on Windows failed with `cannot create process, error code: 2` (ENOENT) because binary and PATH resolution were Unix-only (`SHELL`/`/bin/zsh`, `-ilc`, `which`, and Unix-only fallback paths). Windows now resolves `claude` via `where`, checks the standard Windows install locations (`%APPDATA%\npm\claude.cmd`, `%LOCALAPPDATA%\Programs\claude`, `%USERPROFILE%\.claude\local`), uses the process `PATH` directly (no login-shell probe), and recognizes Windows-style (`\`) absolute paths. macOS and Linux resolution is unchanged; the Unix fallbacks now also include `~/.volta/bin`.

## [0.1.7] — 2026-06-04

### Added
- **Slack → Michael's queue.** A new Slack integration (Settings → Slack) pipes a channel's messages straight into Michael's message queue — paste a message in Slack and it lands in his queue exactly as if you'd typed it. Off by default; every request is verified with your Slack signing secret (HMAC + 5-minute replay guard) before it's accepted, and a localtunnel exposes the local webhook for Slack's Event Subscriptions.

### Changed
- **Approvals are now native.** The in-app approvals queue/panel is removed in favor of native Claude Code human-in-the-loop prompts. A `to:"human"` decision now reaches you through Michael's session and native permission prompts — approvable from your phone via `/remote-control` — and Michael boots straight into running the floor.

### Fixed
- The floating approvals panel could re-queue an item when you approved it (`resolveApproval` re-routed the message back into the queue). Moving to native HITL removes the panel and the bug.

## [0.1.6] — 2026-06-04

### Added
- **Per-agent git worktrees.** A 'Git isolation' toggle in Add Agent auto-provisions a dedicated worktree (`<harnessHome>/worktrees/<agentId>/`) on spawn and tears it down on kill. Agents on the same repo never collide on branches.
- **Task kanban with dependencies.** A Tasks tab in the Command Center renders a full kanban board (todo / doing / blocked / done). Each task carries an assignee, a `dependsOn[]` list, priority, and description — and persists in `hive/tasks.json` via a new `hive:writeTasks` IPC channel.
- **Scheduled missions.** A Schedules section in the Floor tab lets you define recurring auto-dispatch missions (label, interval, target agent, body). The main process fires each on a `setInterval`, stamps `lastFiredAt`, and persists the list in config.
- **Real token & cost telemetry.** The Activity tab reads `~/.claude/projects/` JSONL transcripts — the same files Claude Code writes — and displays actual input/output/cache token counts and estimated USD cost per agent per model. No more proxy tool-call counts.
- **Global hive text search.** Full-text search across `board.md`, `tasks.json`, and all agent `memory.md` files, available in the Memory tab alongside MemPalace semantic search.
- **Threaded chat.** A Messages tab in each agent's sidebar renders every hive message grouped by conversation with full reply chains and an inline reply form.
- **Memory graph.** A visual graph in the Command Center Memory tab maps agents and their knowledge relationships.
- **GitHub issue ingestion.** An Issues section in the Floor tab pulls open issues from any registered repo via `gh issue list` and lets you assign them to any agent with one click.
- **CI status watcher.** A CI Status section in the Activity tab polls `gh run list` for every registered repo and shows live pass/fail/in-progress status for GitHub Actions runs.
- **Desktop notifications.** Native OS notifications fire when an agent finishes a task or is waiting for your input. Toggle in Settings.
- **Agent archival.** Closing an agent's tab archives it (memory + history intact) rather than deleting it permanently.

### Fixed
- Scheduler now honors `lastFiredAt` on config reload — missions don't double-fire after a save.
- PTY lifecycle teardown runs on natural process exit as well as explicit kill, so worktrees are cleaned up reliably.
- Task IDs fall back to a stable UUID when the title is empty; `writeTasks` IPC validates its input.

## [0.1.5] — 2026-06-04

### Added
- **Dwight, Michael's prep assistant.** A persistent, visible assistant agent
  (Sonnet, 1M context) spawns on startup. A global **enrich** toggle routes
  Michael's queued prompts through Dwight first — he gathers repo context and
  rewrites the prompt, then forwards it to Michael through the hive; toggle it off
  and prompts go straight to Michael.
- **Michael's Command Center.** His sidebar becomes a control surface with
  Terminal, Floor (agent roster + **per-agent model selector** with safe restart,
  a dispatch box, and working dirs), Memory (MemPalace search + per-agent memory),
  and Activity (live log feed + board + usage proxy), plus a copyable Claude
  command handbook.
- **Per-agent model selection** — a model picker in **Add Agent**, a shared model
  list, and a message-queue composer with the enrich toggle.
- **Getting-started tutorial** on the blog (canonical install + first-run walkthrough),
  with Blog/tutorial CTAs and a redesigned "How it works" section on the landing page.

### Fixed
- Agents no longer read **"idle" while still working** — a Stop blocked mid-turn now
  reports `blocked` so the UI keeps the agent in its working state.
- Long agent thought/tool labels now **word-wrap inside their cards** instead of
  overflowing the bubble horizontally (Pixi word-wrap with a raw-length cap so a
  pathological string can't grow a runaway-tall card).
- Switching agent terminals now lands at the **latest output**, while resizes
  preserve scroll position; the idle action label no longer echoes the "idle" badge.

## [0.1.4] — 2026-06-04

### Added
- **Signed macOS builds.** The app now ships with a hardened-runtime Developer ID
  signature (notarization is attempted in CI and stapled when it succeeds; the build is
  best-effort, so a notarization hiccup never blocks a release). Because macOS binds a
  folder-access (TCC) grant to a stable code signature, you're now prompted for
  Documents/Desktop/Downloads access **once** instead of on every agent action.
  Usage-description strings explain each prompt. Signing/notarization run in CI only
  when Apple credentials are present, so contributor builds stay unsigned and green.
- **Blog** — an Eleventy-generated static blog
  sharing the landing page's neo-brutalist design system, seeded with the first posts
  on long-term memory, multi-agent harnesses, and MemPalace, plus tag/topic indexes and
  an RSS feed.
- **On-site SEO/AEO metadata** — JSON-LD, `robots.txt`, a root `sitemap.xml`, and richer
  link-unfurl/meta tags across the site.

## [0.1.3] — 2026-06-01

### Added
- **Settings panel** (title-bar gear) with a **Reset & start over** action that wipes
  Michael's memories, the entire hive (every agent, message, task, and the board), and
  the semantic-memory palace, then relaunches the app into onboarding.
- Boot loader ("clocking in") shown while the GOD agent initializes, so returning users
  no longer see the empty "add agent" screen during startup.

### Fixed
- Crash dialog on quit caused by sending IPC to an already-destroyed window during
  teardown; all renderer sends are now destroyed-safe and shutdown steps are best-effort.
- Michael no longer marches to the door flagged "needs you" right after finishing a turn —
  idle "waiting for input" notifications now let him linger at his desk instead of
  escalating as a blocked/needs-action state.

## [Brand & rename]

### Added
- Brand identity: **Munder Difflin** — logo (`docs/logo.svg`), square mark
  (`docs/logo-mark.svg`), and hero banner (`docs/banner.svg`).
- Landing page at `docs/index.html` (GitHub Pages–ready).
- In-app branding: window title, boot screen, title-bar `MD` badge, and fullscreen
  header captions.
- Open-source community files: `SECURITY.md`, `CHANGELOG.md`, issue/PR templates, and a
  CI workflow.

### Changed
- Renamed the project from *Claude Terminal Harness* to **Munder Difflin** across the
  README, docs (`SPEC.md`, `DESIGN.md`, `HIVE.md`), `package.json`, and the app UI.

## [0.1.0] — 2026

Initial working prototype.

### Added
- Electron + React + TypeScript shell (electron-vite).
- Real terminals via `node-pty`, rendered with xterm.js; multi-agent spawn/write/
  resize/kill over typed IPC (`window.cth`).
- Pixi.js office floor: Tiled map, camera, recolored cast, pathfinding, seat assignment,
  tool bubbles, and message envelopes.
- The hive: on-disk multi-agent layer (`hive.ts`), hook server + `cth-hook` shim and
  `Stop`-loop (`hooks.ts`), and a semantic memory layer (`memory.ts`).
- GOD orchestrator agent, approvals queue, and memory search panel.
- Sandboxed file browser + CodeMirror editor and a git tab (status, log, branches,
  commit graph).
- Onboarding wizard, safe-quit guard, and a tokenized SNES/Animal-Crossing design
  system.

[0.1.0]: https://github.com/HarnessMD/munder-difflin/releases/tag/v0.1.0
