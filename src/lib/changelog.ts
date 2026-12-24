/**
 * Every update, in one place.
 *
 * The changelog used to live only in README.md, which meant a user had to leave
 * the app, find the repo and read markdown to learn what changed — and the
 * "what's new" notification had nowhere to point. This is the source the app
 * shows, the `/changelog` page renders and the update ping links to.
 *
 * Rules for adding an entry:
 *  - newest first, and `version` must match package.json's current version for
 *    the top one;
 *  - write it for the person using the app, not for a git log: what changed,
 *    why it mattered, no jargon and no emoji.
 */

export interface ReleaseNote {
  version: string;
  /** A product milestone card, kept separate from the package version history. */
  milestone?: boolean;
  /** ISO year-month of the release; exact day is intentionally not shown */
  month: string;
  /** one line: the shape of the update */
  headline: string;
  /** the things it changed */
  items: string[];
  /** fixes, listed separately so they read as repairs and not features */
  fixes?: string[];
}

export const RELEASES: ReleaseNote[] = [
  {
    version: '1.0.4',
    month: '2026-12',
    headline: 'Mobile playlist handoffs stay on the native path',
    items: [
      'Phones now prefer browser-native streams when a playlist advances. If a handoff must fall back to HLS, JACos first tries to download and play the complete local track; ordinary progressive tracks still stream, and a successful copy is cached when automatic audio caching is enabled.',
    ],
    fixes: [
      'The current media resource stays attached while a mobile queue handoff is prepared. The new track timeline stays at zero until its audio starts, and your saved volume and mute setting are left untouched.',
    ],
  },
  {
    version: '1.0.3',
    month: '2026-12',
    headline: 'Every JACos profile has one clear address',
    items: [
      'Profiles now live at /u/<username>. Their Most played, preview, moderation, uploaded songs and notifications routes stay under that profile address.',
      'Old bare profile links redirect to /u/<username>. Existing /<username>/<song> JACo’s links and /soundcloud/... routes keep working unchanged.',
    ],
  },
  {
    version: '1.0.2',
    month: '2026-12',
    headline: 'The Playlist action is easy to find on phones',
    items: [
      'The mobile player now puts a labeled Playlist button beside Repeat in the transport row. It opens the same Add to playlist dialog as desktop.',
    ],
  },
  {
    version: '1.0.1',
    month: '2026-12',
    headline: 'Playlists follow their order, with a more reliable mobile player',
    items: [
      'The Add to playlist control stays within reach in the mobile player.',
    ],
    fixes: [
      'Starting a playlist normally follows its listed order even if shuffle was left on elsewhere; Shuffle All still shuffles.',
      'Background-tab timer throttling no longer triggers a false stream-stall recovery. If the browser pauses active playback while hidden, the player tries to resume at the same track and position when you return.',
    ],
  },
  {
    version: '1.0.0',
    month: '2026-12',
    headline: 'Full player controls on phones, a clearer unblock hunt, and the JACos v1 milestone',
    items: [
      'Playback speed on a phone now includes presets, a custom slider, an exact value field, and the pitch-follows-speed setting.',
      'The player’s three-dot options open as a centered dialog on phones instead of a bottom sheet.',
      'Site owners can remove active unblock requests; the hunt count reflects songs waiting for copies, not the number of notifications sent about them.',
    ],
    fixes: [
      'An accepted unblock earns +10 fame total, not +11.',
    ],
  },
  {
    version: '1',
    milestone: true,
    month: '2026-12',
    headline: 'JACos v1 brings the whole player and unblock hunt together on every screen.',
    items: [
      'The complete speed controls travel with the mobile player: choose a preset, fine-tune a custom rate, enter an exact value, and decide whether pitch follows speed.',
      'The options dialog stays centered on phones, while the unblock hunt stays focused on songs that still need a playable copy.',
      'Site-owner moderation can clear an active request, and an accepted unblock earns +10 fame total.',
    ],
  },
  {
    version: '0.9.9',
    month: '2026-12',
    headline: 'Track changes that stay audible, and a real RAM reading',
    items: [
      'The shared player audio stays on the browser’s native path, so cross-origin SoundCloud streams do not become silent inside a Web Audio graph while the playhead keeps moving.',
      'The visualiser uses its playback-clock fallback when no safe analyser graph is available.',
      'The Windows app now reports JACos and its WebView2 process-tree memory use. Partial totals are clearly marked as lower bounds.',
    ],
    fixes: [
      'Automatic track changes preserve the listener’s existing volume and mute setting; switching songs does not change or save a different value.',
      'Touch devices using desktop-site mode are recognized so optional background caching does not compete with live playback.',
      'A failed RAM refresh keeps the last successful reading visible instead of discarding it.',
    ],
  },
  {
    version: '0.9.8',
    month: '2026-12',
    headline: 'Your account is the library; the browser is only a temporary view',
    items: [
      'Likes, private playlists, recently played tracks and play counts are no longer written to browser storage. Signed-in changes go to that account in Supabase; guest changes last only in memory and disappear on reload.',
      'Signing in is the explicit point where a guest session can be merged into an account. Switching accounts clears the previous account’s in-memory library first, so one person’s private library is never copied into another account.',
      'Existing browser library keys and per-account snapshots are removed. A matching legacy account library can be migrated to its account; an unowned guest library is never silently uploaded.',
      'Preferences and cached audio remain device-local. If an account write fails, the change is marked unsaved and retried only while the page stays open; no browser copy is presented as saved.',
    ],
    fixes: [
      'Ordinary library saves can no longer import stale browser play counts or resurrect a count that was forgotten or cleared. Play counts are written by their account RPCs; only an explicit guest/legacy merge can import old counts.',
      'Recently viewed SoundCloud profiles are now session-only too, rather than sharing the old localStorage key used by track history.',
    ],
  },
  {
    version: '0.9.7',
    month: '2026-12',
    headline: 'Phone playback, clearer profile privacy, and profile links that go where they should',
    items: [
      'On phones, playback stays on the browser’s native audio path; track details and transport controls appear on the lock screen where supported. Background playback still depends on the browser and operating system.',
      'Plays and listening time can be hidden separately from the Most played list. Privacy settings are enforced by the profile endpoints as well as the page.',
      'Likes and Playlists counts open the matching profile sections, while Hypes and Hyped open their people lists.',
    ],
    fixes: [
      'Profile switches keep their saved values after a refresh and revert if saving fails.',
      'Most-played artwork links and play buttons are separate controls, so playing a track no longer swallows the profile link.',
      'The notification inbox stays in normal page flow so older entries remain scrollable on a phone.',
      'Profile-song Like buttons match the other Like chips, and active hearts and play controls use foreground colours chosen for the profile accent.',
    ],
  },
  {
    version: '0.9.6',
    month: '2026-12',
    headline: 'No flash on load, an unblock hunt that knows when it is done, and artwork where it was missing',
    items: [
      'The unblock hunt is honest now. A request leaves the list the moment an accepted copy of that song exists — whether or not the request row itself was ever marked done. Harvey was accepted, playing, and still being asked for.',
      'Reordering a playlist shows each song’s artwork. The cover is back beside the drag handle, so you can see what you are moving instead of a list of titles.',
      'A request carries the blocked song’s picture, so the upload page, the request page and the hunt all have something to show for a song nobody has a cover for yet.',
    ],
    fixes: [
      'Refreshing the app no longer flashes the default orange before your own colour appears. The colour was being read back correctly and then thrown away by a check that ran before the account had loaded.',
      'The artwork tile on the unblock upload page is never an empty outlined square: if the blocked song has no picture stored, it is fetched by its SoundCloud id, and when there is still nothing it says so.',
      'The “My songs” list is gone from the inbox. The review queue and the notifications are what that page is for; your uploads have their own page.',
    ],
  },
  {
    version: '0.9.5',
    month: '2026-12',
    headline: 'Switches that stay switched, an unblock hunt that closes, and a playlist you can really drag',
    items: [
      'Profile switches now remember themselves. Turning Likes off keeps it off — the two editors were reading "is it hidden from *me*", which is always no, instead of the value you saved.',
      'Preview profile, on your own page only: /<you>/preview shows exactly what a visitor gets, with the switches applied. The banner at the top takes you back.',
      '/notifications is two places now — /notifications/inbox and /notifications/unblock — and pressing an unblock notification lands on the hunt with that request lit up.',
      'Pressing anywhere on a notification reads it and opens it. It used to need its own "Mark as read" button, and opening the page marked everything read whether you had looked or not.',
      'A fulfilled unblock can be played from the notification: Listen puts it in the player at the bottom, like any other song.',
      'Reordering a playlist is a drag now: the song follows your finger, the page scrolls when you reach an edge, and everything else on the row (play, like, waveform, ···, remove) is hidden while you reorder.',
      'Unblocking wears the blocked song\u2019s own artwork by default. Pick a different one from your likes if you want to.',
    ],
    fixes: [
      'The unblock hunt only lists songs that are still open or claimed. Fulfilled requests used to sit there for a fortnight next to the one real ask.',
      'Only one copy can be in review for a request at a time — the request page says who is on it instead of letting two people race. If that copy is denied, the request opens again by itself.',
      'Accepting an unblock now completes the request and tells everyone who asked, with a link to the song that plays.',
      'The playlist-link example now uses “my playlist.”',
      'A visitor can no longer open the list of people behind your Hypes and Hyped counts; they see the number, you see the list.',
    ],
  },
  {
    version: '0.9.4',
    month: '2026-12',
    headline: 'A phone gets one column, and the player keeps its ···',
    items: [
      'The home page on a phone is a single column again: the wordmark, the tagline, the search box and the leaderboard stack under each other, full width, nothing underneath anything else.',
      'The player\u2019s ··· button is on a phone again \u2014 it opens the sheet with volume, speed, shuffle, repeat and the queue.',
    ],
    fixes: [
      'Fixed: a desktop layout rule was being applied to phones and winning. The hero was told to be two columns (one of them 300px fixed) at every width, so on a phone the text was squeezed into about 110px and the leaderboard was painted across the wordmark. The rule now only applies from tablet width up.',
      'Fixed: the ··· button was hidden by an older rule that outranked the one meant to show it.',
    ],
  },
  {
    version: '0.9.3',
    month: '2026-12',
    headline: 'The phone player, the phone menu, and profile switches that mean what they say',
    items: [
      'Every player control is back on a phone: shuffle, previous, play, next and repeat sit on their own row, with the like and the ··· beside the title.',
      'A phone now has a menu. The ☰ in the header opens everything the desktop rail carries — JACo’s songs, likes, playlists, recently played, most played, your page, the changelog and the version you are running.',
      'Profile visibility is a switch now, on your page and in Settings, so "show likes" reads as on or off instead of a tick box that meant the opposite.',
    ],
    fixes: [
      'Switching a section off now hides it for real: the stat on your page reads — instead of the number, and the section itself says it is private.',
      'The phone player no longer jumps. It used to shrink to a strip as you scrolled and spring back on the next tap, moving the bar (and whatever was under your finger) by nearly 50px. It holds one height now.',
      'Likes and playlists numbers were shown even when you had switched them off; both respect the switch.',
    ],
  },
  {
    version: '0.9.2',
    month: '2026-12',
    headline: 'A follow is a hype, playlists start on the first press, and the layout fits the screen you have.',
    items: [
      'Hypes and Hyped are the pair now: Hypes is who hyped you, Hyped is who you hyped — the follow list, with names and pictures. The separate "Following" number is gone, because hyping someone *is* following them and two numbers for one thing was never right.',
      'Listening time is only counted from what the server has recorded for *that* account. It used to fall back to a counter shared by the whole browser, which is why every profile showed the same made-up figure. Everyone\'s listening time was reset to zero with this release.',
      'The account menu now lists the other accounts on this device — each with their picture — and switches with one press, instead of sending you into a sign-in form to find them.',
      'Sign-in sessions no longer end because a tab was closed, the network dropped for a moment, or a refresh token rotated. Only the auth server refusing a token ends a session.',
      'A hype notification opens the profile of the person who hyped you, not your own page.',
      'A JACo\'s song in Most played opens that song\'s JACo\'s page. It used to build a SoundCloud address out of the song\'s id and land on a page that cannot exist.',
      'A guest entry on the leaderboard is now the four-cover mosaic a profile shows rather than one letter, and the board reads the profile picture if there is one.',
      'The layout uses the window it is given: the content column grows with the screen instead of stopping at 1240px, the rail appears from 1024px, and the top bar lines up with the page at every width.',
      'Saving a profile or a theme repaints the app, so the name beside the logo is the new name immediately instead of on the next reload.',
    ],
    fixes: [
      'Adding a song to a playlist from the player no longer opens its sheet below the bottom of the screen. The bar\'s blur made it the containing block for a fixed overlay; the sheet is portalled to the page now.',
      'One press on a song in a playlist starts it, and it starts when the sound is there rather than several seconds later: a source that is loaded but starved no longer counts as ready, and the next one gets the press.',
      'A song never restarts mid-song when a stream stalls or switches source — every recovery keeps the second it died at.',
      'A profile no longer reloads itself while you are reading it. Live updates redrew the page through the loading skeleton, and the boot recovery could fire a forced reload on a page that had already drawn.',
      'Plays on someone else\'s profile is a number, not a link. Their listening history is theirs.',
      'On a phone the notification panel sits inside the screen instead of hanging off the left edge, and the account menu opens under your name at the top.',
      'Profile settings save without the "could not choose the best candidate function" error — two overloads of the same RPC existed and one of them is gone.',
    ],
  },
  {
    version: '0.9.1',
    month: '2026-12',
    headline: 'Listening time on the leaderboard, a Hyped count with receipts, and a wipe that really wipes.',
    items: [
      'The leaderboard now ranks total listening time instead of play counts — seconds, then minutes, then hours, then days. The old plays board is still there as the second tab, beside Fame and Hypes.',
      'Your profile has a Listening stat next to Plays, counted from the audio you actually hear: it adds up in the background every 30 seconds and again when you pause or leave the page.',
      'Hypes and Hyped are now a real pair on every profile: Hypes is who hyped them, Hyped is who they hyped, each one opening the list of people behind the number.',
      'Following is published too, so the count on a profile means something to everyone and not just to the browser that did the following.',
      'Reset data now clears fame and hype along with the libraries, and the panel tells you how much fame and listening time it threw away instead of claiming there was nothing there.',
      'Hypes and Hyped cannot be hidden, and the settings say so in plain words instead of leaving a gap where a switch should be.',
    ],
    fixes: [
      'The owner badge was cut off in the account menu: “Buffer’s Personal Account” now wraps instead of being clipped, and @pc carries exactly one badge.',
      'One press on a song in a playlist starts it. Before, a first press on the row could land before the list had settled and looked like it did nothing.',
      'A song no longer jumps back to the beginning mid-listen. If a stream dies the player moves to the next source — or to the cached copy — and picks up at the same second instead of restarting from 0:00.',
      'The hero leaderboard and its tabs fit at every width, and the stat row on a profile keeps its numbers aligned.',
    ],
  },
  {
    version: '0.9.0',
    month: '2026-12',
    headline: 'Choose what your profile shows, a second account with the owner powers, and a removal that really removes.',
    items: [
      'Profile settings now has What your profile shows: Plays, Likes, Playlists, Fame and Songs, each on or off. Off means it disappears for everybody but you — the number, the list and the section. Nothing is deleted.',
      'The same switches are on your profile, under Edit profile.',
      'Hypes and Following are not on that list, on purpose and by design: who hyped you and who you hyped is the public record of the site. It always shows, and the settings say so rather than leaving a gap.',
      '@pc (JACo\'s ID 1031) is now an owner account with the same powers as @buffer — the mod panel, the review queue and the wipe — and carries the badge Buffer\'s Personal Account instead of Site Owner.',
      'Accounts can carry a named badge now. The badge is a label; the powers are the flag. They are separate, so a personal account does not get introduced to visitors as *the* site owner.',
      'Removing a song from Most played asks "are you sure?" first — and it now genuinely removes it. The play counter lived in two places (this browser and the server) and only the browser was being cleared, so the profile kept the song. Both are cleared now, and the count comes off the profile total too.',
      'Clear history clears the profile counter as well.',
      'Leaderboard is out of the sidebar and out of the Library shortcuts. It is on the home page and at /leaderboard, which is enough.',
    ],
    fixes: [
      'Signing in as a two-character name (@pc) worked and then said "That username is too short — try another." The three-character rule is a signup rule, and it was being applied to a sign-in that had already succeeded. Sign-in no longer applies it.',
      'The account switcher kept saying @pc\'s sign-in had expired: switching now adopts the refresh token again, and a failed switch is explained instead of repeated.',
    ],
  },
  {
    version: '0.8.1',
    month: '2026-12',
    headline: 'An update that reaches the tab you already have open, and a real phone pass on everything v0.8.0 added.',
    items: [
      'The app now checks whether the server is running a newer build than this tab — every few minutes, and whenever you come back to the tab. If it is, a Reload button appears; nothing reloads under you mid-song.',
      'The service worker\'s shell cache is versioned again, so a release actually replaces the old app instead of being answered from cache. That is why v0.8.0 could be live while your browser kept showing 0.7.',
      'The build writes version.json, so "which version is deployed" is a question with a file for an answer.',
    ],
    fixes: [
      'Phone: Most played had four things in a three-column grid, so the remove button dropped onto a line of its own under every row.',
      'Phone: the profile stats are 2 × 3 tiles instead of 3 × 2, so Following no longer hangs alone beside two empty cells.',
      'Phone: JACo\'s ID stacks — the number and a full-width Copy JACo\'s ID.',
      'Phone: the notification tabs are two even buttons on their own line, and Mark all as read is full width.',
      'Phone: the leaderboard gets full-width rows, bigger faces and full-width tabs; the home page\'s version is a full-width block instead of a narrow card with dead space beside it.',
      'Phone: the account button keeps the picture and the handle, and the Site Owner badge shrinks to its mark instead of pushing the name off.',
      'Phone: the remove-history × is a real 36px target, no longer overlapping the like count.',
      'Phone: the owner\'s review buttons lay out two per line with the reason field across the full width.',
      'App settings offered speed presets only up to 2× although playback allows 3×.',
      'Upload review copy said @buffer; it says the site owner, which is what actually decides it now.',
    ],
  },
  {
    version: '0.8.0',
    month: '2026-12',
    headline: 'A leaderboard, prime IDs, hype you can click, and a phone player that steps aside.',
    items: [
      'Leaderboard: /leaderboard ranks everyone by total plays, fame and hypes, with the picture and the number. The home page had an empty right half; that is where it lives now.',
      'Hype is a real pair on every profile, like Followers and Following: Hypes is who hyped them, Following is everyone they hyped. Both open a list.',
      'Hyping now moves the number the instant you press it. It used to wait for a background refresh, which looked exactly like nothing happening.',
      'Every account has a JACo\'s ID: a prime number that never changes. App settings shows it at the bottom with Copy JACo\'s ID.',
      'Change your username whenever you like, once every ten minutes, in App settings. The old name goes back into the pool for anyone to take, and your songs move with you.',
      'The site owner is a flag on the account, not a username. @buffer keeps the mod panel, the review queue and the wipe tool after a rename, and a stranger taking the freed name gets none of it. A Site Owner badge sits next to the name.',
      'Notifications are two lists: Inbox, and Unblock hunt. Accepted unblocks no longer bury everything else.',
      'Remove a song from Recently played or Most played, and clear the history outright.',
      'Usernames are three to twenty characters now.',
    ],
    fixes: [
      'The top-right account button shows the picture the account picked, the display name and the handle underneath, with a space between them.',
      'The phone player is 60px instead of 84, and drops to a 38px strip as soon as you touch the page — so a menu opened near the bottom is never covered. Touch the strip and the full bar comes back.',
      'A play now counts at three quarters of the track, measured in listened seconds. Skipping past the middle does not earn one; a full listen in a throttled background tab still does.',
      'Playback speed tops out at 3× instead of 10×.',
      'On a profile, the chosen picture is a rounded square rather than a circle with one colour in it.',
      'Phone search understands @name and @@artist exactly like the desktop box, and the handle line on a profile has breathing room.',
    ],
  },
  {
    version: '0.7.0',
    month: '2026-12',
    headline: 'Profiles you control, a card that is just the song, and a phone player that gets out of the way.',
    items: [
      'Liking a song from a profile works on the first press and stays liked. The heart fills, the count moves, and a refresh no longer puts it back.',
      'The edit profile panel saves itself. Type a name or a bio and it is written 800ms after you stop typing; switches are written immediately. There is no Save button to forget.',
      'Per-section privacy. A profile can hide its plays, its likes, its playlists and its fame independently, and the Public switch really does make the page private now — the server had been ignoring it.',
      'Most played is yours. Another account\'s full listening history is no longer a page you can open; their profile shows the four tracks they play most, and nothing deeper.',
      'Hyped: a page at /hyped listing everyone you have hyped, newest first, with the day you did it. Before, hype was a number with no receipts.',
      'Copy SoundCloud link in a song\'s ··· menu, next to Copy link — for the songs that came from SoundCloud, and for unblocks, which link back to the page that refuses to play them.',
      'A notification is read when you press it, and single entries can be marked read without clearing the whole inbox.',
      'An unblock that has been fulfilled says See blocked song on JACo\'s instead of sending you to the page that will not play.',
      'A fulfilled unblock request leaves the notifications. They used to pile up after the song was live, so real ones got lost in the list.',
      'Unblocking a song no longer forces that song\'s picture onto the upload: its cover is offered as one choice among your likes, and any other picture can be used instead.',
    ],
    fixes: [
      'Refreshing no longer shows the default orange for a moment before your theme appears. The accent is painted by the first inline script, before the app bundle is even fetched.',
      'The link preview under a shared song is the song: its own cover, its length, its artist and its play count, with the card\'s colour taken from that cover. The orange banner with the collage on it is gone, for songs, profiles and the site itself.',
      'A profile link previews with the person: their picture, their song count, fame, plays and hypes, in their own theme colour.',
      'The orange JACo\'s mark is gone from the home page hero. It stays in the sidebar, where it belongs.',
      'The phone player is shorter and no longer covers the page: two rows, the transport beside the title, and no Resume chip. On a very short screen it drops the seek line rather than growing.',
      'The Continue button next to a restored song is gone. The play button was already there, twice as large, right beside it.',
      'A profile you are not allowed to see no longer shows you zeros: hidden sections say Hidden.',
    ],
  },
  {
    version: '0.6.0',
    month: '2026-12',
    headline: 'An unblock request is a page, a phone layout that behaves, and fame that adds up honestly.',
    items: [
      'An unblock request has its own page at /request/<id>. It shows the song, who asked and when, whether anybody can already play it, and a Submit a file button that opens the upload form with that song already attached. Before, the notification opened the whole songs list.',
      'The notifications bell has a Mark all as read button. Opening the bell no longer marks everything read by itself.',
      'The JACo\'s link preview on the home page and on a profile no longer carries a picture. A song keeps its artwork.',
      'The phone player is one compact bar again: artwork, title, like, one full-width seek line and the transport buttons. Speed, volume, queue, shuffle and repeat are in the ··· sheet. It used to stack on top of a floating "pill" layout and cover a third of the screen.',
      'Profiles on a phone: the hero stacks, stats are a grid of tiles that never overlap, actions are thumb-sized, and the most-played grid is two across.',
      'Most played is back on the phone: it was only reachable from the sidebar, which phones do not have. It is a Library shortcut now.',
      'The likes and playlists shelves no longer sit under the player or the tab bar.',
      'The play count no longer prints under a song on a profile, and the unblock tag is a proper badge.',
    ],
    fixes: [
      'An accepted unblock awarded +11 fame: the song\'s +1 was being added to the unblock\'s +10. It is 10.',
      'The page was painted in the default colours before the theme was applied. The theme is now on the root before the first frame.',
    ],
  },
  {
    version: '0.5.2',
    month: '2026-12',
    headline: 'A chromatic logo, a fame history you can actually read, and a refresh that starts in your own colours.',
    items: [
      'The link preview is now the JACo\'s mark in a chromatic gradient on a dark card — the same image on phones and on desktop, with no small-text version for mobile.',
      'Refreshing while a song plays puts you back on that song at the second you left, paused, with one press to continue. Pressing a song anywhere still starts it at 0:00.',
      'No more flash: the app is not painted until the theme is known, and the last theme you used is applied before the first frame — including a profile\'s colour when you open a profile link.',
      'The fame history is a real list: what the award was for, the song it was for, the day, and the amount in a badge that is solid for an unblock and tinted for a song.',
    ],
  },
  {
    version: '0.5.1',
    month: '2026-12',
    headline: 'The song list works again, a play always starts at the beginning, and the phone layout is a phone layout.',
    items: [
      'A song always starts from 0:00. Nothing remembers where you were any more — the last session is still offered, it just begins at the beginning.',
      'Most played is public: open anyone\'s profile, press the Plays number or the most-played link, and see their list. A private profile answers plainly that its listening stays private.',
      'Fame on a profile is clickable and opens the full history: every award, the amount, the song, and the day it happened.',
      'The header is the wordmark only — the drawn mark beside it is gone.',
      'Phones get a real app layout: one header row with only what matters, a search field at the top, a player that stacks with its own full-width timeline, and the rarely used controls (speed, volume, queue, shuffle, repeat) in a bottom sheet behind a single button.',
      'Bottom sheets instead of centred dialogs, 40px touch targets, and nothing clipped: long titles and meta lines wrap instead of running off the edge.',
      'Song rows no longer print a play count next to the duration — it read "“3:05 · 0 playsunblock”". The unblock tag is a proper badge now.',
      'Link previews got a new card and the page tags are fixed, so a JACo\'s link in Discord shows the artwork, title and description.',
    ],
    fixes: [
      '/songs returned 404: the path was reserved in the router but never matched.',
      'Open Graph tags were never actually replaced: an escaped regex in the preview function could not match a real meta tag.',
    ],
  },
  {
    version: '0.5.0',
    month: '2026-12',
    headline: 'Every surface follows your colour, our own songs look like songs, and the app can tell you what changed.',
    items: [
      'The site mark, the audio visualiser and the waveforms now use your theme colour instead of staying SoundCloud orange.',
      'Page, card, field and selection colours are built from your theme, and text on top of it flips between black and white by brightness.',
      'JACo’s songs are listed one per row — the same shape as a search result — with artwork, waveform, likes and length.',
      'A changelog inside the app, linked from the bottom of the sidebar, the account menu and an Updates tab on phones.',
      'Update notifications: the first load of a new version tells everyone, with a button to that exact release.',
      'Mark all as read in notifications.',
      'Link previews with real artwork and details when a JACo’s link is shared.',
      'Profiles on a phone: stacked hero, stat tiles, full-width buttons and a two-across most-played grid.',
    ],
    fixes: [
      'The JACo’s songs page is readable on every device again after the crash fix.',
    ],
  },
  {
    version: '0.4.9',
    month: '2026-12',
    headline: 'Themes that cover the whole app, unblock requests you can follow, and a changelog you can read here.',
    items: [
      'Your theme now paints every page, not just your profile — and visiting someone else wears their colour until you leave.',
      'Text on top of your colour flips to black or white by how bright the colour is, so a pale theme stays readable.',
      'A blocked song with no copy can be requested from the song itself. Everyone else is told, and the first accepted copy wins.',
      'A song somebody is already unblocking says so, and offers to tell you when it lands. Saying yes also hypes whoever delivered it.',
      'JACo’s songs are listed one per row, the same shape as a search result.',
      'Fame opens a list of every award, with the reason and the date.',
      'The audio visualiser and the waveforms now follow your theme’s colour instead of staying SoundCloud orange.',
      'This changelog, the update notification, and a “mark all as read” button in notifications.',
    ],
    fixes: [
      'The app would not open at all after a theme change: applying a theme re-entered itself until the browser ran out of stack.',
      'Unblock requests were saved but nobody was told, because the tables behind them had no database permissions.',
      'The JACo’s songs page crashed on every load because the query left out each song’s audio file.',
      'The “…” menu was clipped near the top of the screen; it now opens downward when there is no room above it.',
    ],
  },
  {
    version: '0.4.8',
    month: '2026-12',
    headline: 'The wipe finishes, our own songs stop pretending to be blocked, and a song page shows its uploader.',
    items: [
      'The wipe clears the audio files too, through the storage API instead of SQL.',
      'A JACo’s song has no unblocks and cannot be unblocked — the menu, the badge and the upload form all agree.',
      'No play counter on our own songs; the page shows the length and the JACo’s tag instead.',
      'A song page shows the uploader’s picture and handle.',
    ],
  },
  {
    version: '0.4.7',
    month: '2026-12',
    headline: 'Your own songs link to your own pages, blocked songs play their copies, and profiles get a colour.',
    items: [
      'JACo’s songs in the player bar link to /<user>/<song> instead of a SoundCloud address that does not exist.',
      'A blocked song plays its uploaded copy automatically before it reports a failure.',
      'One press plays: a silent source retries, then falls back, without a second tap.',
      'Profiles get a theme colour, worn while you are on that profile.',
    ],
  },
];

/** The newest release, which is what the update notification names. */
export function latestRelease(): ReleaseNote {
  return RELEASES[0];
}
