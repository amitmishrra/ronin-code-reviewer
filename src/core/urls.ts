import type { Platform } from "./types.js";

export interface PrRef {
  platform: Platform;
  repo: string;
  number: number;
}

/**
 * Parse a PR/MR web URL:
 *   https://github.com/owner/repo/pull/12                (also GitHub Enterprise hosts)
 *   https://gitlab.com/group/sub/project/-/merge_requests/34   (also self-managed hosts)
 *   https://bitbucket.org/workspace/repo/pull-requests/56
 */
export function parsePrUrl(url: string): PrRef {
  const u = new URL(url.trim());
  const path = u.pathname.replace(/\/+$/, "");
  let m = /^\/(.+?)\/-\/merge_requests\/(\d+)/.exec(path);
  if (m) return { platform: "gitlab", repo: m[1], number: Number(m[2]) };
  m = /^\/([^/]+\/[^/]+)\/pull-requests\/(\d+)/.exec(path);
  if (m && u.hostname.includes("bitbucket")) return { platform: "bitbucket", repo: m[1], number: Number(m[2]) };
  m = /^\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(path);
  if (m) return { platform: "github", repo: m[1], number: Number(m[2]) };
  throw new Error(`Not a recognised GitHub PR, GitLab MR or Bitbucket PR URL: ${url}`);
}
