# prism-reviewer

AI code review for pull requests and local changes, with your own API key and
models. A second model tries to refute every finding, and you only see the ones
that survive.

Not on npm yet. From a checkout of the
[repository](https://github.com/MohitSAGAR11/PRism):

```sh
npm install && npm run build:cli && npm install --global ./cli
```

```sh
prism-reviewer init      # save a key and choose models
prism-reviewer review    # review your local changes
```

## Review

```sh
prism-reviewer review                    # uncommitted work, else the whole branch
prism-reviewer review --staged           # only what is staged
prism-reviewer review --base main        # everything since this branch left main
prism-reviewer review owner/repo#123     # a pull request; prints, posts nothing
prism-reviewer review owner/repo#123 --post
```

With `--post`, a later review of the same pull request covers only the files
changed since the last one, if only owners, members or collaborators can push to
it; outsiders could otherwise have a steered clean result remembered. Add
`--full` to review every file again. This needs a model API key to sign its
record, so with most local models every run is full.

Files that usually hold secrets (`.env`, `*.pem`, SSH keys) are never sent in a
local review.

## Choose any model

`init` works with OpenRouter, OpenAI, Groq, Together, or any OpenAI-compatible
URL, including a local one:

```sh
prism-reviewer init --base-url http://localhost:11434/v1
prism-reviewer models llama     # list what your key can use
```

The key is saved in a file only you can read (`prism-reviewer config` shows
where). It is only ever sent to the address you saved it for. In CI, set
`PRISM_API_KEY`, `PRISM_BASE_URL` and `PRISM_MODEL` instead.

## Review every pull request

```sh
prism-reviewer setup     # writes .github/workflows/prism.yml
```

## Follow your team's conventions

```sh
prism-reviewer learn     # reads recently merged pull requests
prism-reviewer show
```

`review` then checks new code against what it learned. All options:
`prism-reviewer --help`.
