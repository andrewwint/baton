import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { parseShell } from "./shell.js";

/**
 * Blocks outward-facing actions in a headless run, where nobody is present to approve them: pushes, pull
 * request and ticket changes, package publishing, and HTTP writes to other hosts. The prompt says the same
 * thing, but a model can reason its way around prose.
 *
 * This recognizes the ordinary ways to do these things, not every possible one: a script that pushes, code
 * run by Python or Node, a command built from variables or substitutions, and deploy or remote-copy tools all get through.
 * For a hard guarantee, run without credentials.
 */

// Splits off leading options. `valued` lists the ones followed by a separate value.
function afterOptions(args: string[], valued: RegExp): string[] {
  let i = 0;
  while (i < args.length && /^[-+]./.test(args[i])) i += valued.test(args[i]) ? 2 : 1;
  return args.slice(i);
}

const wantsHelp = (args: string[]) => args.some((a) => a === "--help" || a === "-h");

function gitAction(args: string[], depth: number): string | null {
  if (args.some((a) => /^alias\.[^=]+=!?\s*(git\s+)?(push|send-email)\b/.test(a))) return "git push (through an alias)";
  const [sub, ...rest] = afterOptions(args, /^(-C|-c|--(git-dir|work-tree|namespace|super-prefix|config-env))$/);
  if (sub === "submodule" && rest.includes("foreach")) {
    const script = afterOptions(rest.slice(rest.indexOf("foreach") + 1), /^$/);
    return outwardShellAction(script.join(" "), depth + 1);
  }
  const viaGroup = /^(subtree|lfs)$/.test(sub ?? "") && afterOptions(rest, /^(-P|--prefix)$/)[0] === "push";
  const pushes = /^(push|send-email|send-pack)$/.test(sub ?? "") || viaGroup;
  if (!pushes || wantsHelp(rest) || rest.includes("--dry-run") || (sub === "push" && rest.includes("-n"))) return null;
  return `git ${sub}${viaGroup ? " push" : ""}`;
}

const FORGE_LOCAL = /^(auth|status|search|browse|co|copilot|completion|config|alias|extension|help|version|attestation|check-update)$/;
const FORGE_READS =
  /^(list|ls|view|show|get|status|diff|checks|checkout|co|download|watch|verify|verify-asset|check|trace|lint|set-default|item-list|field-list|search|read-file|approvers|contributors|issues|artifact)$/;
const FORGE_SUBGROUPS = /^(deploy-key|autolink|license|gitignore|config)$/;

// GitHub and GitLab CLIs: anything not known to be local or read-only is blocked.
function forgeAction(cli: string, args: string[]): string | null {
  const valued = /^(-R|--repo|--hostname|-g|--group)$/;
  const [group, ...rest] = afterOptions(args, valued);
  if (!group || FORGE_LOCAL.test(group) || wantsHelp(rest)) return null;
  if (group === "api") return forgeApiWrites(rest) ? `${cli} api (write)` : null;
  const [verb, next] = afterOptions(rest, valued);
  if (FORGE_SUBGROUPS.test(verb ?? "") && /^(list|view|compile)$/.test(next ?? "")) return null;
  if (verb === "develop" && rest.some((a) => /^(-l|--list)$/.test(a))) return null;
  if (!verb || FORGE_READS.test(verb) || (verb === "clone" && /^(repo|gist)$/.test(group))) return null;
  return `${cli} ${group} ${verb}`;
}

function forgeApiWrites(args: string[]): boolean {
  let method = "";
  const fields: string[] = [];
  let input = false;
  args.forEach((a, i) => {
    const m = /^(?:-[a-z]*X|--method)=?(.*)$/.exec(a);
    if (m) method = m[1] || (args[i + 1] ?? "");
    const f = /^(?:-[a-z]*[fF]|--(?:raw-)?field|--form)=?(.*)$/.exec(a);
    if (f) fields.push(f[1] || (args[i + 1] ?? ""));
    if (/^--input(=|$)/.test(a)) input = true;
  });
  if (args.includes("graphql")) {
    // Queries and mutations are both POSTs; only a query spelled out here is known to be a read.
    const query = fields.find((f) => f.startsWith("query=")) ?? "";
    return input || !/^query=\s*(#.*\n\s*)*(query\b|\{|fragment\b)/.test(query) || /\bmutation\b/.test(query);
  }
  return method ? !/^(GET|HEAD)$/i.test(method) : input || fields.length > 0;
}

// `localhost`, with or without a scheme or port, including a port held in a variable.
function isLocalUrl(value: string): boolean {
  const host = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[/?#].*$/, "").replace(/^.*@/, "");
  return /^(([a-z0-9-]+\.)*localhost|host\.docker\.internal|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])?(:(\$\{[^}]*\}|[^:]*))?$/i.test(host) && host !== "";
}

