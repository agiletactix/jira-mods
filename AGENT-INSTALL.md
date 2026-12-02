# AGENT-INSTALL.md

Instructions for a coding agent (Claude Code or similar) installing the `epic-progress` (/epics) and `wip-board` (/wip) mods for the person you are working with. Follow them in order.

**Ask once, up front, for:** which mods, the Jira details (step 4), and permission to run steps 5 and 6. Then proceed without more prompts, except where a rule below says to show a diff.

## Rules

1. Ask before you change anything that already exists. Show the change first, then wait for a yes.
2. Back up first. Before step 5, copy `~/.claude/settings.json` to `settings.json.bak-YYYYMMDD` next to it. Before you write any file under `~/.claude/mods-data/`, copy the existing one to `<name>.bak-YYYYMMDD`. Never hand-edit `settings.json`; only the `claude plugin` commands change it.
3. Merge, never overwrite. If a `config.json` already exists, keep every key the person set and add only the missing ones.
4. Never print, read aloud, log or paste a Jira API token. Do not open the token file. Only check that the path exists.
5. These mods are read-only. Nothing here writes to Jira. Do not run anything that does.
6. Mods are not sandboxed. Tell the person that once, and link the code so they can read it first: https://github.com/agiletactix/jira-mods/tree/main/mods/epic-progress/hooks and https://github.com/agiletactix/jira-mods/tree/main/mods/wip-board/hooks

## Steps

1. **Check the version.** Run `claude --version`. It must be 2.1.287 or later. If it is older, stop and say so.
2. **Check mods can load.** Run `claude plugin install --help`. If the command exists, mods can load. If not, stop and show the person the output.
3. **Confirm which mods.** `/epics` (epic progress across projects, with an AI summary for a leadership deck), `/wip` (work in progress by status, WIP limits, aging), or both.
4. **Collect the Jira details.** You need the site (`your-site.atlassian.net`), the email of the Atlassian account the token belongs to, and the path to a file that holds only the API token. Default path: `~/.atlassian-token`.
   - If the file exists, confirm the path only. Do not read it.
   - If it does not exist, tell the person to create a token at id.atlassian.com > Security > API tokens and save it to that file themselves. Never ask them to paste the token into this chat.
5. **Add the marketplace and install.** First back up `settings.json` (rule 2). Tell the person: this adds `extraKnownMarketplaces` and `enabledPlugins` to `~/.claude/settings.json` and may reformat the file.
   ```
   claude plugin marketplace add agiletactix/jira-mods
   claude plugin install epic-progress@danny-jira-mods
   claude plugin install wip-board@danny-jira-mods
   ```
   Install only the mods they chose. If a mod is already installed, say so and skip it.
6. **Write the settings.** Config lives in `~/.claude/mods-data/<mod>/config.json`. Preference order: (a) write the file yourself as below; (b) if you cannot, tell the person to run `/wip config` or `/epics setup`, which only write a placeholder template to fill in.
   - If `config.json` exists: back it up, load it, add only the missing keys, show the diff, then save.
   - If it does not exist: `mkdir -p ~/.claude/mods-data/<mod>`, copy the example from https://github.com/agiletactix/jira-mods/tree/main/examples (`epic-progress.config.json` or `wip-board.config.json`; fetch the raw file if you have no clone), and fill it in with the values from step 4.
   - For `/wip`, ask which project (or JQL) and which statuses to track, and any WIP limits. For `/epics`, ask for the epic JQL and the Story points field id (for example `customfield_10016`). These count as part of the up-front questions.
7. **Test.** Tell the person to open a new chat (mods load when a chat starts), then run `/wip` or `/epics`. A pane with their real data means it works. Optional, and only if they have the repo cloned: `npm test` runs the wip-board helper tests against fake data only.
8. **Report.** One short list: what you installed, which files you wrote or backed up, and the undo below.

## Undo

- `claude plugin uninstall epic-progress@danny-jira-mods`
- `claude plugin uninstall wip-board@danny-jira-mods`
- Restore the `.bak-YYYYMMDD` copy of any config you changed, or delete the `config.json` you created.
- Optional: `claude plugin marketplace remove danny-jira-mods`. Uninstall both mods first. This also removes the marketplace entry and leaves an empty `enabledPlugins` key in settings.json. Restore `settings.json.bak-YYYYMMDD` if you want the file back exactly as it was.

## If something fails

- "No config": run `/epics setup` or `/wip config`, which write a placeholder file to fill in.
- A 401 or empty result: the email and the token must belong to the same Atlassian account, and the account must be on that site.
- A 429: Jira is rate limiting. Wait, then `/wip refresh`.
