# JACos for Windows

This is a small Rust/Tauri 2 desktop shell. The interface is bundled locally, so the app can show its splash screen and start without first loading the website. It uses the Windows WebView2 runtime (the system Edge engine), not Electron or a second bundled Chromium browser. SoundCloud API requests use the read-only JACos Pages bridge; account and playlist services continue to use their configured hosted APIs.

The shell is intentionally small, but the complete memory footprint includes WebView2 and the loaded JACos page. A 10–25 MB total-RAM target is not realistic to promise for a web-based music app; the benefit over Electron is reusing the Windows WebView2 runtime rather than shipping another browser engine.

## Build

Requirements: Rust stable with the `x86_64-pc-windows-msvc` target, MSVC Build Tools, Node.js/npm, and the WebView2 runtime (the installer downloads its bootstrapper if the runtime is missing).

```sh
npm ci
npm run desktop:build
```

## GitHub Actions

`.github/workflows/windows-app.yml` builds the NSIS installer on branch pushes, pull requests, manual dispatches, and published releases. It uploads the installer as the `jacossetup.exe` workflow artifact. For a published tag matching `v<package.json version>`, it also attaches `jacossetup.exe` to the GitHub Release. This build does not require an updater signing key.

The app contains the Tauri updater plugin, but this workflow only publishes the installer executable. Signed updater archives and `latest.json` are not produced yet, so automatic updating will remain inactive until those release assets are added.
