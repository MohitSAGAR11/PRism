# Product
<!-- impeccable:product-schema 1 -->

> Inferred from the project lead's written brief and the repository (README.md,
> FEATURES.md, TEST-RESULTS.md). No interview was possible in the session that
> wrote this file; every line below is an inference awaiting confirmation.

## Platform
web

## Users
- Engineers and engineering leads evaluating an AI pull request reviewer for
  their team, usually arriving from a link (resume, README, social post) with a
  few minutes to judge whether it is worth installing.
- Recruiters and hiring engineers looking at the author's work, who need to see
  the system doing its job without setting anything up.

## Product Purpose
PRism reviews GitHub pull requests with an LLM and posts only what survives an
adversarial second pass. It runs as a GitHub Action (the product) and has a
local CLI. The web demo lets anyone paste a public PR URL, watch the review
run, and see the findings, read-only. Success: a visitor understands within a
minute that the tool is built for precision, and knows how to install it.

## Positioning
Precision over volume. Pass 1 finds candidates; pass 2 is told to assume each
one is wrong and refute it, with uncertainty counting as a refutation. Every
finding must name a concrete failure scenario. Fingerprints are keyed on line
content, not line number, so it does not repeat itself across pushes. An empty
review is treated as a correct outcome, not a failure.

## Operating Context
GitHub pull requests, unified diffs, inline review comments, review summaries,
GitHub Actions workflow YAML, OpenRouter model slugs. Visitors know GitHub's PR
UI by heart.

## Capabilities and Constraints
- Web demo is read-only: it never posts to GitHub. Public repositories only.
- Diff size is capped in the demo (default 30 files / 1500 changed lines).
- Shared model key is rate limited per visitor; visitors may supply their own
  OpenRouter key for a single request (never logged or stored).
- Results are cached by repository, PR number and head SHA.
- A review takes roughly 20-90 seconds and costs fractions of a cent.
- Categories: bug, edge-case, performance, security, test-gap, style.
  Severities: low, medium, high, critical.

## Brand Commitments
Name: PRism. No logo or brand assets exist. Voice in the existing docs is
plain, specific, dry, and argued from mechanism ("The model is not the hard
part. Precision is.").

## Evidence on Hand
- Real pre-computed reviews of public PRs in `samples/` (produced by
  `npm run seed:samples`).
- `TEST-RESULTS.md`: a documented live run, including two known defects
  (wording-sensitive dedupe; the verifier can invert its own verdict).
- No customers, testimonials, benchmarks, or adoption numbers exist. Do not
  invent any.

## Product Principles
1. Quiet is correct. Never pad a review to look busy.
2. Show the refutations. What was dropped, and why, is the proof.
3. Every claim names its failure scenario.
4. Never write to someone else's repository from the demo.
5. State limits plainly; do not oversell.
