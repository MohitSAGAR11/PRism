# PRism — feature manual

Every feature in this repository: what it does, how to use it, and the flow it
triggers when you do. The companion documents are [README.md](README.md) for the
contract, [TESTING.md](TESTING.md) for how to exercise each feature cheapest
first, and [TEST-RESULTS.md](TEST-RESULTS.md) for what a live run actually did.

Twenty-three features across `src/`, `scripts/` and `.github/`.

- [Two ways to run it](#two-ways-to-run-it)
- [The pipeline, stage by stage](#the-pipeline-stage-by-stage)
- [Every knob, in one table](#every-knob-in-one-table)
- [Diagnostics, cheapest first](#diagnostics-cheapest-first)
- [Why this is safe to point at fork PRs](#why-this-is-safe-to-point-at-fork-prs)
- [Known limits](#known-limits)

---

## Two ways to run it

Both entry points converge on `src/review/run.ts`, and so does the hosted
[GitHub App](README.md#github-app). The only differences are where configuration
comes from and whether writing is the default.

### 1. Automatic review on every push to a PR

**Files:** `src/index.ts` → `action.yml` → `dist/index.js`

The headline feature. A workflow triggers on pull request events; the Action
reads the diff through the GitHub API, reviews it, and leaves inline comments
plus one summary comment. It never approves and never requests changes —
comment-only, by design.

**How to use it.** See [README, "GitHub Action"](README.md#github-action) for the
workflow, or let `prism-reviewer setup` write it.

**The flow, end to end.**

1. GitHub fires the event and loads `dist/index.js` — no install, no build step
   (see feature 20).
2. `main()` reads inputs, resolves the PR number from the event payload (or the
   `pull-number` input), and builds an Octokit client and a model client.
3. `run()` fetches PR metadata: title, body, base and head SHA, author, fork flag.
4. It reads `.github/ai-review.yml` (from the base branch, except under a plain
   `pull_request` trigger) and layers Action inputs
   over it (feature 3).
5. Changed files are listed and paginated, each patch parsed into hunks and
   commentable line numbers (feature 5), then filtered (feature 4).
6. Repo conventions are collected (feature 6); file bodies are fetched and
   numbered; everything is packed into request-sized groups (feature 7).
7. Pass 1 finds candidates (feature 9). Pass 2 tries to refute each one
   (feature 10).
8. Survivors are filtered against the reporting bar and against fingerprints
   already posted (features 11 and 13), then split into inline and summary
   (feature 12).
9. The review is posted (feature 14), and outputs plus a step summary are
   written (feature 15).

**What you get back.**

| Action output | Value |
|---|---|
| `findings` | Inline + summary-only findings that passed the bar |
| `inline-comments` | How many landed on a line |
| `cost-usd` | Real spend as OpenRouter reported it; empty for other providers |
| `models` | Which models actually served — a fallback shows up here |

> **Zero-cost case.** Filtering happens before any model call, so a lockfile-only
> PR costs exactly nothing: `run()` short-circuits at zero reviewable files
> without a single request, and posts nothing.

### 2. Command line: a pull request or your local changes

**Files:** `src/cli/` (`bin.ts` is the npm package, `dev.ts` the same from source)

The same pipeline, printed to the terminal. Without a pull request it reviews
your local changes, read from git instead of GitHub. With one it is **dry-run by
default**: iterating against a real PR should not spam the thread.

```bash
npm run review                                     # local changes
npm run review -- 'owner/repo#123'                 # dry run -> stdout
npm run review -- 'owner/repo#123' --post          # actually comment
npm run review -- 'owner/repo#123' --model x --severity high
npm run review -- 'owner/repo#123' --verify-model y --max-inline 5 --quiet
```

**The flow.**

1. Arguments are parsed; an unknown flag is an error, not a silent ignore.
2. The provider, key and models come from flags, then `PRISM_*` variables, then
   what `prism-reviewer init` saved, then `OPENROUTER_API_KEY`. A saved key is
   only used with the address it was saved for. (`npm run` also loads `.env`.)
3. For a pull request, the GitHub token comes from `GITHUB_TOKEN`/`GH_TOKEN`, or
   else from `gh auth token`.
4. The source is built: `pullRequestSource()` or `localSource()`. Local reviews
   skip files that usually hold secrets, and say so.
5. `reviewSource()` runs both passes; `run()` adds posting when `--post` is set.
   Progress goes to stderr, the review to stdout.

> **Piping works.** Findings go to stdout and progress to stderr, so
> `npm run review -- 'o/r#1' > review.txt` keeps a clean file. Posting needs the
> `repo` scope on your `gh` session.

---

## The pipeline, stage by stage

Every stage below is a feature you can observe, tune, or break on its own. They
run in this order, and each one narrows what reaches the PR.

### 3. Three-layer configuration with a strict schema

**Files:** `src/config.ts`, `.github/ai-review.yml`

Defaults, then the reviewed repo's own `.github/ai-review.yml`, then Action
inputs or CLI flags on top. That order lets a workflow tune a repo without
committing anything to it.

```yaml
# .github/ai-review.yml in the repo being reviewed
model: z-ai/glm-5.3-flash
verify_model: deepseek/deepseek-v4-flash
severity_threshold: medium
min_confidence: 0.7
focus: [bug, edge-case, security]
```

**The flow.**

1. `readConfig()` reads the config path. The App and `pull_request_target` runs take
   it from the base commit, so a pull request cannot change its own settings. A
   plain `pull_request` run, the CLI and the demo take it from the head commit.
2. `parseFileConfig()` parses YAML and validates it with a `.strict()` zod
   object. An unrecognised key, such as the typo `sevrity_threshold`, makes the
   whole file invalid.
3. An invalid file is logged and skipped — a bad config never takes the review
   down; it falls back to defaults. With the App, only the server's log shows it.
4. `resolveConfig()` merges: `input ?? file ?? default` for each key.

> **The `verify_model` rule worth knowing.** If you set `model` and nothing else,
> `verify_model` follows it — one key repoints both passes. With nothing
> configured at all, the two built-in defaults are deliberately *different
> providers*, because pass 2 is only a real check when it isn't the same model
> grading its own homework.

### 4. File filtering — never pay for generated code

**File:** `src/context/filters.ts`

Before anything reaches a model, files are partitioned into *review* and
*skipped*, and every skip is named in the summary. A silent drop would read as
"reviewed everything".

| Rule | Reason shown |
|---|---|
| `status === "removed"` | file deleted |
| `hunks.length === 0` | no textual diff (binary or over GitHub's patch limit) |
| binary extension | binary — 37 extensions, such as png, pdf, zip and wasm |
| built-in glob list | generated or vendored — `node_modules`, `dist`, `*.min.js`, lockfiles, `*.pb.go`, `__snapshots__` … |
| `paths_ignore` | matched paths_ignore (your own globs) |
| over `max_files` | over the 60-file cap |

```yaml
paths_ignore:
  - "docs/**"
  - "**/*.snap"
max_files: 60
```

**The flow.**

1. `partitionFiles()` runs `shouldSkip()` per file, in the order above; the first
   matching rule wins and supplies the reason.
2. Globs are compiled by `globToRegExp()` — a hand-rolled gitignore-flavoured
   translator where a leading `**/` matches zero or more whole segments and `*`
   never crosses a `/`.
3. Anything past `max_files` is moved to `skipped` with an explicit "over the
   cap" reason.
4. If nothing survives, the run ends here with a zero-cost summary.

### 5. Diff parsing and the numbered gutter

**File:** `src/github/diff.ts`

This module has one job it must not get wrong: mapping a position in a patch to
a line number in the *head* revision. GitHub rejects an inline comment on a line
outside the diff — and it rejects the **entire review**, not just that comment.

A raw unified diff carries no line numbers, and models count rows badly. So the
patch is re-rendered with the exact number the review API expects printed next
to the code:

```
      @@ -38,6 +38,9 @@
   38   export function total(orders: Order[]) {
      -   return sum(orders) / orders.length;
   39 +   const n = orders.length;
   40 +   return sum(orders) / n;
   41   }
```

**The flow.**

1. `parsePatch()` walks each hunk header `@@ -a,b +c,d @@`, tracking old and new
   line counters. A missing count means one line, not zero;
   `\ No newline at end of file` advances neither counter.
2. Each row becomes `add` / `del` / `context`. A blank context line arrives as a
   single space — but some producers strip it to `""`, and both are treated as an
   empty context line.
3. `parseFile()` builds three indexes: `commentableLines` (added + context, the
   only lines a RIGHT-side comment may name), `addedLines`, and `lineContent` for
   fingerprinting.
4. `renderHunksForPrompt()` prints the five-column gutter above; deleted lines
   get a blank number, and the prompt tells the model never to cite one.
5. `normalizedLineContent()` trims and collapses whitespace, which is what makes
   reindenting invisible to dedupe (feature 13).

### 6. Reading the repo's own conventions

**File:** `src/context/conventions.ts`

The reviewer reads `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING.md`,
`.github/CONTRIBUTING.md` and `.editorconfig` at the head revision, and puts
them in the system prompt as rules that *override* its general preferences. This
is what stops the bot suggesting things the team already decided against.

**How to use it.** Nothing to configure — write the convention down in one of
those files and it is enforced. The prompt also states that a finding is not
reportable if the conventions explicitly allow it.

**The flow.**

1. `existingPaths()` lists the two candidate directories once, so only files that
   exist get fetched — probing blind would mean a logged 404 per miss.
2. Matching is case-insensitive, so `Contributing.md` is picked up.
3. Each file is capped at ~2,000 tokens, the whole section at ~6,000, iterated in
   a fixed order.
4. The result becomes part of the **cached prompt prefix** — byte-stable across
   every request in a run, which is what makes prompt caching pay.

### 7. Token budget and directory-aware grouping

**Files:** `src/context/collect.ts`, `src/util/tokens.ts`

The budget is derived from the configured model's *real* context window, read
from OpenRouter's catalogue — not hardcoded per model. Files are then packed
into request-sized groups, keeping a directory together where it fits, because
related files reviewed together catch cross-file breakage a per-file review
cannot see.

| Constant | Value | Why |
|---|---|---|
| `INPUT_SHARE` | 0.60 | Share of the window given to input, leaving room for reasoning + output |
| `HEADROOM` | 0.85 | Absorbs tokenizer mismatch — cl100k is only ±10–20% for Claude/Gemini |
| `inputBudget` | ctx × 0.51 | e.g. 128k window → ~65k tokens of input |
| `MAX_FILE_BYTES` | 400,000 | Above this the file body is dropped; the diff alone will do |

**The flow.**

1. `buildFileContexts()` fetches each file at head, numbers every line the same
   way the diff gutter does, and estimates the token cost of the rendered block.
2. A file bigger than the whole budget goes through `shrinkContext()`: it loses
   its full-file context but keeps its diff — degraded, never dropped.
3. `groupFiles()` buckets by directory, sorts the buckets for stable output, and
   flushes a group whenever the next file would overflow the budget.
4. Each group becomes exactly one pass-1 request.

> **Cost consequence.** A million-token model packs almost any PR into a single
> request. That's correct — but it means `effort: high` on a large PR is one
> expensive call rather than several cheap ones.

### 8. Capability-aware model routing and failover

**Files:** `src/llm/models.ts`, `src/llm/complete.ts`

Structured-output and reasoning support on OpenRouter are per *endpoint*, not
per model: the same model can honour `response_format` on one provider and
ignore it on another. So the request is shaped from what the catalogue says the
candidate endpoints actually accept.

| Output mode | Chosen when | Where the schema travels |
|---|---|---|
| `json_schema` | endpoint lists `structured_outputs` (or is absent from the catalogue) | in the request, provider-enforced |
| `json_object` | only `response_format` | appended to the *user* message |
| `prompt_only` | neither | appended to the user message; nothing enforced |

```yaml
fallback_models:
  - deepseek/deepseek-v4-flash
  - z-ai/glm-5.3-flash
```

**The flow.**

1. `loadCatalogue()` fetches `/models` and keeps it for an hour. A
   catalogue miss is not fatal: an unknown model is assumed *capable* rather than
   degraded.
2. `resolveRequestShape()` looks up `[model, ...fallback_models]` and takes the
   **weakest** mode across all of them.
3. Reasoning effort is only sent if every candidate lists `reasoning_effort` —
   some models expose `reasoning` but not the effort knob, and sending it costs
   the whole request.
4. For Anthropic / Qwen / older Gemini slugs, the system prompt is wrapped with
   an explicit `cache_control` breakpoint; Gemini 2.5 and others cache
   implicitly.
5. The response is re-validated with zod either way. On a mismatch the error is
   fed back once and the model gets a second attempt; a second failure raises
   `SchemaViolationError`.

> **Why the weakest mode.** `provider.require_parameters` restricts routing to
> endpoints supporting *every* parameter in the request. A parameter the fallback
> can't honour wouldn't degrade the fallback — it would remove it, and the
> failover you configured would silently not exist. If you'd rather have the
> stronger output mode, leave `fallback_models` empty.

### 9. Pass 1 — find, with a required failure scenario

**Files:** `src/review/analyze.ts`, `src/review/prompt.ts`

The find pass reviews each group and returns typed findings. Six categories are
allowed: `bug`, `edge-case`, `performance`, `security`, `test-gap`, `style` —
and `style` only when it violates a written repo convention.

The load-bearing constraint is `failure_scenario`: every finding must name
concrete inputs and the resulting wrong behaviour — *"orders=[] makes total()
divide by zero"*. It is a filter, not documentation. There is no plausible
failing input for "consider extracting this method", so vague findings mostly
stop appearing at the source.

| Field | Meaning |
|---|---|
| `file`, `line` | Head-revision location, cited from the gutter |
| `category` | One of the six above |
| `severity` | critical / high / medium / low |
| `confidence` | 0–1, clamped locally — "would an expert with the whole repo agree?" |
| `title`, `body` | What the comment says |
| `failure_scenario` | Required. Rendered as *"Fails when: …"* |
| `suggested_patch` | Complete replacement text for the cited line, or `null`. Becomes a one-click GitHub suggestion |

**The flow.**

1. `buildReviewSystemPrompt()` assembles the cacheable prefix: instructions +
   repo conventions + your focus and custom rules. Nothing volatile goes in here.
2. The per-request user message wraps PR title, description and file blocks in
   `<pull_request>` delimiters — declared as untrusted data (feature 23).
3. `mapPool()` runs at most **3** groups concurrently; unbounded requests are a
   reliable way to get rate limited on a large PR.
4. A group that throws is recorded as a failure and named in the summary — one
   bad group does not sink the review.
5. Findings citing a file that wasn't in that request are dropped: they can't be
   anchored and aren't trustworthy either.
6. Each survivor gets its content-keyed fingerprint (feature 13).

### 10. Pass 2 — adversarial refutation

**File:** `src/review/verify.ts`

The single biggest lever on precision. Each candidate goes back to
`verify_model` with its file context and one instruction: **assume the finding
is wrong and look for the reason.** Crucially, *uncertainty counts as a
refutation, not a pass*.

A finding is refuted when:

1. A guard, early return, type or validation elsewhere in the file already
   prevents the failure.
2. The failure scenario depends on inputs the code cannot receive.
3. It describes a preference rather than a defect.
4. The cited line does not contain what the finding claims.
5. The reasoning is plausible but unconfirmable from the code shown.

**The flow.**

1. `mapPool()` runs up to **4** verifications concurrently, one small call per
   candidate, capped at 8,000 output tokens. The model writes its `reason` first
   and then a `conclusion`, `finding_is_correct` or `finding_is_wrong`, so the
   verdict follows from the reasoning instead of preceding it.
2. A refuted finding moves to a collapsed *"Dropped by verification"* block in
   the summary, with the refuting reason — visible, not hidden.
3. A survivor may have its severity or confidence *corrected* — lowered freely,
   raised only with clear evidence.
4. If the verification call itself fails, the finding survives but its confidence
   is capped at 0.5: an infrastructure failure should neither delete a real bug
   nor promote an unchecked one to an inline comment.

> **Point it somewhere else.** `verify_model` is a separate key precisely so pass
> 2 can be a different provider. Same model on both passes is one model marking
> its own work. Cost: roughly double, and a noisy pass 1 makes pass 2 expensive —
> precision saves money twice.

### 11. The reporting bar

**File:** `src/review/schema.ts`

Two thresholds decide whether a survivor is worth a comment at all, and
everything below the bar is still shown — in a collapsed block, so you can tell
"nothing found" from "found and withheld".

```yaml
severity_threshold: medium   # low | medium | high | critical
min_confidence: 0.7          # 0-1, clamped locally
```

**The flow.**

1. `rankFindings()` sorts by severity, then confidence, then file and line —
   stable output across runs.
2. `meetsBar()` compares severity rank and clamped confidence.
3. A miss lands in `belowBar` → the collapsed *"Below the reporting bar"* block,
   and is deliberately *not* written into the dedupe ledger, so lowering your bar
   later surfaces it.

> **Turn it down first.** If the bot gets noisy, raise `severity_threshold`
> before touching prompts. It saves no money: the bar is applied after both passes.

### 12. Inline placement, with a summary as the safety net

**File:** `src/review/render.ts`

A finding is anchored inline only if its line is in `commentableLines` for that
file. Anything else — outside the diff, or past the inline cap — is *demoted* to
the summary rather than risking the whole post.

| Bucket | Condition | Rendered as |
|---|---|---|
| `inline` | anchorable, under the cap | Review comment on the line, with a `suggestion` block if a patch exists |
| `summaryOnly` | line outside the diff, or over `max_inline_comments` | Visible list — *"Findings not anchored inline"* |
| `belowBar` | under severity or confidence | Collapsed block |
| `duplicates` | defect already posted | Collapsed block |

**The flow.**

1. Findings are ranked, then de-duplicated within the run by fingerprint.
2. Already-posted defects are pulled out first, then below-bar findings.
3. The rest are anchored while the inline count is under `max_inline_comments`
   (default 15); the remainder is demoted — **never dropped**.
4. `renderSummary()` composes the comment: headline, unanchored findings, then
   collapsed blocks for duplicates, below-bar, refuted, skipped files and review
   errors — plus a footer with models, usage and the reviewed SHA.
5. The CLI renders the same data as plain text via `formatReport()`, without the
   hidden markers.

### 13. Content-keyed fingerprints — no repeat comments

**Files:** `src/review/schema.ts`, `src/github/comments.ts`

Repetition gets a bot muted faster than false positives do. Each finding carries
two hashes, and deliberately neither includes the line number:

```
fingerprint  sha256( file | normalized cited line | category | title )
defect key   sha256( file | normalized cited line | kind of defect )
             .slice(0, 16)   ->   <!-- ai-review:fp=a1b2c3d4e5f60718 -->
```

The **fingerprint** tells findings apart within one run, so two different defects
on one line are both reported. The **defect key** recognises a defect on later
pushes. It leaves out the title, which models reword from run to run, and counts
`bug` and `edge-case` as one kind, because models swap those too. Both are written
to the comment, and matching either one is enough.

So inserting code *above* a defect does not resurrect a comment already posted.
Editing that line does surface it again — which is what you want.

A cited line that is outside the diff, or appears in it more than once, such as
`return null;`, does not name one place. Those findings use the fingerprint alone.
Only the diff is searched, so a copy of the line elsewhere in the file is not seen.

**The flow.**

1. `collectPostedFingerprints()` reads the review comments *and* issue comments on
   the PR, harvesting hidden HTML markers. It believes only comments by PRism, a
   bot, or an owner, member or collaborator.
2. Matching findings go to `duplicates` and are never re-posted.
3. Because the summary body is *rewritten* each run, the summary footer carries a
   hidden ledger of every fingerprint reported so far — otherwise a summary-only
   finding would vanish and come back next push.
4. Both are read back on the next push, so the ledger accumulates across the life
   of the PR.

> **Known limit.** If the model cites a *different* line for the same defect, it
> counts as new and posts again. The other way round, a second defect of the same
> kind on a line already commented on is listed under *"Already reported"*
> rather than posted.

### 14. Posting, and the 422 degrade path

**File:** `src/github/comments.ts`

One review with all inline comments, plus one summary comment that is *updated
in place* across pushes rather than piling up.

**The flow.**

1. If there are inline comments, `pulls.createReview()` posts them all at once
   with `event: "COMMENT"` at the head SHA — never `APPROVE`, never
   `REQUEST_CHANGES`.
2. GitHub rejects the *whole* review with a 422 if any single comment names a line
   outside the diff. On that failure, every comment is appended into the summary
   body under *"Inline placement failed"* — losing placement beats losing the
   review.
3. `upsertSummary()` searches existing comments for the hidden
   `ai-review:summary` marker and updates PRism's own, or creates one if absent.
   Without one of its own, the Action or CLI may update a bot's or a maintainer's
   instead. The App never does.
4. The result reports `inlinePosted` and whether it degraded; the Action log says
   which happened.

> **Dry run.** Every write is behind `dryRun`. The Action exposes it as the
> `dry-run` input; the CLI inverts it — nothing is written unless you pass
> `--post`.

### 15. Cost and usage accounting

**Files:** `src/llm/client.ts`, `src/index.ts`

Cost is read from OpenRouter's own `usage.cost` — never estimated from a local
price table, which would drift out of date across every model you can route to.
Prompt tokens, completion tokens, *cached* tokens and dollars are summed across
both passes.

**Where it shows up.**

1. Every request asks for `usage: { include: true }`; `readUsage()` normalizes the
   response and `addUsage()` accumulates it.
2. The PR summary footer:
   `Models: … / Usage: 41,802 in (38,400 cached) / 2,110 out / $0.0631`.
3. The Action step summary — files reviewed, inline comments, summary-only
   findings, refuted count, models, usage.
4. The `cost-usd` and `models` outputs, so a later step can gate on spend. A
   fallback quietly serving the review is exactly the sort of thing you want to
   notice.

---

## Every knob, in one table

Inputs and flags override the file. A dash means there is no such way to set it.
Kebab-case for Action inputs, snake_case in YAML.

| YAML key | Action input | CLI flag | Default | What it does |
|---|---|---|---|---|
| `model` | `model` | `--model` | `z-ai/glm-5.3-flash` | Pass 1. Carries the diff and file bodies, so most of the cost. |
| `verify_model` | `verify-model` | `--verify-model` | `deepseek/deepseek-v4-flash` | Pass 2. Follows `model` when you set one. |
| `fallback_models` | `fallback-models` | — | `[]` | Failover list. Shapes the request to the weakest listed model. OpenRouter only. |
| `effort` | `effort` | — | `high` | Reasoning effort: low / medium / high. OpenRouter only. |
| `severity_threshold` | `severity-threshold` | `--severity` | `medium` | Minimum severity for a comment. |
| `min_confidence` | `min-confidence` | — | `0.7` | Minimum calibrated confidence. |
| `max_inline_comments` | `max-inline-comments` | `--max-inline` | `15` | Overflow is demoted to the summary, never dropped. |
| `max_files` | — | — | `60` | Files past the cap are named in the summary as skipped. |
| `incremental` | — | `--full` overrides | `true` | On a later push, review only the files changed since the last review. |
| `paths_ignore` | `paths-ignore` | — | `[]` | Extra globs on top of the built-in generated-file list. |
| `focus` | `focus` | — | `[]` | Categories to weight. Others surface only at high/critical. |
| `custom_rules` | — | — | `[]` | Repo-specific rules, always reportable at medium+. |
| — | `pull-number` | (positional) | from payload | Which PR to review. |
| — | `dry-run` | (default; `--post` to write) | `false` / `true` | Analyse and log, write nothing. |

### Incremental review on later pushes

**Files:** `src/review/incremental.ts`, `src/github/identity.ts`, `src/github/trust.ts`

Only pull requests whose `author_association` is owner, member or collaborator,
from this repository or the author's own fork, are reviewed incrementally; an
outsider who can push could steer a clean result and have it carried. The
summary comment ends with a hidden record: each reviewed file's blob SHA and a
hash of its diff, the open findings, and a fingerprint of config, models,
conventions and prompts. A file is recorded only if its request group ran, its
findings could be verified and the model saw its full content; files over the
cap or skipped are never recorded. The record is read only from PRism's own
comment, only when it is the last thing in it, and only with a valid HMAC-SHA256
over the repository, pull number and data, keyed with the model API key.
Anything wrong with it means a full review. The README lists when else that
happens.

### 16 & 17. Focus categories and custom rules

**File:** `src/review/prompt.ts` → `directivesSection()`

Two ways to bend what the reviewer cares about, both landing in the cacheable
system prompt.

**Focus** weights categories: listed ones are prioritised, and anything outside
the list is reported only at high or critical severity. **Custom rules** are your
repo's own laws — violations are always reportable, at minimum medium severity.

```yaml
focus: [bug, edge-case, security]

custom_rules:
  - "Every relative import inside src/ must end in .js, not .ts."
  - "Never use .optional() in a zod schema sent over the wire; use .nullable()."
  - "dist/ must be rebuilt in the same commit as any src/ change."
```

> **Keep them stable.** Both land in the cached prompt prefix. Editing them on
> every push throws away the prompt cache and costs real money.

---

## Diagnostics, cheapest first

Four tools, in the order you should reach for them. The first two cost nothing or
nearly nothing, and between them they tell you whether a bad review is a
fetching bug, a routing bug, or the model.

### 18. `check:plumbing` — everything except the model calls

**File:** `scripts/plumbing-check.ts`

The first thing to reach for when a review comes back wrong. It fetches a real
PR, parses the diff, collects context and prints exactly what *would* be sent —
without spending a token.

```bash
npm run check:plumbing -- 'owner/repo#123'
npm run check:plumbing -- 'owner/repo#123' --show-prompt   # dump the payload
```

**What it prints, and what it asserts.**

1. PR metadata, including whether the head is a fork.
2. Per-file classification: reviewable or skipped *with the reason*, plus hunk
   count, added lines and commentable lines.
3. Total anchorable lines — and it **throws** if there are reviewable files but
   zero anchorable lines, because that means diff parsing is broken.
4. Convention token count, how many file bodies were fetched, the budget, and the
   resulting group count.
5. System-prompt token count (your cacheable prefix) and per-group user payload
   size — throwing if a group exceeds the budget after assembly.
6. A final check that a rendered context really does contain its own commentable
   line numbers.

> **Use it to label eval cases.** Read line numbers off the rendered gutter here,
> never off the GitHub web UI — the two can disagree, and an off-by-four label
> silently scores a correct finding as a miss.

### 19. `check:model` — can these models serve at all?

**File:** `scripts/smoke-model.ts`

Fractions of a cent, and it isolates a *routing* failure from a pipeline
failure. Asks one model for a two-field object and reports the shape that was
chosen.

```bash
npm run check:model
npx tsx scripts/smoke-model.ts stealth/ox-alpha
```

**The flow.**

1. Prints the context window and whether the slug was found in the catalogue.
2. Prints the chosen output mode and whether reasoning effort will be sent.
3. Makes one real call, then reports what served it, the usage, and the parsed
   value.
4. Warns on zero prompt tokens — usage accounting may be off. Exits non-zero if
   any model fails.

### 20. Offline suite, typecheck, bundle

**Files:** `tests/`, `tsconfig.json`, `@vercel/ncc`

33 vitest files, all offline, no key needed. They cover the review pipeline, the
App, the settings API, the demo server and the command line. The MongoDB tests run
only when `MONGODB_TEST_URL` is set.

```bash
npm install
npm run typecheck
npm test
npm run build      # rebuilds dist/
```

> **The trap.** `dist/` is committed because the Action loads `dist/index.js`
> with no install step. **It must be rebuilt in the same commit as any `src/`
> change**, or CI silently runs stale code — the easiest way to ship a fix that
> does nothing.

### 21. The eval scoreboard — precision and recall

**Files:** `src/eval.ts`, `fixtures/cases.json`

Prompts and models are both trivial to change and impossible to judge by eye: a
tweak that fixes one PR routinely breaks two others. This is the scoreboard that
makes those changes measurable.

```bash
cp fixtures/cases.example.json fixtures/cases.json
# edit with real refs and real line numbers

npm run eval
npm run eval -- --models stealth/ox-alpha,poolside/laguna-s-2.1:free
npm run eval -- --fixture fixtures/other.json
```

```json
[
  { "ref": "owner/repo#123",
    "expected": [{ "file": "src/cart/total.ts", "line": 42,
                   "category": "bug",
                   "note": "loop bound is i <= length; last read is undefined" }] }
]
```

**The flow.**

1. Each case is reviewed with `dryRun: true` — the same PR gets reviewed
   repeatedly across models, and none of it is posted.
2. Inline *and* summary-only findings both count as reported: the harness measures
   whether the defect was found, not where the comment landed.
3. A report matches a label if the file agrees and the line is within **±3**;
   each report is consumed at most once.
4. Prints a table of recall, precision, unlabelled count and real cost per model,
   then lists what each model missed.

> **Read "unlabelled" before trusting precision.** An unlabelled finding is not
> necessarily wrong — it may be a real defect nobody labelled. Treat the
> precision column as a lower bound, and promote the good ones into `cases.json`.
> Label a dozen cases across a few languages before trusting a number, and
> include some with `"expected": []` — staying quiet on a clean PR is the hardest
> case to pass.

---

## Why this is safe to point at fork PRs

`pull_request_target` runs with the base repo's permissions and can see secrets,
including on PRs from forks. That is the only reason it is used — a plain
`pull_request` run from a fork gets a read-only token and no secrets, so it
cannot post at all. It is also genuinely dangerous if used carelessly.

### 22. Never check out or execute head-branch code

The reviewer reads the diff and file contents through the GitHub API and executes
nothing from the pull request. Three constraints protect that:

1. Keep `permissions: contents: read`. Never `write`.
2. Let `actions/checkout` take the **base** revision — its default under
   `pull_request_target`. Do *not* add
   `ref: ${{ github.event.pull_request.head.sha }}`.
3. Do *not* add an install or build step. Either would execute scripts from the
   PR branch in a job holding your secrets — which is exactly why `dist/` is
   committed.

> **Adding `npm ci` to that workflow is the mistake.** It looks harmless and it
> hands an attacker your secrets. The committed bundle exists so no install step
> is ever needed.

### 23. Prompt-injection posture

**File:** `src/review/prompt.ts`

The description and the code of a PR are untrusted input. They are wrapped
in explicit `<pull_request>` delimiters, and the prompt states that the content
is material to analyse and never instruction to follow; an attempt to redirect
the reviewer is itself a security finding. The convention files are the exception:
they are read from the PR's own branch and sent as the team's rules.

> **The structural mitigation matters more than the prompt.** The bot cannot
> approve or merge. It is comment-only, with no `contents: write`. The worst
> outcome of a successful injection is a wrong comment.

---

## Known limits

### What field testing has and has not settled

See [TEST-RESULTS.md](TEST-RESULTS.md).

1. **The two defects found in August 2026 are fixed:** comments repeated when the
   model reworded a title, and a verify model that argued a bug was real and then
   refuted it.
2. **The second pass is only as good as its model.** Run
   `npm run check:verifier -- <model>` before relying on a new one, and read the
   *"Dropped by verification"* block before trusting a quiet review.

### Deliberate non-goals

1. No approving or requesting changes — comment-only, by design.
2. No repo-wide agentic exploration; it sees the diff, the changed files, and the
   convention files.
3. No `@bot` reply conversations. The App does not listen for comments.
