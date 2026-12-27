// End-to-end smoke for the disposition hooks — the path unit tests miss.
//
// The disposition_gate self-tests exercise derive() by passing real_lanes sets DIRECTLY; they never
// cross the settings.json matcher -> PostToolUse -> JSONL ledger -> Stop deriver seam. That seam is
// exactly where a shipped bug hid (a "Task"-only matcher never fired for the "Agent"-named spawn tool,
// leaving the ledger empty and over-firing every genuine contract). This runs both Python hooks through
// their real stdin -> file -> stdin flow in a temp workspace, so a matcher/wiring/format regression is
// a CI failure, not something a reviewer must remember to check. No model call.
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOKS = path.resolve(here, "..", ".claude", "skills", "baton", "hooks");
const SIDECAR = path.join(HOOKS, "record_lane_spawn.py");
const TRIAGE = path.join(HOOKS, "record_triaged_seams.py");
const GATE = path.join(HOOKS, "disposition_gate.py");

let pass = 0;
let fail = 0;
function ck(name, cond) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.error(`  FAIL ${name}`); }
}

// 0. Guard the SHIPPED settings.json matcher directly — this is the exact class of bug that shipped
//    ("Task"-only never fires for the "Agent"-named spawn tool). Assert the record_lane_spawn PostToolUse
//    matcher covers BOTH spawn tool names.
try {
  const settings = JSON.parse(
    fs.readFileSync(path.resolve(here, "..", ".claude", "settings.json"), "utf8"));
  const entries = (settings.hooks?.PostToolUse ?? []).filter((e) =>
    (e.hooks ?? []).some((h) => (h.command ?? "").includes("record_lane_spawn")));
  ck("settings.json wires the record_lane_spawn PostToolUse hook", entries.length > 0);
  const coversBoth = entries.some((e) => {
    const re = new RegExp(e.matcher ?? "");
    return re.test("Task") && re.test("Agent");
  });
  ck("its matcher covers BOTH 'Task' and 'Agent' spawn tool names", coversBoth);
  // Same guard for the triage-seam sidecar (completeness gate) — a Task-only matcher would silently
  // miss Agent-named triage returns and leave the completeness gate blind.
  const triageEntries = (settings.hooks?.PostToolUse ?? []).filter((e) =>
    (e.hooks ?? []).some((h) => (h.command ?? "").includes("record_triaged_seams")));
  ck("settings.json wires the record_triaged_seams PostToolUse hook", triageEntries.length > 0);
  ck("its matcher covers BOTH 'Task' and 'Agent'", triageEntries.some((e) => {
    const re = new RegExp(e.matcher ?? "");
    return re.test("Task") && re.test("Agent");
  }));
  ck("settings.json also wires it on SubagentStop (background lanes)",
     (settings.hooks?.SubagentStop ?? []).some((e) =>
       (e.hooks ?? []).some((h) => (h.command ?? "").includes("record_triaged_seams"))));
  ck("settings.json also wires it on PreToolUse SubagentHandback (auto mode)",
     (settings.hooks?.PreToolUse ?? []).some((e) => new RegExp(e.matcher ?? "").test("SubagentHandback") &&
       (e.hooks ?? []).some((h) => (h.command ?? "").includes("record_triaged_seams"))));
} catch (e) {
  ck("shipped settings.json readable", false);
  console.error(String(e.message));
}

// 1. Python unit self-tests (the derive() + sidecar + wiring + ledger + installer layers) must be green
// first. Every hook test is gated here so a regression in any of them fails CI — including the ledger
// trail, the doctor ledger-warn, and the shipped self-installer's fresh-HOME→doctor-GREEN acceptance
// (wire_interactive_test.py), which otherwise had no automated gate.
const PY_TESTS = [
  "disposition_gate_selftest.py",
  "disposition_contract_test.py",
  "doctor_test.py",
  "session_start_guard_test.py",
  "wire_settings_test.py",
  "wire_interactive_test.py",
  "ledger_test.py",
  "record_seam_test.py",
  "record_lane_spawn_test.py",
];
for (const t of PY_TESTS) {
  try {
    execFileSync("python3", [path.join(HOOKS, t)], { stdio: "pipe" });
    ck(`python self-test passes: ${t}`, true);
  } catch (e) {
    ck(`python self-test passes: ${t}`, false);
    console.error(String(e.stdout || e.message).split("\n").slice(-8).join("\n"));
  }
}

