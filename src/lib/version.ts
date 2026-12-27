/** The package version, read once from package.json (works from both src/ and dist/). */
import { readFileSync } from "node:fs";

function readVersion(): string {
  try {
    return JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const VERSION = readVersion();
