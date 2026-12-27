#!/usr/bin/env node
/**
 * pr-review-agent serve                 start the webhook server
 * pr-review-agent review <PR URL>       review one PR now (CI or manual), add --dry-run to print only
 * pr-review-agent check                 check config and that the model answers
 * pr-review-agent keygen                print a new encryption key for hosted mode
 */
import { parseArgs } from "node:util";
import { check } from "./commands/check.js";
import { keygen } from "./commands/keygen.js";
import { reviewOnce } from "./commands/review.js";
import { serve } from "./commands/serve.js";
import { loadConfig, validateConfig } from "./config/index.js";
import { configureLogger, log } from "./lib/logger.js";

const USAGE = `Usage:
  pr-review-agent serve [--port 8080] [--host 0.0.0.0]
  pr-review-agent review <PR or MR URL> [--dry-run]
  pr-review-agent check
  pr-review-agent keygen                 print a new RONIN_ENCRYPTION_KEY for hosted mode

Options:
  -c, --config <file>   config file (default: $REVIEW_AGENT_CONFIG or ./config.yaml)
  -v, --verbose         debug logging

Environment:
  LOG_LEVEL   debug | info | warn | error        (default info)
  LOG_FORMAT  json | pretty | auto               (default auto: json in production or when piped)`;

process.on("unhandledRejection", (reason) => {
  log.error("Unhandled promise rejection", { err: reason instanceof Error ? reason : new Error(String(reason)) });
});
process.on("uncaughtException", (err) => {
  log.error("Uncaught exception; exiting", { err });
  process.exit(1);
});

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: "string", short: "c" },
      verbose: { type: "boolean", short: "v" },
      "dry-run": { type: "boolean" },
      port: { type: "string" },
      host: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [cmd, arg] = positionals;
  if (values.help || !cmd) {
    console.log(USAGE);
    process.exit(cmd ? 0 : 1);
  }

  if (cmd === "keygen") return keygen();
  const cfg = loadConfig(values.config);
  configureLogger({ level: values.verbose ? "debug" : cfg.logging.level, format: cfg.logging.format });

  switch (cmd) {
    case "serve": {
      const { errors, warnings } = validateConfig(cfg);
      for (const w of warnings) log.warn(`Config: ${w}`);
      if (errors.length) {
        for (const e of errors) log.error(`Config: ${e}`);
        throw new Error(`Invalid configuration (${errors.length} error${errors.length === 1 ? "" : "s"}); not starting`);
      }
      return serve(cfg, { port: values.port, host: values.host });
    }
    case "review":
      return reviewOnce(cfg, arg, Boolean(values["dry-run"]));
    case "check":
      return check(cfg);
    default:
      console.log(USAGE);
      process.exit(1);
  }
}

main().catch((e) => {
  log.error((e as Error).message, log.isEnabled("debug") ? { err: e as Error } : undefined);
  process.exit(1);
});
