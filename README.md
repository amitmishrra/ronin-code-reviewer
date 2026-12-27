# PR Review Agent

A self-hosted AI code reviewer for **GitHub**, **GitLab** and **Bitbucket Cloud**. It reviews pull requests and posts a summary plus inline comments on the changed lines.

It works with any model:

- **Local or offline**: Ollama, LM Studio, vLLM, llama.cpp
- **Cloud**: OpenAI, Anthropic Claude, Google Gemini, Azure OpenAI, OpenRouter, Groq, DeepSeek, Mistral
- Any other server that speaks the OpenAI chat-completions API

You can run it on any machine with Node 20+, in Docker, or as a CI job. It has one runtime dependency (`yaml`).

```
 GitHub / GitLab / Bitbucket ──webhook──▶  pr-review-agent  ──▶  your model (local or cloud)
          ▲                                     │
          └──────── summary + inline comments ──┘
```

## How it works

1. A webhook arrives: a PR was opened, marked ready, got new commits, or someone commented `/ronin`.
2. The agent fetches the PR and its diff, then drops lock files, generated code, binaries and anything matching your ignore list.
3. The diff goes to the model with **a line number on every line**, split into chunks if it's large.
4. The model replies with JSON: a summary plus comments, each with a file, line, severity and category.
5. Every comment is checked against the real diff. If the model was off by a line or two, the comment is snapped to the nearest valid line. Comments that can't be placed go into the summary, so no finding is lost.
6. The summary and inline comments are posted using each platform's native review API.

## Quick start

### Option A: Docker with a local model (fully offline)

```bash
cp .env.example .env                  # set GITHUB_TOKEN / GITLAB_TOKEN / BITBUCKET_TOKEN and webhook secrets
docker compose --profile local-llm up -d
docker compose exec ollama ollama pull qwen2.5-coder:14b
curl localhost:8080/healthz
```

### Option B: Docker with a cloud model

In `.env`, set for example `LLM_PROVIDER=anthropic`, `LLM_MODEL=claude-sonnet-5-5`, `LLM_API_KEY=...` and **`LLM_BASE_URL=`** (empty). Then run:

```bash
docker compose up -d
```

### Option C: Directly on a server or device

```bash
npm ci && npm run build
cp config.example.yaml config.yaml    # or just use environment variables
node dist/cli.js check                # checks the config and that the model answers
node dist/cli.js serve
```

To keep it running, use `examples/pr-review-agent.service` (systemd).

### Option D: No server, run it in CI

See `examples/github-actions.yml`, `examples/gitlab-ci.yml` and `examples/bitbucket-pipelines.yml`.

### Try it on one PR without posting anything

```bash
node dist/cli.js review https://github.com/owner/repo/pull/123 --dry-run
node dist/cli.js review https://gitlab.com/group/project/-/merge_requests/45 --dry-run
node dist/cli.js review https://bitbucket.org/workspace/repo/pull-requests/6 --dry-run
```

Drop `--dry-run` to post the review.

## Connecting each platform

The server must be reachable from the platform. For github.com, gitlab.com or bitbucket.org, that means a public URL: a reverse proxy, a Cloudflare Tunnel, ngrok, or similar. Self-managed GitLab and GitHub Enterprise only need to reach it on your network.

### GitHub

#### Option A: run as the Ronin bot (GitHub App, recommended)

Reviews are posted by the app's own bot account (`your-app-name[bot]`), with its avatar, a 👀 reaction, a live "Ronin is reviewing…" comment, and a **Ronin** check run on the PR while it works.