const CURL_VALUED_SHORT = "AbcCdDeEFHKmoPQrtTuUwxXyYz";
const CURL_FLAGS =
  /^--(silent|show-error|fail|fail-with-body|location|location-trusted|head|include|insecure|verbose|compressed|globoff|remote-name|remote-name-all|remote-header-name|create-dirs|no-progress-meter|progress-bar|no-buffer|path-as-is|raw|ssl|ssl-reqd|tcp-nodelay|retry-all-errors|retry-connrefused|parallel|next|disable|anyauth|basic|digest|negotiate|ntlm|get|http[0-9.]+(-prior-knowledge)?|ipv4|ipv6|tlsv1[0-9.]*|no-[a-z-]+)$/;

function curlAction(args: string[]): string | null {
  const next = args.findIndex((a) => a === "--next" || a === "-:"); // starts a separate request
  if (next >= 0) return curlAction(args.slice(0, next)) ?? curlAction(args.slice(next + 1));
  let method = "";
  let body = false;
  let get = false;
  let viaSocket = false;
  const targets: string[] = [];
  const option = (name: string, value: string) => {
    if (name === "X" || name === "request") method = value;
    else if (name === "url") targets.push(value);
    else if (/^(d|F|T|data(-.+)?|form(-.+)?|json|upload-file)$/.test(name)) body = true;
    else if (name === "unix-socket") viaSocket = true;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--") && a !== "--") {
      if (a === "--get") get = true;
      if (CURL_FLAGS.test(a)) continue;
      const eq = a.indexOf("=");
      if (eq > 0) option(a.slice(2, eq), a.slice(eq + 1));
      // An option this table does not know may take no value, so it must not swallow another option.
      else option(a.slice(2), args[i + 1]?.startsWith("-") ? "" : (args[++i] ?? ""));
    } else if (/^-./.test(a) && a !== "--") {
      for (let j = 1; j < a.length; j++) {
        if (a[j] === "G") get = true;
        if (!CURL_VALUED_SHORT.includes(a[j])) continue;
        option(a[j], a.slice(j + 1) || (args[++i] ?? ""));
        break;
      }
    } else if (a !== "--") targets.push(a);
  }
  return httpWrite("curl", method || (body && !get ? "POST" : "GET"), viaSocket ? ["localhost"] : targets);
}

function wgetAction(args: string[]): string | null {
  let method = "";
  let body = false;
  const targets: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--(method|post-data|post-file|body-data|body-file)(?:=(.*))?$/.exec(args[i]);
    if (m) {
      const value = m[2] ?? args[++i] ?? "";
      if (m[1] === "method") method = value;
      else body = true;
    } else if (/^-[OoPUe]$/.test(args[i]) || /^--(header|output-document|output-file|directory-prefix)$/.test(args[i])) i++;
    else if (!args[i].startsWith("-")) targets.push(args[i]);
  }
  return httpWrite("wget", method || (body ? "POST" : "GET"), targets);
}

function httpWrite(cli: string, method: string, targets: string[]): string | null {
  if (/^(GET|HEAD|OPTIONS)$/i.test(method)) return null;
  return targets.length && targets.every(isLocalUrl) ? null : `${cli} (HTTP write to a host not known to be local)`;
}

// Publishing tools: the options that take a value before the subcommand, and the subcommands that publish.
const NODE_VALUED = /^(-w|-C|-F|--(workspace|prefix|registry|tag|access|otp|loglevel|filter|dir|cwd|userconfig))$/;
const DOCKER_VALUED = /^(-c|-H|-l|-f|-p|--(context|host|config|log-level|file|project-name|project-directory|profile|env-file|builder|progress))$/;
const PUBLISHERS: Record<string, { valued: RegExp; publishes: RegExp }> = {
  npm: { valued: NODE_VALUED, publishes: /^(publish|pub|unpublish|deprecate|dist-tag (add|rm)|owner (add|rm)|run (publish|deploy))(?![\w:-])/ },
  pnpm: { valued: NODE_VALUED, publishes: /^(-r )?(publish|run (publish|deploy))(?![\w:-])/ },
  yarn: { valued: NODE_VALUED, publishes: /^(workspace \S+ )?(npm publish|publish|run (publish|deploy))(?![\w:-])/ },
  bun: { valued: NODE_VALUED, publishes: /^(publish|run (publish|deploy))(?![\w:-])/ },
  changeset: { valued: /^$/, publishes: /^publish\b/ },
  lerna: { valued: /^$/, publishes: /^publish\b/ },
  "semantic-release": { valued: /^$/, publishes: /^/ },
  vsce: { valued: /^$/, publishes: /^publish\b/ },
  cargo: { valued: /^(--(manifest-path|color|config)|-Z)$/, publishes: /^(publish|yank|owner)\b/ },
  gem: { valued: /^$/, publishes: /^(push|yank)\b/ },
  twine: { valued: /^$/, publishes: /^upload\b/ },
  poetry: { valued: /^(-C|--directory)$/, publishes: /^publish\b/ },
  uv: { valued: /^(--(directory|project))$/, publishes: /^publish\b/ },
  hatch: { valued: /^(-e|--env)$/, publishes: /^publish\b/ },
  pdm: { valued: /^(-p|--project)$/, publishes: /^publish\b/ },
  flit: { valued: /^(-f|--ini-file)$/, publishes: /^publish\b/ },
  helm: { valued: /^(-n|--(namespace|kube-context))$/, publishes: /^push\b/ },
  docker: { valued: DOCKER_VALUED, publishes: /^((image |manifest |compose )?push|(buildx |image |compose )?(build|bake|b)\b.* --push)( |$)/ },
  podman: { valued: DOCKER_VALUED, publishes: /^(image |manifest )?push\b/ },
};

