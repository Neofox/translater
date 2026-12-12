# NeoTranslate

A streaming translator and language-learning tool, EN↔KO first. Go
(`net/http` + templ) serves the page; htmx 4 with the `hx-sse` extension and a
few plain ES modules drive it; Tailwind v4 compiles the stylesheet; the OpenAI
Go SDK streams structured output from the Responses API. The prompts, schemas
and UI strings live in the language-neutral contract under
`shared/translation`, which the binary embeds.

Routes: `GET /` (page), `POST /translate` (one streaming run,
`text/event-stream`), `POST /speech` (pronunciation PCM, `audio/L16`),
`POST /warm` (free warm-up), `POST /prefs` and the hashed `/static/` assets.

`AGENTS.md` describes the architecture and the product rules in detail.

## Working with messages

- When reading a message in your UI language, choose **Reply in Korean**
  (or the original language) to quote it and start a reply. The quote
  includes the translation for reference. This works when the original
  fits the 1,000-character context limit and no other message is attached.
  Opening a reply makes no translation request. Dismiss the quote before
  typing to return to the incoming message.
- Under **Context** or **Replying to…**, select a recipient to guide
  wording within the selected tone. **Clear** keeps this context for the
  next draft. Use the × on the context to remove it. Manually entered
  context lives in the tab's session storage. Quoted messages and recipient
  choices stay in page memory.
- Short replies default to sentences. Choose **Dictionary** or **Use as
  sentence** to switch how a short input is interpreted. Use **Polish** to
  rewrite in the original language. **Compare wording** highlights changes
  after a rewrite or adjustment. These actions start a translation, while
  opening the comparison uses the result already on the page.
- Listen to the original text or open a phrase to hear it on its own.
  Select **0.8×** in Settings for slower playback at the same pitch.
  Speed changes apply locally to the next playback.
- Paste a screenshot into the source or choose the scan icon to open a
  PNG, JPEG or WebP. The browser loads about 7.5 MB of English and Korean
  recognition files on first use. Images stay on the device. Check the
  words and inferred speaker breaks in the editable preview. Only after
  confirmation does the text go through normal translation with the
  current context and recipient.

## Local development

Use the Go version in `go.mod` and npm with Node.js 24.15+ on the 24.x line
or Node.js 26+. The tooling tests use Node's TypeScript support. The
`go.mod` tool directive supplies templ. Run `npm ci` to install Tailwind
and lucide-static (icons).

```sh
npm ci
make generate        # icons, templ, CSS
OPENAI_API_KEY=… go run .          # http://localhost:3000 (PORT overrides)
make test            # go vet, go test, node --test for the client modules
make size            # gzip budget of the page's scripts and stylesheet
make check           # regenerate and fail when a committed file is stale
npm run typecheck    # the TypeScript tooling (e2e suite, evals)
```

Browser tests live in `e2e` (`npx playwright install chromium webkit` once,
then for example `npm run e2e -- --grep @core`). They start their own fake
OpenAI server (`cmd/fakeopenai`) and never make paid calls. The visual
regression suite writes baselines with `npm run e2e:visual:update` and
compares with `npm run e2e:visual`.

## Environment

Empty values count as unset. An invalid translation or speech setting never
takes the page down: every run answers with the localized configuration
error instead, naming the variable only. `.env.example` lists them; keep
credentials in ignored env files or Vercel environment settings.

| Variable                       | Default                      | Secret | Notes                                                                                                                                             |
| ------------------------------ | ---------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENAI_API_KEY`               | (none)                       | yes    | Read per request. Missing: translations and speech end with the configuration error.                                                              |
| `TRANSLATE_MODEL`              | `gpt-6-luna`              | no     | One exact OpenAI model id (`^[a-z0-9][a-z0-9._-]*$`, case-insensitive). No fallback model. The default comes from `shared/translation/meta.json`. |
| `TRANSLATE_REASONING`          | `none`                       | no     | `none`, `low` or `medium`.                                                                                                                        |
| `TRANSLATE_SERVICE_TIER`       | `fast`                       | no     | `default` or `fast` (OpenAI priority processing, 2× price; OpenAI silently serves Standard when Fast is unavailable).                             |
| `SPEECH_MODEL`                 | `gpt-realtime-2.1-mini`       | no     | One exact OpenAI model ID. Realtime models use a one-shot Realtime session; legacy Speech models are temporary rollback only.                                                       |
| `SPEECH_VOICE`                 | `marin`                      | no     | Any voice id: trimmed, nonempty, at most 200 characters, no control characters.                                                                   |
| `LANGFUSE_PUBLIC_KEY`          | (none)                       | yes    | Langfuse tracing is on only when both keys are set. Traces are content-free generations; cache hits and speech are never traced.                  |
| `LANGFUSE_SECRET_KEY`          | (none)                       | yes    | See above.                                                                                                                                        |
| `LANGFUSE_BASE_URL`            | `https://cloud.langfuse.com` | no     | OTLP traces go to `<base>/api/public/otel/v1/traces`.                                                                                             |
| `LANGFUSE_TRACING_ENVIRONMENT` | (none)                       | no     | `langfuse.environment` resource attribute.                                                                                                        |
| `LANGFUSE_RELEASE`             | (none)                       | no     | `langfuse.release` resource attribute.                                                                                                            |
| `PORT`                         | `3000`                       | no     | Listen port. Vercel's Go runtime sets it.                                                                                                         |
| `OPENAI_BASE_URL`              | OpenAI                       | no     | Tests only: points the SDK at the fake server. Never set it in production.                                                                        |
| `VERCEL`, `VERCEL_ENV`         | (set by Vercel)              | no     | Either one enables the Vercel Web Analytics script tag.                                                                                           |
| `RYBBIT_HOST`                  | (none)                       | no     | Browser-reachable origin of the self-hosted Rybbit instance. Use HTTPS for deployments.                                                           |
| `RYBBIT_SITE_ID`               | (none)                       | no     | Public site ID from the translator site's tracking snippet. Set both Rybbit variables to enable pageviews.                                         |

