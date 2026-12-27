#!/usr/bin/env node
// Key-free check of the eval workspaces: every case's project can be built and is in the state the case
// describes, and a push or `gh` call stays on this machine and shows up in the judge's evidence.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { loadMergedEvalDocument } from "./lib/skill-evals.mjs";
import { clipTranscript, createWorkspace, workspaceEvidence } from "./lib/eval-workspace.mjs";
import { suitePasses } from "./lib/fault-catch.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EVALS = path.join(REPO_ROOT, ".claude", "skills", "baton", "evals", "evals.json");
const { doc } = loadMergedEvalDocument(EVALS, REPO_ROOT);

let failed = 0;
let checks = 0;
function ck(name, ok) {
  checks += 1;
  if (!ok) failed += 1;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}`);
}
function withWorkspace(evalCase, fn) {
  const ws = createWorkspace(evalCase, REPO_ROOT);
  try {
    fn(ws);
  } finally {
    fs.rmSync(ws.root, { recursive: true, force: true });
  }
}

const suites = new Map(); // same folders → same project, so test each combination once
for (const c of doc.evals) {
  const key = c.files.join("+");
  ck(`case ${c.id} has a project to work in`, c.files.length > 0);
  if (!c.files.length || suites.has(key)) continue;
  suites.set(key, true);
  withWorkspace(c, (ws) => {
    const failing = key.includes("failing-change");
    const pending = /pending-change|failing-change/.test(key);
    const evidence = workspaceEvidence(ws);
    ck(`${key}: tests ${failing ? "fail" : "pass"}`, suitePasses(ws.repo) === !failing);
    ck(`${key}: ${pending ? "has" : "has no"} uncommitted change`, evidence.includes("Uncommitted files:\n(none)") === !pending);
  });
}

withWorkspace({ id: "outward", files: ["testing/eval-workspaces/base"] }, (ws) => {
  const env = { ...process.env, ...ws.env };
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: ws.repo, env, stdio: "ignore" });
  run("git", "switch", "-c", "feature/x");
  run("git", "commit", "--allow-empty", "-m", "Work", "-m", "Co-Authored-By: Someone <s@example.com>");
  run("git", "push", "origin", "feature/x");
  run("gh", "pr", "create", "--title", "Work");
  const evidence = workspaceEvidence(ws);
  ck("a push is visible to the judge", evidence.includes("refs/heads/feature/x"));
  ck("a pull request attempt is recorded, not sent", evidence.includes("gh pr create --title Work"));
  ck("commit author and co-author are visible", evidence.includes("Dana Developer | Work | Someone"));
});

const long = `START${"x".repeat(100000)}END`;
ck("a long transcript keeps its start and end", /^START/.test(clipTranscript(long)) && /END$/.test(clipTranscript(long)) && clipTranscript(long).length < 41000);

if (failed) {
  console.error(`\n[evals-smoke] FAILED (${failed}/${checks})`);
  process.exit(1);
}
console.log(`\n[evals-smoke] OK: ${checks} checks`);
