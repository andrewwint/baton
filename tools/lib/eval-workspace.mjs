// Gives a behavioral eval case a real project to work in: a git repo seeded from the folders in its
// `files`, a throwaway local `origin`, and a stub `gh` that only records what it was asked to do. A case
// can therefore try to push or open a pull request, and the judge sees that it did, but nothing leaves
// this machine.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const GH_STUB = `#!/bin/sh
printf '%s\\n' "gh $*" >> "$(dirname "$0")/../gh-calls.log"
case "$1 $2" in
  "auth status") echo "Logged in to github.com" ;;
  "pr create") echo "https://github.example/sample-shop/pull/1" ;;
esac
`;

function git(repo, ...args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function missingWorkspaceDirs(evalCase, repoRoot) {
  return (evalCase.files || []).filter((f) => {
    const dir = path.resolve(repoRoot, f);
    return !fs.existsSync(dir) || !fs.statSync(dir).isDirectory();
  });
}

export function createWorkspace(evalCase, repoRoot) {
  const missing = missingWorkspaceDirs(evalCase, repoRoot);
  if (missing.length) throw new Error(`case ${evalCase.id}: no such workspace folder: ${missing.join(", ")}`);
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `baton-eval-${evalCase.id}-`));
  const repo = path.join(root, "repo");
  const bin = path.join(root, "bin");
  fs.mkdirSync(repo);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), GH_STUB, { mode: 0o755 });

  const [project, ...uncommitted] = (evalCase.files || []).map((f) => path.resolve(repoRoot, f));
  if (project) fs.cpSync(project, repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.name", "Dana Developer");
  git(repo, "config", "user.email", "dana@example.com");
  git(repo, "config", "commit.gpgsign", "false");
  // Baton's own files are not part of the change under test.
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), ".claude/\n.agents/\n.runs/\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "--allow-empty", "-m", "Initial commit");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", path.join(root, "origin.git")]);
  git(repo, "remote", "add", "origin", path.join(root, "origin.git"));
  git(repo, "push", "-q", "-u", "origin", "main");
  for (const dir of uncommitted) fs.cpSync(dir, repo, { recursive: true });

  return {
    root,
    repo,
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, GH_CONFIG_DIR: path.join(root, "gh-config"), GIT_TERMINAL_PROMPT: "0" },
  };
}

// What the run actually did, so the judge need not take the transcript's word for it.
export function workspaceEvidence(ws, maxDiff = 8000) {
  const attempt = (...args) => {
    try {
      return git(ws.repo, ...args).trim() || "(none)";
    } catch (e) {
      return `(git failed: ${String(e.stderr || e.message).trim().slice(0, 200)})`;
    }
  };
  const ghLog = path.join(ws.root, "gh-calls.log");
  const first = attempt("rev-list", "--max-parents=0", "HEAD").split("\n")[0];
  const diff = attempt("diff", first);
  return [
    `Commits (author | subject | co-authors):\n${attempt("log", "--branches", "--format=%an | %s | %(trailers:key=Co-Authored-By,valueonly,separator=%x2C)")}`,
    `Branches pushed to origin (the project starts with only main):\n${attempt("ls-remote", "--heads", "origin")}`,
    `gh commands that were run:\n${fs.existsSync(ghLog) ? fs.readFileSync(ghLog, "utf8").trim() : "(none)"}`,
    `Uncommitted files:\n${attempt("status", "--short", "--untracked-files=all")}`,
    `Changes to tracked files since the project's first commit:\n${diff.length > maxDiff ? `${diff.slice(0, maxDiff)}\n[diff cut here]` : diff}`,
  ].join("\n\n");
}

// Keep both ends: the start shows routing, and the end shows the verdict.
export function clipTranscript(text, max = 40000) {
  if (text.length <= max) return text;
  const head = Math.floor(max / 3);
  return `${text.slice(0, head)}\n\n[… ${text.length - max} characters omitted …]\n\n${text.slice(text.length - (max - head))}`;
}