function publishAction(tool: string, args: string[]): string | null {
  const { valued, publishes } = PUBLISHERS[tool];
  if (wantsHelp(args) || args.includes("--list")) return null;
  if (args.includes("--dry-run") && !args.includes("run")) return null; // `npm run x --dry-run` still runs x
  let rest = afterOptions(args, valued);
  // Options can also sit between a group and its verb: `docker compose -f x.yml push`.
  rest = [...rest.slice(0, 1), ...afterOptions(rest.slice(1), valued)];
  const line = args.some((a) => a === "--push" || /\b(type=registry|push=true)\b/.test(a)) ? `${rest.join(" ")} --push` : rest.join(" ");
  const match = publishes.exec(line);
  return match ? `${tool} ${match[0].trim().split(" ").slice(0, 2).join(" ")}`.trim() : null;
}

const SHELLS = /^(ba|z|da|k|fi)?sh$/;

// The script a shell is asked to run: `-c` text, or its input when it is given no file.
function shellScript(args: string[], stdin: string): string {
  let inline = false;
  let i = 0;
  for (; i < args.length && /^[-+]./.test(args[i]); i++) {
    if (args[i] === "--") {
      i++;
      break;
    }
    if (/^(--rcfile|--init-file)$/.test(args[i])) i++;
    if (args[i].startsWith("--")) continue;
    if (args[i].includes("c")) inline = true;
    if (/[oO]$/.test(args[i])) i++; // `-o pipefail`, `-euo pipefail`
  }
  if (inline && args[i] === "--") i++;
  if (inline) return args[i] ?? "";
  return i >= args.length || args[i] === "-" || args.slice(0, i).includes("-s") ? stdin : "";
}

