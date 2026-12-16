# JACos for Windows

This is a minimal Rust/Tauri 2 desktop shell. It uses the Windows WebView2 runtime (the system Edge engine), not Electron or a bundled Chromium browser, and opens the hosted JACos site so the SoundCloud bridge, account services, and current web UI keep working without a separate backend.

The shell is intentionally small, but the complete memory footprint includes WebView2 and the loaded JACos page. A 10–25 MB total-RAM target is not realistic to promise for a web-based music app; the benefit over Electron is reusing the Windows WebView2 runtime rather than shipping another browser engine.

## Build

Requirements: Rust stable with the `x86_64-pc-windows-msvc` target, MSVC Build Tools, Node.js/npm, and the WebView2 runtime (the installer downloads its bootstrapper if the runtime is missing).

```sh
npm ci
npm run desktop:build
```

The NSIS installer asks whether to create Desktop and/or Start menu shortcuts. CI publishes a 30-day installer artifact on pushes and pull requests. When a matching `v*` GitHub Release is published (the tag must match `package.json`), the Windows workflow attaches `jacossetup.exe` to it.
