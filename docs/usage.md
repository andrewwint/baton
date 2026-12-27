# Usage: the optional headless runtime

Interactive Claude Code is the main way to use Baton (`/baton <task>`); see the
[README](../README.md#using-it). This page covers the **optional** bundled runtime for running the
same loop without an interactive session, plus cost and tuning knobs. You do not need any of this for
normal interactive work.

## Headless runtime (local batch, CI/CD, cloud)

The bundled TypeScript runtime runs the same loop without an interactive session, for scripted, CI/CD,
or cloud use.

```bash
cd .claude/skills/baton/runtime
npm install
cp .env.example .env        # add ANTHROPIC_API_KEY (loaded automatically)
npm run orchestrate -- "plan and implement X" --cwd /path/to/target/repo
```

### Execution modes

- **LLM-backed (default).** Real model calls drive the coordinator and lanes. Needs `ANTHROPIC_API_KEY`
  (or a supported provider).
- **Deterministic offline** (`--offline`, or automatic with no key). A no-model pass: reads the repo,
  prints the detected profile and lane registry, exits. A free dry run or CI smoke check.

```bash
npm run orchestrate -- "discovery pass" --cwd /path/to/target/repo --offline
```

### Outward-facing actions

Nobody is there to approve a push or a pull request in a headless run, so the runtime blocks them: `git push`,
`gh`/`glab` commands that change something, publishing with the common package tools, `curl`/`wget` writes to
any address not visibly on this machine, package scripts named `publish` or `deploy`, and MCP
tools whose names say they change tickets, pull requests or messages. Baton does the local work, and reports
the blocked step for you to do. To allow them, add the flag to that run:

```bash
npm run orchestrate -- "open a pull request for the current branch" --cwd /path/to/target/repo --allow-outward
```

The flag removes the block for the whole run. Baton is then told to do only what the task explicitly asks for,
but nothing enforces that.

The block stops the ordinary ways of doing these things, not every possible one. It does not recognize a shell script
that pushes, less common release tools (`mvn deploy`, `goreleaser`), network calls made from Python or Node, or deploy and remote-copy tools (`terraform`, `vercel`,
`aws`, `ssh`, `scp`). For a hard guarantee, run without push or API credentials.

### Web lookups

Headless runs can search the web and fetch pages without asking, because nobody is there to approve it. To
turn that off, add this to the target repo's `.claude/settings.json`:

```json
{ "permissions": { "deny": ["WebSearch", "WebFetch"] } }
```

This covers those two tools only. Bash can still reach the network (`curl`, for example), so use a sandbox
where that matters.

## Cost and model tuning

LLM-backed runs: the coordinator loop dominates, so it defaults to **Sonnet at medium effort** with a
40-turn cap. Tune via env (`.env.example`): `BATON_MODEL=haiku BATON_EFFORT=low` for low-cost runs,
`BATON_MODEL=opus BATON_EFFORT=xhigh` for the hardest work. Lanes keep their own models (triage→haiku,
code-reviewer/security-review/researcher→opus at high effort, implementer→inherits the coordinator).
`BATON_EFFORT` does not change those pinned lanes; raise one with `BATON_EFFORT_<LANE>`, for example
`BATON_EFFORT_CODE_REVIEWER=xhigh`, and add it (plus `_SECURITY_REVIEW` / `_RESEARCHER`) for the hardest work.
Adding more tools does not lower cost; model tier, effort, and bounded turns do.

## Run trail

The run summary and cost (`total_cost_usd`) print to stdout on every run. The ledger is **on by default**:
`run.json` and `summary.md` persist under `<repo>/.agents/runs/<runId>/` for every completed run. Set
`BATON_LEDGER_DIR` to a path to write them elsewhere (for example `~/.baton/runs` for global history), or to
`off` to disable persistence.

## MCP servers (semantic navigation, browser, ...)

Baton uses whatever MCP servers the project configures in the standard `.mcp.json` (the same file Claude
Code reads): interactive sessions inherit them; the headless runtime reads `<repo>/.mcp.json`, allowlists
each declared server's tools by exact name, and logs what it found. Off when none are configured. See
[`MCP.md`](MCP.md) for which servers fill real gaps and the local-vs-cloud caveats; `runtime/.mcp.example.json`
is a sample `.mcp.json`.
