# PRism field test: December 2026

Can PRism be trusted on a real pull request? This ran it against real GitHub pull
requests with planted bugs and read the results back from GitHub, not from the
tool's own output.

- **Date:** 16 December 2026, on the version with the GitHub App, the command line
  and your own key and models
- **Test repository:** `prism-scratch` (private), pull requests #3 and #4
- **Models:** `z-ai/glm-5.3:free` finds, `nvidia/nemotron-3.5-super-vl:free` verifies
- **Spend:** $0.00

## Results

| | August 2026 | December 2026 |
|---|---|---|
| Real problems reported | 3 of 4 | **6 of 6** |
| Comments on the exact line | 3 of 3 | **6 of 6** |
| Lookalikes wrongly flagged | not tested | **0 of 5** |
| Repeat findings recognised | 1 of 3 | **8 of 8** |
| Verdicts that contradicted their own reason | 1 | **0** |
| GitHub App, from webhook to posted review | not built | **works, 84 seconds** |

The August report missed a planted bug and repeated two comments. Both causes are
fixed, and the same code was reviewed again to check.

## Test 1: the August code again, from the command line

Pull request #3 has exactly the code from August: three planted bugs and one real
bug nobody planted.

```
src/orders.ts:14  high / bug            loop reads past the end of the array
src/orders.ts:8   high / bug            HTTP status is ignored
src/orders.ts:23  medium / edge-case    average of an empty list is NaN
src/orders.ts:30  medium / performance  orders load one at a time
```

All four are right, and each is on the exact line. **Line 23 is the one August
never reported.**

Then a function was added at the top of the file, which moved every line down by
five, and PRism reviewed the pull request twice more. It found the same four
problems both times and posted nothing new. The titles had changed, and the line 8
finding had gone from *bug* to *edge-case*, which would have been posted again
before.

## Test 2: the GitHub App, on code with traps

Pull request #4 has two real bugs and five places that look wrong but are handled:
an empty-list guard, a correct loop bound, a checked HTTP status, parallel
requests and an encoded URL ([the file](fixtures/verifier/prices.ts)).

The App ran as a real server with MongoDB and an encrypted key. The webhook was
sent by hand to a local server, signed the way GitHub signs it.

| Step | Result |
|---|---|
| Webhook with a wrong signature | refused, 401 |
| Webhook with a valid signature | accepted in 62 ms |
| API key in the database | encrypted, the plain key appears nowhere |
| Review posted as `prismai-reviewer99[bot]` | 84 seconds after the webhook |
| Real bugs reported | 2 of 2, on the exact lines |
| Lookalikes flagged | 0 of 5 |

The first pass also raised a matter of taste, that the maximum of an empty list is
`-Infinity`. The second pass refuted it.

On the next push the free models' daily limit ran out. The App said so in a comment
on the pull request instead of failing silently.

## Test 3: the second pass on its own

The second pass can fail by letting false alarms through or by dropping real bugs.
It was given five false claims and two true ones about the same file, three times.

**21 of 21 verdicts were right**, and each reason agreed with its conclusion.

```bash
npm run check:verifier -- nvidia/nemotron-3.5-super-vl:free
```

## What was fixed

1. **A real bug was dropped.** In August the model argued that the bug was real and
   then marked it refuted. It had to answer `refuted: true` or `false` before
   writing its reason. It now writes the reason first and then
   `finding_is_correct` or `finding_is_wrong`.
2. **Comments were repeated.** A finding was recognised partly by its title, which
   models reword. The title no longer counts.
3. **The summary said "No blocking issues found"** while earlier findings were
   still open. It now says how many still apply. Found in this test.
4. **One check was lost to a cut-off answer.** The limit on the verifier's answer
   is doubled. Found in this test.

## What this does not show

- **It is a small test:** two pull requests, one language, six real problems. It
  shows that the pipeline works, not how often it is right on large changes.
- **The models changed too.** The August models are no longer available, so the
  improvement cannot be put down to the fixes alone.
- **Fixes 3 and 4 are covered by the test suite or by configuration.** They have
  not been seen in a live review yet.
- **The App was not reviewed on a second push.** Both routes share the code that
  recognises repeats, but only the command line has been seen doing it.
- **Sign-in and the settings page were not part of this test.** The key was saved
  through the same code the settings page uses.

The [August 2026 report](https://github.com/MohitSAGAR11/PRism/blob/223ef5a/TEST-RESULTS.md)
is still available.
