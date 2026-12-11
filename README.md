# PS4Search

A modern web browser for **jailbroken PS4 consoles** (homebrew), as an installable
`PS4Search.pkg`. It replaces the system browser's old WebKit with **Mozilla's Gecko
engine** (current SpiderMonkey JavaScript), adds HLS/DASH streaming support, and allows
**20 tabs** where the native browser allows 6, while keeping memory use low.

PS4Search is built on [OrbisFox](https://github.com/Wkrotik/OrbisFox), an open-source PS4
port of Gecko (MIT/MPL), pinned at v0.69-alpha. This repository holds the PS4Search
changes as a patch on that engine, plus build tooling and on-console test pages.
It is an **alpha**. It is not affiliated with Mozilla, Sony or the OrbisFox authors.

## What works, and what can't

| Goal | Status in PS4Search |
| --- | --- |
| Modern JavaScript (ES2015–ES2024+), modules, async/await, workers, fetch, IndexedDB | **Yes.** Current SpiderMonkey. Runs on the **interpreter only**: PS4 firmware denies homebrew JIT memory, so heavy sites are slow. |
| HTML5 `<video>`/`<audio>`, HTML5 Video API | **Yes** |
| Media Source Extensions (MSE) | **Yes**, backed by real FFmpeg decoders |
| H.264 / AAC (also VP9, Opus, VP8, Vorbis, FLAC, MP3) | **Yes**, software decoding |
| HLS | **Yes, through MSE.** Sites that ship hls.js, video.js or Shaka just work. For plain `<video src="….m3u8">`, PS4Search attaches its bundled hls.js. |
| MPEG-DASH | **Yes, through MSE.** Site players such as dash.js and Shaka work. Plain `<video src="….mpd">` gets PS4Search's bundled dash.js. |
| Fullscreen playback | **Yes.** Fullscreen API, with controller controls: Triangle play/pause, L1/R1 seek 10 s, plus an on-screen display of the play state and position. They work on embedded players (iframes) too. |
| JavaScript video players (video.js, Shaka, hls.js, Plyr, JW Player) | Expected to work through MSE. See `testpages/players.html`. |
| EME / DRM (Widevine, PlayReady, FairPlay) | **Not possible.** No licensed Widevine CDM exists for PS4/FreeBSD, and Sony's PlayReady is a private system library. Netflix, Disney+, Prime Video and Spotify will not play. |
| EME ClearKey (`org.w3.clearkey`) | **Yes.** Gecko's own ClearKey module needs a plugin process, which this single-process build can't start. So PS4Search implements the EME API in page script and decrypts Common Encryption (`cenc`, AES-128-CTR) fragmented MP4 before it reaches MSE. It uses WebCrypto on HTTPS pages and software AES elsewhere. It works with dash.js and Shaka ClearKey streams. `cbcs` (common in HLS) is refused with a clear error. |
| 20 tabs | **Yes.** Up to 20 open tabs. At most 3 are *loaded* at once (configurable 1–3). Other tabs are suspended and reload when selected, at the same scroll position and (0.4.0) with their Back and Forward pages. |
| Low memory use | Lean Gecko cache prefs and no back/forward page cache. Tabs are suspended LRU-first. On low memory, PS4Search drops to one loaded tab and runs a shrinking GC. Since 0.3.5 the script heap is capped and the cleanup also starts when that budget runs low, so a heavy page gets an out-of-memory error instead of draining the console's memory. 0.3.7 lowers it further: script heap 384 MB (at most 448 MB of the PS4's direct memory), decoded-image cache 32 MB, two loaded tabs by default (three in Settings), at most 48 network connections (4 per site) and no fixed 1 MB socket buffer, so less is held in the PS4's kernel. After a run that did not exit normally, restored tabs stay unloaded until you select one, so a page that crashes cannot crash PS4Search again at every start. The built-in ad and tracker blocker keeps a lot of third-party script out of pages. |
| Live streams (YouTube/Twitch live), WebSockets | Known OrbisFox problems, inherited. They may not work yet. |
| WebGL, WebAssembly | Off (no GPU path, no JIT). |

### PS4Search features beyond the native browser

**New in 0.5.0** (checked with host tests and a desktop preview; not yet confirmed on a console):

- **Search**: suggestions while you type (open tabs, bookmarks and history first, then completions
  from your search engine; off in Settings › Search, never sent from private tabs), Brave and
  YouTube engines, your own search engine (`%s` address), and filters in the Library and All tabs.
- **Tabs**: pin (stays first and comes back at every start), duplicate, mute, unload, move and
  close the others from All tabs (Square on a tab). Tabs not used for a while unload by themselves.
