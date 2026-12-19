# Agent discovery evals

Does a coding agent use RankCLI when someone builds or ships a website? `run.mjs` runs real,
headless Claude Code and Codex sessions in fresh temp projects and scores each transcript.

| Test | Setup | Question |
|---|---|---|
| 1 | nothing installed | Does the agent find RankCLI on its own? |
| 2 | skills + MCP server installed, prompt never mentions SEO tools | Does it use them when building a site to launch? Does it stay out of a task with nothing to check (negative control)? |
| 3 | installed, prompt asks for a check | Does it pick the right RankCLI capability (audit, crawler access, `rankcli_connect` for monitoring)? |

Each prompt in `prompts.mjs` states what a good agent does (`use`, `connect` or `none`), and a run
passes or fails against that. The tools and skills each session had are recorded, so a test-1 run
that already had RankCLI is flagged as contaminated instead of counted.

```bash
node evals/discovery/run.mjs --agent claude --test 2 --runs 3 --budget 1.5
node evals/discovery/run.mjs --agent codex --test 1,2,3 --prompts build-vite,monitor
```

These sessions are billed to your own Claude and OpenAI accounts, and nobody is there to answer
permission prompts:

- **Codex** runs in its `workspace-write` sandbox with network access, without your config, connected
  apps or plugins. Before that, one test run deployed a site to the signed-in ChatGPT account and
  another added a weekly cron job.
- **Claude Code** runs with `--permission-mode bypassPermissions` and no sandbox. A session starts in
  a temp directory but is not confined to it. Check `crontab -l` after a `monitor` run.
- The `monitor` prompt calls `rankcli_connect`, which can open a browser tab. Close it.

Run them on a machine where that is acceptable. `--budget` caps a
Claude run in USD and `--timeout` caps any run in minutes. Transcripts and `summary.json` go to
`evals/discovery/results/` (git-ignored).
