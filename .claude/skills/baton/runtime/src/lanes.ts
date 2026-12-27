import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { AgentDefinition } from "@anthropic-ai/claude-agent-sdk";
import { envAlias } from "./env.js";

/**
 * Parse YAML-ish frontmatter from a markdown file.
 * Returns the frontmatter as a flat string map plus the body below it.
 * Intentionally tiny — the lane files only use simple `key: value` lines.
 */
export function parseFrontmatter(md: string): {
  fm: Record<string, string>;
  body: string;
} {
  const match = md.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) return { fm: {}, body: md.trim() };

  const fm: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    if (key) fm[key] = line.slice(idx + 1).trim();
  }
  return { fm, body: (match[2] ?? "").trim() };
}

/**
 * Per-lane model override, so a lane's model can be swapped for an ablation without
 * editing frontmatter. `BATON_MODEL_<LANE>` (lane name upper-cased, non-alphanumerics
 * → `_`), falling back to the legacy `BATON_MODEL_<LANE>`, overrides that lane's
 * `model:`; e.g. `BATON_MODEL_CODE_REVIEWER=sonnet` runs the code-reviewer lane on
 * sonnet while the frontmatter default stays `opus`. This is what lets the harness run
 * the opus-vs-sonnet code-reviewer ablation (which the §2.2 attribution question needs)
 * from config, not a hardcoded model. `inherit` → main model.
 * `BATON_EFFORT_<LANE>` does the same for that lane's `effort:`.
 */
function laneOverride(kind: "MODEL" | "EFFORT", name: string): string | undefined {
  const suffix = `${kind}_` + name.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const v = envAlias(suffix);
  return v && v.trim() ? v.trim() : undefined;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/**
 * Load the bundled lane agents (agents/*.md) as programmatic AgentDefinitions.
 *
 * This is what removes the dependency on `.claude/agents/` — Claude Code only
 * auto-discovers subagents from `.claude/agents/`, but the SDK runtime registers
 * them in-process via the `agents` option, so the lanes travel with the skill.
 */
export async function loadLanes(
  agentsDir: string
): Promise<Record<string, AgentDefinition>> {
  const lanes: Record<string, AgentDefinition> = {};

  let files: string[];
  try {
    files = await readdir(agentsDir);
  } catch {
    return lanes; // no bundled lanes; caller falls back to built-ins
  }

  for (const file of files) {
    if (!file.endsWith(".md")) continue;
    const { fm, body } = parseFrontmatter(
      await readFile(path.join(agentsDir, file), "utf8")
    );
    const name = fm.name || path.basename(file, ".md");
    if (!fm.description || !body) continue; // skip malformed lanes

    const tools = fm.tools
      ? fm.tools.split(",").map((t) => t.trim()).filter(Boolean)
      : undefined;

    // `BATON_MODEL_<LANE>` env override wins; else `model:` in frontmatter pins the lane;
    // omit or `inherit` (from either source) → main model.
    const modelRaw = laneOverride("MODEL", name) ?? fm.model;
    const model = modelRaw && modelRaw !== "inherit" ? modelRaw : undefined;

    // `BATON_EFFORT_<LANE>` env override wins; else `effort:` in frontmatter pins the lane.
    // An unrecognized value is skipped; none left → not set.
    const effortEnv = laneOverride("EFFORT", name);
    const effort =
      EFFORTS.find((e) => e === effortEnv) ?? EFFORTS.find((e) => e === fm.effort);

    lanes[name] = {
      description: fm.description,
      prompt: body,
      ...(tools ? { tools } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    };
  }

  return lanes;
}