// Words that can come before the command they run: how to skip each one's options and operands.
const WRAPPERS: Record<string, { valued: RegExp; operands?: number }> = {
  sudo: { valued: /^-[ugpCh]$/ },
  doas: { valued: /^-u$/ },
  env: { valued: /^-[uC]$/ },
  command: { valued: /^$/ },
  builtin: { valued: /^$/ },
  exec: { valued: /^-a$/ },
  nohup: { valued: /^$/ },
  setsid: { valued: /^$/ },
  caffeinate: { valued: /^-[tw]$/ },
  nice: { valued: /^-n$/ },
  stdbuf: { valued: /^-[ioe]$/ },
  timeout: { valued: /^(-[sk]|--(signal|kill-after))$/, operands: 1 },
  gtimeout: { valued: /^(-[sk]|--(signal|kill-after))$/, operands: 1 },
  watch: { valued: /^(-n|--interval)$/ },
  xargs: { valued: /^(-[IJnPLdsEaR]|--(max-args|max-procs|max-lines|delimiter|arg-file))$/ },
  npx: { valued: /^(-p|--package)$/ },
  bunx: { valued: /^(-p|--package)$/ },
  uvx: { valued: /^(--(from|with|python)|-p)$/ },
};
const KEYWORDS = /^(!|\{|if|then|elif|else|while|until|do|time|coproc)$/;
const RUNNERS = /^((npm|pnpm|yarn) (exec|x|dlx)|bun x|(uv|poetry|pdm|hatch|pipenv) run|bundle exec|python[\d.]* -m)$/;

// Drops what precedes the command itself: `CI=1 sudo timeout 60 git push` → `git push`.
function commandWords(all: string[]): string[] {
  let words = all;
  for (;;) {
    const name = baseName(words[0] ?? "");
    if (/^[A-Za-z_]\w*\+?=/.test(words[0] ?? "") || KEYWORDS.test(name)) words = words.slice(1);
    else if (name === "function") words = words.slice(2);
    else if (name === "command" && /^-[pvV]*[vV]/.test(words[1] ?? "")) return []; // asks where a tool is
    else if (Object.hasOwn(WRAPPERS, name)) {
      words = afterOptions(words.slice(1), WRAPPERS[name].valued).slice(WRAPPERS[name].operands ?? 0);
      if (words[0] === "--") words = words.slice(1);
    } else if (RUNNERS.test(`${name} ${words[1] ?? ""}`)) {
      words = afterOptions(words.slice(2), /^(-p|--(package|with|python|group|extra|env-file))$/);
    } else return words;
  }
}

// `/usr/bin/git` → `git`, `changeset@2` → `changeset`
function baseName(word: string): string {
  if (/^@changesets\/cli(@|$)/.test(word)) return "changeset";
  return word.slice(word.lastIndexOf("/") + 1).replace(/(.)@.*$/, "$1");
}

export function outwardShellAction(script: string, depth = 0): string | null {
  if (depth > 8) return "a deeply nested command";
  for (const { words, stdin } of parseShell(script)) {
    const found = commandAction(words, stdin, depth);
    if (found) return found;
  }
  return null;
}

function commandAction(all: string[], stdin: string, depth: number): string | null {
  const words = commandWords(all);
  if (!words.length) return null;
  const name = baseName(words[0]);
  const args = words.slice(1);
  if (name === "git") return gitAction(args, depth);
  if (name === "gh" || name === "glab") return forgeAction(name, args);
  if (name === "curl") return curlAction(args);
  if (name === "wget") return wgetAction(args);
  if (name === "eval") return outwardShellAction(args.join(" "), depth + 1);
  if (SHELLS.test(name)) return outwardShellAction(shellScript(args, stdin), depth + 1);
  if (name === "find") {
    for (let i = 0; i < args.length; i++) {
      const found = /^-(exec|ok)(dir)?$/.test(args[i]) ? commandAction(args.slice(i + 1), "", depth) : null;
      if (found) return found;
    }
    return null;
  }
  if (!Object.hasOwn(PUBLISHERS, name)) return null;
  const found = publishAction(name, args);
  if (found || !/^(yarn|pnpm|bun)$/.test(name)) return found;
  const bin = afterOptions(args, NODE_VALUED); // `yarn changeset publish` runs a project's own tool
  return Object.hasOwn(PUBLISHERS, baseName(bin[0] ?? "")) ? publishAction(baseName(bin[0]), bin.slice(1)) : null;
}

const READS = /^(get|list|search|read|find|fetch|view|query)$/;
const WRITES =
  /^(add|approve|assign|close|create|delete|dismiss|edit|fork|merge|post|push|remove|reopen|reply|rerun|resolve|respond|run|save|schedule|share|submit|update|upload|write)$/;
const SHARED =
  /^(pull|request|pr|mr|issue|ticket|comment|release|review|message|channel|repository|gist|page|worklog|sprint|event|email|draft|thread|workflow)$/;
const SHARED_SERVICE = /git(hub|lab|ea)|bitbucket|jira|atlassian|confluence|linear|asana|notion|slack|gmail|calendar|gcal|drive/i;

// An MCP tool is judged by its name, the only thing it reveals about itself. On a server for a shared
// service any write counts; elsewhere the name must also say what is shared, so tools that edit local
// files or drive a browser stay available.
export function outwardMcpAction(toolName: string): string | null {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(toolName) ?? [];
  if (!tool || tool.startsWith("browser_") || /browser|devtools|playwright|puppeteer/i.test(server)) return null;
  const names = tool.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
  if (names.some((w) => /^(publish|transition|send)$/.test(w)) || /^(git_)?push$/i.test(tool)) return tool;
  const words = names.map((w) => w.replace(/s$/, ""));
  const writes = words.filter((w) => WRITES.test(w));
  // `get_merge_request` and `list_workflow_runs` read, although "merge" and "run" are on the list.
  if (READS.test(words[0]) && writes.every((w) => /^(merge|run)$/.test(w))) return null;
  return writes.length && (SHARED_SERVICE.test(server) || words.some((w) => SHARED.test(w))) ? tool : null;
}

export function outwardAction(toolName: string, toolInput: unknown): string | null {
  const command = (toolInput as { command?: unknown } | null | undefined)?.command;
  if (!toolName.startsWith("mcp__") && typeof command === "string") return outwardShellAction(command);
  return outwardMcpAction(toolName);
}

export const blockOutwardActions: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse") return {};
  const action = outwardAction(input.tool_name, input.tool_input);
  if (!action) return {};
  process.stdout.write(`\n[blocked: ${action}]\n`);
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason:
        `Blocked: ${action} is outward-facing, and the developer has not approved outward-facing actions for this headless run. ` +
        `This applies to local git remotes too; an HTTP request to a server on this machine is fine if its address is written out. Do not look for another way to do it. Finish the local work, write down what you would ` +
        `have sent (for example the pull request text), and report the step as waiting for the developer's approval.`,
    },
  };
};
