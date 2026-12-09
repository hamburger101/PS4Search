# Third-party code and notices

PS4Search is a patch on top of [OrbisFox](https://github.com/Wkrotik/OrbisFox). PS4Search's own
material is MIT (see [LICENSE](LICENSE)). Everything below keeps its own license; nothing here
is relicensed. PS4Search is not affiliated with Sony, Mozilla, OrbisFox, ps4-homebrew-dev or
OpenOrbis, and ships no Firefox artwork, proprietary SDK files or firmware modules.

| Component | Where it comes from | License | Role |
| --- | --- | --- | --- |
| OrbisFox | [Wkrotik/OrbisFox](https://github.com/Wkrotik/OrbisFox), v0.69-alpha (commit `e257fdf`) | MIT, with the exceptions in its `LICENSES/README.md` | The PS4 port of Gecko that PS4Search patches: platform layer, software rendering, input, packaging. |
| Gecko, SpiderMonkey, NSS, NSPR and bundled libraries | [Mozilla Firefox](https://github.com/mozilla-firefox/firefox), pinned by OrbisFox | MPL-2.0 and per-component licenses | The browser engine. |
| FFmpeg | ffmpeg.org, version pinned by OrbisFox | LGPL-2.1-or-later configuration | Software H.264 / AAC decoding. |
| Homebrew SDK runtime | [ps4-homebrew-dev/sdk](https://github.com/ps4-homebrew-dev/sdk), pinned by OrbisFox | GPL-3.0-or-later, with file-specific notices | Start-up and runtime code linked into the PKG. |
| LLVM runtimes, Rust standard library | Pinned by OrbisFox | Apache-2.0 WITH LLVM-exception; MIT / Apache-2.0 | C++ and Rust runtimes. |
| hls.js | [video-dev/hls.js](https://github.com/video-dev/hls.js) 1.7.4 | Apache-2.0 | HLS playback for plain `<video src="….m3u8">`. Added by PS4Search. |
| dash.js | [Dash-Industry-Forum/dash.js](https://github.com/Dash-Industry-Forum/dash.js) 5.3.0 | BSD-3-Clause | MPEG-DASH playback for plain `<video src="….mpd">`. Added by PS4Search. |
| Noto Sans, Noto Symbols, Noto Color Emoji | [notofonts](https://github.com/notofonts/noto-fonts), [noto-emoji](https://github.com/googlefonts/noto-emoji) | SIL OFL 1.1 | Fonts. |
| StevenBlack hosts list | [StevenBlack/hosts](https://github.com/StevenBlack/hosts) | MIT | Ad, tracker and malware host list. **Not included in the PKG**: PS4Search downloads it on the console once a week, to `/data/PS4Search/blocklist.txt`. |

The exact pins, hashes and full license texts are in `engine/THIRD_PARTY.md` and
`engine/LICENSES/` (present after `scripts/bootstrap.sh` has fetched the engine), and the
hls.js and dash.js license files are packaged next to the scripts under `assets/media/`.

The built-in block list of about 250 advertising and tracking services in
`ps4search-blocker.js` was written for PS4Search and is part of its MIT-licensed material.

## If you distribute a PKG

A built PKG contains LGPL and GPL components. If you pass a PKG on to others you must meet
their corresponding-source obligations as described in `engine/THIRD_PARTY.md`: in short, offer
the exact source that built it. This repository at the release tag, plus the pinned OrbisFox
commit it patches, is that source for PS4Search's part.
