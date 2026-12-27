# Eval workspaces

Sample projects for `tools/run-evals.mjs`. An eval case lists the folders it needs in `files`: the
first is committed as the project, and any later ones are copied over it as uncommitted work.

- `base/` — a small shop with passing tests. The README typo and the pinned, unused `zod` dependency are deliberate.
- `pending-change/` — a finished discount feature, tests passing, not committed.
- `failing-change/` — a "finished" shipping change that breaks a test.
- `team-process/` — team rules (`Acceptance.md`, `Workflow.md`) for the SDLC cases.

`tools/evals-smoke.mjs` checks that each one is in the state described here.
