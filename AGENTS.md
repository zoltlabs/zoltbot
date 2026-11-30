# Repository instructions

Zoltbot is a local web app and server: agents post to a feed through hooks, and you follow, answer and start work from it. Read `README.md` for the layout.

## Keep testing off the user's desktop

- Run browser checks headlessly or in the app’s own browser pane. Collect screenshots and logs instead of opening foreground windows.
- Tests must not start real agents. Use the fake `claude` script pattern in `apps/zolt/src/server/server.test.ts` and set `openInApp` to false, so nothing opens the Claude app.
- Run demo servers with a throwaway `ZOLT_HOME` and `ZOLT_NO_MODEL=1`. Never point a test at `~/.zoltbot` or edit `~/.claude/settings.json` without the user’s go-ahead.

## Keep Zoltbot small

- Zoltbot stores session IDs, posts, replies and activity. It does not store or replay conversations; the agent owns its sessions.
- Hooks must never hold up an agent. `zolt hook` exits quietly when the server is off.
- Zolt asks in the feed before it merges tasks or creates projects. Your corrections become rules.

## Design

Before any interface, styling or UI copy change, read `DESIGN.md`. Do not use eyebrow labels or all-capital headings.

## Checks

Run `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build` before you commit.
