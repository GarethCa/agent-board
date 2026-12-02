# packages/tracker: code map

Issue trackers (Linear, GitHub) and pull requests, for zones and tiles. `README.md` covers the providers and the fakes.

| What | Files |
|---|---|
| The shared shape | `tracker.ts` (where issues live), `providers.ts`, `pull-request-ref.ts` and `web-link.ts` (one rule for a web link; no Node imports, so the renderer can use them), `shape.ts` |
| Linear | `linear.ts`, `credentials.ts` |
| GitHub, through the user's `gh` | `github.ts`, `gh.ts`, `pull-requests.ts`, `pull-request-details.ts`, `pull-request-watch.ts` (what a huddle's watches read), `clone.ts` |
| New issues after a cursor, for a flow's polled sources | `new-issues.ts` (GitHub through `gh api`, Linear through `linearRequest`) |
| Fakes for tests (never import them from production code) | `fake.ts`, `fake-gh.ts`, `gh-fixtures.ts` (recorded `gh api` answers), `fake-github.ts` (the fake `bin/gh`), `testing.ts`, `keychain-testing.ts` |
| Recorded HTTP | `http-fixtures.ts`, `fixture-server.ts`; the recordings are in `fixtures/` (recorded `gh` answers in `fixtures/gh/`) |

Tests never reach Linear or GitHub: they use the fakes or the recordings.
