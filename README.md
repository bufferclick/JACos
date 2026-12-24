# JACo's Soundcloud

**Just Another Copy of Sweden's Soundcloud** — paste a public SoundCloud profile or playlist URL and stream what they publish, straight from SoundCloud's own CDN.

[![version](https://img.shields.io/badge/version-1.0.4-ff5500.svg)](package.json)
[![license](https://img.shields.io/badge/license-MIT-ff5500.svg)](LICENSE)

Open source (MIT), made by **Buffer**. Not affiliated with SoundCloud AB — all audio belongs to its uploaders.

## Features

- **Get App** — Windows downloads the Rust/Tauri `jacossetup.exe` installer; Android links to the signed APK on the latest GitHub Release; Chromebooks and supported browsers can install JACo's as a standalone shortcut app. The Windows app bundles its interface locally for fast startup and reuses the system WebView2 engine instead of bundling Electron/Chromium. Music, SoundCloud API calls, and account services still need an internet connection. The total memory footprint includes WebView2 and the web app, so 10–25 MB cannot be promised.
- **Basically SoundCloud, open source** — search the entire catalog, paste a profile (`soundcloud.com/bfrend`), a playlist (`soundcloud.com/bfrend/sets/mix`), a full URL, or a bare `@handle`. Link-style URLs work on the hosted site too (`jac-os.pages.dev/bfrend`). Plain-word searches always open results — never someone's profile.
- **Search like SoundCloud** — the top search box finds **tracks**, **playlists** and **people** across all of SoundCloud, with SoundCloud-style result sections and pagination.
- **Likes & playlists — private or public** — like any track and it lands in **Likes**; create local playlists with the ＋ button on any row or in the player. **Reorder any playlist** with one-tap up/down controls on phones, or drag/keyboard controls on desktop. Private playlists stay private; signed-in libraries sync only to your account. Make a playlist **public** for a shareable link (`jac-os.pages.dev/<your-slug>`) that anyone can open — no account needed; edits, including the track order, update that shared snapshot, and it can be made private again any time.
- **Fork any playlist** — one tap copies any SoundCloud, public or local playlist into your own private copy, ready to trim, extend and rename.
- **Full player** — play, shuffle, repeat, seek (drag the bar — audio only jumps when you release), like, volume (defaults to 50%), keyboard shortcuts (Space / arrows / L), and lock-screen controls via the Media Session API. Navigation mirrors SoundCloud: a left rail (Home / Search / Library, your playlists) on desktop and a **Home · Search · Library** tab bar on phones, with a Library page holding likes, playlists and recently played.
- **Dark & light themes** — perfect dark mode, a light theme faithful to SoundCloud, or follow your system. Toggle in the top bar or Settings → Appearance.
- **SoundCloud's actual catalog and rules** — unavailable or uploader-blocked tracks are simply not playable; everything public that SoundCloud allows streams here.
- **Zero-config connection** — on Cloudflare Pages a tiny built-in **Pages Function** (`functions/api/sc`) talks to SoundCloud server-side and handles the web player's `client_id` handshake automatically. Nothing to paste, nothing to sign up for.
- **Static-host fallback** — if the build is hosted somewhere without Functions, JACos falls back to a browser route chain with an auto-detected, verified `client_id` (and remembers the route that works). A custom `client_id` and CORS proxy can be set in Settings as an escape hatch. Stuck connection? Settings → **Reset connection** clears the remembered state.
- **Never trusts one stream** — every track gets a source chain: cached copy → each SoundCloud transcoding (progressive MP3, then every HLS preset) → your own download API, if you configured one. Search rows are hydrated to their full track object first, because api-v2 search results ship without stream formats. The first source that plays wins, is remembered for that track *and* for the tracks that follow, and its audio is downloaded in the background into the browser cache. A track that failed yesterday starts from the source that worked today.
- **Save any track as MP3** — the … menu on every row (and in the player) saves the track to your downloads folder. It uses the copy already in the offline cache when there is one, otherwise it fetches through the same source chain playback uses (progressive MP3 straight, HLS joined segment by segment).
- **Mirror tier for blocked songs** — some tracks are listed but have *no stream* (uploader disabled off-platform playback, region-locked, or Go+-only). No proxy fixes that, because SoundCloud offers nothing. Deploy the tiny mirror worker in `infra/mirror-worker` (free Cloudflare Workers, no keys), paste its URL in Settings → **Mirror audio**, and those tracks are fetched server-side, played through the normal chain and cached in the browser — so the second play never needs it again.
- **Queue you can see and edit** — “Play next” and “Add to queue” from any row's … menu, an **Up next** panel in the player (badge shows the count), jump to any queued track, remove one, or clear the tail. Your hand-built queue survives a reload.
- **Continue where you left off** — the last track and second are saved as you listen; the next visit puts it back in the player paused, with a **Continue** button that resumes exactly there (toggle in Settings).
- **Playback speed** — 0.25× to 3×, with presets, a custom slider, an exact value field, and a pitch-follows-speed toggle on both desktop and mobile. Each rate is remembered per track.
- **Artist pages that work** — search inside an artist's tracks, sort by newest / oldest / most played / most liked / A–Z, and **Follow** an artist (stored in this browser) so their newest uploads appear on Home as **New from people you follow**.
- **Home that isn't empty** — new uploads from artists you follow, a **Jump back in** shelf (your queue, recently played, likes), and the usual search box.
- **Downloads what it can** — when a format won't stream in `<audio>`, JACos downloads it through the API instead (progressive files directly, HLS by fetching the playlist plus every segment and joining them), verifies the result, and stores it in Cache Storage. Replays never touch the network.
- **Tracklist parity** — plays, duration, likes and waveform-style seeks, just like the real thing. Because it is a copy of the real thing.

> Note on playback: audio comes straight from SoundCloud's CDN — `<audio>` for progressive MP3s, hls.js (or every HLS preset, one after another) for HLS — and the winning copy is cached in your browser (`Cache Storage`, opt-out in Settings). JACo's does not store audio files; signed-in account metadata and public playlist snapshots are stored in Supabase. Tracks that are region-locked or uploader-disabled on SoundCloud can't play here either; everything else gets as many attempts as SoundCloud offers formats.

## How it works

```
┌────────────┐   same-origin    ┌──────────────────────┐   server-side    ┌──────────────┐
│  Browser    │  /api/sc?path=  │  Pages Function      │  api-v2 with a   │  SoundCloud  │
│  (React SPA)│ ──────────────► │  functions/api/sc    │ ───────────────► │  api-v2      │
│             │ ◄────────────── │  (scrape client_id,  │ ◄─────────────── │              │
└────────────┘   JSON           │   cache, retry 401)  │   JSON           └──────────────┘
      │                          └──────────────────────┘
      │  audio: <audio>/hls.js direct from SoundCloud's CDN (signed URL)
      ▼
  soundcloud CDN
```

- The SPA is a static Vite + React build. Audio goes straight from SoundCloud's CDN to the browser; signed-in profile and library metadata are stored in Supabase, but audio files are never uploaded.
- Public playlist snapshots live in a Supabase table of slug → track-ID data, written anonymously (insert-only for everyone; updates/deletes require the creator's per-playlist editor key). Signed-in account metadata is stored in a per-user library row and accessed through authenticated RPCs. Audio files are never uploaded to JACo's.
- `functions/api/sc` is a generic, server-side bridge to `https://api-v2.soundcloud.com`. It scrapes the same `client_id` the web player uses (or `SOUNDCLOUD_CLIENT_ID` if set), caches it in memory, retries once on 401, and negative-caches upstream failures briefly.
- Stream URLs are short-lived, signed CDN URLs. The browser tries each one in order (`src/lib/mediaSources.ts`) and moves on the moment one fails to produce audio — a dead preset costs a few seconds, not the track.
- The source that worked is remembered per track and globally (`source_pref` / `source_stats` in localStorage), so the next attempt starts with it. Global winners reorder the chain for everything else too.
- After playback starts, the winner is downloaded in the background (HLS playlists are resolved and their segments joined) and stored in the browser's Cache Storage. The cache is checked before any network call, so cached tracks start instantly and survive CDN outages. Ceiling: 300 MB / 400 tracks, oldest evicted first; turn it off or clear it in Settings → Playback & cache.
- Audio is never written to the server. A cached copy lives in the browser's Cache Storage only when caching is on.

## Develop

```bash
npm ci
npm run dev        # vite dev server
npm run build      # → dist/
npm run preview    # preview the production build
npm run typecheck
```

To emulate the Pages Function locally:

```bash
npm run build
npx wrangler pages dev dist
```

(The bridge needs outbound network access to soundcloud.com; you can also set `SOUNDCLOUD_CLIENT_ID` to skip scraping.)

## Android APK

The Android app is a Capacitor shell around the same React/Vite site; the built `dist/` assets are packaged into the APK, so it does not require Electron or a separately maintained mobile UI. Building locally requires Node.js 24, Java 21, Android SDK platform 36.1 (API 36 extension level 1), and Android build-tools 36.0.0.

```bash
npm ci
npm run android:apk:debug
# android/app/build/outputs/apk/debug/app-debug.apk
```

The debug APK is installable as-is. `npm run android:apk:release` creates an unsigned release APK. The Android APK workflow builds a debug artifact on pushes and pull requests. For a version tag such as `v1.0.4`, configure the repository Actions secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD` with a persistent release keystore; the workflow signs and verifies `JACos-android.apk` and attaches it to the published GitHub Release. Keep the same keystore for future releases so Android can upgrade existing installs.

## Deploy (Cloudflare Pages)

1. Fork this repo.
2. Create a Pages project connected to the fork (or push to your own).
3. Build command `npm run build`, output directory `dist`. `public/_redirects` ships the SPA fallback; `functions/` is picked up automatically as a Pages Function — that's the whole setup.
4. Every push to `main` rebuilds the site. Check the footer tooltip (or Settings → About) for the build time to confirm the deploy you are looking at is the one you just shipped.
5. Optional: set the `SOUNDCLOUD_CLIENT_ID` environment variable to pin a client_id instead of scraping.

## Routes

Real paths, no `#`:

| URL | What it is |
| --- | --- |
| `/` | Home |
| `/search/<query>` | Search results |
| `/library`, `/likes`, `/recent`, `/playlists` | Your library |
| **`/u/<username>`** | A JACo's profile — always a profile, never a redirect |
| `/u/<username>/most-played` | Every track you've played, with its play count |
| `/u/<username>/preview`, `/u/<username>/mod`, `/u/<username>/songs`, `/u/<username>/notifications` | Profile preview, moderation, uploads and notifications |
| **`/playlist/<slug>`** | A private playlist from your signed-in account or current guest session, otherwise a shared playlist |
| `/playlist/<slug>/raw` | That playlist as plain text you can copy and paste back |
| `/playlist/<soundcloud-id>` | A SoundCloud playlist |
| `/soundcloud/<artist>`, `/soundcloud/<artist>/<track>` | SoundCloud content |
| `/signin` | Sign up / sign in |

`/most-played` and `/public/<slug>` still work — they redirect to the signed-in user's `/u/<username>/most-played` and `/playlist/<slug>` — and old `#/…` links are migrated on first load. Old bare profile links (`/<username>`, plus their profile-specific pages) rewrite to `/u/<username>`. Existing JACo's song links (`/<username>/<song>`) and SoundCloud routes (`/soundcloud/...`) stay unchanged. Old `/playlists/<id>` links resolve too.

## Accounts

`supabase/accounts.sql` is the full schema for `jacos_profiles` / `jacos_libraries` and the RPCs behind `/u/<username>` (top-four most-played grid, counters and library sync). Existing deployments should apply the ordered files in `supabase/migrations/`; the current account-library migrations are `20261216192235_server_authoritative_account_library.sql` and `20261216192533_account_library_count_import.sql`. Sign-up is username + 6-character password; Supabase Auth sees `<username>@users.jacos.local`, so **email autoconfirm must stay on** for sign-ups to work without a mail server.

## Settings

Gear icon → Settings, **Playback & cache**: cache usage and on/off, cached-audio clearing, the source scoreboard (which format has been winning for you), "Forget source memory", and an optional **download API** endpoint used when SoundCloud's own formats won't play (JSON with `downloadUrl`, `url` or `audio`).

Settings, **SoundCloud connection**: source of the `client_id`, remembered route, test connection, optional custom `client_id` / CORS proxy for non-Pages hosting.

Settings, **About**: version and build timestamp of the running build, GitHub link, and a page reload button.

The version in the footer comes from `package.json` at build time (see `src/lib/buildInfo.ts`) — if the live site shows an older number, the deploy is stale, not the code.

## Changelog

### 1.0.4

**Mobile playlist handoffs stay on the native path.**

- Phones prefer browser-native streams when a playlist advances. If a handoff must fall back to HLS, JACos first tries to download and play the complete local track; ordinary progressive tracks still stream, and a successful copy is cached when automatic audio caching is enabled.
- The current media resource stays attached while the next source is prepared, and the new track timeline stays at zero until its audio starts. Your saved volume and mute setting are unchanged.
- Version 1.0.4.

### 1.0.3

**Every JACos profile has one clear address.**

- Profiles and profile-specific pages now use `/u/<username>`, including Most played, preview, moderation, uploaded songs and notifications.
- Old bare profile links rewrite to `/u/<username>`. Existing JACo's song links (`/<username>/<song>`) and SoundCloud routes (`/soundcloud/...`) are unchanged.
- Version 1.0.3.

### 1.0.2

**The Playlist action is easy to find on phones.**

- The mobile player now puts a labeled Playlist button beside Repeat in the transport row. It opens the same Add to playlist dialog as desktop.
- Version 1.0.2.

### 1.0.1

**Playlist order and mobile playback recovery.**

- Normal playlist playback follows the saved order even if shuffle was left on elsewhere. Shuffle All remains available.
- Add to playlist is now visible from the mobile player.
- Background-tab throttling no longer looks like a dead stream, and JACos tries to resume at the same track and position if playback was interrupted while hidden.
- Version 1.0.1.

### 1.0.0

**Full player controls on phones, a clearer unblock hunt, and the JACos v1 milestone.**

- Playback speed on a phone now includes presets, a custom slider, exact value input, and the pitch-follows-speed setting. The player’s three-dot options open in a centered dialog.
- Site owners can remove active unblock requests. The hunt count is the number of songs still waiting for copies, not notifications, and an accepted unblock earns +10 fame total.
- The JACos v1 announcement links to the changelog. Its dedicated milestone card is separate from the package version history and stays after the announcement is retired.
- Version 1.0.0.

### JACos v1 milestone

A product milestone card for JACos v1 remains in the changelog independently of the title announcement.

### 0.9.9

**Track changes stay audible, and the Windows app shows its RAM use.**

- The shared audio element stays on the browser’s native path, so cross-origin SoundCloud tracks are not routed through a Web Audio graph that can silence them while playback continues.
- Automatic track changes reapply the existing volume and mute choice without changing either setting. Touch devices using desktop-site mode are also recognized so optional background caching does not compete with live playback.
- The Windows RAM indicator reports JACos and its WebView2 process tree. Partial readings are marked as lower bounds, and a failed refresh keeps the last successful value visible.
- Version 0.9.9.

### 0.9.8

**Your account is the library; the browser is only a temporary view.**

- Likes, private playlists, recently played tracks and play counts are no longer written to browser storage. Signed-in changes are saved to that account in Supabase; guest changes exist in memory only and disappear on reload.
- Signing in is the explicit point where guest-session library data can be merged. Switching accounts clears the previous account’s in-memory library first, so one account’s private library cannot be copied into another.
- Old browser library keys and per-account snapshots are purged. A matching legacy account library can be migrated to its account; an unowned guest library is never silently uploaded.
- Preferences and cached audio remain device-local. Failed account writes are shown as unsaved and retried only while the page stays open; no browser copy is presented as saved.
- Ordinary library saves cannot import stale browser play counts or resurrect forgotten/cleared counts. Play-count changes use account RPCs; an explicit guest/legacy merge is the only import path.
- Version 0.9.8.

### 0.9.7

**Phone playback, clearer profile privacy, and profile links that go where they should.**

- On phones, playback stays on the browser’s native audio path; lock-screen details and controls appear where supported.
- Plays and listening time can be hidden separately from Most played. Privacy settings are enforced by the profile endpoints as well as the page.
- Likes and Playlists counts open their matching profile sections, while Hypes and Hyped open their people lists.
- Profile switches keep their saved values after refresh and revert if saving fails. Most-played artwork links and play buttons are separate controls.
- The notification inbox stays in normal page flow, and profile-song Like buttons keep their compact, readable treatment.

### 0.5.0

**Every surface follows your colour, our own songs look like songs, and the app can tell you what changed.**

- **The theme is the app, all of it.** The one orange thing left in a blue theme was the site mark itself; the logo glyph, the visualiser and every waveform now read the accent instead of hard-coding SoundCloud orange. Surfaces (page, cards, fields, selection) are tinted from your colour, and text on top of it flips to black or white by how bright the colour is, so a pale theme stays readable. Visiting a profile wears that person's colour until you leave.
- **JACo's songs are a list, not a grid.** `/songs` renders one song per row in exactly the shape a search result uses — artwork, play button, artist, title, waveform, likes, length — instead of cards that made our own uploads look like a different product.
- **A changelog in the app.** A button at the foot of the sidebar (and an Updates tab on phones, and an entry in the account menu) opens `/changelog`, which lists every release with its month, what it added and, separately, what it fixed.
- **Update notifications.** The first time a new version is loaded, everyone gets one notification — “JACo's updated to v0.5.0 — to see what changed, please view the changelog” — with a **View changelog** button that lands on that exact release. One per version, not one per reload.
- **Mark all as read** in notifications, instead of the page quietly doing it for you.
- **Link previews.** A Cloudflare Function now rewrites the Open Graph tags per URL, so a song previews with its artwork, title, artist and length, a profile with its name, bio and picture, and the site with its own mark. Discord does not play a website's audio in an embed — that needs a partner integration, not a tag — so the embed shows the artwork and the details and pressing it opens the song here.
- **Profiles on a phone.** The hero stacks instead of squeezing into a column beside long text, the six stats become tiles, action buttons get full-width targets, and the most-played grid is two across.
- Version 0.5.0.

### 0.4.9

**Blocked songs become a request, fame becomes a history, and a profile wears any colour you pick.**

- **A blocked song offers to be unblocked.** When SoundCloud serves no stream and nobody has uploaded a copy, a panel says so plainly and offers **Request unblock** — one press, and everyone else gets a notification naming the song and its `/soundcloud/…` page so they know exactly what is missing. The first copy that gets accepted wins: the requester is hyped to the uploader automatically, and a second person who tries is told the request is already fulfilled.
- **Fame opens a list, not a scroll.** Pressing Fame shows every award — “+1 uploaded an accepted song”, “+10 uploaded an unblock” — with the date, newest first. Older awards were backfilled, so a profile that already earned fame is not a blank panel.
- **Fixed: the app would not open (`Maximum call stack size exceeded`).** Stripping a theme called `applyTheme` to restore the saved look, `applyTheme` repainted the remembered theme, that paint stripped it again. Setting the light/dark mode and applying a theme are now separate functions, the strip sets the mode directly, and `applyProfileTheme` refuses to run inside itself — one stray call can no longer white-screen the app.
- **Your theme is the app's theme.** Picking a colour used to repaint only your profile page; now every page wears it — Home, Search, the player — and a profile you visit wears *that person's* colour for as long as you are on it, with your own coming straight back when you leave. A light/dark switch rebuilds the tint rather than leaving the old palette behind.
- **Text on the accent inverts.** A pale accent gets black ink, a dark one white, decided from the colour's luminance — so a white or pale-yellow theme is readable instead of white-on-white.
- **An unblock already in progress says so.** Pressing play on a song somebody has asked to unblock now says “we are working on unblocking this song” and offers to notify you: **yes** means a notification in JACo's when it is accepted *and* you automatically hype whoever delivered it; **no** means you hear nothing. Your own request reads “your unblock is pending”.
- **The missing notification was a grant, not a query.** The new tables were created without `GRANT`s, so `jacos_request_unblock` committed the request and then failed writing the notifications — the asker saw “sent”, nobody was told. Grants are applied and the function is idempotent, so asking twice joins the existing request instead of erroring.
- **Custom profile colours.** The theme picker gained **Custom…**, with a colour wheel (the OS picker) and a hex box that repaint the page live while you drag. It saves to your account, so visitors to `/<you>` see your colour and lose it again when they leave.
- **“JACo's songs” is a page, drawn like search results.** A new tab under Search shows every accepted upload in the same `card-grid` as a search's playlists — artwork with the play button in the corner, the title under it, the uploader and a like count on the meta line, plus an **unblock** pill and the song's length on the artwork. Likes work from the grid and from a song's page, where the count is now real.
- **Plays count sooner.** A play used to need half the song, which for our own uploads meant sitting through the whole file. It now counts at 20 seconds (or a third of a short track), and a JACo's song counts toward *your* most-played exactly like a SoundCloud one.
- **The review queue shows what an upload unblocks**, blocked page included, so accepting an unblock is a thing you can check rather than take on trust.
- **`/songs` no longer breaks.** The catalogue query left out each song's audio path, so building a playable track from a card threw `undefined.split` and took the page down. The query returns it now, and the helper that builds an audio URL answers an empty string instead of throwing, so a thin row cannot white-screen a page.
- **The `…` menu opens downward when it is near the top of the screen** — no more “the top thing I see is Play next”.
- **“Want a profile of your own?” arrives at once** — 350 ms instead of 2.6 s.
- Version 0.4.9.

### 0.4.8

**The wipe finishes, our own songs stop pretending to be blocked, and a song page shows its uploader.**

- **The wipe clears the audio files too.** The database half worked, then storage answered “Direct deletion from storage tables is not allowed. Use the Storage API” — this project has a `protect_delete` trigger on `storage.objects`, so SQL cannot touch it. The function now counts the files and says so, and the panel removes them through the Storage API with the owner's own token; if that ever fails, it says exactly that instead of claiming success.
- **A JACo's song has no unblocks.** Its page no longer offers “unblocked versions”, the `…` menu drops the whole unblock group (which was greyed out and useless), the unblocks chip never appears on its rows, and the upload form refuses to link one of our songs as an unblock — an unblock only means something for a song SoundCloud will not serve.
- **No play counter on our songs.** `· 0 plays` read like a rating nobody had given; a JACo's song page now shows just the length and the tag.
- **The song page shows the uploader's face** — their chosen profile picture, or their display name and `@handle` next to it, instead of only the `[\]` badge.
- **The `…` menu stays on screen.** It could be clipped by the viewport once the page was scrolled, hiding its lower entries; it is now height-capped and scrolls instead.
- Version 0.4.8.

### 0.4.7

**Your own songs link to your own pages, blocked songs play their copies, and profiles get a colour.**

- **JACo's songs in the player bar go to JACo's pages.** The bar built every link as `/soundcloud/<user>/<song>`, so pressing the title of your own upload landed on “Couldn't load this track”. Uploads now link to `/<user>/<song>` and the artist to `/<user>`; SoundCloud tracks keep their `/soundcloud/…` links.
- **A blocked song plays its unblocked copy by itself.** When SoundCloud offers no stream at all, the player looks for an uploaded copy *before* it reports a failure — previously it showed “a mirror can fetch it” while an accepted unblock sat one tap away. If every source fails and a copy exists, that copy plays.
- **One press plays.** A source that answers but never makes a sound used to leave the button spinning; the press now re-tries the play, then the next source, then an uploaded copy, on its own.
- **A dead SoundCloud page offers its JACo's copy.** `/soundcloud/<artist>/<song>` for a song somebody unblocked now shows a “Play that version” button instead of only an error.
- **The unblocks list shows the uploader's face** next to their name, from their chosen profile picture.
- **Profiles have a theme.** Pick an accent in Settings → Profile: it is saved on your account and applied while anyone is on `/<you>` — the rest of JACo's snaps back to the visitor's own theme the moment they leave. Eight colours, `default` included.
- Version 0.4.7.

### 0.4.6

**Live updates, the people behind your hypes, and the end of bass boost and reverb.**

- **Opening “unblocks” no longer breaks the page.** Those rows come back from the server keyed by `upload_id`, not `id`; a missing id made the row reader ask for `.length` of nothing and the whole page fell over. Rows are normalised now, and the panel accepts a card's trimmed-down track.
- **A pasted playlist behaves like a hand-built one.** Raw text only carries ids and titles, so its rows had no artwork, the artist name went nowhere and titles were dead text. Pasted permalinks are resolved on creation and every thin row is looked up and merged in, keeping the order you pasted.
- **Bass boost and reverb are gone.** Both the player graph and the download renderer are plain now — the element goes through a limiter and straight out. The old `track_effects` settings are simply ignored.
- **Things update while you look at them.** Hype, upload, review and profile changes write to one append-only `jacos_pings` table that is published over realtime; every surface that shows a number — the bell, the notifications page, a profile's Fame and Hypes, an “unblocks” badge — refetches when it fires. A 20-second poll and a refresh on focus cover a blocked socket or a sleeping tab, so nothing waits for a reload.
- **Hypes shows who.** Pressing the Hypes number opens the list of people who hyped that profile, with their picture, name and handle.
- **Fame is no longer a link** — it used to scroll you into the middle of the page for no reason. The hint under the stats says where it comes from.
- **Songs with no picture get the mark**: the JACo's `[\]` logo in black and white instead of an orange tile of initials.
- **A song starts at the beginning.** A spot is only remembered from real playback, and starting a different song clears the old one — no more “it remembered where I was” on a song you had not played.
- **The wipe's own SQL error is fixed**: the dynamic `DELETE` now carries `where true`, because this project's `pg-safeupdate` rejects a DELETE without a WHERE clause. (Applied to the live database as well.)
- Version 0.4.6.

### 0.4.5

**The playlist page, actually put back — plus a player that remembers and a wipe that knows who you are.**

- **The playlist page looks like a playlist page again.** 0.4.4 swapped the components back but left the 0.4.3 stylesheet in charge, so the page still rendered as a giant orange square with two full-width buttons under it. The page now has one front section — artwork, title, facts and actions side by side in a single block — and the tracklist as one full-width list beneath it. Local and public playlists share the layout.
- **"31 tracks · 0 min" fixed**: a hydrated track that comes back from SoundCloud without a length keeps the length the playlist remembered, and the total falls back to the snapshot. The header no longer claims a playlist is zero minutes long.
- **A refresh keeps what you were listening to.** Two separate reasons it used to forget, both fixed: the resume entry only stored a track id, so a JACo's upload (which SoundCloud has never heard of) could not be looked up again — the track is now stored with the entry; and the restore ran 350 ms after boot, before the signed-in account's saved library came back, so it read the empty guest list and gave up.
- **The first press plays.** If the source was lost to a race (a stopped load, a second press), `play()` used to reject and the press did nothing — the button now re-arms the stream once and plays. And if the effects graph is swallowing a cross-origin song (the clock runs, the graph outputs silence), the player takes the song *out* of the graph and plays it plainly rather than staying silent.
- **Wiping as @buffer, while signed in as @buffer, no longer says "only @buffer can wipe".** The server now identifies the owner from the JWT and the account row, not from a profile row — and a wipe deletes every profile, so after the first wipe the old check failed for the owner too. The client also renews the token immediately before a wipe, retries a 401 once, and if it still refuses, says exactly who the server saw and that nothing was deleted.
- Version 0.4.5.

### 0.4.4

**The wipe that never happened, a player that keeps its place, and effects that go to 1000 %.**

- **Wiping the database works.** It was deleting `auth.users` first, and `jacos_unblocks` points at `jacos_uploads` without a cascade — the foreign key aborted the whole transaction, so the server refused and the panel said nothing. The wipe now clears every JACos table children-first, plus the `jacos-audio` bucket, and **shows what the server reported** (or why it refused) instead of closing silently.
- **A played-unblocked song is no longer trapped there.** The fallback still happens when a song will not play, but the choice is recorded as an event, not a setting — the original is tried first the next time. Nothing plays someone else's upload permanently.
- **No more random "downloaded instead" pause.** When a stream had to be swapped for a downloaded copy the player announced it *and* restarted at 0:00. It now resumes at the position you were at, and says nothing.
- **The playlist pages are back to the previous UI**, as asked — the only thing rewritten this time is the **New playlist** dialog, which is now a flat list: name, who can hear it, link (when public), paste-a-list. No cards, no wizard.
- **Profile-picture picker fixed**: the likes grid sits in its own bordered box with its own heading and scroll, instead of a stray scrollbar and a floating button row.
- **Bass boost and reverb go to 1000 %**, with a number box next to each slider so you can type an exact value. 100 % is unchanged (+18 dB, so old settings still sound the same); 1000 % is +50 dB of shelf plus a +22 dB kick, still limited so it does not turn into a square wave.
- **The visualiser keeps moving**: if the effects graph delivers silence while the song is audibly playing, it falls back to a time-domain read of the song's own clock rather than freezing.
- The crash panel now shows the stack under "Where it broke", so a page that breaks can be reported exactly.
- Version 0.4.4.

### 0.4.3

**Playlists rebuilt, JACo's songs get their own links, and effects you can hear.**

- **The playlist UI is new.** Cards for the list screen (search, Public / On device filters, select-and-delete), one header for any playlist page, one dialog for creating, publishing and importing, a search box that adds songs without leaving the page, and up/down reordering that works with a thumb and a keyboard. The old screens were patched three times; they are replaced, not adjusted.
- **A JACo's song has its own URL** at `/<user>/<song>`, exactly like any other song, and old `/artist/track` links still resolve (JACo's first, then SoundCloud).
- **The author name knows which site it is on**: `/soundcloud/<artist>` for SoundCloud tracks, `/<name>` for JACo's accounts.
- **Bass boost and reverb go much further**: 100 % bass is a +24 dB shelf plus a resonant 65 Hz kick, with a limiter so it stays musical; 100 % reverb is a full wet room. Percentages unchanged, ceilings audible.
- **The visualiser follows the effects graph again** — it was tapping the audio element a second time, which throws, and died silently.
- **The first press on a profile song has sound, and the second press pauses** instead of restarting.
- **Songs you uploaded can be deleted**, from your profile and from the song page.
- **The "unblocks" button no longer crashes the page**: every count is guarded and a failed lookup is a zero, not an exception.
- **Fame is +10 for an accepted unblock, +1 for an accepted song** — all copy says so.
- **JACo's icon has a transparent background**, and it is the only mark used (favicon, app icon, the wordmark).
- **"Try: soundcloud.com/bfrend" is gone** from the main menu, and **"Jump back in" sits a little further right**.
- Version 0.4.3.

### 0.4.2

**Percentages that sound good, unblocks that find themselves, and a ban that looks like a ban.**

- **Bass and reverb are percentages now**, 0–100 %, and the ceilings are sane: 100 % bass is a clean +18 dB shelf (it used to be +150 dB, which is a square wave), 100 % reverb is a deep room rather than a metal pipe. Custom download matches.
- **The reverb tail is killed on pause**, not just muted: the convolver's buffer is flushed, so nothing rings on after you stop.
- **Approved uploads pay +1 fame**, not +11. An accepted unblock is a fame-worthy upload, not a jackpot.
- **Uploads are reviewed again** (pending by default) — you asked for the queue and it is back.
- **The review row works**: the author's name links to their profile, there is a "view profile" link, a "Preview page" link, and a notification that points at *this* page now scrolls to the queue instead of doing nothing.
- **"Approved" next to your song** was the status *word* in your own list, shown as if it were a decision; it now reads **In review / Live / Denied**.
- **Unblocks are automatic on any failure** — blocked, dead CDN, no stream — with the message naming the uploader.
- **"unblocks" appears only where an unblock exists**: a chip on the track row, a badge on a most-played card, and an item in the three-dot menu, each opening the versions with a play button.
- **Bans stick, and look like bans.** `@buffer` can no longer be banned (the server refuses, and the panel now shows the refusal instead of silently succeeding), the ban is applied to the profile row by id, and a banned page shows `name [BANNED]` and nothing else.
- **Hardware ban removed** — a browser cannot read hardware, so it was a button that lied.
- Version 0.4.2.

### 0.4.1

**Uploads that work, a reset that actually resets, and room at the bottom of the page.**

- **“Upload failed (400)”** — the storage call posted the raw file, which is the *resumable* API. A standard upload is multipart (`cacheControl` + the file part). Fixed, and failures now say what the server said instead of a bare status code.
- **Upload is a button in the top bar** (next to notifications), for anyone signed in.
- **Reset all data now resets.** It deleted three literal keys while the lists read the per-account snapshot — which restored the likes and the play history a second later, so it looked like it was "slowly loading" the old data back. It now clears the live keys, the parked snapshot, plays, per-track speeds and effects, and stops the sync before wiping. The server side clears the same things.
- **Deleting one account no longer deletes the others** on the device: the old code called `localStorage.clear()`, taking every other account's session, reference token and parked library with it.
- **Bass and reverb go much further**: up to **+150 dB** and **500 %** reverb (the shelf is compressed on the way out so it is extreme, not a square wave). Custom download matches.
- **Reverb stops when you pause.** It is a 2.2-second tail, so pausing left it ringing; the chain is muted in the same frame now.
- **The last line of a page is no longer under the player bar** — `.app-main { padding-bottom: 0 }` was cancelling the rule that reserved the room. The song title in the bar also sits a little lower.
- **Edit profile opens the real editor** (Settings → Profile), with the picture picker and the danger zone — instead of the small inline form.
- **New playlist modal rewritten**: header, name, two equal visibility cards, link, dev mode, and a sticky action row; the body is the only thing that scrolls, and the Dev-mode block sits below the link so nothing jumps.
- **The picture picker no longer overflows** its box (proper grid tracks, square tiles).
- Version 0.4.1.

### 0.4.0

**JACo's songs: uploads, unblocks, moderation, fame — plus per-song bass and reverb.**

- **Upload your own songs.** `/upload` takes an mp3/m4a/wav/flac/ogg (up to 50 MB), a title, a slug, a description, and artwork chosen from songs you have liked. It lands in @buffer's review queue and, once accepted, appears at **`/<you>/<song>`** — the same shape as `/soundcloud/<artist>/<track>`. Uploaded songs play, like, queue, cache, download and go into playlists exactly like SoundCloud ones, because to the player they are the same thing.
- **Unblocked versions.** When a SoundCloud song is blocked, JACo's plays a copy someone uploaded: *"Harvey is blocked — playing the unblocked version by X."* Every track page shows its unblocked versions (uploader + play button), and says so plainly when there are none. The upload form can mark a file as an unblock of up to **three** blocked songs, by search with 15-second previews. The three-dot menu has **Unblock the song…** and **Unblocked versions**.
- **Fame.** +1 for an accepted song, **+10** for an accepted unblock. Shown on the profile, with a line explaining where it comes from.
- **Hype.** A hype is a follow with a promise: you are notified when that person uploads. The profile shows the count.
- **Notifications.** A bell in the top bar and `/…/notifications`: song accepted, song denied, who hyped you, new songs from people you hyped. @buffer sees the review queue there — listen, accept, deny, or jump to the mod panel.
- **Moderation.** `/<username>/mod` (owner only, enforced server-side): account ban, IP ban, device ban, with reasons and an audit log.
- **Your own profile picture** — chosen from your likes, not uploaded. Remove it to go back to the most-played grid. **A private profile now keeps its picture**: hiding what you do should not hide who you are.
- **Reset or delete your account**, from profile settings, each behind two confirmations. Reset empties everything and keeps the name; delete removes the account.
- **Per-song bass boost and reverb.** Two knobs in the speed popover, saved per song like the speed. **Custom download** renders the song you are hearing — speed, bass and reverb included — as a WAV.
- **`@name` opens the JACo's profile, `@@name` the SoundCloud one**, in the search box and on the home page — previously `@name` silently searched.
- **Merging an account now merges the history too**, and replays it to the server so the top-4 grid is not empty after a merge.
- **Usernames are `[a-z0-9_]` only** (existing names rewritten in place). `@buffer` keeps its name.
- **Download JSON** on `/playlist/<slug>/raw`.
- **The last line of a page is no longer clipped** by the fixed player bar.
- The playlist Link field is `/playlist/` plus a full-width input, and publishing reports the server's actual reason instead of "try again".
- Version 0.4.0.

### 0.3.1

**Resume where you were, readable rows, and a stream that gives up instead of hanging.**

- **Refreshing restores the playhead.** The bar now reads `0:43` and the slider sits at `0:43` immediately after a refresh — the audio is attached paused and seeked, instead of only remembering "jump here if you press play". Positions are also re-applied once the element knows its duration, because HLS and freshly-attached blobs ignore the first seek.
- **A stream that never starts now says so.** An HLS source was treated as good as soon as its *manifest* parsed; if the downloader then found no playable level, nothing failed and playback hung. Now a parsed manifest with no level buffering within ~6 seconds is a dead source: it is skipped and the next one gets a turn, so "tried 2 of 2" ends with a real error instead of silence.
- **The run time is beside the waveform, not on top of it** — the bars used to cover it.
- **Profile stats are links**: Plays opens `/<you>/most-played`, Likes and Playlists jump to their tab on the profile.
- **The playlist Link field works.** The prefix was the whole domain and squeezed the slug input to nothing; it is now just `/playlist/`, the input flexes, and the Dev mode block sits *below* the link choice so turning it on no longer pushes the field out of view.
- Version 0.3.1.

### 0.3.0

**Every link loads, on every device — plus per-song speed and real JACoS share links.**

- **The link bug, found.** `vite.config.ts` used `base: './'`, so the bundle was referenced as `./assets/index-<hash>.js`. A refresh on `/playlist/tests` resolves that against `/playlist/`, asks for `/playlist/assets/index-<hash>.js`, and `_redirects` answers *HTML* with a 200 — the script never runs and the page stays empty. Client-side navigation reused the already-loaded bundle, which is exactly why a link "worked until you refreshed". Base is now `/`, asset paths are absolute, and the service worker no longer treats an HTML answer for an asset as the app shell.
- **Speed belongs to the song.** Slowing one track down no longer slows down everything after it: the rate is stored per track id (`track_speeds`), a new track starts at 1×, and the speed popover says so. Existing global speeds migrate.
- **Nothing is selectable.** `user-select: none` on the page, text selection kept only in inputs, textareas and the raw-playlist box — dragging never leaves a highlight behind.
- **Dialogs open above the player.** Overlays reserve the player bar's height (and the phone tab bar's), so "Add to playlist" is never cut off at the bottom.
- **Recently played is searchable** — title, artist and genre, word by word — since it doubles as the list of what's already on the device.
- **Copy link copies JACoS links** — `/<artist>/<track>` for tracks, `/soundcloud/<artist>` for artists — not SoundCloud's.
- **`/playlist/<slug>/raw` survives an empty clipboard**: textarea + `execCommand` fallback.
- Accounts were reset at the owner's request: the database holds a fresh `@buffer` and `@testacc`, all old identities/libraries removed. The 31-track "Fork of gothangelz" playlist that was published as `buffer` is preserved as raw text in `docs/raw-buffer-playlist.txt` — paste it into **New playlist → Dev mode** to rebuild it exactly.
- Version 0.3.0.

### 0.2.9

**Accounts that actually exist, no online counter, and downloads at speed.**

- **Signing up works every time.** Two real bugs: the profile row was created by an `ensure` call whose failures were swallowed, and — because there was no trigger on `auth.users` — an account could exist with no profile at all. That is the account whose own page said "no JACo's profile called X", and whose name the availability check then offered as free, only for the create to fail with "taken". Now `jacos_claim_username` is called on signup *and* sign-in, its errors surface, and a failed claim rolls the half-made account back. Both orphaned accounts from this are repaired server-side.
- **"Username is taken" tells the truth.** Availability now asks the profile table (`jacos_username_taken`) instead of probing the auth service with a throwaway password — that probe both created junk identities and answered from an address that nobody owned.
- **The online counter is gone entirely** — top bar, heartbeat, `jacos_leave`, the table, the lot. Removed because it wasn't wanted.
- **Space plays again.** After dragging the timeline the slider still had focus, so Space re-pressed the slider and selected its text instead of pausing. Pointer presses no longer leave focus behind (keyboard focus still rings), and the shortcut no longer defers to a clicked control.
- **The orange block on Tracks was a focus ring, not selection** — it now only appears for keyboard users.
- **Speed changes pitch.** 1.5× sounds higher and 0.75× deeper, like a tape, with a switch to keep voices natural. The speed now also survives a reload (it was saved in the 0.5–2 range but read back as out-of-range and reset to 1×).
- **Downloading asks about speed.** If a speed is set, Save as MP3 becomes Save as 1.25× file and offers "with the current speed" (rendered in-browser, pitch shifted, saved as WAV) or "original speed" (the untouched file).
- **No more `?fresh=…`.** The grey-screen guard now reloads the *same URL* after clearing the cached shell, shows the JACo's mark while the app boots, and if it still cannot start it explains that on the page. The URL bar is never rewritten.
- **`/playlist/<slug>/raw` works with an empty clipboard permission** (textarea + `execCommand` fallback), and the "no playlist here" page points at Dev mode and at the same-named profile.
- Version 0.2.9.

### 0.2.8

**Playlist URLs, raw snapshots, and the end of the grey screen.**

- **`/public/<name>` is gone as a concept.** Playlists are `/playlist/<slug>` — one URL space that answers your own playlist first and the shared one after, so a link works for whoever made it *and* whoever was sent it. `/public/<x>` is rewritten to `/playlist/<x>` in the address bar on arrival.
- **`/<username>` is always a profile again.** It used to fall through to a published playlist with the same name, which is why `/buffer` looked like a playlist page and not a profile. No route redirects now: if there is no profile, the page says so and *offers* the same-named playlist as a link.
- **`/playlist/<slug>/raw`** shows the playlist as plain text (or JSON): name, and one numbered line per track with title, artist, duration and id. It is the answer to "is this page being built from nothing?" — a playlist page is a lookup, and this is the lookup's source. Nothing in it expires.
- **Dev mode when creating a playlist** — paste a raw block (or a JSON snapshot, a bare list of ids, or SoundCloud links) and the copy is rebuilt exactly: same tracks, same order. Because the text holds ids only, a copy taken today still rebuilds after any update or a full data wipe.
- **`/<username>/most-played`**: every song with its play count. `/most-played` now rewrites to that address.
- **"N online" actually falls.** Leaving is explicit — hiding or closing the tab sends a `jacos_leave` beacon — and the active window dropped from 70 s to 45 s, so a closed tab stops counting immediately instead of lingering for a minute.
- **You can scroll to the bottom again.** The fixed player bar used to overlap the end of the page; the page now reserves its height, on desktop and above the phone tab bar.
- **Timeline clicks never pause.** A track's waveform seeks; it no longer doubles as play/pause.
- **Hovering a track's timeline shows the seconds** under the cursor.
- **Visualiser fixed for real.** The two halves are mirrored — left channel growing left, right channel growing right, low frequencies at the seam — and mono uploads (most of SoundCloud) are detected and driven partly by RMS with a phase offset, so they no longer render as two identical, static clones.
- **No more selection block.** Tabs, buttons, sliders and waveforms are chrome: no text selection, no drag highlight, no tap flash.
- **Jump back in** shows Recently played once (it was twice), then Most played, queue and likes.
- **Most played in the sidebar** under your library.
- **A boot guard for grey screens**: if the app shell never mounts (a stale cached page pointing at deleted asset hashes), it clears the cached shell, unregisters the worker and reloads once; if that also fails it says so instead of showing an empty rectangle.
- Version 0.2.8.

### 0.2.7

**Live listeners, real play counts, permanent links, and a wipe that wipes.**

- **Fixed: refreshing `/playlist/<x>` or `/public/<x>` went grey.** A playlist that was not on the device rendered `NotFound` — but only *after* every hook had run, and the published-playlist variant kept calling hooks while a not-found page was on screen, which is the hook-order crash the error panel was catching. Playlist pages now have exactly one hook order and show a real "this playlist isn't on this device" panel instead of dying.
- **URLs are permanent, and separated.** Playlists are addressed by **slug**: `/playlist/<name>`, which both your local playlist and a published one answer to (one route tries local, then published, so an old link never dies). Accounts stay at `/<username>`. A numeric id of 8–10 digits is still a SoundCloud playlist, so nothing that worked before breaks.
- **Live "online" counter in the top bar** (not the sidebar): every open tab heartbeats every 20 s from *any* URL on the site, guests included, and the number animates one step at a time as people arrive or leave. A session is "active" if it was seen in the last 70 seconds.
- **First visit as a guest** asks, once, whether you want a profile you can share — with a plain "just keep listening" way out. It never appears again after a dismissal, and never for a signed-in account.
- **Plays are honest now.** A play counts only when **half the track has actually been heard**, measured in listened seconds rather than by where the playhead sits — dragging the timeline to the end counts for nothing. `/most-played` lists every track you have ever played, ordered by how many qualifying plays it has, with the count next to each row, and **Jump back in** now shows one Recently played card and one Most played card.
- **Dragging the timeline no longer pauses the song**: the seek control swallows the click, so seeking always wins over play/pause.
- **The "selected block" look is gone**: range inputs and the timeline no longer paint a selection rectangle, only real text is selectable, and the player bar is translucent instead of a hard black band.
- **Visualiser rebuilt again**: one continuous strip with no centre gap and equal halves, left channel on the left and right channel on the right, a 1024-point FFT with low smoothing so it lands on the beat, and log-spaced bands so bass lines read as movement instead of a blur.
- **Wiping actually wipes** — and it is the *database*, not just the browser. `@buffer` gets a scope selector (whole database / this device / both) and still needs two confirmations. The server checks the caller's JWT, so nobody else can run it. Applied live: `supabase/wipe.sql`, `supabase/accounts.sql`.
- Database housekeeping done by hand this release: stale libraries/visits removed and the `buffer`/`doue` identities cleared, so the `Buffer` username is free again.
- Version 0.2.7.

### 0.2.6

**New accounts are actually new, the UI reads like SoundCloud, and the counter is alive.**

- **Fixed: a new account inherited the last one's likes and playlists.** Signed-in library data now lives in the account's Supabase row; the browser holds only a temporary in-memory view, not a persistent library copy. Signing up can explicitly merge this session's guest library or start empty. Signing in hydrates likes, playlists, recent history and full per-track play counts from the account; switching accounts reloads the selected account's library.
- **Fixed: grey page after a refresh mid-song.** Two causes: the router could throw on an odd path (it can't now — any malformed URL falls back to Home), and the song-restore step could throw during boot (it can't now). The whole audio element tap for the visualiser is also created **once per page**, never torn down — that was the remaining way a refresh could kill both the picture and the sound.
- **Track rows now look like SoundCloud**: 112px artwork on the left, a round play button, artist + "1 year ago" + genre above the title, a full-width waveform with the duration tucked at its end, and the badge row underneath — ♥ likes, reposts, add, ⋯, then plays and comments on the right. The old #/Waveform/Time table header is gone.
- **The player bar was cramped and the title sat too high**: taller bar (84px), vertically centred metadata, and the resume line now reads plainly — **"Resume at 0:37"** with a Continue button.
- **Jump back in** gained **Recently played** as its first card and real spacing; cards open their pages instead of jumping into playback.
- **Fixed: the wordmark rendered `[\\]`.** Escaping had doubled the backslashes; it reads `[\]` now.
- **Playback speed 0.1×–10×**: presets, a slider and an exact input; pitch correction keeps voices natural up to 4× and steps aside above it.
- **Visualiser rebuilt**: left half = left channel, right half = right channel (true stereo via a channel splitter), fast attack / slow release so it kicks on the beat instead of floating behind it, mirrored outward from the centre.
- **Playlist icons removed** entirely — the picker, the glyphs and the stored field.
- **Username availability is live**: one second after you stop typing, the sign-up form says "that username is free" or "taken" — before you press anything.
- **Visit counter** in the main menu: unique visits (one per visitor per 6 hours, hashed IP + user agent, never stored raw), rolling animation as it changes, polling while the tab is open, and **a new account counts as a new visit**. SQL in `supabase/visits.sql`, RPCs already applied.
- **`@buffer` only**: Settings has a wipe-everything panel requiring two separate confirmations (type `WIPE`, then confirm again). It is not rendered for any other account.
- Version 0.2.6.

### 0.2.5

**Every profile works, every song has a URL, and the player bar finally behaves.**

- **Fixed: "Minified React error #310" on every SoundCloud profile.** The profile page computed its filtered lists *below* the loading/error early returns, so the render that first had data ran more hooks than the render before it — which React forbids. The page died exactly when it succeeded, which is why profiles showed the crash panel instead of content. Every hook in the component now sits above every return (the other pages were audited and were clean).
- **Fixed: a trailing slash turned the page grey.** `parsePath` trimmed trailing slashes *after* splitting, so `/likes/` fell past every route into "not found", which renders nothing. Paths are cleaned first now, and `/likes/`, `/doue/`, `/soundcloud/x/ugly/` all resolve.
- **URLs, as asked:**
  - Artists: `/soundcloud/<artist>` (was `/user/<artist>`)
  - Tracks: `/soundcloud/<artist>/<track>` — every song has its own page with artwork, play, like, playlist, counts and the artist link. `/<artist>/<track>` also works.
  - Playlists: `/playlist/<id>` for both SoundCloud playlists and your own (old `/playlists/<id>` links still resolve).
  - Accounts keep the bare `/<username>`.
- **New track pages** (`src/pages/TrackPage.tsx`) resolve through `/resolve`, hydrate the track, and share the player's queue so pressing play continues into whatever you were listening to.
- **Track rows behave like SoundCloud**: pressing anywhere on a row plays it; pressing the song name opens its page; pressing the artist opens theirs; the arrow buttons and menus keep their own clicks.
- **Player bar rebuilt** — one timeline instead of a stray 4px line at the top:
  - hovering the timeline shows the exact time under the cursor;
  - clicking it lands precisely where you clicked, dragging scrubs, arrow keys step one second;
  - **the timeline no longer freezes** — the animation loop used to be created after the bar's early return, so on first mount it never started;
  - a live **audio visualiser** (Web Audio, with a graceful fallback) on desktop and phone;
  - like / up-next / add / … / speed / volume grouped on the right, artwork and title on the left, transport first — that is the decluttering.
- **Refresh mid-song now restores that track paused at the same second** (saved every second, previously every five), with the setting on by default.
- **Multiple accounts per device**: the sign-in sheet lists every account that has signed in here, one tap switches (refresh token, no password), each can be forgotten, and the expiry path falls back to asking for the password once.
- **Profile settings is its own sheet** — display name, bio, public/private — instead of opening all of Settings from the account menu; App settings is a separate entry under it.
- **New icon: `[\\]`** — orange on black, generated as a real PNG set (32/48/180/192/512 + maskable), used for the favicon, the home-screen icon, the installed app and the in-app logo. No more code-drawn mark.
- Version 0.2.5.

### 0.2.4

**No more grey screens, one dialog language, and an account menu.**

- **Fixed: a refresh sometimes left a grey page with nothing on it.** Three causes, all removed:
  1. **A crashing render unmounted the whole app.** There was no error boundary anywhere, so one bad value → empty page. Every route now renders inside a boundary that shows *what* broke, keeps the nav and player alive, and re-mounts cleanly when you navigate.
  2. **Corrupted local data.** A playlist written by an older build (no `tracks`, a null name, a number where a string belonged) threw inside the sidebar render. Playlists are now sanitised on read, so stored junk can never crash anything.
  3. **The service worker cached a 404 page as the app shell.** After one bad visit every later load served that page — the grey screen. Only a real HTML 200 may become the shell now.
  If React itself fails to mount, there is finally a visible message with a working Reload button instead of a blank rectangle.
- **The sign-in screen was ugly; now it speaks the same language as everything else.** A brand header, real Sign in / Create account tabs (instead of a text link), the same buttons, inputs and radii as every other dialog, `/username` previewed live under the field, and a proper merge choice. Dialogs across the app share one padding and field style — that was why they looked unrelated.
- **New: account menu.** Pressing your name in the top right opens Profile · Profile settings · Your likes · Your playlists · Switch account · Sign out. *Profile settings* opens Settings scrolled to the account section, where display name, bio and the **public / private** switch live.
- **Profile artwork follows your plays**: one fully-listened track fills the circle, two split it in half, three become a large tile plus two halves, four is the 2×2 grid — it grows with the account instead of always showing four cells.
- **Blocked-track downloads, honestly.** A blocked track has no stream SoundCloud will hand out — no client can invent one. The sites that *do* get them resolve the song through a **second provider**. JACos now supports exactly that: point it at a resolver endpoint (Settings → Blocked tracks) and blocked tracks play and save to Offline Play through it. It is **off by default** — nothing is sent anywhere until you configure it, and the contract is documented in the app (`GET ?id=&url=&q=` → `{ "url": … }`).
- Version 0.2.4.

### 0.2.3

**Accounts, real URLs, offline play — and the "works after a refresh" bugs, gone.**

- **Fixed: "No working source … tried 2 of 2", then it plays after a refresh.** The failure retry carried its `skip` set forward, so it skipped every source it had just tried and gave up without trying anything; a reload started clean, which is why refresh "fixed" it. The retry now forgets that track's source memory, rebuilds the chain from freshly signed URLs, and gives each source a longer window (22 s) because a cold CDN is slow exactly once.
- **Fixed: "The server bridge is not deployed here", once, then fine.** Two causes: a **404 JSON** answer (SoundCloud saying one track in a playlist is deleted) was treated as "no bridge" and poisoned the session, and any HTML/empty answer was believed instantly. Now only a real route 404 counts as missing, HTML is confirmed with a `?probe=1` before it is believed, and a deleted track is retried individually so the rest of the playlist still loads.
- **No more `#` in URLs.** The router moved from hash routes to real paths (`/likes`, `/recent`, `/username`), with `pushState`, a link interceptor, back/forward support, and a one-time silent migration of old `#/…` links. Links no longer glitch, and a profile is a shareable `/username`.
- **Accounts.** Anyone can create a profile with just a username (no spaces; `._-?!` allowed) and a 6-character password. It lives at `/<username>`, public by default, showing likes, playlists and — as the artwork — your **top four most-played tracks** (a half grid with two, etc.), plus a play counter. Signed-in likes, playlists, recent history and full per-track play counts are stored in the account database. The browser holds only a temporary in-memory view; it does not persist library data locally. Signing up asks **"Merge current data with new account?"** so guest-session data is imported only when explicitly chosen.
- **Library sync**: likes, playlists and recent history are written to the signed-in account; per-track plays update the account's counters directly. The browser keeps only an in-memory view while open. Unsaved offline changes are not written to disk and disappear when the session ends. Cached *audio* stays device-local by design — sync is metadata, not re-hosted music.
- **Fixed: Library → Recently played → "See all" opened `/likes`.** It opens the new **`/recent`** page; the Recently played tiles on Home and the Library strip now open that page too instead of jumping straight into playback.
- **Playlist icons**: every playlist can carry a glyph (♪ ♥ 🔥 ☾ ★ ⚡ …) shown when it has no artwork, from the playlist page.
- **Offline play**: cache ceiling raised to **5 GB**, and **Save to Offline Play** in every track's … menu pins a track so eviction never removes it (it still works with the automatic cache switched off). **Download JACo's as an app** is in the main menu / Library header / Settings, backed by a service worker + manifest so the installed app opens with no network.
- **Mobile pass**: the profile grid, sign-in sheet, install rows, icons and diagnostics all reflow at 760 px and 420 px; nothing overflows, tap targets stay 44 px.
- Migration for the new tables/RPCs: `supabase/accounts.sql`.
- Version 0.2.3.

**Playback that survives the browser, and the features a player needs.** Patch bump from 0.2.1 — versions go 0.2.2 → 0.2.3 → … → 0.2.9 → 0.3.0.

- **Fixed: “it says it's playing but there's no sound, until I refresh”.** Browsers refuse audio that starts without a user gesture; `play()` failed, the rejection was swallowed, and the player sat at *paused* looking broken. The player now detects the autoplay block, says **“Press play to start audio”**, and the very next tap or keypress anywhere resumes — no reload.
- **Fixed: streams that silently stall.** If a stream stops advancing without firing `error` (a dead CDN connection), a watchdog switches to the next source after 15 s instead of spinning forever.
- **Fixed: “only search works, everything else errors until refresh”.** The bridge (`functions/api/sc`) cached *rejections* for ten minutes, so one 403 made every profile/playlist fail in that edge isolate. It now caches only successes, re-scrapes the `client_id` and retries on 401/403/429/5xx, sends the `Referer`/`Origin` api-v2 expects, exposes `?probe=1` health, and the client distinguishes “bridge missing” from “bridge flaky” instead of blacklisting it for 5 minutes. Bridge verdicts (404, region block) pass straight through — no more re-trying a blocked track through public CORS proxies.
- **Save as MP3** from any row or the player bar (`src/lib/download.ts`).
- **Mirror audio** for tracks with no stream at all: `infra/mirror-worker` (Cloudflare Worker, free, no keys) plus a Settings field. Blocked track → mirror → plays → cached (`src/lib/mirrors.ts`).
- **Up next panel** with Play next / Add to queue / remove / jump / clear, persisted across reloads.
- **Continue where you left off**, opt-out in Settings.
- **Playback speed** 0.75×–2×, pitch-corrected.
- **Artist page**: search within, five sort orders, and a local Follow that feeds Home.
- **Home**: “New from people you follow” and a “Jump back in” shelf.
- A shared failure translator (`src/lib/failures.ts`) so no screen ever prints “HTTP 403” again; Settings gained **Run connection check** and a mirror test.

### 0.2.1

- **Fixed: a song that played before can stop working.** Every SoundCloud stream URL is *signed*, and the signature (`track_authorization`, a JWT) expires within hours. Tracks saved in your likes, playlists or history kept the signature they were saved with, and the player's "this track already has stream formats, no need to ask again" shortcut trusted it forever — so a saved song kept answering 403 long after it stopped being playable. An expired token now counts as *missing* data, so the track is re-fetched with fresh URLs before playback.
- If the whole chain still fails, the player re-fetches the track once (bypassing the 5-minute track memo) and walks every source again before showing an error.
- **Likes and Recently played no longer store signed URLs at all** — only the fields the UI needs — so saved tracks always go through a fresh lookup. Smaller in `localStorage` too.
- Removed the numbered **"How it works"** three-step block from the home page.
- **Modals render through a portal** with an opaque, blurred backdrop, so page content can no longer paint over or through an open dialog (the New playlist sheet was showing the page's search field across its name field).
- Version 0.2.1.

### 0.2.0

**A SoundCloud-shaped shell — the mobile app's navigation, on every screen size.**

- **You can reach your library on a phone now.** That was the real bug: below 1160px the only Likes/Playlists surface was the right-hand column, which `styles.css` hid — and below 640px the header links were hidden too, so the pages existed but nothing linked to them. There is now a bottom tab bar (**Home · Search · Library**) on phones and tablets, the player bar floats above it as a mini-player pill, and **Library** is a first-class page.
- **Library page** (`#/library`) mirrors the app's Library tab: Your likes / Playlists rows with counts and chevrons, then **Recently played** (a new 24-track history, recorded when a track actually starts) and your playlists with artwork, "Playlist · n tracks" and a public marker.
- **Desktop gets soundcloud.com's left rail** instead of the old right-hand column: Home / Search / Library, library shortcuts with live counts, your playlists with artwork, a **New playlist** action and the "stays in this browser" note. Content sits in a single centred column beside it.
- **Track rows are phone-native.** Under 760px each row is artwork · title/artist/"▶ plays · duration" · like · add — the index, waveform and duration columns are gone, and tapping the artwork plays. Reordering still works on touch: the handle column comes back only while reorder mode is on.
- **Likes and Playlists pages rebuilt as app list screens**: big title, track count and total duration, a round shuffle button and a big round orange play button, plus a filter field on Playlists. Playlists are rows now, not a card grid.
- **Search tab** opens a real search screen (`#/search` with no query): its own field, then results as usual.
- Mini-player on phones: artwork, title/artist, round play/pause and like, above the tabs; shuffle/prev/next/repeat/volume stay on desktop where there is room.
- `src/components/Sidebar.tsx` is gone (superseded by `NavRail`, `TabBar` and `LibraryPage`); new `src/components/NavIcons.tsx`, `src/lib/localLibrary.ts` gained `getRecentlyPlayed()` / `recordPlayedTrack()`.
- Version 0.2.0.

### 0.1.8

- **Reorder tracks in your playlists.** Open a local playlist → **Reorder tracks**. On phones, tap the up/down controls beside a track; on desktop, drag its handle or focus it and press ↑ / ↓ (Home / End jumps to either end; Escape exits). The order is saved locally, and public playlists confirm when the shared snapshot has updated.
- Reordering never disturbs what is currently playing: the player keeps its own queue, so the next play from the playlist uses the new order.
- Track rows for local playlists are keyed by track id instead of position, so keyboard focus stays on the handle after a move; moves are announced through an `aria-live` region.
- New `moveTrackInLocalPlaylist(id, from, to)` in `localLibrary.ts` (clamped, no-ops on invalid input, persists and syncs).
- Version 0.1.8.

### 0.1.7

- **Fixed "This track has no playable stream" on search results.** api-v2 `/search/tracks` returns shallow rows without `media.transcodings`, so the source chain was built from nothing and playback gave up without a single attempt — even for tracks that play fine on soundcloud.com. The player now hydrates the track first (`/tracks/{id}`, then `/resolve` on the permalink), which brings back every format *and* `track_authorization`.
- Hydrated tracks are remembered for 5 minutes, so the extra lookup happens once per track; already-full tracks (playlists, likes) never make it.
- Failure messages now say which case it is: uploader disabled streaming (`streamable: false`), region-blocked (`policy: BLOCK`/`DENY`), or "SoundCloud listed no formats".
- Version 0.1.7.

### 0.1.6

- Fresh release so Cloudflare Pages builds and publishes the current `main` again (a new commit on `main` is what triggers the deploy).
- No behaviour changes: same playback chain, cache and settings as 0.1.5 — the footer and Settings → About now read `v0.1.6` with a new build timestamp, which is the proof the deploy landed.

### 0.1.5

- **Build stamp** — the version in the footer is the version that build was made from, and the footer tooltip plus Settings → About show the build time (injected by `vite.config.ts`, no hardcoded numbers anywhere). A page that looks older than your change is a stale deploy, and now you can prove it.
- **Reload page** button in Settings → About for exactly that situation.
- Version 0.1.5.

### 0.1.4

- **Multi-source playback chain** — cached copy → every SoundCloud transcoding (progressive, then all HLS presets) → optional custom download API. The player walks the chain until something actually plays, instead of betting on one URL.
- **Source memory** — the winning source is remembered per track and globally, so the next play starts with whatever is working on your network. Player error now retries on the next source (up to 6 hops) instead of stopping, and pressing play on a failed track re-runs the whole chain.
- **Audio cache** — the winning source is downloaded (HLS playlists are fetched and their segments joined) and stored in Cache Storage; cached audio is played before any network call, damaged entries are dropped automatically. 300 MB / 400 tracks ceiling, LRU eviction, on/off switch and stats in Settings → Playback & cache.
- **Download API setting** — plug your own resolver/downloader (`?url=` or a `{url}` placeholder, JSON with `downloadUrl`) in as the last resort.
- Version 0.1.4 (first release after 0.1.3).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Please keep the UI faithful to SoundCloud — JACos is a loving copy, not a reimagining.

## License

[MIT](LICENSE). Made by **Buffer**.