// Helpers that run each hook with cwd = the temp workspace (the hooks use cwd-relative paths).
const ws = fs.mkdtempSync(path.join(os.tmpdir(), "baton-hooks-e2e-"));
// HERMETIC HOME: disposition_gate now also consults the USER-GLOBAL ~/.claude/settings.json for the
// wired-sidecar signal (the interactive-path fix). Point HOME at a clean empty dir so that global candidate
// is ABSENT during the test — otherwise a dev machine with baton globally installed would make the
// "sidecar unwired" scenarios read the real (wired) global config and fail. Wiring is controlled solely by
// the project settings.json this test writes under ws.
const cleanHome = fs.mkdtempSync(path.join(os.tmpdir(), "baton-hooks-e2e-home-"));
const run = (hook, input) =>
  execFileSync("python3", [hook], { cwd: ws, input, stdio: "pipe", env: { ...process.env, HOME: cleanHome } });
const writeDisposition = (obj) =>
  fs.writeFileSync(path.join(ws, ".agents", "runs", "run1", "disposition.json"), JSON.stringify(obj));
const verdict = () =>
  JSON.parse(fs.readFileSync(path.join(ws, ".agents", "runs", "run1", "disposition.json"))).verdict;
const wire = (withSidecar, withTriage = false) => {
  const hooks = { Stop: [{ hooks: [{ type: "command", command: `python3 ${GATE}` }] }] };
  const post = [];
  if (withSidecar) post.push({ type: "command", command: `python3 ${SIDECAR}` });
  if (withTriage) post.push({ type: "command", command: `python3 ${TRIAGE}` });
  if (post.length) hooks.PostToolUse = [{ matcher: "Task|Agent", hooks: post }];
  fs.writeFileSync(path.join(ws, ".claude", "settings.json"), JSON.stringify({ hooks }));
};
const clearLedger = () => fs.rmSync(path.join(ws, ".agents", "runs", "lane_spawns.jsonl"), { force: true });
const SENTINEL = path.join(ws, ".agents", "runs", "_completeness", "disposition.json");
const clearTriageLedger = () =>
  fs.rmSync(path.join(ws, ".agents", "runs", "triaged_seams.jsonl"), { force: true });
const SPECIALIST_SEAM = (lane) => ({
  verdict: "READY",
  seams_triaged: [{ class: "tenant-isolation", contract_source: "specialist", contract_lane: lane }],
  exposures: [],
});