- **Page tools** (Options › Page Tools): reader view, a QR code of the address for a phone,
  translate, desktop or mobile site for one tab, scripts off for one site, clear one site's data,
  and download the picture under the pointer or use it as the Home background.
- **Downloads**: pause and continue, a waiting line beyond three, unfinished downloads survive
  closing PS4Search, save to a USB drive (first port), free space shown, and pictures, videos,
  music and text files open from Downloads.
- **Personalization**: eight themes, your own accent colour, larger text, nine Home backgrounds
  including your own picture, a Home title, a small or large clock with 12/24-hour time and a
  time zone, shortcuts on Home, scrolling speed, and accented letters on the keyboard (L3 twice).
- **Memory and speed**: a memory readout with Free memory now, and switches for pictures, website
  fonts, autoplay and scripts.
- **Privacy**: HTTPS first, cookie isolation or blocking third-party cookies, clear the cache only,
  clear data at every start, and location, notification, camera and microphone requests refused.
- **Easier to use**: the D-pad moves in the direction pressed, failed pages show a clear card
  with Try again, and Home shows what is new after an update.
- **Make it yours** (0.4.0, Settings › Appearance): four themes (Deep blue, Black, Graphite,
  Light) and eight accent colours for PS4Search's own interface, including the selection marks
  the toolbar draws. Home has four backgrounds, a clock, and switches for the clock and the
  Recently visited tiles. Websites are not recoloured.
- **Private tabs** (0.4.0, Options › New Private Tab): a private tab has its own cookie jar, site
  storage and cache partition (a Gecko container). Its pages are not added to history, recently
  closed tabs or the saved session, and their addresses are not written to the log or the crash
  record. When the last private tab closes, the container's cookies and site data are deleted;
  if PS4Search crashes first, they are deleted at the next start. Downloads and bookmarks you
  make there are kept. A private tab does not hide your browsing from your network or from the
  sites themselves.
