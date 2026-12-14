# JACos mirror worker

Plays the songs SoundCloud won't hand to a browser — the ones whose uploader
turned off off-platform streaming, or that are region-locked. A browser can't
get audio for those, but a server can fetch what SoundCloud still serves, and
that is all this worker does.

**There is no free keyless SoundCloud *download* API.** api-v2 mirrors hand back
the same `403` the browser already got, and the paid scrapers are paid. So the
free option is running the resolver yourself: this file, on Cloudflare Workers'
free plan, no account beyond Cloudflare, no key.

## Deploy (2 minutes)

```bash
npm i -g wrangler
wrangler login                # free Cloudflare account
cd infra/mirror-worker
wrangler deploy
```

Wrangler prints a URL like
`https://jacos-mirror.your-name.workers.dev`.

Open JACo's → ⚙ Settings → **Mirror audio**, paste

```
https://jacos-mirror.your-name.workers.dev/?url=
```

and hit Save → Test mirror. Blocked tracks now play, and the audio is cached in
the browser after the first success.

## Endpoints

| Request | Answer |
| --- | --- |
| `GET /?url=<soundcloud track url>` | `{ ok, url, downloadUrl, kind, title, artist }` |
| `GET /?url=<soundcloud track url>&file=1` | the audio bytes (Range-aware, HLS joined) |
| `GET /?health=1` | `{ ok: true, version }` |

JACos also accepts any endpoint that speaks this shape, so an existing resolver
you already run works too.

## What it can and cannot rescue

- ✅ Uploader disabled off-platform playback, region-locked, Go+-only pages.
- ❌ Tracks deleted from SoundCloud entirely — there is no audio left anywhere.
- ⚠️ Hosting other people's audio is a copyright question, not a technical one.
  Keep it personal, keep the cache short (it is: 1 hour), respect uploaders.