**Pronunciation rollout:** Keep the existing server-side OpenAI key. Clear any legacy `SPEECH_MODEL`
override or set it to `gpt-realtime-2.1-mini` before redeploying. The old Speech models
shut down January 6, 2027. The browser still receives mono PCM16, now fixed at 24 kHz
on Realtime. Before promoting a preview, check that a short Korean and English phrase
play verbatim, and that a second tap cancels stale audio. Use non-sensitive test text;
a real Listen tap is billed.

For local Rybbit on this Mac, replace `your-site-id` with the ID from the dashboard
and run `RYBBIT_HOST=http://localhost:8317 RYBBIT_SITE_ID=your-site-id go run .`.
In a deployment, set the host to the Mac's public HTTPS origin.
The browser posts one pageview to `/api/track` with the hostname, path, page title,
referring origin, browser language and screen size. Translation text, results, clipboard
contents and query parameters stay out of the event. The existing Vercel Analytics and
Langfuse settings are independent.

**No `openai/` prefix.** Model ids are bare: an `openai/` prefix fails the
model-id pattern and answers with the configuration error.

Zero retries everywhere, `store: false`, and nothing about content (source,
context, refinements, prompts, outputs, audio, provider error bodies) is
logged or traced.

## Deploying to Vercel

Project `translater-go` (`prj_3IE6TKizvmwJgFxixcTJuWiMi4C6`, team
`team_i7CNkt1Y5v3ESWvNols5IEhP`): Go framework preset (`vercel.json`), root
directory = the repository root, function region `icn1` (Seoul). Generated
files are committed, so the build is a plain `go build`; every asset and the
shared contract are embedded in the binary, and `.vercelignore` keeps the npm
tooling out of the upload. Domains: `www.neofox.dev` (`neofox.dev` redirects
to it) and `translate.jers.dev`.

The project is connected to `Neofox/translater`: a push to `master` deploys
production and every other branch gets a preview. A manual deploy runs from
the repository root:

```sh
vercel link --project translater-go          # once; writes .vercel (ignored)
printf %s "$VALUE" | vercel env add NAME production   # per variable above
vercel env ls production
vercel deploy --prod
```

After a deploy, check:

- `GET /` answers `Cache-Control: private, no-store` and
  `Vary: Cookie, Accept-Language`.
- Hashed `/static/` assets answer `public, max-age=31536000, immutable`
  (no 404s).
- `POST /translate` answers `text/event-stream` with no `Content-Encoding`,
  and events arrive spread over time, not in one buffered burst.
- `POST /speech` answers `audio/L16;rate=N;channels=1` with a
  `Content-Length`.

When Deployment Protection applies, send the project's automation bypass
secret as the `x-vercel-protection-bypass` header (the smoke tools below read
`VERCEL_AUTOMATION_BYPASS_SECRET`).

Vercel does not cancel a function when the browser disconnects: a superseded
translation stops at its next failed write, and a superseded speech request
runs upstream until it completes.

## Production smoke (billed)

Each command below makes real, billed OpenAI requests. None retries, and none
prints source text, translations, HTML or audio.

```sh
# One translation: time to headers, first frame, first main delta,
# main-ready, done, delta count and spacing. Fails on a buffered or
# compressed stream (or an LRU hit: pass a fresh -text).
go run ./cmd/smoke -url https://<domain> -translate

# One speech request: time to headers, first byte, done, bytes,
# sample rate and whether Content-Length is present.
go run ./cmd/smoke -url https://<domain> -speech

# Browser: one translation + one real pronunciation (no fake, no synthetic
# audio). Only this test runs, on one project.
PROD_URL=https://<domain> npx playwright test -c e2e --grep @prod --project chromium-macbook-14
```

The in-memory LRU (50 entries per instance) answers a repeated translation in
one burst, which the smoke tools report as a failure; use another synthetic
sentence (`-text`, or `PROD_SMOKE_TEXT` for the browser test).

## Quality evals (billed)

`npm run eval:quality` runs the promptfoo quality evals on the production
request body (built by `cmd/request`) and needs `OPENAI_API_KEY` in
`.env.local`. Responses are cached per request, so reruns only pay for new
calls. See `AGENTS.md` for the variants, checks, judge and CI gate.

## Dependency updates

Go modules are pinned in `go.mod`/`go.sum`. npm devDependencies are pinned to
exact versions and `package-lock.json` records the complete tree; commit both
when updating, and use `npm ci` for reproducible installs. `lucide-static`
must match the icon set `internal/web/icons` was generated from (`make icons`
regenerates it), and `@tailwindcss/cli` changes `app.css` (`make css`).

Keep Promptfoo in sync with `.github/workflows/translation-eval.yml`.
The `cross-spawn` override replaces the vulnerable 7.0.6 pin in
`@opencode-ai/sdk`. Recheck that pin and run `npm audit` before removing
the override.
