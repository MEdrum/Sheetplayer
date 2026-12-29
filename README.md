# Sheetplayer

- [Getting started](#getting-started)
- [Rehearsing a score](#rehearsing-a-score)
- [Architecture](#architecture)
- [Current state and known limits](#current-state-and-known-limits)
- [Configuration and deployment](#configuration-and-deployment)
- [Data and privacy](#data-and-privacy)
- [API](#api)
- [Project structure](#project-structure)
- [Contributing](#contributing)
- [Testing and licenses](#testing-and-licenses)

Sheetplayer is a self-hostable rehearsal player for choirs. It reads a public, read-only Nextcloud folder and plays the score in each singer’s browser. Choir members can open an arrangement, isolate their part, slow a passage down, and repeat it while following the notes and lyrics.

## Getting started

Use Node.js 24 LTS and npm. MSCZ and MIDI conversion need MuseScore Studio 4.7 or a newer version compatible with your scores. On a headless Linux host, run the converter with a virtual X display if its Qt packaging requires one.

```sh
npm ci
cp .env.example .env
npm run dev
```

Set `NEXTCLOUD_SHARE_URL` to a public folder’s share link. A URL ending in `/s/<token>` uses the share root. A URL with `?dir=/name` limits discovery to that subfolder. Set `MUSESCORE_BIN` if the converter executable is outside the default command path. The catalog searches subdirectories, orders scores by modification time with a deterministic path fallback, and preserves the last successful list during upstream outages. Folder paths and file formats distinguish duplicate titles.

Open `/admin` from your own browser when first setting up Sheetplayer. The first browser to open the panel is linked as an administrator. To link another browser, generate a single-use code in **Admin access** and enter it at `/admin` on the other browser within 10 minutes.

You can set a password from the same panel. With a password set, any browser can sign in with it, including linked browsers, and each sign-in lasts eight hours. Changing or removing the password ends other password sessions. When no password is set, access is limited to linked browsers. Keep access to at least one linked browser if you plan to use device-only access.

Administrators can create choir groups, assign Nextcloud or Google Drive shares to those groups, and issue reusable invitations with theme colors and an optional expiry. Opening an invitation adds the selected groups to the visitor’s synced settings profile. Share invitation URLs only with their intended choir.

In **Admin → Score shares**, paste an “Anyone with the link” Google Drive folder or file URL and select the choirs that should see it in Sheetplayer. Folders include supported files in subfolders. MIDI files open in the player and can also be downloaded. Sheetplayer uses gdown without Google credentials. Rebuild the Docker image to install gdown automatically. For a native install, install `gdown==6.5.2` and make it available on `PATH` or set `GDOWN_BIN`. The Drive link must work while signed out of Google.

## Rehearsing a score

- Find the arrangement in **Scores**. Once a score is open, use **Scores** in the top bar to switch arrangements. Press **/** to focus catalog search. **Copy link** shares the arrangement’s address on your own installation.
- In **Show**, choose a part to read its staff and lyrics, or select **All parts**. In the **Voice mixer**, **Solo** isolates selected parts, **Focus** lowers other parts, and **Mute** silences a part. These controls affect playback independently of the visible staves.
- **Shift+M**, **Shift+S**, and **Shift+F** open the mute, solo, and focus part choosers. Use **S**, **M**, **A**, **T**, or **B** for a whole voice group, or **1–9** and **0** for individual parts in score order. Press **Enter** to apply or **Esc** to cancel. **Shift+E** plays the **starting notes**, and **Shift+K** toggles shortcut symbols.
- In **Settings**, choose **I sing** to highlight your part across scores on this browser. Matching uses the written part label and any numbered division. Unlabeled parts are left alone.
- Set **Speed** in the playback bar. **Practice tools** contains **Metronome**, **Count-in**, and **Transpose**. **Score view** contains zoom, layout, and the measure jump. **Smooth** follow is the default, and the current tab remembers the selected follow mode.
- Open **Loop** and choose **Loop current measure** or **Pick measures on score**. The second option takes two taps on the notation. **Previous** and **Next** adjust a boundary by one measure. **Use playhead** sets it to the exact playback position. **Turn loop on** applies the range, and **Done** closes the controls.
- Press **Space** to play or pause while focus is outside a text field, **L** to open loop controls, and **(** or **)** to set the loop start or end at the playhead. Hold **I** or **O** and press **←** or **→** to move the start or end by a measure. Press **?** or open **Keyboard shortcuts** to review and edit bindings on this device.
- Use **TeachMe** for matching voice stems. Parts without an available stem use synthesized audio. Transposition uses synthesized playback so the heard pitch follows the notation. **Regular** follow scrolls early to preview the next measure or system and preserves your vertical position among the staves. **Smooth** follow scrolls a continuous staff past a fixed marker one-third from the left. Open the **Voice mixer** accordion to change voice levels or **Output volume**. TeachMe levels are balanced while playing, with headroom reserved for the combined mix. If the stems still sound early or late against the synthesizer or click, open **TeachMe timing** in the mixer. A positive advance moves TeachMe earlier and is saved for this arrangement on this device.
- In **Settings**, choose light, dark, or system appearance and an accent color. Use **Generate pairing code** on one device and enter it on another to share rehearsal preferences.
- Live playback uses a silent native audio track when no recordings are audible. System play, pause, and seek control the live player where supported.
- Turn on **Background listening** in **Settings** on the device you want to use. Press **Play** to prepare a native audio mix of the current voices, metronome, and loop. When you return to Sheetplayer after locking your screen or switching apps, the score follows the current listening position. Playback in the background depends on your browser and operating system. Pause and play to apply mixer and click changes. Count-in is available in live playback. For scores over ten minutes, select a shorter loop.

## Architecture

SvelteKit serves the catalog, scores, and browser settings. AlphaTab parses and lays out notation in the browser, with a Web Worker for rendering and a locally served instrument soundfont. TeachMe streams preserve pitch when speed changes and follow the score transport through seeking and loop wraps. Rehearsal recordings with a voice name in the filename can be matched against the corresponding score parts for a constant timing offset.

| Format | Processing |
| --- | --- |
| MusicXML `score-partwise` | Read through WebDAV and rendered in the browser |
| Compressed MusicXML (`.mxl`) | Extract the score named in the archive manifest, with a fallback for simple archives |
| MuseScore archive (`.mscz`) | Convert on demand through MuseScore Studio and cache the resulting MusicXML |
| User uploads `.mxml`, `.xml`, `.musicxml`, `.mscz` | Store in `DATA_DIR/uploads`; render MusicXML and convert MSCZ on demand |
| User uploads `.mid`, `.midi` | Store and authorize by group/profile; convert to playable notation on demand and offer the original MIDI for download |

Uploads accept up to eight files per request, 32 MiB per file, and 64 MiB total per request. MusicXML and MIDI headers are checked before saving; MuseScore archives are checked when converted. Downloads and archive expansion have size limits. One MuseScore process runs at a time, and requests for the same score version share the result. The catalog is available while conversions run. Cached MusicXML is served from disk, expires after 92 days without access, and is recreated as needed. Sheetplayer reads shared files through Nextcloud WebDAV or gdown.

### TeachMe mapping

The automatic matcher looks for a `TeachMe` or `TeachMes` subfolder beside the score. It recognizes the arrangement’s title followed by the voice, including labels such as Sopran, Mezzo, Alt, Tenor, and Bass. Extensions are case-insensitive, and duplicate matches for a voice require an explicit choice.

Set `NEXTCLOUD_AUDIO_MAP` to a JSON object when discovery needs an override. The key is the score’s path relative to the configured catalog folder. Values map voice identifiers to existing audio files in that same catalog folder tree.

```json
{
  "Warmups/Evening Warmup.mscz": {
    "soprano": "Voice exports/Evening take A.mp3",
    "alto": "Voice exports/Evening take B.mp3"
  }
}
```

Only listed files within the configured WebDAV tree are accepted. Use exports made from the same score revision. Sheetplayer estimates a fixed offset, an overall tempo change, and a time warp with local tempo changes. The warp search scores the same interpolated timing map that playback uses and includes the original timing as a feasible path. **Score audio** shows the measured pitch fit for each version. Automatic playback keeps the original when neither correction improves the fit enough. Clear a manual offset with **Use detected offset**.

Use **+** in the voice mixer to play a full choir recording or another take alongside the score. The source menu lists recordings available in the mixer. Each added recording has its own fader and can be removed with **×**. Added recordings follow the same playback speed, seek position, and loops as the score. They are silent while the score is transposed.

On a score with a new mixer setup, Sheetplayer adds the best available full-choir take above 40/100 pitch fit. TeachMes are excluded. Removing the strip saves that choice.

Use the **Recording version** menu in Score audio to switch renditions. Changing the assigned voices uses a warp fitted to those voices and reuses an existing fit for the same selection when available. **Adjust local timing** opens near the weakest checked fit. Use the fit overview, measure and beat controls, or **Play through** to find a passage, then loop its preview and adjust the beat. Diamonds mark manual corrections. Use **Reset to 0 ms** to remove a correction. Closing the editor applies the changes together and refits the recording with the edited points held fixed. Edits to shared recordings are available to everyone with access to the recording.

The manual recording start is a mapping anchor, not an editing boundary: local timing corrections and beat-tap guidance are available before, at, and after it. A correction on the same beat fine-tunes the manually chosen start time.

Use **Beat taps** to tap along to the original recording from the selected beat. Press **Finish run** to stop early. Select a run to see where its taps land on the warped waveform and hear them over the warped recording. **Use tap runs** favors more consistent takes in each passage. Delete any unusable runs. **Calibrate taps** measures early or late tapping and variation. Tap history and calibration are stored on the device.

Automatic timing accounts for sustained changes in ensemble tuning. When Sheetplayer detects one, **Gentle pitch correction** can apply part of the correction to the time-warped recording. Set the piece's **Alignment reference** in **Score audio** to guide full-choir recordings. Individual voice recordings use the score by default. Use **Ref** on an added mixer recording to follow the piece setting, use the score, or pick a different recording for that slice. The fit graph reflects the active pitch correction and updates when a local preview or saved timing edit is ready.

## Current state and known limits

Sheetplayer supports score rehearsal, per-browser preferences, administrator-managed choir groups and shares, score uploads, and audio timing correction. Conversion of MuseScore archives and MIDI depends on a compatible MuseScore Studio installation. Public Google Drive shares depend on Google allowing the file to be read without signing in. Background playback and media controls vary by browser and operating system.

The configured Nextcloud share is read-only. The legacy `NEXTCLOUD_SHARE_URL` is public to visitors when neither managed shares nor an admin password is configured; use **Admin → Score shares** with group assignments to scope access. Keep `DATA_DIR` private and backed up, because it contains uploaded scores, profile/access data, and cached material.

## Configuration and deployment

```sh
docker compose up -d --build
```

Docker Compose uses a pinned MuseScore Studio converter on ARM64 and x86-64, a headless X display, and a named data volume. Set `ORIGIN=http://localhost:3000` for direct local access, or set the exact public HTTPS origin when using a reverse proxy. The health check covers application readiness.

Settings and the admin heading show the running build's revision and abbreviated commit hash. The build obtains these from Git; shallow checkouts cannot provide a full revision count. Source-archive or shallow deployment pipelines can supply the numeric `SHEETPLAYER_REVISION` and hexadecimal `SHEETPLAYER_COMMIT` build arguments. Unavailable metadata is shown as unknown, never read from a manually maintained fallback file.

For Docker deployments, the entrypoint records when a new container first starts. During its first hour, the display also shows minutes since deployment; the timestamp survives container restarts and resets when a container is replaced. Native deployment pipelines can provide an ISO 8601 `SHEETPLAYER_DEPLOYED_AT` environment variable when starting the service; if unavailable, the deployment age is omitted.

Share listings for Nextcloud and Google Drive are stored on disk and refreshed daily. Use **Settings → Shared files → Refresh shared files** to check immediately. Listed scores, recordings associated with scores, and companion PDFs are warmed in the background if created, changed, or used in the last 92 days. When a listing has no dates, the server uses when it first discovered the file and checks the content hash for changes. A cache miss fetches the file on demand.

Shared MIDI and MuseScore sources are cached as compressed MusicXML with a fingerprint of the original. WAV files are compressed to AAC, and M4A files are arranged for streaming when FFmpeg is available. The **Share cache** section in Admin reports usage and the largest files. An optional limit evicts PDFs first, then original recordings, processed recordings, and scores. The limit is off by default.

Administrators with filesystem access can install a verified Google Drive lyric correction at `DATA_DIR/score-corrections/<score-id>/<original-source-sha256>.mxl`. The usual score route checks group access and serves the correction only for the matching original source fingerprint. Source change detection follows the normal share refresh schedule. Keep corrected files private and include them in data-volume backups. Cache eviction leaves them in place. To roll back a correction, move its file out of that path.

An admin-only A/B audition is available at `/admin/warp-preview/<candidate>` when its data is installed under `DATA_DIR/warp-candidates/<candidate>`. It uses `preview-guide.json` with score-time sections and note events, plus paired `opening-A.m4a` through `ending-B.m4a` clips on the same score clock. Keep these assets in the data volume. Preview playback uses its own audio transport and does not apply the candidate to a recording.

The server analyzes recordings in the background against the voice in the filename or the full score. Manual offsets take precedence for the original version. Saved analysis is tied to the source files and algorithm version. Docker includes FFmpeg for this step. For a native install, put FFmpeg on `PATH` or set `FFMPEG_BIN`.

For a host installation, run `npm ci && npm run build` and start `node build` with the environment below. Set `HOST` and `PORT` to the desired bind address and port. Set up TLS at the reverse proxy and persist `DATA_DIR`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXTCLOUD_SHARE_URL` | Unset | Read-only Nextcloud share and optional folder |
| `FFMPEG_BIN` | `ffmpeg` | Decoder for recording timing and encoder for recording uploads |
| `GDOWN_BIN` | `gdown` | gdown executable for public Google Drive shares |
| `GOOGLE_DRIVE_TIMEOUT_MS` | `60000` | Time limit per Google Drive listing or download |
| `NEXTCLOUD_AUDIO_MAP` | Empty | JSON overrides for TeachMe stems |
| `NEXTCLOUD_TIMEOUT_MS` | `15000` | Time limit on upstream requests |
| `MUSESCORE_BIN` | `musescore` | Executable for MSCZ and MIDI conversion to MusicXML |
| `DATA_DIR` | `./data` | Settings, group access, and score cache |
| `ADMIN_TOKEN` | Unset | Seeds the admin password on first setup. Manage subsequent password changes in `/admin`. |
| `ORIGIN` | Deployment-specific | Scheme, host, and optional public port |

## Data and privacy

A persistent random cookie identifies the browser’s rehearsal settings. Profiles are retained until cleared. Pairing uses a random single-use code valid for 10 minutes. A linked device can unlink another device. Settings are readable by the host administrator. If all linked browsers lose their cookies, the profile cannot be recovered through the app.

Group memberships attach to a synced settings profile, so linked browsers receive the same invitation access. Invitation tokens are stored as hashes and are reusable until revoked or expired. Deleting a group removes its memberships and share associations. The invitation’s theme colors are saved in the browser’s local appearance preferences. Share URLs are stored on the server and only shown in the admin page. The legacy `NEXTCLOUD_SHARE_URL` remains public when neither managed shares nor `ADMIN_TOKEN` are configured. To make it group-scoped, add the URL under Score shares in `/admin` and assign it to the relevant groups.

Uploads are stored under `DATA_DIR/uploads` with server-generated filenames; metadata and group access rules are in `access.sqlite`. Ungrouped uploads are private to the uploading profile. Group uploads are available to current members of those groups, including linked devices. Back up the entire `DATA_DIR` to preserve uploaded files and access metadata.

Recording uploads can be up to 256 MiB. The server streams them to temporary disk space and stores a seekable AAC recording at a target bitrate of 128 kb/s. A reverse proxy must also allow the upload size.

Linked browsers poll for changes while visible. Edits made while offline are queued in the current browser and retried on reconnect. Concurrent edits merge by field. The last accepted update wins when two devices change the same field. Appearance is local to each browser. **Clear data** removes the current browser from its profile and deletes the profile if no linked devices remain.

Back up the settings database with SQLite’s backup command, or stop the app and back up the data volume. Include `DATA_DIR/invitation-link.key` with the access database to preserve the admin’s ability to copy invitation links. Older links can be replaced from the Invitations list after confirmation. Older JSON settings are migrated on first write or pairing. The score cache can be rebuilt from Nextcloud. Keep the data directory private.

## API

| Method and path | Purpose |
| --- | --- |
| `GET /api/catalog` | Per-profile catalog grouped by choir, with refresh status and available TeachMe URLs |
| `GET /api/scores/:id/musicxml` | Read, extract, or convert an arrangement |
| `GET /api/scores/:id/download` | Download the original authorized MIDI file |
| `GET /api/scores/:id/audio/:voice` | Stream a validated TeachMe track |
| `POST /api/uploads` | Upload supported score files, optionally assigning member groups |
| `GET/PATCH/DELETE /api/settings` | Read, update changed fields, or clear this browser’s settings |
| `GET/POST /api/settings/pairing` | List linked devices and issue, redeem, or revoke a pairing |
| `GET/POST/DELETE /api/admin/groups` | List, create, or delete groups (admin session required) |
| `GET/POST /api/admin/shares` | List or add group-scoped Nextcloud or Google Drive shares (admin session required) |
| `PATCH/DELETE /api/admin/shares/:id` | Change share group access or remove a share (admin session required) |
| `GET/POST /api/admin/invitations` | List or create reusable invitations (admin session required) |
| `DELETE /api/admin/invitations/:id` | Revoke an invitation (admin session required) |
| `GET/POST/PATCH/DELETE /api/admin/session` | Check access, initialize the first device or sign in, change the password, or sign out |
| `POST/PUT /api/admin/devices` | Issue or redeem a single-use admin device code |
| `GET /invite/:token` | Accept an invitation into the current browser profile |

## Project structure

| Path | Responsibility |
| --- | --- |
| `src/routes/` | SvelteKit pages, server-side page data, and HTTP API handlers |
| `src/lib/client/` | Browser playback, score timing, synchronization, and rehearsal behavior |
| `src/lib/components/` | Reusable Svelte interface components |
| `src/lib/server/` | Catalog, access control, storage, conversion, caching, and recording analysis |
| `tests/` | Vitest unit/integration tests and Playwright browser tests |
| `deploy/` | Container startup helpers, including deployment metadata |
| `static/` | Public assets served by the application |

## Contributing

Use Node.js 24 and npm. Start with `npm ci` and copy `.env.example` to `.env` for local configuration. Keep changes focused, follow the existing TypeScript/Svelte patterns, and add a regression test for behavior changes. For user-visible controls, keep keyboard shortcuts and their displayed bindings in sync.

Before submitting a change, run `npm run check` and `npm test`. Run `npm run test:e2e` for browser-facing behavior and `npm run build` for production/build pipeline changes. Browser tests use Chromium; install it with `npx playwright install chromium` when needed. See [Testing and licenses](#testing-and-licenses) for the complete command list and license details.

## Testing and licenses

When adding an action, add an editable shortcut to the relevant group and display its binding beside the control. Use a badge only when the key is handled as a shortcut.

```sh
npm test
npm run check
npx playwright install chromium
npm run test:e2e
npm run build
npm audit --omit=dev
```

Browser tests run one worker across desktop and mobile Chromium viewports. They use an original two-part MusicXML fixture and independent browser profiles. Set `PLAYWRIGHT_BASE_URL` to exercise a built server. [The behavior matrix](./PARITY.md) lists supported rehearsal workflows and known limits.

Sheetplayer is MIT-licensed. AlphaTab and its Vite plugin are MPL-2.0. Bravura is SIL OFL 1.1 and the SONiVOX soundfont is Apache-2.0. The parser and ZIP library are MIT. MuseScore Studio runs as a separate GPL-3.0 converter in the production image. Package distributions include their license notices.
