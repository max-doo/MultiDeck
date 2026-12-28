# Agent Reach Skill Origin

- Upstream repository: https://github.com/Panniantong/Agent-Reach
- Upstream version: v1.6.3
- License: MIT License (compatible with MultiDeck Apache-2.0)
- Adaptations for MultiDeck:
  - Converted into a concise thin-route skill managed by the MultiDeck Plugin System.
  - Added tool routing guidance alongside MultiDeck built-in `web_search`, `web_fetch`, `browser_*`, and GitHub MCP.
  - Disabled upstream `setup` / `update` / `uninstall` / `skill link|unlink` self-management instructions in favor of MultiDeck plugin lifecycle controls.
  - Removed promotional/cloud-upsell hints and kept `~/.agent-reach/` credential isolation red lines explicit.
