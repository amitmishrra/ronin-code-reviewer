import { githubAppConfigured, isConfigured, type Config } from "../config/index.js";
import type { Platform } from "../core/types.js";
import type { VCSClient } from "./base.js";
import { BitbucketClient } from "./bitbucket.js";
import { GitHubAppAuth } from "./github-app.js";
import { GitHubClient } from "./github.js";
import { GitLabClient } from "./gitlab.js";

export type { VCSClient } from "./base.js";
export { BitbucketClient, GitHubAppAuth, GitHubClient, GitLabClient };

let appAuth: GitHubAppAuth | undefined; // shared so installation tokens are cached across reviews

export function githubAppAuth(cfg: Config): GitHubAppAuth {
  appAuth ??= new GitHubAppAuth(cfg.github.app_id, cfg.github.private_key, cfg.github.api_url);
  return appAuth;
}

export function buildVCS(cfg: Config, platform: Platform): VCSClient {
  if (!isConfigured(cfg, platform)) throw new Error(`${platform} is not configured (set ${platform}.token)`);
  switch (platform) {
    case "github":
      if (githubAppConfigured(cfg)) {
        return new GitHubClient(githubAppAuth(cfg), cfg.github.api_url);
      }
      return new GitHubClient(cfg.github.token, cfg.github.api_url);
    case "gitlab":
      return new GitLabClient(cfg.gitlab.token, cfg.gitlab.url);
    case "bitbucket":
      return new BitbucketClient(cfg.bitbucket.token, cfg.bitbucket.username, cfg.bitbucket.api_url);
  }
}