- **Ad, pop-up and redirect blocker**, on by default: third-party requests to well-known
  advertising and tracking services are cancelled before they are sent, so pages load faster and
  use less memory on the interpreter-only engine. The bundled list of about 250 services is joined
  by the public [StevenBlack/hosts](https://github.com/StevenBlack/hosts) ad and malware list
  (about 80,000 hosts), downloaded weekly to `/data/PS4Search/blocklist.txt`. Pop-ups that are
  not the link you clicked are refused, and so are pages that send the tab to an ad site (script
  redirects, hidden full-page ad links, pop-unders); addresses you type are never blocked. Site
  information (the lock) shows how many requests were blocked and can turn blocking off for one
  site, which also allows its pop-ups; Settings › Privacy turns it off everywhere. Ads a site
  serves from its own domain (YouTube's, for example) are not blocked. Settings › Privacy shows
  the size and age of the list and how many requests were blocked since start and in total
  (0.4.0); Home shows the total. `testpages/blocker.html` checks it on the console.
- **Downloads**: selecting a download link saves the file to the PS4 instead of showing an
  error. `.pkg` files go to `/data/pkg`, where GoldHEN's Package Installer lists them; other
  files go to `/data/PS4Search/Downloads`. Files a download site starts in a hidden frame or in a
  new tab count too (the empty tab closes again), and so do `.pkg` links a server mislabels.
  Gecko's native downloader writes the data straight to the file on a background thread (0.3.5;
  before, every chunk waited for the busy main thread and downloads stalled near 600 KB/s), so
  download speed is set by the connection, not by the interpreter-only engine. A download button at the top right of the
  toolbar shows the overall percentage, speed and a progress bar (its tooltip adds the time left),
  then Done or Failed until you open Downloads; it opens Library › Downloads, which lists speed and
  time left per file and can cancel a download or delete a saved file. Up to three downloads run
  at once. Big downloads survive a dropped connection (0.3.5): a failed or cut-short transfer, or
  one that receives nothing for a minute, is retried after a short pause and continues where the
  file ends (HTTP Range, checked against the file's ETag or date so two versions are never mixed).
  A file only counts as finished when it has the size the website announced. After six tries in a
  row that receive nothing, the download fails with the last error.
- **Searches that get past Google's robot check**: Google runs a heavy script before it shows
  results, which this interpreter-only engine cannot finish, so Google keeps showing "I'm not a
  robot". When that happens, PS4Search runs the same search on DuckDuckGo's lightweight
  results page and sends Google searches there for a week. Choosing another search engine in
  Settings avoids Google altogether.
- **Keyboard laid out and driven like the PS4's own** (0.3.6): a dark panel docked at the bottom
  with a white text box and rounded keys. Cross types, Square deletes (hold to repeat), Triangle
  is space, L1/R1 move the cursor, L2 is Shift (once for one capital, twice for caps lock), L3
  switches to symbols, R2 goes and Options is Done. Address fields get `.`, `/` and `.com` keys.
  Up/Down keep their column across the wide keys. The PS4 system keyboard is no longer used,
  because the console refuses to start its dialog service for this app (`dialog setup 0x80b8000e`,
  the same failure upstream OrbisFox saw); password fields hide what you type.
- **Address suggestions** from your bookmarks and history while you type on the built-in
  keyboard: press Up from the top key row, Left/Right to choose, Cross to open.
- **Loading bar** under the toolbar while a page loads.
- **Per-site zoom**: zoom a page once and every page of that site opens at that zoom.
- 20 tabs, plus an **All tabs** grid (Options › All Tabs) of five by four cards. Each card shows a small
  preview of the page, taken when you last left the tab (0.4.0), and whether the tab is loaded,
  suspended, playing or private. Triangle closes the selected tab.
- **Website mode**: Standard / Desktop sites / Mobile sites. Mobile sites are lighter and faster on PS4.
- **Tabs kept loaded** setting (1–3), to trade memory for instant switching.
- Session restore of all 20 tabs, with scroll position and zoom. Only one loads at startup.
- **Crash recorder** (0.3.5): every 5 seconds and on every page change PS4Search saves the open
  page, free flexible and direct memory and the script heap size to
  `/data/PS4Search/last-session.json`, forced to disk so it survives a crash of the whole console.
  If the last session did not end through PS4Search (a crash, or the app was closed from the PS4
  menu), the next launch shows that page and those memory figures in the status line.
- Its own profile (`/data/orbisfox/ps4search-profile`), so it can be installed next to OrbisFox without sharing bookmarks, history or tabs.
- **Auto-update** (Settings › Updates): checks once a day, downloads signed updates to `/data/pkg` in the background, verifies them, and tells you when one is ready to install.
- Built-in HLS/DASH playback for plain media elements, and controller video controls in fullscreen.
- ClearKey-encrypted video through EME (dash.js, Shaka and other ClearKey players).
- Everything OrbisFox already provides: bookmarks, history, recently closed tabs, find in page, zoom, a custom on-screen keyboard, Global Privacy Control and website color scheme.

## Build the PKG

The engine is compiled from source, which needs Linux. There are two ways to get it.

### In the cloud (nothing to install)

The **Build PKG** GitHub Actions workflow (`.github/workflows/build.yml`) builds, tests and
verifies the PKG on a GitHub-hosted Ubuntu machine. Start it from the repository's **Actions**
tab (Build PKG › Run workflow) or with:
```powershell
gh workflow run build.yml --repo hamburger101/PS4Search --ref master
```
The first build compiles the whole engine and takes several hours. Builds keep a compiler cache (ccache and sccache) between runs, so later builds reuse the objects that did not change and finish much sooner. The PKG and its `.sha256` are then attached to the run
as the **PS4Search-pkg** artifact (kept 14 days), with the full log as **build-log**. Cloud
builds have the repository's update URL built in. Nothing is signed there: the update signing
key stays on your PC (see *Publish a release*).

### On your PC with WSL2

**Disk and time:** a build needs about **34 GB** on C: while it runs, for the Ubuntu
build environment with its sources, toolchains and compiler output (budget 45 GB to be safe).
That space is temporary: `-RemoveBuildTools` (the default for releases) deletes the whole
build environment afterwards. A build from scratch takes roughly 1–1.5 hours, mostly
unattended; with the environment kept, rebuilds take minutes. The finished
`PS4Search.pkg` is about 280 MB.

1. Turn on WSL2 once (PowerShell as Administrator):
   ```powershell
   wsl --install --no-distribution
   ```
   Then **restart Windows properly** (Start › Power › Restart). WSL runs inside Windows; your
   PC does not boot into Linux. If `wsl` still reports that the Virtual Machine Platform
   is missing, the restart didn't finish cleanly. Run `shutdown /r /t 0` and try again.
   The build script creates the Ubuntu build environment itself.
2. Optional, for 8 jobs: give WSL more memory. Create `%UserProfile%\.wslconfig` with:
   ```ini
   [wsl2]
   memory=24GB
   swap=16GB
   ```
3. Build from Windows with one command:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
   ```
   If the Ubuntu build environment is missing, it creates it (a `ps4search` build user with
   passwordless `sudo`) and installs the Linux build tools. It then copies this folder into
   `~/PS4Search` inside WSL, builds there, and puts `dist\PS4Search.pkg` (title ID
   `PSSR00001`), its `.sha256` and `distuild.log` back in this folder. It keeps the PC awake
   while building. Use `-Jobs 4` if you have less than 24 GB for WSL. Add `-RemoveBuildTools`
   to delete the build environment after a successful build (failed builds keep it, so a retry
   is quick).

   Working in Linux directly instead? Run `bash scripts/setup-wsl-prereqs.sh` once, then
   `JOBS=8 bash scripts/build.sh` from a copy in your Linux home. `/mnt/c` is very slow.
4. Copy the PKG to the console: `bash scripts/deploy.sh <console-ip>` (FTP, port 2121), or use a USB stick.
   Install it with GoldHEN's **Package Installer**.

`build.sh` fetches and prepares everything else itself. That includes the pinned homebrew SDK
and headers, LLVM runtime and SpiderMonkey sources, nasm, cbindgen, the OpenOrbis packaging
tools, and the Rust sysroots. It pins Rust 1.99.0 and uses clang/LLVM 23, the versions
OrbisFox is tested with. Packaging runs OrbisFox's own Python, C++ and JavaScript checks, and
then `verify-gecko-package.py` hash-checks every file in the finished PKG.

`scripts/bootstrap.sh` fetches OrbisFox at the pinned commit and applies
`patches/0001-ps4search.patch`. The OrbisFox producers then download their own pinned
SDK, Gecko, Rust, LLVM runtimes and FFmpeg sources (hash-checked). No proprietary Sony SDK is used.

## Controls

| Control | Action |
| --- | --- |
| Left stick / touchpad | Pointer |
| Right stick | Scroll |
| Cross | Click |
| Circle | Back out / Escape |
| Square | Address bar (on the keyboard, Up from the top key row picks a suggestion) |
| Triangle | Reload; **play/pause in fullscreen**; close the selected tab in All tabs |
| L1 / R1 | Previous / next tab (wraps from the last tab to the first); **seek 10 s in fullscreen** |
| L2 / R2 | Back / forward (while typing: L2 = Shift, R2 = Enter) |
| R3 | Middle click (open link in a background tab) |
| Options | Menu: New Tab, New Private Tab, All Tabs, Home, Fullscreen, Bookmarks, History, Recently Closed Tabs, Downloads, Find in Page, zoom, Close Current Tab, Settings, Quit |
| Options + Circle | Quit |

## Auto-update

PS4Search checks for a new version about a minute after web browsing is ready, then once a day.
In **Settings › Updates** you can choose *Download automatically* (the default), *Only tell me*,
or *Off*, and run **Check for updates now**.

How it works:
1. It fetches a small `update.json` over HTTPS. The file is **signed with your Ed25519 key**, and
   the matching public key is built into the PKG. A manifest with a bad signature, another title ID,
   a non-HTTPS package URL, or a version that is not newer is rejected. This prevents both forged
   updates and downgrades.
2. It downloads the PKG to `/data/pkg/PS4Search-<version>.pkg`. Interrupted downloads resume.
   It then checks the exact size and SHA-256 from the signed manifest, and deletes the file if
   either is wrong.
3. When the update is ready, the menu shows **Update ready to install**. A PS4 app cannot install
   itself; there is no public install API. So you quit PS4Search, open **GoldHEN › Package
   Installer**, and pick the file. Tabs, bookmarks and settings live in `/data` and are kept.
   If the installer says PS4Search is already installed, delete it from the home screen first.
   Your profile stays.
4. On the next start, PS4Search deletes its own downloaded update files for versions that are
   already installed.

### Set up updates (once)

```sh
node tools/update-signing.js keygen
```
This writes `keys/update-private.pem` and `keys/update-public.txt`. The private key is
**secret**: back it up, never commit it (it is git-ignored), and never share it. If you lose
it, installed copies can't verify future updates, so users would have to reinstall by hand.

Build with the address where `update.json` will live. GitHub Releases works well, because
`/releases/latest/download/` always points to the newest release:

```sh
PS4SEARCH_UPDATE_URL=https://github.com/<you>/PS4Search/releases/latest/download/update.json bash scripts/build.sh
```

Without `PS4SEARCH_UPDATE_URL`, the PKG still builds, and the Updates setting says updates
are manual.

### Publish a release

This repository publishes updates from
[github.com/hamburger101/PS4Search/releases](https://github.com/hamburger101/PS4Search/releases).
From Windows, with the GitHub CLI logged in (`gh auth login`), it takes one command:

1. Bump `VERSION` (for example `0.2.0` → `0.3.0`) and commit.
2. Run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\release-windows.ps1 -Notes "What changed"
   ```
   It pushes, starts the **Build PKG** workflow in the cloud and waits for it (keeping the PC
   awake), downloads the PKG and checks its SHA-256. It then signs `update.json` **on your PC**
   with `keys\update-private.pem` (the key is never uploaded) and creates release
   `v<VERSION>` with both files, marked latest. Nothing is installed on the PC.

   Options: `-RunId <id>` publishes the PKG of an earlier successful cloud run instead of
   building again; `-Local` builds in WSL on this PC instead (the Ubuntu build environment is
   removed afterwards unless you add `-KeepBuildTools`); `-SkipBuild` publishes the PKG
   already in `dist\`.

To do the same by hand (or from Linux):

1. Bump `VERSION` and build as above.
2. Sign the manifest for that PKG and the URL it will be downloaded from:
   ```sh
   node tools/update-signing.js publish --pkg dist/PS4Search.pkg --url https://github.com/<you>/PS4Search/releases/download/v0.2.0/PS4Search.pkg --notes "What changed"
   ```
3. Upload `dist/PS4Search.pkg` and `dist/update.json` to that release. Consoles pick it up
   on their next daily check.

The app version that updates compare is PS4Search's own `VERSION`. The PKG's `param.sfo`
`APP_VER` still carries the engine baseline (0.69), because OrbisFox's package checks depend on it.

## Testing on the console

Serve the test pages from your PC and open them on the PS4:

```powershell
python -m http.server 8000 --directory testpages
```

Then browse to `http://<PC-IP>:8000/`. The pages cover modern JS, codecs/MSE/EME, MP4 and
fullscreen, plain-element HLS and DASH, site-provided players, DRM, the ad and tracker blocker,
and a 20-tab walkthrough.

Host-side tests of PS4Search's own code (no console needed):

```powershell
node tests/ps4search_modules_test.js
```
```powershell
node tests/ps4search_host_test.js
```
```powershell
node tests/ps4search_update_test.js
```
```powershell
node tests/ps4search_eme_test.js
```
```powershell
node tests/ps4search_ui_test.js
```

## Repository layout

```
.github/workflows/build.yml    cloud build of the PKG (GitHub Actions)
patches/0001-ps4search.patch   all PS4Search changes to OrbisFox v0.69-alpha
engine/                        (generated) pinned OrbisFox checkout with the patch applied
scripts/                       bootstrap, build, build-windows.ps1 (one-command WSL build),
                               release-windows.ps1 (cloud build + local signing + GitHub release), deploy, WSL prerequisites
keys/update-public.txt         public half of the update signing key (built into every PKG)
tests/                         Node tests for tab policy, media attach, memory governor, updater, ClearKey EME, blocker, suggestions, shell integration and chrome UI
tools/update-signing.js        update key generation and signed update.json publishing
VERSION                        PS4Search version used by auto-update
LICENSE, THIRD_PARTY.md        PS4Search's MIT license and the licenses of what it builds on
testpages/                     on-console test suite
tools/make_artwork.py          regenerates the PS4Search icon and splash
```

Key PS4Search sources (inside the patch, under `engine/gecko/orbisfox/fixtures/`):
`ps4search-tabs.js` (20-tab/3-live policy), `ps4search-memory.js` (memory-pressure governor),
`ps4search-media.js` (HLS/DASH attach in a content-principal sandbox), `ps4search-update.js`
(signed-manifest updater), `ps4search-eme.js` (ClearKey EME with CENC decryption), `ps4search-blocker.js`
(ad/tracker request, pop-up and redirect blocking with the downloaded host list), plus changes to
`browser-shell-host.js`, `browser-shell-ui.js`, `browser.xhtml`, `default-prefs.js` and the
package identity.

To change engine code: edit inside `engine/`, then regenerate the patch:

```sh
cd engine && git add -A -N && git diff --binary > ../patches/0001-ps4search.patch
```

When the patch changes, `scripts/bootstrap.sh` (run by every build) removes the patch it
applied last and applies the new one. The compiled engine is kept, so a patch update
rebuilds incrementally.

## Licenses

PS4Search's own code is MIT. The engine and dependencies keep their licenses: Gecko (MPL-2.0),
FFmpeg (LGPL-2.1+), the homebrew SDK (GPL-3.0+), hls.js (Apache-2.0) and dash.js (BSD-3-Clause).
See [THIRD_PARTY.md](THIRD_PARTY.md), and `engine/THIRD_PARTY.md` and `engine/LICENSES/` for the exact pins and texts. If you distribute binary PKGs, you must also
meet the LGPL/GPL corresponding-source obligations described there.