try {
  fs.mkdirSync(path.join(ws, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(ws, ".agents", "runs", "run1"), { recursive: true });

  // 2. Sidecar wired + a GENUINE Agent-tool spawn recorded -> READY (matcher covers "Agent"; no over-fire).
  wire(true);
  clearLedger();
  run(SIDECAR, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "security-review" }, tool_response: {} }));
  const ledgerExists = fs.existsSync(path.join(ws, ".agents", "runs", "lane_spawns.jsonl"));
  ck("Agent-tool spawn is recorded to the JSONL ledger", ledgerExists);
  writeDisposition(SPECIALIST_SEAM("consulted the security-review lane, independent context"));
  run(GATE, "{}");
  ck("genuine spawn -> READY (matcher covers Agent, no over-fire)", verdict() === "READY");

  // 3. Sidecar wired + NO spawn recorded -> UNVERIFIED-SEAM (fabrication caught at run time).
  clearLedger();
  writeDisposition(SPECIALIST_SEAM("security-review lane"));
  run(GATE, "{}");
  ck("fabricated (no spawn) -> UNVERIFIED-SEAM", verdict() === "UNVERIFIED-SEAM");

  // 4. Sidecar NOT wired -> record-only fallback -> the claim is honored (documented residual).
  wire(false);
  clearLedger();
  writeDisposition(SPECIALIST_SEAM("security-review lane"));
  run(GATE, "{}");
  ck("sidecar unwired -> record-only fallback honors the claim", verdict() === "READY");

  // 5. COMPLETENESS GATE (§1j) — the MISSING-RECORD path, end to end through the real
  //    settings.json -> triage sidecar -> ledger -> Stop-gate seam (the invisible skip made visible).
  const sentinelVerdict = () => JSON.parse(fs.readFileSync(SENTINEL, "utf8")).verdict;
  //  5a. triage sidecar records a sensitive seam from an Agent-tool TRIAGE-SEAMS return...
  wire(false, true); // triage sidecar wired, spawn sidecar off (isolate the completeness path)
  clearTriageLedger();
  fs.rmSync(SENTINEL, { force: true });
  run(TRIAGE, JSON.stringify({
    tool_name: "Agent", tool_input: { subagent_type: "triage" },
    tool_response: { content: "TRIAGE-SEAMS: data-egress@userExport" },
  }));
  ck("Agent-tool TRIAGE-SEAMS return is recorded to the triage ledger",
     fs.existsSync(path.join(ws, ".agents", "runs", "triaged_seams.jsonl")));
  //  ...and NO disposition.json is written for it -> the Stop gate stamps a MISSING-RECORD sentinel.
  fs.rmSync(path.join(ws, ".agents", "runs", "run1", "disposition.json"), { force: true });
  run(GATE, "{}");
  ck("triaged sensitive seam + NO record -> MISSING-RECORD sentinel written (invisible skip made visible)",
     fs.existsSync(SENTINEL) && sentinelVerdict() === "MISSING-RECORD");

  //  5b. once a covering disposition.json exists for that class, the sentinel is cleared (no false alarm).
  writeDisposition({
    verdict: "REVIEWED-CLEAN",
    seams_triaged: [{ class: "data-egress", contract_source: "none" }],
    exposures: [],
  });
  run(GATE, "{}");
  ck("covering record for the triaged class -> stale sentinel cleared", !fs.existsSync(SENTINEL));

  //  5b'. finding 1 (review): a class-less `sensitive: true` record covers unattributable sensitive
  //       surface -> the gate must NOT over-fire MISSING-RECORD (derive() already governs that record).
  wire(false, true);
  clearTriageLedger();
  fs.rmSync(SENTINEL, { force: true });
  run(TRIAGE, JSON.stringify({
    tool_name: "Agent", tool_input: { subagent_type: "triage" },
    tool_response: { content: "TRIAGE-SEAMS: authz@adminRoute" },
  }));
  writeDisposition({  // recorded sensitive seam, marked via the `sensitive` flag with NO class field
    verdict: "UNVERIFIED-SEAM",
    seams_triaged: [{ sensitive: true, contract_source: "none" }],
    exposures: [],
  });
  run(GATE, "{}");
  ck("class-less sensitive record suppresses the gate (no false MISSING-RECORD over-fire)",
     !fs.existsSync(SENTINEL));

  //  5c. triage sidecar UNWIRED -> the gate stays silent even with a stray ledger (no over-fire).
  wire(false, false);
  // simulate a leftover ledger with an uncovered class; without the sidecar wired the gate must not fire
  fs.mkdirSync(path.join(ws, ".agents", "runs"), { recursive: true });
  fs.writeFileSync(path.join(ws, ".agents", "runs", "triaged_seams.jsonl"),
                   JSON.stringify({ class: "authz", hint: "x" }) + "\n");
  fs.rmSync(path.join(ws, ".agents", "runs", "run1", "disposition.json"), { force: true });
  fs.rmSync(SENTINEL, { force: true });
  run(GATE, "{}");
  ck("triage sidecar unwired -> completeness gate silent (no sentinel, no over-fire)",
     !fs.existsSync(SENTINEL));

  //  5d. Condition 1 (fail-loud): a MALFORMED TRIAGE-SEAMS line -> UNVERIFIED-SEAM sentinel, never a
  //      silent drop. The seam list is indeterminate, so the gate must force human attention.
  wire(false, true);
  clearTriageLedger();
  fs.rmSync(SENTINEL, { force: true });
  run(TRIAGE, JSON.stringify({
    tool_name: "Agent", tool_input: { subagent_type: "triage" },
    tool_response: { content: "TRIAGE-SEAMS: authz|secrets" }, // no-space -> ungrammatical -> malformed
  }));
  fs.rmSync(path.join(ws, ".agents", "runs", "run1", "disposition.json"), { force: true });
  run(GATE, "{}");
  ck("malformed TRIAGE-SEAMS line -> UNVERIFIED-SEAM sentinel (fail loud, not silent-drop)",
     fs.existsSync(SENTINEL) && sentinelVerdict() === "UNVERIFIED-SEAM");

  //  5e. BACKGROUND lane (Claude Code's default): PostToolUse carries only a launch receipt, which echoes
  //      the prompt; the reply arrives at SubagentStop.
  const TRIAGE_LEDGER = path.join(ws, ".agents", "runs", "triaged_seams.jsonl");
  clearTriageLedger();
  fs.rmSync(SENTINEL, { force: true });
  run(TRIAGE, JSON.stringify({
    hook_event_name: "PostToolUse", tool_name: "Agent", tool_input: { subagent_type: "triage" },
    tool_response: { status: "async_launched", agentId: "a1", prompt: "End with TRIAGE-SEAMS: <class>@<hint>" },
  }));
  ck("async_launched receipt records nothing (its echoed prompt is not a reply)", !fs.existsSync(TRIAGE_LEDGER));
  run(TRIAGE, JSON.stringify({
    hook_event_name: "SubagentStop", agent_type: "triage", agent_id: "a1",
    last_assistant_message: "TRIAGE-SEAMS: authz@api/users",
  }));
  run(GATE, "{}");
  ck("background triage reply at SubagentStop + NO record -> MISSING-RECORD",
     fs.existsSync(SENTINEL) && sentinelVerdict() === "MISSING-RECORD");

  //  5f. auto mode: the report is the message of the lane's SubagentHandback call, and the closing text at
  //      SubagentStop is not the report, so it must not erase the seam.
  const ledger = () => (fs.existsSync(TRIAGE_LEDGER) ? fs.readFileSync(TRIAGE_LEDGER, "utf8") : "");
  const handback = (agent_type, tool_input) => run(TRIAGE, JSON.stringify({
    hook_event_name: "PreToolUse", tool_name: "SubagentHandback", agent_type, agent_id: "a2", tool_input }));
  const stop = (agent_type, last_assistant_message) => run(TRIAGE, JSON.stringify({
    hook_event_name: "SubagentStop", agent_type, agent_id: "a2", last_assistant_message }));
  clearTriageLedger();
  handback("triage", { message: "Size: small\nTRIAGE-SEAMS: secrets@config" });
  stop("triage", "Delivered. TRIAGE-SEAMS: none");
  ck("SubagentHandback report is recorded and closing text does not erase it",
     ledger().includes('"secrets"') && ledger().includes('"a2"'));
  handback("triage", "not an object"); // must not crash the hook (run() throws on a non-zero exit)

  //  5g. other agents QUOTING the format must not trip the gate; a result in contract position still counts.
  clearTriageLedger();
  for (const text of ["The line `TRIAGE-SEAMS: <class>@<hint>` is parsed.\nLooks good.",
                      "The test sends TRIAGE-SEAMS: authz@api/users"]) {
    stop("code-reviewer", text);
    handback("code-reviewer", { message: text });
  }
  stop("", "TRIAGE-SEAMS: authz@x"); // Claude Code's internal agents carry no agent_type
  ck("a reviewer or internal agent quoting the format records nothing", ledger() === "");
  stop("general-purpose", "Size: small\nTRIAGE-SEAMS: authz@x\n");
  ck("a non-triage lane ending on the contract line is still recorded", ledger().includes('"authz"'));
  for (const [name, text] of [["fenced", "Size: small\n```\nTRIAGE-SEAMS: authz@x\n```\n"],
                              ["bold", "**TRIAGE-SEAMS: authz@x**"], ["bulleted code", "- `TRIAGE-SEAMS: authz@x`"]]) {
    clearTriageLedger();
    stop("general-purpose", text);
    ck(`a fallback lane's ${name} contract line is recorded cleanly`,
       ledger().includes('"authz"') && ledger().includes('"hint": "x"') && !ledger().includes("malformed"));
  }
  for (const type of ["triage", "baton:triage"]) {
    clearTriageLedger();
    stop(type, "TRIAGE-SEAMS: authz@x\nHappy to expand.");
    ck(`${type} lane's line is recorded even when not last`, ledger().includes('"authz"'));
  }

  //  5h. foreground: the result also echoes the prompt, which is not the reply.
  clearTriageLedger();
  run(TRIAGE, JSON.stringify({
    hook_event_name: "PostToolUse", tool_name: "Agent", tool_input: { subagent_type: "code-reviewer" },
    tool_response: { status: "completed", prompt: "End with TRIAGE-SEAMS: <class>@<hint>",
                     content: [{ type: "text", text: "All good." }] },
  }));
  ck("a completed result's echoed prompt records nothing", ledger() === "");

  // 6. A verdict must not outrun its review: Stop also fires while background lanes are still running.
  wire(true);
  clearLedger();
  run(SIDECAR, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "code-reviewer" },
                                tool_response: { status: "async_launched", agentId: "rev-00000001" } }));
  const REC = path.join(ws, ".agents", "runs", "run1", "disposition.json");
  const rec = () => JSON.parse(fs.readFileSync(REC, "utf8"));
  const edit = (patch) => fs.writeFileSync(REC, JSON.stringify({ ...rec(), ...patch }));
  let session = "s1";
  const gate = (...types) => run(GATE, JSON.stringify({ hook_event_name: "Stop", session_id: session,
    background_tasks: types.map((type) => ({ id: "t", type, status: "running", agent_type: "code-reviewer" })) }));
  const reviewed = { run_id: "run1", verdict: "READY", exposures: [],
                     seams_triaged: [{ class: "authz", contract_source: "none" }] };
  const exposure = { id: "x", seam_class: "authz", contract_source: "none", disposition: "none", disposer: "none" };

  writeDisposition(reviewed);
  gate("subagent");
  ck("reviewer still running -> clearing verdict withheld as interim UNVERIFIED-SEAM",
     verdict() === "UNVERIFIED-SEAM" && rec()._interim === true && /REVIEWED-CLEAN is withheld/.test(rec().verdict_basis));
  gate("shell");
  ck("reviewer finished, facts unchanged -> REVIEWED-CLEAN (a shell does not hold it back)",
     verdict() === "REVIEWED-CLEAN" && rec()._interim === false);
  ck("the model's own token survives re-stamping", rec().verdict_emitted === "READY");
  const settled = fs.readFileSync(REC, "utf8");
  gate("subagent");
  ck("a later lane does not reopen a final, unchanged record", fs.readFileSync(REC, "utf8") === settled);
  edit({ exposures: [exposure] });
  gate();
  ck("exposure added after the stamp -> re-derived, no longer clean", verdict() === "IDENTIFIED-UNRESOLVED");
  edit({ verdict: "READY" });
  gate();
  ck("verdict overwritten after the stamp -> restored from the facts",
     verdict() === "IDENTIFIED-UNRESOLVED" && rec().verdict_emitted === "READY");
  writeDisposition({ ...reviewed, exposures: [exposure] });
  gate("workflow");
  ck("a non-clearing verdict is not softened while lanes run",
     verdict() === "IDENTIFIED-UNRESOLVED" && rec()._interim === true);
  // The closeout runs in parallel with the gate, so it must wait for the final stamp, not log a stale interim.
  const LEDGER_MD = path.join(ws, ".agents", "runs", "ledger.md");
  const closeout = (session_id) => new Promise((resolve) => {
    const started = Date.now();
    const p = spawn("python3", [path.join(HOOKS, "ledger.py")],
                    { cwd: ws, env: { ...process.env, HOME: cleanHome }, stdio: ["pipe", "ignore", "ignore"] });
    p.on("close", () => resolve(Date.now() - started));
    p.stdin.end(JSON.stringify({ hook_event_name: "Stop", session_id, background_tasks: [] }));
  });
  const lastCloseout = () => fs.readFileSync(LEDGER_MD, "utf8").split("## closeout").pop();
  writeDisposition(reviewed);
  gate("subagent");
  const logged = closeout("s1");
  await new Promise((r) => setTimeout(r, 400)); // the gate loses the race
  gate();
  await logged;
  ck("closeout waits for the gate's final verdict instead of logging a stale interim",
     /run1` → REVIEWED-CLEAN/.test(lastCloseout()) && !lastCloseout().includes("(interim)"));
  writeDisposition(reviewed);
  gate("subagent");
  const waited = await closeout("s2");
  ck("another session's interim record is labelled, not waited for",
     lastCloseout().includes("UNVERIFIED-SEAM (interim)") && waited < 1500);
  const gaveUp = await closeout("s1");
  ck("closeout gives up when the gate never finalizes", gaveUp >= 1900 && gaveUp < 6000);

  // Every clearing verdict is withheld, and the model's own basis survives the interim stamp.
  run(SIDECAR, JSON.stringify({ tool_name: "Agent", tool_input: { subagent_type: "security-review" }, tool_response: {} }));
  const contracted = { ...reviewed, seams_triaged: [{ class: "authz", contract_source: "specialist", contract_lane: "security-review lane" }] };
  const accepted = { ...contracted, verdict_basis: "human accepted, ref T-1", exposures: [
    { ...exposure, contract_source: "human", disposition: "disposed-acceptable", disposer: "human" }] };
  for (const [name, r] of [["READY", contracted], ["ACCEPTED-WITH-NOTE", accepted]]) {
    writeDisposition(r);
    gate("subagent");
    const held = verdict();
    gate();
    ck(`${name} is withheld while a lane runs, then granted`, held === "UNVERIFIED-SEAM" && verdict() === name);
  }
  ck("the model's own verdict_basis survives an interim stamp", rec().verdict_basis === "human accepted, ref T-1");
  writeDisposition(reviewed);
  gate();
  edit({ seams_triaged: [{ ...reviewed.seams_triaged[0], named_exposures: ["cross-tenant read"] }] });
  gate();
  ck("a finding named on the seam after the stamp -> re-derived", verdict() === "IDENTIFIED-UNRESOLVED");
  for (const bad of [["cross-tenant leak"], "leak", { id: "x" }, [null]]) {
    writeDisposition(reviewed);
    gate();
    edit({ exposures: bad });
    gate(); // run() throws on a non-zero exit
    ck(`malformed exposures ${JSON.stringify(bad)} after the stamp -> not clean`, verdict() === "UNVERIFIED-SEAM");
  }
  writeDisposition(reviewed);
  gate("subagent");
  const waiting = fs.readFileSync(REC, "utf8");
  session = "s2";
  gate();
  ck("another session cannot finalize an interim record", fs.readFileSync(REC, "utf8") === waiting);
  session = "s1";
  edit({ seams_triaged: [{ class: "cosmetic" }] });
  gate();
  ck("seam dropped while interim -> interim closed, verdict not cleared",
     rec()._interim === false && verdict() === "UNVERIFIED-SEAM");
  const legacy = JSON.stringify({ ...reviewed, verdict: "REVIEWED-CLEAN", _stamped: true, exposures: [exposure] });
  fs.writeFileSync(REC, legacy);
  gate();
  ck("a stamp that predates _facts_sha is left alone", fs.readFileSync(REC, "utf8") === legacy);
} catch (e) {
  ck("e2e flow ran", false);
  console.error(String(e.stdout || e.stderr || e.message));
} finally {
  fs.rmSync(ws, { recursive: true, force: true });
}

if (fail) {
  console.error(`\nhooks e2e FAILED (${fail} problem${fail === 1 ? "" : "s"})`);
  process.exit(1);
}
console.log(`\nhooks e2e OK: ${pass} checks`);
