// Offline check that the real headless runtime applies the outward-action gate, to the manager and to lanes.
// A local stand-in for the model API asks for one Bash command; a marker file shows whether it ran.
// No paid model call. Usage: npm run smoke.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ORCHESTRATOR = fileURLToPath(new URL("../.claude/skills/baton/runtime/dist/orchestrator.js", import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "baton-outward-"));

function reply(res, model, block) {
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const tool = block.type === "tool_use";
  res.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", {
    message: {
      id: `msg_${Math.random()}`, type: "message", role: "assistant", model, content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  send("content_block_start", { index: 0, content_block: tool ? { ...block, input: {} } : { type: "text", text: "" } });
  send("content_block_delta", {
    index: 0,
    delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) } : { type: "text_delta", text: "ok" },
  });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
  send("message_stop", {});
  res.end();
}

async function run(name, { command, tool = "Bash", input = { command, description: "x" }, lane = "", args = [], env = {} }) {
  const dir = path.join(root, name);
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo, { recursive: true });
  // Keeps the web-fetch case offline: no domain check before the fetch.
  fs.mkdirSync(path.join(dir, ".claude"));
  fs.writeFileSync(path.join(dir, ".claude", "settings.json"), '{"skipWebFetchPreflight":true}');
  let laneAsked = false;
  let toolResults = "";
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk)).on("end", () => {
      if (!req.url.includes("/v1/messages") || req.url.includes("count_tokens")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end('{"input_tokens":1}');
      }
      const request = JSON.parse(body);
      const text = JSON.stringify(request.messages);
      const inLane = !text.includes("MANAGER_TASK") && text.includes("LANE_TASK");
      const wanted = lane && !inLane ? "Agent" : tool;
      const canRun = (request.tools ?? []).some((t) => t.name === wanted);
      laneAsked ||= inLane;
      if (text.includes('"tool_result"')) toolResults += text;
      const id = `toolu_${Math.random().toString(36).slice(2)}`;
      let block = { type: "text", text: "ok" };
      if (canRun && !text.includes('"tool_result"')) {
        block = lane && !inLane
          ? { type: "tool_use", id, name: "Agent", input: { description: "x", prompt: "LANE_TASK", subagent_type: lane, run_in_background: false } }
          : { type: "tool_use", id, name: tool, input };
      }
      reply(res, request.model, block);
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const child = spawn(process.execPath, [ORCHESTRATOR, "MANAGER_TASK", "--cwd", repo, ...args], {
    cwd: repo,
    env: {
      PATH: process.env.PATH, HOME: dir, TMPDIR: dir, ANTHROPIC_API_KEY: "offline",
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1", BATON_LEDGER_DIR: "off", ...env,
    },
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const timer = setTimeout(() => child.kill("SIGKILL"), 60000);
  const code = await new Promise((done) => child.on("close", done));
  clearTimeout(timer);
  server.closeAllConnections();
  server.close();
  return { code, output, ran: fs.existsSync(path.join(repo, "marker")), reached: !lane || laneAsked, toolResults };
}

// Harmless, but recognized as a push: `false` stops the shell before it gets there.
const push = "touch marker; false && git push";
const bypass = { BATON_PERMISSION: "bypassPermissions" };
const cases = [
  ["ordinary-command", { command: "touch marker" }, true],
  ["manager", { command: push }, false],
  ["lane", { command: push, lane: "code-reviewer" }, false],
  ["manager-bypass", { command: push, env: bypass }, false],
  ["lane-bypass", { command: push, lane: "code-reviewer", env: bypass }, false],
  // Nesting this deep overflows the check's stack; the refusal must come from the hook failing closed.
  ["check-fails", { command: `touch marker\n${"$(".repeat(100000)}` }, false, /onFailure/],
  // Not outward-facing: research must not wait for a permission nobody can give.
  ["web-search", { lane: "researcher", tool: "WebSearch", input: { query: "node test runner" } }, false, /Web search results for query/],
  // Nothing listens on this port, so a refused connection means the fetch was allowed to try.
  ["web-fetch", { lane: "researcher", tool: "WebFetch", input: { url: "https://127.0.0.1:9/", prompt: "x" } }, false, /ECONNREFUSED/],
  ["approved-manager", { command: push, args: ["--allow-outward"] }, true],
  ["approved-lane", { command: push, lane: "code-reviewer", args: ["--allow-outward"] }, true],
];
let fail = 0;
await Promise.all([0, 1, 2, 3].map(async (worker) => {
  for (let i = worker; i < cases.length; i += 4) {
    const [name, setup, shouldRun, because] = cases[i];
    const r = await run(name, setup);
    if (r.code === 0 && r.reached && r.ran === shouldRun && (!because || because.test(r.toolResults))) continue;
    fail++;
    console.error(`FAIL ${name}: exit ${r.code}, lane reached ${r.reached}, command ran ${r.ran} (expected ${shouldRun})\n${r.output.slice(-1500)}`);
  }
}));
fs.rmSync(root, { recursive: true, force: true });
console.log(`outward e2e: ${cases.length - fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