1. Go to **Settings → Developer settings → GitHub Apps → New GitHub App** (or your org's settings to share it with the team).
   - **Name**: `Ronin` (app names are unique across GitHub; if taken, try `Ronin Review` or `ronin-<your-org>`)
   - **Homepage URL**: anything, e.g. your repo URL
   - **Webhook URL**: `https://your-host/webhook/github`, **secret**: same as `GITHUB_WEBHOOK_SECRET`
   - **Repository permissions**: Pull requests **Read & write**, Contents **Read**, Issues **Read & write** (loading comment), Checks **Read & write** (spinner), Metadata **Read**
   - **Subscribe to events**: **Pull request** and **Issue comment**
2. Create it, then on the app page:
   - note the **App ID**
   - **Generate a private key** and save the `.pem` file next to the server, e.g. `ronin.private-key.pem`
   - upload a logo under **Display information** (this is the bot's avatar)
3. **Install App** → pick the repos Ronin should review.
4. In `.env`:
   ```bash
   GITHUB_APP_ID=123456
   GITHUB_APP_PRIVATE_KEY=./ronin.private-key.pem   # or the PEM itself, with newlines written as \n
   ```
   When the app is set, `GITHUB_TOKEN` is ignored. In Docker, mount the `.pem` into the container or use the inline form.
5. Remove any repo webhook you added for the token setup, or each event will arrive twice.

#### Option B: personal access token

- **Token**: a fine-grained personal access token with **Pull requests: Read and write** and **Contents: Read** on the repos you want reviewed. In Actions, the built-in `GITHUB_TOKEN` is enough. Reviews are posted as the token's owner.
- **Webhook** (repo or org → Settings → Webhooks):
  - Payload URL: `https://your-host/webhook/github`
  - Content type: `application/json`
  - Secret: same as `GITHUB_WEBHOOK_SECRET`
  - Events: **Pull requests** and **Issue comments** (the second one enables `/ronin`)

**GitHub Enterprise Server**: set `GITHUB_API_URL=https://your-ghe/api/v3`.

### GitLab (gitlab.com or self-managed)

- **Token**: a project or group access token (or a PAT) with the **`api`** scope and at least the **Reporter** role.
- **Webhook** (project or group → Settings → Webhooks):
  - URL: `https://your-host/webhook/gitlab`
  - Secret token: same as `GITLAB_WEBHOOK_SECRET`
  - Triggers: **Merge request events** and **Comments**
- **Self-managed**: set `GITLAB_URL=https://gitlab.yourcompany.com`. If the agent is on a private IP, allow it under Admin → Settings → Network → Outbound requests.

### Bitbucket Cloud

- **Token**, either of these:
  - a **repository / project / workspace access token** with pull request write and repository read. Leave `BITBUCKET_USERNAME` empty; Bearer auth is used.
  - an **Atlassian API token** with Bitbucket scopes. Set `BITBUCKET_USERNAME` to your Atlassian account email; Basic auth is used.
- **Webhook** (repo → Repository settings → Webhooks):
  - URL: `https://your-host/webhook/bitbucket`
  - Secret: same as `BITBUCKET_WEBHOOK_SECRET`
  - Triggers: Pull request **Created**, **Updated** and **Comment created**

> Bitbucket **Server / Data Center** uses a different API and isn't supported yet. See *Extending* below.

## Choosing a model

| Setup | `provider` | `model` example | Notes |
|---|---|---|---|
| Ollama | `ollama` | `qwen2.5-coder:14b`, `qwen2.5-coder:32b` | Set `OLLAMA_CONTEXT_LENGTH` (the compose file uses 32768); the default context is too small for diffs |
| LM Studio | `lmstudio` | the model id shown in the app | Start the local server in LM Studio |
| vLLM / llama.cpp / other | `vllm`, `llamacpp`, or any name | the served model name | Set `base_url` if it's not on localhost |
| OpenAI | `openai` | any chat model | |
| Claude | `anthropic` | `claude-sonnet-5-5` | Native Messages API |
| Gemini | `gemini` | any Gemini model | Uses Google's OpenAI-compatible endpoint |
| Azure OpenAI | any name, e.g. `azure` | your deployment name | `base_url: https://<resource>.openai.azure.com/openai/v1` |

Tips for local models:

- 14B+ coder models give useful reviews; 7B models tend to miss the JSON format or nitpick.
- On small-context models, lower `review.max_chunk_chars` (e.g. `20000` for an 8k-token context).
- Keep `server.max_concurrent_reviews` at 1–2 for a single GPU.
- Reasoning models that emit `<think>` blocks are handled.
- If a server rejects `response_format`, `temperature` or `max_tokens`, the agent retries without them automatically.

## Configuration

Everything lives in `config.yaml` (see `config.example.yaml`, which is fully commented). Values like `${GITHUB_TOKEN}` are read from the environment. With no config file, the agent reads `LLM_*`, `GITHUB_*`, `GITLAB_*`, `BITBUCKET_*`, `REVIEW_ON_PUSH`, `REVIEW_MIN_SEVERITY` and `REVIEW_INSTRUCTIONS` directly from the environment.

| Setting | Default | What it does |
|---|---|---|
| `triggers.on_open` | `true` | Review when a PR is opened, reopened or marked ready |
| `triggers.on_push` | `false` | Re-review on every push (can be noisy) |
| `triggers.comment_command` | `/ronin` | Comment this on a PR to run a review on demand |
| `triggers.skip_drafts` | `true` | Ignore draft PRs |
| `review.min_severity` | `minor` | `nit` · `minor` · `major` · `critical` |
| `review.max_comments` | `25` | Cap on inline comments per review |
| `review.max_files` | `50` | Remaining files are listed as skipped |
| `review.max_chunk_chars` | `60000` | Diff size per model call |
| `review.ignore` / `include` | lock files, minified, images, `dist/`, `vendor/` … | gitignore-style globs |
| `review.instructions` | – | Your team's rules, added to every review |

The server reviews each commit only once. Duplicate webhooks and title edits are ignored, and a `/ronin` comment always forces a fresh review. If new events arrive while a review is running, they are combined into a single follow-up check.

## Hosted mode: Ronin as a public app

Run one Ronin server that anyone can install. Each installation signs in on Ronin's setup page and chooses its **own provider, model and API key**. Keys are encrypted at rest (AES-256-GCM) and never shown again.

**How it works for installers:** Install on GitHub → GitHub redirects to `https://your-host/setup` → sign in with GitHub → pick provider, model and key → Ronin tests the key, then saves it. Until a model is set, PRs get a "🔧 Ronin needs a model" card with a link to the setup page.

**Who can change settings:** the account itself for personal installs, or an **org admin** for organizations. Uninstalling deletes the installation's settings and key.

**Security choices:** installers can only pick known cloud providers (`hosted.providers`), never a custom URL, so nobody can make your server call internal addresses. Webhook signatures are required. The setup pages run no JavaScript and send strict security headers, and forms are CSRF-protected.

### Setup

1. **A stable HTTPS address.** A free ngrok URL changes, so use a domain on a VPS behind Caddy or nginx, or a host like Fly.io, Render or Railway. Mount a persistent volume for `data/`.
2. **GitHub App settings** (Settings → Developer settings → GitHub Apps → your app):
   - **General**
     - Callback URL: `https://your-host/auth/callback`
     - **Setup URL**: `https://your-host/setup`, and tick **Redirect on update**
     - Leave **Request user authorization (OAuth) during installation** *unticked*
     - Webhook URL: `https://your-host/webhook/github`, with a webhook secret set
     - Note the **Client ID** and **Generate a new client secret**
   - **Permissions**
     - Repository: Pull requests *Read & write*, Issues *Read & write*, Checks *Read & write*, Contents *Read*
     - Organization: **Members *Read*** (Ronin uses it to check who's an org admin)
   - **Events:** Pull request, Issue comment, Pull request review comment
   - **Advanced → Make public**, so anyone can install it
3. **Environment:**
   ```bash
   RONIN_HOSTED=true
   RONIN_PUBLIC_URL=https://your-host
   RONIN_ENCRYPTION_KEY=$(node dist/cli.js keygen)   # keep it safe; changing it invalidates every saved key
   GITHUB_CLIENT_ID=Iv23...
   GITHUB_CLIENT_SECRET=...
   ```
   The `LLM_*` settings aren't used for GitHub reviews in hosted mode.
4. Start it. The log line `Hosted mode on` prints the setup and callback URLs to paste into the app settings.

**Storage:** set `MONGODB_URI` (e.g. MongoDB Atlas, or `docker compose --profile mongo up -d` with `MONGODB_URI=mongodb://mongo:27017/ronin`). Ronin uses two collections:

| Collection | What's in it |
|---|---|
| `installations` | one document per installation: provider, model, the **encrypted** API key, its last 4 characters, team rules, who changed it and when |
| `reviews` | review history for the dashboard: repo, PR, commit, outcome, duration, number of findings. Expires after 90 days (TTL index) |

API keys are encrypted by Ronin before they reach MongoDB, so a database dump alone can't reveal them; decrypting also needs `RONIN_ENCRYPTION_KEY`. Without `MONGODB_URI`, Ronin stores the same data in `data/installations.json`, which is fine for local testing. The first start with MongoDB imports anything already in that file.

Run the MongoDB tests against a real server with `MONGODB_URI_TEST=mongodb://localhost:27017 npm test`.

## Running in production

**Logging.** Logs are structured: every line has a time, a level, a message and fields.

| Variable | Values | Default |
|---|---|---|
| `LOG_LEVEL` | `debug` · `info` · `warn` · `error` | `info` |
| `LOG_FORMAT` | `json` · `pretty` · `auto` | `auto`: JSON when `NODE_ENV=production` or output is piped, readable lines in a terminal |

- Every webhook gets a `requestId`, which is the platform's own delivery id when it sends one (`X-GitHub-Delivery`, `X-Gitlab-Event-UUID`), so a log line can be matched to the delivery in the platform's webhook UI. It is returned in the `X-Request-Id` response header.
- Every line about a review carries `pr` (e.g. `github:owner/repo#12`), `sha` and the `requestId` of the webhook that started it. `Review completed` and `Review failed` include `durationMs`, plus file and comment counts.
- `debug` adds per-request HTTP timings (no query strings) and per-chunk model timings.
- Tokens, API keys, private keys and `Authorization` headers are redacted from messages and fields before anything is written.
- Health checks are logged at `debug`, so they don't flood the logs.

**Health.** `GET /healthz` is the liveness check: it answers 200 while the process is running, with the version, uptime and review counters. `GET /readyz` answers 503 during startup and shutdown; point load balancers and the Docker `HEALTHCHECK` at it.

**Startup checks.** `serve` refuses to start on broken settings, such as an App ID without a key, a missing API key for a cloud model, or an invalid port. It warns about risky ones, such as a missing webhook secret. `npm run build && node dist/cli.js check` runs the same checks and pings the model.

**Shutdown.** On `SIGTERM` or `SIGINT`, Ronin stops accepting webhooks (they get 503, and the platform shows the delivery as failed so it can be redelivered), then gives running reviews up to `server.shutdown_timeout_seconds` (default 120) to finish. A second signal exits at once. The Docker Compose file and the systemd unit allow enough stop time for this.

**Run it.** Use `npm run build && npm run start:prod`, the Docker image (which already sets `NODE_ENV=production` and JSON logs), or `examples/pr-review-agent.service`.

## Development

```bash
npm ci
npm test          # GitHub, GitLab, Bitbucket and model APIs are mocked
npm run dev       # build and serve with debug logs
npm run typecheck
```

```
src/
  cli.ts              entry point: parses arguments, sets up logging, dispatches to a command
  commands/           serve (server + graceful shutdown) · review (one PR) · check (config + model ping)
  config/             YAML/env loading, defaults, startup validation
  core/               the review engine, platform-agnostic
    review.ts           filter → chunk → prompt → parse → anchor → post
    prompts.ts          system prompt and JSON contract
    diff.ts             unified diff parser + line-numbered renderer
    format.ts           markdown for comments, summary and the loading comment
    types.ts · glob.ts · urls.ts
  server/
    app.ts              webhook HTTP server (node:http): routing, signatures, request ids, health
    webhooks.ts         event → job rules for each platform
    runner.ts           background queue: concurrency limit, de-dupe, coalescing, drain on shutdown
  llm/                openai.ts (OpenAI-compatible), anthropic.ts
  vcs/                github.ts, github-app.ts (Ronin bot auth), gitlab.ts, bitbucket.ts
  hosted/             public-app mode: setup pages, GitHub sign-in, encrypted key store
  lib/                logger.ts (structured, redacting), http.ts (retries, timeouts), version.ts
```

## Extending

- **Another platform** (Bitbucket Data Center, Azure DevOps, Gitea): implement the three methods of `VCSClient` in `src/vcs/base.ts`, add a rule in `src/server/webhooks.ts` and a route in `src/server/app.ts`.
- **Another model API**: implement `LLM.complete(system, user)` in `src/llm/`.
- **Ideas**: per-repo `.ai-review.yml` rules, platform-native code suggestion blocks, persisting reviewed commits across restarts, and resolving the bot's old comments on re-review.

## Security notes

- Always set webhook secrets in production. Unsigned webhooks are accepted only when no secret is configured, and the agent logs a warning when that happens.
- Your diff is sent to whichever model you configure. Use a local model if code must not leave your network.
- Give tokens the narrowest scope that works, and scope them to the repos you want reviewed.
