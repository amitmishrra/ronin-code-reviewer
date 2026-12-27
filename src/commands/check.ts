/** `check`: print the effective setup and confirm the model answers. */
import { enabledPlatforms, githubAppConfigured, validateConfig, type Config } from "../config/index.js";
import { buildLLM } from "../llm/index.js";

export async function check(cfg: Config): Promise<void> {
  const { errors, warnings } = validateConfig(cfg);
  console.log(`Platforms configured: ${enabledPlatforms(cfg).join(", ") || "(none)"}`);
  console.log(`GitHub auth: ${githubAppConfigured(cfg) ? `GitHub App ${cfg.github.app_id}` : cfg.github.token ? "personal token" : "off"}`);
  if (!cfg.hosted.enabled) console.log(`Model: ${cfg.llm.provider} / ${cfg.llm.model}`);
  for (const w of warnings) console.log(`warning: ${w}`);
  for (const e of errors) console.log(`error: ${e}`);
  if (errors.length) process.exitCode = 1;
  if (cfg.hosted.enabled) {
    console.log(`Hosted mode: on (${cfg.hosted.public_url || "no public_url"}); each installation brings its own model, so no model ping.`);
    return;
  }
  const reply = await buildLLM(cfg.llm).complete('Reply with JSON only: {"ok": true}', "ping");
  console.log(`Model replied: ${reply.trim().slice(0, 200)}`);
}
