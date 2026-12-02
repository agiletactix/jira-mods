# Claude Code mods for people who live in Jira

Two mods for Claude Code. Mods are plugins that run inside Claude Code: they draw on screen and add slash commands. These are built for people whose day is Jira tickets, epics and status decks. Both are read-only: they never write to Jira.

| Mod | Commands | What it does |
|---|---|---|
| [epic-progress](#epics) | `/epics`, `/epics refresh`, `/epics setup` | A live pane of epic progress across teams, with an AI program summary for a leadership deck |
| [wip-board](#wip) | `/wip`, `/wip refresh`, `/wip config` | A live pane of work in progress by status: counts against WIP limits (OVER highlighted), days in status with aging flags, and everything carrying a "waiting" label |

## Fastest way: let your agent install it

Open Claude Code in any folder and paste this one line:

```
Read https://raw.githubusercontent.com/agiletactix/jira-mods/main/AGENT-INSTALL.md and install the /epics and /wip mods for me. Ask before you change anything.
```

Your agent checks your Claude Code version, adds the marketplace, installs the mods you pick, and walks you through your settings file(s). It never reads, prints or asks you to paste your token. If you want to do it yourself, the manual steps are below, and they take about five minutes.

## Requirements

- Claude Code 2.1.287 or later (`claude --version`), in the terminal or the desktop app's Code tab.
- Mods turned on for your account. Run `claude plugin install --help`. If the command exists, mods can load.
- A Jira Cloud site, the email of an Atlassian account on it, and an API token for that account (id.atlassian.com > Security > API tokens).

## Install

Add this repo as a plugin marketplace (a folder path or a GitHub `owner/repo`):

```bash
claude plugin marketplace add agiletactix/jira-mods
```

Then install the mods you want:

```bash
claude plugin install epic-progress@danny-jira-mods
claude plugin install wip-board@danny-jira-mods
```

Open a new chat; a mod loads when a chat starts. Remove one with `claude plugin uninstall <mod>@danny-jira-mods`.

Settings live outside the repo, in `~/.claude/mods-data/<mod>/config.json`. Copies to start from are in [`examples/`](examples/). Nothing in this repo holds a name, a token or a site URL of anyone's.

## <a id="epics"></a>epic-progress (`/epics`)

A pane beside the chat. One row per epic: percent done, items done, story points, and done/total per project (team). Refreshes every 60 seconds. Under the rows, one AI program summary for all epics: status, why, highlights, risks with owners and asks, what changed, decisions needed, and data-quality notes. It is cached and written when none is cached yet or when you run `/epics refresh`: one Haiku call.

**First run:** `/epics` with no config tells you what to do. `/epics setup` writes `~/.claude/mods-data/epic-progress/config.json`:

| Key | Meaning |
|---|---|
| `siteUrl` | `https://your-site.atlassian.net` |
| `email` | the Atlassian account the API token belongs to |
| `tokenFile` | file holding only the API token, default `~/.atlassian-token` |
| `epicJql` | which epics to show |
| `childJql` | which items belong to an epic, `{epics}` becomes the key list; default `parent in ({epics})` |
| `storyPointsField` | custom field id of Story points, e.g. `customfield_10016` |
| `summaryModel`, `refreshSeconds`, `autoOpen`, `skipDescriptionPattern` | optional |

The token is read from `tokenFile` on every refresh, used for one `Authorization` header and never written, logged or stored by the mod. The summary prompt tells the model not to quote ticket keys or titles, because the output is meant for slides.

One convention to know: if an issue's description contains a section that begins with the words "Team updates", the summary counts it as team notes (not as a description) when it judges how much context an epic has. If you do not use that heading, nothing changes.

## <a id="wip"></a>wip-board (`/wip`)

A pane beside the chat for a scrum-style WIP check. Per board, one block per status you list: the count against its limit (`3/2 OVER` in red, `2/2 FULL` in yellow), then the items in it, longest-waiting first, as key, summary and days in status. Days come from the issue's last status change in its changelog (the issue's created date if it never moved). An item at or past `agingDays` shows `AGED`. If you set a waiting label, a section lists every item carrying it, with its status and age. The footer shows when the data was fetched.

**First run:** `/wip` with no config tells you what to do. `/wip config` writes `~/.claude/mods-data/wip-board/config.json` with placeholders ([`examples/wip-board.config.json`](examples/wip-board.config.json) is a fuller one):

| Key | Meaning |
|---|---|
| `site` | `your-site.atlassian.net` (https is added; anything else is refused) |
| `email` | the Atlassian account the API token belongs to |
| `tokenFile` | file holding only the API token, default `~/.atlassian-token` |
| `boards` | one or more `{ name, project or jql, statuses }`. A status is a name or `{ name, limit, aging }`; `limit` is the WIP limit, `aging: false` turns the aging flag off for that status (useful for a backlog column) |
| `waitingLabel` | optional label such as `waiting-on-me` |
| `agingDays` | days in a status before an item is flagged, default 7 |
| `refreshMinutes` | 0 (default) means manual: `/wip refresh`. Any other value is raised to at least 5 |
| `maxItemsPerStatus`, `autoOpen` | optional; rows listed per status (default 6, the count is always the full count), open the pane when a chat starts |

Each board is one Jira search: your project or JQL, narrowed to the listed statuses, 100 issues a page up to 500. The token is read from `tokenFile` on every refresh, used for one `Authorization` header and never written or logged. Refreshes closer than 15 seconds reuse the last result, and a 429 from Jira pauses all refreshes for the time Jira asks. A board that fails (bad query, unknown status name) shows its own error and the others still draw. Read-only: the mod never writes to Jira.

Details worth knowing:

- **`refreshMinutes` is read when a chat starts.** Change it, then open a new chat. `/wip` and `/wip refresh` re-read the config for the board definitions, but the timer is not restarted.
- **Any `/wip <word>` refreshes**, except `config`. `/wip refresh` is just the clearest spelling.
- **Long changelogs.** Jira returns only the first page of an issue's history in the search. For an issue with more history than that, the mod asks Jira for the rest (at most 12 extra requests per board per refresh). If that cannot be done, for example after a rate limit, the age shows as `≤12d` (at most that many days) and the item is never flagged `AGED`.
- **Rate limits.** A 429 stops the refresh. Boards not yet loaded show "Skipped", and nothing is requested again until the time Jira asked for has passed.

## Security notes

- **Mods are not sandboxed.** A mod is code running inside Claude Code with your permissions. Read it before you install it, this one included. Each mod is a few hundred lines in `mods/<name>/hooks/`.
- **Where the token goes.** Both mods read your Jira API token from the file named by `tokenFile`, at refresh time, and send it only in the `Authorization` header to your own `site` / `siteUrl`, which must be `https://` and a plain host. Errors report the path, never the contents. The token is never written, logged or stored.
- **What leaves your machine.** `wip-board` calls only your Jira site. `epic-progress` calls your Jira site and, for the program summary, the model: it sends the summaries, descriptions and last three comments of each epic's child issues. That call happens only on `/epics refresh` or when no summary is cached. Do not point it at projects whose text must not reach a model. Neither mod sends anything anywhere else, and neither collects telemetry.
- **Files the mods write.** `~/.claude/mods-data/<mod>/config.json`, only when you run `/epics setup` or `/wip config` (a placeholder template), and `epic-progress` caches its summary in the engine's store.
- **Untrusted text.** Issue titles, descriptions and comments are treated as data: control characters are stripped before they are drawn, and the summary prompt tells the model to ignore instructions inside them.
- Keep real names, project keys and paths in `~/.claude/mods-data/`; `.gitignore` here excludes `config.json`.

## Develop

```bash
npm test                      # wip-board helpers (node:test, fake data only)
cd mods && claude plugin validate wip-board && claude plugin test wip-board   # per mod
```

`epic-progress` is covered by `claude plugin test epic-progress` (its tests run inside the mod engine).

## Credit

Original work. The idea of Claude Code mods that draw panes and add commands was shown by [Nate Herk's claude-code-mods](https://github.com/nateherkai/claude-code-mods) (MIT); no code from it is used here. See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## License

MIT, Danny J. Liu. See [LICENSE](LICENSE).
