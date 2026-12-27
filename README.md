# PRism

An AI code reviewer for pull requests. On every push it fetches the diff, asks a
model to find defects, asks a second model to **refute** each one, and posts what
survives: inline where it can anchor the comment, in a summary where it can't.
On later pushes it reviews only the [files that changed](#later-pushes), if the
author has access to the repository.

You bring the API key and choose the models. [OpenRouter](https://openrouter.ai),
OpenAI, Groq, Together and any other OpenAI-compatible URL work.

**[Install it on GitHub](https://github.com/apps/prismai-bot/installations/new)**
· [See how it works](https://prism-demo-0cud.onrender.com) (the free server can
take a minute to wake up)

| | Best for | Set up |
|---|---|---|
| **GitHub App** | a whole account or organization | install, then paste a key on the settings page |
| **Command line** | checking work before you push | `prism-reviewer init` |
| **GitHub Action** | running it in your own CI | `prism-reviewer setup` |

<p align="center">
  <a href="https://cdn.jsdelivr.net/gh/MohitSAGAR11/PRism@6cc1353fb938faaaafedf7dbde72fcd2849e8e1a/docs/demo.mp4">
    <img src="docs/demo.jpg" alt="PRism: 25-second demo video, click to play" width="760">
  </a>
  <br>
  <sub>▶ 25-second demo (click the image to play) · file: <a href="docs/demo.mp4"><code>docs/demo.mp4</code></a></sub>
</p>

---

## What "good" means here

The model is not the hard part. Precision is. Any competent model will find real
problems in a diff; it will also produce a pile of confident-sounding nonsense,
and a reviewer that posts twenty comments of which four are real gets muted
within a week — after which it is worthless no matter how good the four were.

So the bar is not "does it find bugs". It is:

- **Does it stay quiet when there is nothing to say?** An empty review is a
  correct review most of the time.
- **Do its comments land on the right line?** A right observation on the wrong
  line reads as noise.
- **Does it repeat itself across pushes?** Repetition gets a bot muted faster
  than false positives do.

Three mechanisms carry most of the weight:

**Two passes.** Pass 1 finds. Pass 2 is adversarial — each finding goes back with
its file context and the instruction to assume it is wrong and look for the
reason, where *uncertainty counts as a refutation, not a pass*. It costs one more
model call for each finding, and it is the main guard against false alarms.
`verify_model` is a separate config key so pass 2 can be a different model, and
not one model grading its own homework.

**A required failure scenario.** Every finding must name concrete inputs and the
resulting wrong behaviour — `orders=[] makes total() divide by zero`. This is a
filter, not documentation: there is no plausible failing input for "consider
extracting this method", so vague findings mostly stop appearing at the source.

**Content-keyed identity.** Each defect is recognised by a hash of the file path,
the *normalized content of the cited line* and the kind of defect — deliberately
**not** the line number or the model's wording. Inserting code above a defect, or
the model rephrasing it, does not resurrect a comment already posted; editing
that line does surface it again.

**Does it hold up?** In the [December 2026 field test](TEST-RESULTS.md), on real
pull requests with planted bugs, PRism reported all 6 real problems, put all 6
comments on the exact line, flagged none of the 5 lookalikes, and recognised all
8 repeat findings on later runs. The hosted App was then tested with GitHub's own
webhooks: the review arrived 76 seconds after the push, and later pushes repeated
nothing. It is a small test, results vary with the models, and the report lists
what was missed and what it does not cover.

## What a review looks like

- **Inline comments** on the lines they are about: severity, category, the input
  that makes the code fail and, where there is one, a suggested change you can
  commit from GitHub.
- **One summary comment**, rewritten on every push: a quality score out of 100, a
  recommendation, and the riskiest lines. It lists the findings that did not fit
  inline and, after a later push, the open ones in files it did not review again.
  Folded below are the findings it already reported, those below the bar, those
  the second model refuted and why, and the files it skipped. The last lines name
  the models that answered and what the review used.

The score is calculated from the findings, not asked of a model, so the same
findings always give the same score. It is advice: PRism never approves or blocks.

## Install

### GitHub App

1. [Install PRism](https://github.com/apps/prismai-bot/installations/new) and
   pick the repositories. To run your own server instead, see
   [Host your own](#host-your-own).
2. GitHub sends you back to the settings page. Choose a provider, paste an API
   key, and pick two models. Both are tested before anything is saved.
3. Open a pull request. The review arrives as comments.

Until a key is added, PRism leaves one comment with a link to the settings page
and calls no model. Nobody else pays for your reviews, and you never pay for
theirs.

What it does after that:

| When | PRism |
|---|---|
| A pull request is opened or marked ready | reviews it. Drafts wait until they are ready |
| You push to it again | reviews the [files that changed](#later-pushes) since its last review, or every file if the author has no access to the repository |
| You push again during a review | drops the old review and starts on the new commit |
| You reopen a pull request | reviews every file again, even if the commit has not changed |
| One of your two models is overloaded | lets the other one take over (OpenRouter only) |
| A review cannot run | says why in one comment, and removes it after the next review that works |
| You add a key or a repository, or a pull request is merged | learns your team's conventions from the last 10 merged pull requests |
| You uninstall it | deletes your API key, models, rules and settings |

On the settings page you can tell it to learn now, switch learned rules off, write
your own, and borrow conventions from up to 10 other repositories, including public
ones. Learning uses your key too.

Free models work, with limits. On OpenRouter an account without credits gets 50
free requests a day, and a small review takes about 5.

Who can do what: anyone with write access to a repository can manage its rules.
The API key can only be changed by someone who administers **every** repository
in the installation, because it pays for all of them.

### Command line

The package is not on npm yet, so install it from source. You need Node 20.19 or
newer:

```bash
git clone https://github.com/MohitSAGAR11/PRism prism
cd prism && npm install && npm run build:cli
npm install --global ./cli
```

```bash
prism-reviewer init                  # save a key, choose models
prism-reviewer review                # your local changes
prism-reviewer review owner/repo#123 # a pull request; prints, posts nothing
prism-reviewer learn owner/repo      # learn the team's rules from merged pull requests
```

See [`cli/README.md`](cli/README.md) for the rest, including `--post` and local
models.

### GitHub Action

`prism-reviewer setup` writes this workflow with your saved provider and models
filled in, and can store the secret for you. By hand, add the key as a repository
secret named `PRISM_API_KEY`, then:

```yaml
# .github/workflows/prism.yml
name: PRism review
on:
  pull_request_target:
    types: [opened, synchronize, reopened, ready_for_review]

permissions:
  contents: read        # never `write`
  pull-requests: write

concurrency:
  group: prism-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  review:
    if: ${{ !github.event.pull_request.draft }}   # drafts wait until they are ready
    runs-on: ubuntu-latest
    steps:                # no checkout needed -- see Security
      - uses: MohitSAGAR11/PRism@main
        with:
          api-key: ${{ secrets.PRISM_API_KEY }}
          # base-url: https://api.openai.com/v1   # default: OpenRouter
          # model: gpt-5.5                        # required with another base-url
```

Most of the [settings below](#configure) can also be inputs. Two more inputs are
`pull-number`, for events that carry no pull request, and `dry-run`, which posts
nothing. The job summary shows the review, and the outputs are `findings`,
`inline-comments`, `models` and `cost-usd` (empty when the provider reports no
cost). Workflows that pass `openrouter-api-key` keep working.

## Configure

Drop a `.github/ai-review.yml` in the repo being reviewed. Every key is
optional; see [`.github/ai-review.yml`](.github/ai-review.yml) for a worked
example. The schema is **strict**: if a key is misspelt or a value is not allowed,
PRism ignores the whole file and reviews with the defaults. It says so in the
Action's job log and in the terminal. With the App, only the server's log shows it.

| Key | Default | What it does |
|---|---|---|
| `model` | `z-ai/glm-5.3-flash` | Pass 1. Carries the diff and file bodies, so most of the cost. |
| `verify_model` | `deepseek/deepseek-v4-flash` | Pass 2. Defaults to `model` if you set `model` and nothing else. |
| `fallback_models` | `[]` | Automatic failover if the primary is unavailable. OpenRouter only. |
| `effort` | `high` | Reasoning effort: `low`, `medium`, `high`. OpenRouter only, and only if the model and its fallbacks support it. |
| `severity_threshold` | `medium` | Minimum severity for a comment. |
| `min_confidence` | `0.7` | Minimum calibrated confidence. |
| `max_inline_comments` | `15` | Overflow is demoted to the summary, never dropped. |
| `max_files` | `60` | Files past the cap are named in the summary as skipped. |
| `incremental` | `true` | On a later push, review only the files changed since the last review. See below. |
| `paths_ignore` | `[]` | Extra globs, on top of the built-in generated-file list. |
| `focus` | `[]` | Categories to weight. Others surface only at high/critical. |
| `custom_rules` | `[]` | Repo-specific rules, always reportable at medium+. |

With the App, the key and models come from the settings page. With the App and
under `pull_request_target`, this file is read from the **base** branch, so a pull
request cannot change its own settings or pick a costlier model.

Action inputs override the file, so a workflow can tune a repo without
committing to it. Every key has a kebab-case input, such as `verify-model`, except
`max_files`, `incremental` and `custom_rules`. See [`action.yml`](action.yml).

### Your team's conventions

If the repository has a `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md` (also in
`.github/`) or `.editorconfig`, PRism reads it before the review and judges the
code by it. There is nothing to set up. Long files are cut, to about 2,000 tokens
each and 6,000 in total. The App adds the rules from its settings page, and the
command line adds what `prism-reviewer learn` saved.

These files come from the pull request's own branch, so a pull request can change
them for its own review. See [Prompt injection](#prompt-injection).

### Later pushes

PRism records in its summary comment which files it has reviewed. On the next
push it reviews only the files whose content changed, sends the other files'
diffs to the find pass as background (up to 8,000 tokens), and lists their open
findings as carried over. The score still counts them. The verify pass gets one
of those diffs only when the finding names that file.

Only pull requests by an owner, member or collaborator get this, from a branch
in the repository or in their own fork. Anyone else who can push could steer a
review of their own change to a clean result and have it remembered, so those
pull requests are reviewed in full on every push. (GitHub may report a private
organisation member as a contributor, which also means a full review.)

It reviews everything when the config, models, team rules or prompts changed,
when the record is missing, does not fit in the comment or cannot be trusted, and
when you ask: reopen the pull request (App and Action), re-run the workflow
(Action), or pass `--full` (command line). A dry run is never incremental.

The record is believed only in a comment written by PRism itself (the App, or
the account behind the token) and only with a valid signature, keyed with your
model API key and tied to the repository and pull request. A new key means one
full review. Without a key of at least 16 characters, as with most local model
servers, nothing is recorded and every push reviews every file.

Limits:

- It has not been tried on a real pull request yet. The numbers below come from
  synthetic ones.
- A change that breaks an unchanged file is only caught if the model sees it
  from the background diffs.
- A finding in an unchanged file stays listed until that file changes or
  everything is reviewed again, even if a change elsewhere fixed it.
- A finding also stays, marked as not checked again, while its changed file
  cannot be completely reviewed (a failed call or the file cap).

Set `incremental: false` to review every file on every push.

Input of a second push, on synthetic pull requests with a fake model that
reports a finding in up to three of the files (`npm run bench:incremental`;
token estimate, not a bill). Part of the saving is not re-checking the findings
in unchanged files.

| Pull request | Off | On |
|---|---|---|
| 20 files of 300 lines, 2 changed | 145,090 | 33,900 (4.3x less) |
| 20 files, all changed | 145,090 | 145,090 |
| 3 files of 100 lines, 1 changed | 16,393 | 7,220 (2.3x less) |
| 3 new files of 100 lines, 1 changed | 23,953 | 12,260 (2.0x less) |

### A note on `verify_model`

It defaults to whatever `model` resolves to *when you configure a model*, so
setting one key repoints both passes. With nothing configured at all, the two
built-in defaults are deliberately different providers — pass 2 is only a real
check when it isn't the same model marking its own work.

### A note on `fallback_models`

OpenRouter only; other providers ignore it. The App and the demo set it for you:
when one of your two models is overloaded, the other one takes over, and the
review's summary names the models that answered.

OpenRouter only routes a request to endpoints supporting **every** parameter it
asks for. So the request is shaped to the *weakest* model in
`[model, ...fallback_models]` — otherwise a parameter the fallback can't honour
wouldn't degrade the fallback, it would remove it, and the failover you
configured would silently not exist. If you'd rather have the stronger output
mode than the failover, leave `fallback_models` empty.

## Working on PRism itself

From a checkout, `npm run review` and `npm run learn` run the command line from
source, and read `.env`:

```bash
cp .env.example .env      # then put your key in it

npm run review -- 'owner/repo#123'           # dry run, prints to stdout
npm run review -- 'owner/repo#123' --post    # actually comment
npm run learn -- learn owner/repo --server   # into the server's database
```

Dry-run by default, because iterating on prompts shouldn't spam a real thread.

A real environment variable always wins over `.env`. You do **not** need a
`GITHUB_TOKEN`: with none set, the tools use `gh auth token` and reuse your
`gh auth login` session, which needs the `repo` scope if you intend to `--post`.
The published command line never reads a `.env` file, so a key in a project you
happen to be in is not picked up.

Four tools worth knowing:

```bash
npm run check:plumbing -- 'owner/repo#123'   # everything except the model calls
npm run check:model                          # can these models serve at all?
npm run check:verifier -- <model>            # can it tell real bugs from lookalikes?
npm run eval -- --models <model>,<model>     # score models on pull requests you labelled
```

`check:plumbing` prints file classification, anchorable line counts, group sizes
and prompt token counts against a real PR without spending a token — it's the
first thing to reach for when a review comes back wrong and you need to know
whether the bug is in fetching/parsing or in the model call. `--show-prompt`
dumps the exact payload. `eval` runs on OpenRouter and needs a file with your
labels; see [`fixtures/README.md`](fixtures/README.md).

See [TESTING.md](TESTING.md) for how to exercise every feature, cheapest first, and
[FEATURES.md](FEATURES.md) for what each one does.

## Web demo

The site explains the App and how to install it, and lets anyone try it first:
paste a public pull request URL, watch the two passes run, and see every
candidate with what happened to it, including the ones pass 2 refuted and why. It
reuses `run()` from `src/review/run.ts` unchanged; the
server (`src/server/`) only adds streaming, validation and limits, and the page
(`web/`, Vite + React) is served by the same process.

**It never writes to GitHub.** Every web review runs with `dryRun: true`, and
the GitHub client is wrapped so any non-GET request is refused before it leaves
the process (`makeReadOnly` in `src/server/result.ts`, covered by tests).

### Run it locally

```bash
npm install
npm run build:demo        # web/dist + dist-server
npm start                 # http://localhost:8787, reads .env

# or, while editing:
npm run dev:server        # API on :8787
npm run dev:web           # page on :5174, proxies /api to :8787
```

### What protects the shared key

| Guard | Default | Env var |
|---|---|---|
| Public repos only | private and internal repos refused, even if the token can read them | n/a |
| URL validation | strict `github.com/owner/repo/pull/N` | n/a |
| Diff size cap | 30 files / 1,500 changed lines | `MAX_CHANGED_FILES`, `MAX_CHANGED_LINES` |
| Per-request timeout | 240 s; aborts in-flight model calls | `REVIEW_TIMEOUT_SEC` |
| Reviews per IP per hour (shared key) | 3 | `REVIEWS_PER_IP_PER_HOUR` |
| Reviews per day (shared key, all visitors) | 150 | `REVIEWS_PER_DAY` |
| Reviews per IP per hour (visitor's own key) | 20 | `BYOK_REVIEWS_PER_IP_PER_HOUR` |
| Requests per IP per minute (cache hits included) | 10 | `REQUESTS_PER_IP_PER_MINUTE` |
| Concurrent reviews | 3 | `MAX_CONCURRENT_REVIEWS` |
| Open result streams per IP | 3 | n/a |
| Result cache, keyed by repo + PR + head SHA | 500 entries, in memory | `CACHE_SIZE` |

Models are pinned by the server, so a reviewed repo's `.github/ai-review.yml`
cannot point the demo at an expensive model (its `custom_rules` are ignored too,
so they cannot inflate the prompt): `REVIEW_MODEL`
(default `z-ai/glm-5.3-flash`), `REVIEW_VERIFY_MODEL` (default
`deepseek/deepseek-v4-flash`), `REVIEW_EFFORT` (default `medium`). Free models can
be slow; with them, raise `REVIEW_TIMEOUT_SEC` (the live demo uses 480).

A visitor may paste their own OpenRouter key. It is sent in the POST body,
used for that one review's model calls, and never logged, stored, cached or
echoed; error messages are scrubbed of anything key-shaped.

Limits and cache are in memory: run **one** instance (`railway.json` pins
`numReplicas: 1`). A restart resets them.

### Sample reviews

The sample buttons replay real reviews stored in `samples/`, so they are
instant and free. Regenerate or add one (pick merged or closed PRs so the head
SHA never moves, and add it to `SAMPLES` in `src/server/samples.ts`):

```bash
npm run seed:samples                                  # every sample
npm run seed:samples -- https://github.com/o/r/pull/1 # one PR
```

## Host your own

One Docker service runs the App, the settings page and the demo. Without the
`GITHUB_APP_*` variables it runs the demo alone.

1. **Create a GitHub App** (Settings → Developer settings → GitHub Apps).
   Permissions: Contents *read*, Metadata *read*, Pull requests *read and write*.
   Events: *Pull request*. Tick *Request user authorization (OAuth) during
   installation*. To let other accounts install it, choose *Any account*.
2. **Create a MongoDB database**, such as a free Atlas cluster.
3. **Deploy on Render:** New → Blueprint → this repository. It reads
   [`render.yaml`](render.yaml), creates `ENCRYPTION_KEY` and `SESSION_SECRET`
   itself, and asks for the other values.
4. **Point the App at it**, with the address Render gives you:
   - Webhook URL: `https://<address>/api/github/webhook`
   - Callback URL: `https://<address>/api/auth/github/callback`

| Variable | Required | Notes |
|---|---|---|
| `GITHUB_APP_ID` | yes | From the App's page. Turns App mode on. |
| `GITHUB_APP_PRIVATE_KEY` | yes | The `.pem`, as one line with `\n` for each newline. |
| `GITHUB_WEBHOOK_SECRET` | yes | 16+ characters, the same as in the App. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET` | for the settings page | All three or none. `SESSION_SECRET` needs 32+ characters. |
| `MONGODB_URL` | recommended | Without it, rules and keys vanish on restart. `MONGODB_DB` sets the database name, default `prism`. |
| `ENCRYPTION_KEY` | with `MONGODB_URL` | 32+ characters. Encrypts saved API keys (AES-256-GCM). Keep a copy: if it changes, every key has to be entered again. |
| `PUBLIC_URL` | no | For links in comments. Render's address is found automatically. |
| `OAUTH_REDIRECT_URI` | no | The callback URL to use, if the App has several. |
| `APP_REVIEWS_PER_DAY` | no | Per installation, default 100. Failed attempts count, and a restart resets it. |
| `MAX_CONCURRENT_APP_REVIEWS` | no | Reviews at the same time, default 2. The others wait. |
| `APP_REVIEW_TIMEOUT_SEC` | no | A review that takes longer is stopped, default 600. |
| `MAX_TEAM_RULES` | no | Team rules used in one review, default 40. |

GitHub never retries a webhook, and a free host that is asleep misses the first
one. So after it starts, and every five minutes, the App asks GitHub to resend
what failed in the last six hours (`src/app/redelivery.ts`). It skips pull requests
that have closed and commits it has already reviewed. A paid plan that never
sleeps avoids the delay.

The server only calls provider addresses that resolve to public IPs over https,
so a saved URL cannot reach your private network.

### The demo, and other hosts

```bash
docker build -t prism-demo .
docker run --rm -p 8787:8787 --env-file .env prism-demo
```

`.env` is excluded by `.dockerignore` and never enters the image. Railway picks up
`Dockerfile` and `railway.json`. The demo reads:

| Variable | Required | Notes |
|---|---|---|
| `OPENROUTER_API_KEY` | recommended | Shared model key. Without it, visitors must bring their own. The default models need credits; for free ones, set `REVIEW_MODEL` and `REVIEW_VERIFY_MODEL`. |
| `GITHUB_TOKEN` | recommended | A fine-grained token with **no repository access** (public read only). Without one, GitHub's anonymous limit is 60 requests/hour, which a handful of reviews will exhaust. The App uses it too, to learn from public repositories. |
| `TRUST_PROXY` | yes, on Render and Railway | `1`, so rate limits key on the visitor's IP (the last `X-Forwarded-For` hop, which the proxy appends) rather than the proxy's. `render.yaml` sets it. Leave unset when the server is reached directly. |
| `PORT` | no | Railway injects it; defaults to 8787. |

## Cost

With OpenRouter, read from its own `usage.cost` and reported in both the PR summary and
the Action step summary — never estimated from a local price table, which would
drift out of date across every model you can route to. Other providers do not
report a cost, so only token counts are shown.

- **Pass 1** scales with diff size plus file bodies. The dominant cost.
- **Pass 2** is one small call per candidate finding. Cheap individually, but a
  noisy pass 1 makes it expensive. Precision saves money twice.
- **Later pushes** cost less when only some of the files changed. See
  [Later pushes](#later-pushes) for estimates.
- **A lockfile-only PR costs exactly nothing.** Filtering happens before any
  model call, so zero reviewable files means zero requests, and no comment.

Levers: lower `effort`, add files that need no review to `paths_ignore`, or point
`model` at a cheaper slug. Raising `severity_threshold` saves nothing, because it
is applied after both passes.

One thing to watch: the budget is derived from the model's real context window,
so a million-token model packs almost any PR into a single request. That's
correct, but it means `effort: high` on a large PR is one expensive call rather
than several cheap ones.

## Security

### Fork PRs and `pull_request_target`

A plain `pull_request` run from a fork gets a read-only token and no secrets, so
it cannot post. `pull_request_target` can — it runs with the base repo's
permissions, and it is genuinely dangerous if used carelessly.

**The rule that makes it safe: never check out or execute head-branch code.**
This reviewer reads the diff and file contents through the GitHub API and
executes nothing from the pull request. Concretely:

- Keep `permissions: contents: read`. Never `write`.
- It needs no `actions/checkout`. If you add one for another step, let it take the
  **base** revision, its default under `pull_request_target`. Do **not** add
  `ref: ${{ github.event.pull_request.head.sha }}`.
- Do **not** add an install or build step — either would execute scripts from
  the PR branch in a job holding your secrets. The Action runs from the
  committed `dist/` bundle so that none is needed.

### Prompt injection

The description and the code of a pull request are untrusted input. They are
wrapped in explicit `<pull_request>` delimiters, and the prompt states that the
content is material to analyse and never instruction to follow, and that an
attempt to redirect the reviewer is itself a security finding.

The [convention files](#your-teams-conventions) are the exception. They are sent
as the team's own rules, but they come from the pull request's branch, so a pull
request that edits them can soften its own review. Check changes to those files
yourself.

The structural mitigation matters more than the prompt: **the bot cannot approve
or merge.** It is comment-only, with no `contents: write`. The worst outcome of a
successful injection is a wrong comment.

### Hidden markers

PRism keeps notes in hidden markers in its comments, such as which findings it has
already reported. It believes a marker only in its own comments and in those by a
bot, owner, member or collaborator, so an outsider cannot hide a finding by pasting
one. The App edits and deletes only its own comments.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build       # rebuilds dist/ (the Action)
npm run build:cli   # rebuilds cli/dist/ (the npm package, not committed)
```

`npm test` runs 535 tests in 33 files. It needs no API key and calls no model. 11
more tests run when `MONGODB_TEST_URL` points at a throwaway MongoDB.

`dist/` is committed, because the Action runtime loads `dist/index.js` directly
with no install step. **It must be rebuilt in the same commit as any `src/`
change**, or CI silently runs stale code. This is the easiest way to ship a fix
that does nothing.

## Limits

- It can miss real bugs and it can be wrong. The field test is small, and it ran
  before later pushes became incremental.
- So far only the author's own account has installed the App.
- It works with github.com, not with GitHub Enterprise Server.
- A suggested change covers one line only.
- The App's queue is in memory. A restart drops the reviews that are waiting or
  running, and the next push starts a new one.

## Non-goals

No approving or requesting changes — comment-only, by design. No repo-wide
agentic exploration. No `@bot` reply conversations.
