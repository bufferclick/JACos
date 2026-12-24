# Android APK review

## Build under review

- Branch commit: `65e085987967d06a7294b8b663e396f6f315401c` (`Require active media session speed in smoke test`).
- GitHub artifact: `JACos-android-debug`, artifact ID `17799240277` (reported artifact size: 9,654,422 bytes).
- Push build and emulator run: [51660508671](https://github.com/bufferclick/JACos/actions/runs/51660508671) — successful.
- Pull-request build and emulator run: [51660516282](https://github.com/bufferclick/JACos/actions/runs/51660516282) — successful.
- These branch runs produced and tested a **debug APK**. Release signing/publication was skipped, as expected for a non-tag branch build.

## Checks that passed on the uploaded APK

The workflow checked the APK's packaged media permissions and `AudioPlaybackService`, verified the uploaded APK checksum against the build output, installed that uploaded artifact on the API 35 Pixel 2 emulator, and ran the Android instrumentation smoke test. The test exercised JACos's `PlayerContext`/NativeAudio path with a generated 120-second local WAV and verified:

- The JACos MediaSession reported `PLAYING` with positive playback speed and the expected JACos title and artist metadata.
- `AudioPlaybackService` stayed in the foreground.
- Android published a JACos MediaStyle notification with a MediaSession token and pause, rewind, and fast-forward controls.
- After sending Home and waiting, the session still reported active playback, and the foreground service and media notification remained present.

The earlier failing emulator run had reported a JACos session in `STOPPED` state at position 0 and speed 0. The pending asynchronous-seek guard was added to the patched native-audio dependency; the two successful runs above are evidence that this specific CI reproduction now passes. They do not prove every device, source, or playback path is fixed.

## Review limits

- The test covers a generated local WAV, not remote SoundCloud streams, arbitrary user files, or every queue/transition case.
- No physical handset or Samsung One UI device was tested. The One UI “active apps” screen, lock-screen behavior, Bluetooth controls, long-duration background playback, and visual alignment against the supplied screenshots remain unverified.
- Attempts to download the GitHub artifact into this sandbox failed with EOF from GitHub's redirected artifact-storage host. Consequently I could not perform a separate offline APK/DEX inspection or capture a visual screenshot here. The successful GitHub runner did install and exercise the uploaded artifact, and its workflow inspected the packaged permissions/service, but that is not a claim that the APK is perfect.
- The mobile header's Android safe-area padding is implemented in `src/styles.css` (commit `6493c9b`); visual device comparison to the supplied reference is still outstanding.
