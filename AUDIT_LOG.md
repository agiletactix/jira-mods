# Audit log

Known issues and fixes, newest first.

## 2026-11-04: pre-publication review

Reviewed for credentials, personal data, site URLs, absolute paths, injection and telemetry before the repository was made public. Nothing sensitive found in the published tree.

Fixes made during the review:
- Text that comes from Jira or the model (issue summaries, epic names, summary fields) is stripped of control characters before it is drawn in the terminal, so a crafted issue title cannot inject terminal escape sequences. Test: `tests/wip-board.test.mjs`.
- `epic-progress` strips `<`, `>` and `"` from an epic name before placing it in the summary prompt's `<epic name="...">` tag.

Known and accepted:
- `epic-progress` sends issue summaries, descriptions and the last three comments of the epics' child issues to the model to write the program summary (one call, only on `/epics refresh` or when nothing is cached). Do not point it at projects whose text must not reach a model.
- `epic-progress` does not back off on a Jira 429; it waits for the next refresh tick (`refreshSeconds`, 15 s minimum).
- Both mods send the token only to the configured `siteUrl` / `site`, which must be `https://` and a plain host. Any https host is accepted, not only `atlassian.net`; the config is yours, so point it only at your own Jira.

## 2026-10-23: review of the first version

1. `epic-progress` sent the Basic auth header to whatever `siteUrl` held (http, malformed host, userinfo). Fix: `loadConfig` rejects anything but `https://<plain host>[/path]` and shows a setup message; no request is made. Test: `mods/epic-progress/hooks/register.test.ts`.
