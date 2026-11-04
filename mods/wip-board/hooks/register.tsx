import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { BoardView, Snapshot } from '../types'
import { TEMPLATE, normalizeConfig, buildJql, buildBoard, countLabel, ageLabel, changelogPartial, jiraError, scrub, clip, b64 } from './wip.mjs'

const PANE = 'wip-board'
const CONFIG_PATH = '/.claude/mods-data/wip-board/config.json'
const PAGE = 100 // issues per request
const MAX_PAGES = 5 // 500 issues per board is the ceiling; a board over it is marked truncated
const MAX_CHANGELOG_FETCHES = 12 // extra changelog requests allowed per board per refresh
const MIN_GAP_MS = 15_000 // manual refreshes closer than this reuse the last result

// Settings live in ~/.claude/mods-data/wip-board/config.json (/wip config writes a template).
// The Jira token is never in that file: tokenFile names a file that holds only the token.
let cfg: ReturnType<typeof normalizeConfig>['config'] = normalizeConfig({}).config
let home = ''
let setupMsg: string | null = null // why there is nothing to show yet; null once configured
let backoffUntil = 0
let lastFetchAt = -Infinity
let busy = false
let hideAll: string[] = [] // the secret and its header forms, for scrubbing messages

const expandHome = (p: string): string => (p.startsWith('~/') && home ? home.replace(/\/$/, '') + p.slice(1) : p)

const snapshot = atom({ plugin: 'wip-board', key: 'snapshot' } as const, null)

const SETUP_TEXT = (path: string): string =>
  [
    'WIP board needs a one-time setup.',
    `1. Run /wip config. It writes ${path} with placeholders.`,
    '2. Edit it: site, email, and your boards (a project or jql, plus the statuses to show, each with an optional limit).',
    '3. Put a Jira API token (id.atlassian.com > Security > API tokens) alone in the file named by tokenFile (default ~/.atlassian-token). Never paste a token into the config.',
    '4. Run /wip again.',
  ].join('\n')

// Loads the config and says whether a refresh can go ahead. Every failure becomes a sentence in setupMsg.
async function ready ($: any): Promise<boolean> {
  home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || ''
  const path = home + CONFIG_PATH
  const was = setupMsg
  let ok = false
  if (!(await $.fs.exists(path))) {
    setupMsg = SETUP_TEXT(path)
  } else {
    let raw: any
    try {
      raw = JSON.parse(await $.fs.read(path))
    } catch {
      raw = undefined
    }
    if (raw === undefined) {
      setupMsg = `${path} is not valid JSON. Fix it, or run /wip config to see the shape.`
    } else {
      const r = normalizeConfig(raw)
      if (r.problems.length) {
        setupMsg = `${path} needs attention:\n` + r.problems.map(p => '- ' + p).join('\n') + '\nFix it, then run /wip.'
      } else {
        cfg = r.config
        setupMsg = null
        ok = true
      }
    }
  }
  if (was !== setupMsg) $.ui.invalidate('ui.render')
  return ok
}

type Issue = { key: string; fields: Record<string, any>; changelog?: any }
type Page = { issues: Issue[]; truncated: boolean }

// Reads Retry-After whatever its case, starts the back-off, and returns the error to throw.
async function rateLimit ($: any, res: any): Promise<Error> {
  const headers = res.headers ?? {}
  const name = Object.keys(headers).find(k => k.toLowerCase() === 'retry-after')
  const wait = Math.max(30, Number(name ? headers[name] : 0) || 60)
  backoffUntil = (await $.clock.now()) + wait * 1000
  return Object.assign(new Error(jiraError(429, '', wait)), { rateLimited: true })
}

// Issues whose changelog came back as a first page get the rest, newest history included, one
// issue at a time. Capped per board; on any failure the issue stays partial and the pane shows "≤Nd".
async function completeChangelogs ($: any, auth: string, issues: Issue[]): Promise<void> {
  let spent = 0
  for (const is of issues.filter(changelogPartial)) {
    while (changelogPartial(is) && spent < MAX_CHANGELOG_FETCHES) {
      spent++
      const have = is.changelog.histories.length
      const res = await $.http.fetch(`${cfg.site}/rest/api/3/issue/${encodeURIComponent(is.key)}/changelog?startAt=${have}&maxResults=${PAGE}`, {
        headers: { Authorization: auth, Accept: 'application/json' },
      })
      if (res.status === 429) {
        await rateLimit($, res)
        return
      }
      if (!res.ok) break
      let more: any[] = []
      try { more = JSON.parse(res.text).values ?? [] } catch { /* leave it partial */ }
      if (!more.length) break
      is.changelog.histories.push(...more)
    }
    if (spent >= MAX_CHANGELOG_FETCHES) return
  }
}

// One board's issues. Throws an Error whose message is safe to show (no headers, no token).
async function search ($: any, auth: string, jql: string): Promise<Page> {
  const all: Issue[] = []
  let token = ''
  for (let page = 0; page < MAX_PAGES; page++) {
    const qs =
      `jql=${encodeURIComponent(jql)}&fields=summary,status,labels,created&expand=changelog&maxResults=${PAGE}` +
      (token ? `&nextPageToken=${encodeURIComponent(token)}` : '')
    const res = await $.http.fetch(`${cfg.site}/rest/api/3/search/jql?${qs}`, {
      headers: { Authorization: auth, Accept: 'application/json' },
    })
    if (res.status === 429) throw await rateLimit($, res)
    if (!res.ok) throw new Error(jiraError(res.status, res.text))
    const body = JSON.parse(res.text)
    all.push(...(body.issues ?? []))
    if (body.isLast || !body.nextPageToken) { await completeChangelogs($, auth, all); return { issues: all, truncated: false } }
    token = body.nextPageToken
  }
  await completeChangelogs($, auth, all)
  return { issues: all, truncated: true }
}

async function refresh ($: any, manual = false): Promise<string> {
  if (!(await ready($))) return 'setup'
  const now = await $.clock.now()
  if (busy) return 'busy'
  if (now < backoffUntil) return `Jira asked us to slow down; next refresh allowed in ${Math.ceil((backoffUntil - now) / 1000)}s.`
  if (manual && now - lastFetchAt < MIN_GAP_MS) return 'recent'
  busy = true
  try {
    let secret = ''
    try {
      secret = (await $.fs.read(expandHome(cfg.tokenFile))).trim()
    } catch {
      throw new Error(`cannot read the token file ${cfg.tokenFile}`) // the path, never the contents
    }
    if (!secret) throw new Error(`the token file ${cfg.tokenFile} is empty`)
    const auth = `Basic ${b64(`${cfg.email}:${secret}`)}`
    const hide = hideAll = [secret, auth, auth.replace(/^Basic /, '')] // never let these reach the screen, even if Jira echoes them
    const boards: BoardView[] = []
    let limited = false
    for (const b of cfg.boards) {
      if (limited) {
        boards.push({ name: b.name, error: 'Skipped: Jira rate limit hit earlier in this refresh. Try again later.', total: 0, truncated: false, columns: [], waiting: [] })
        continue
      }
      try {
        const { issues, truncated } = await search($, auth, buildJql(b))
        boards.push(buildBoard(b, issues, cfg, now, truncated))
        if ((await $.clock.now()) < backoffUntil) limited = true // a changelog call was rate limited
      } catch (err) {
        const e = err as Error & { rateLimited?: boolean }
        boards.push({ name: b.name, error: scrub(e.message, hide), total: 0, truncated: false, columns: [], waiting: [] })
        if (e.rateLimited) limited = true // do not hit Jira again for the remaining boards
      }
    }
    lastFetchAt = now
    const snap: Snapshot = {
      boards, refreshedAt: now, error: null, waitingLabel: cfg.waitingLabel, agingDays: cfg.agingDays,
    }
    await update($, snapshot, () => snap)
    return 'ok'
  } catch (err) {
    const msg = scrub(err instanceof Error ? err.message : 'refresh failed', hideAll)
    await update($, snapshot, (old: Snapshot | null) => ({
      boards: old?.boards ?? [], refreshedAt: old?.refreshedAt ?? 0, error: msg,
      waitingLabel: cfg.waitingLabel, agingDays: cfg.agingDays,
    }))
    return msg
  } finally {
    busy = false
  }
}

// Original work by Danny J. Liu (no third-party code).
export const register: Register = on => {
  let timer: { cancel: () => void } | undefined

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'wip',
      description: 'Open the live Jira work-in-progress pane (/wip refresh, /wip config)',
      argumentHint: '[refresh|config]',
    })
    const ok = await ready($)
    if (ok && cfg.autoOpen) void $.ui.open({ id: PANE, title: 'WIP board' })
    if (ok) void refresh($)
    timer?.cancel()
    // Manual only unless refreshMinutes is set; the config loader enforces the 5 minute floor.
    if (ok && cfg.refreshMinutes > 0) timer = $.clock.every(cfg.refreshMinutes * 60_000, () => refresh($))
    return next(e)
  })

  on('command.run', { command: 'wip' }, async ($, e) => {
    home = (await $.env.get('HOME')) || (await $.env.get('USERPROFILE')) || ''
    if (/\bconfig\b/.test(e.args ?? '')) {
      const path = home + CONFIG_PATH
      if (await $.fs.exists(path)) return { text: `Your config is ${path}. Edit it, then run /wip.` }
      await $.fs.write(path, JSON.stringify(TEMPLATE, null, 2) + '\n')
      return { text: `Wrote ${path} with placeholder values. Edit site, email and boards, put your API token alone in ${TEMPLATE.tokenFile}, then run /wip.` }
    }
    await $.ui.open({ id: PANE, title: 'WIP board' })
    const r = await refresh($, true)
    if (r === 'setup') return { text: setupMsg ?? '' }
    if (r === 'ok') return { text: 'WIP board opened and refreshed.' }
    if (r === 'recent') return { text: 'WIP board opened. Refreshed under 15s ago, so Jira was not called again.' }
    if (r === 'busy') return { text: 'WIP board opened; a refresh is already running.' }
    return { text: `WIP board opened. ${r}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    if (setupMsg) return <Text>{setupMsg}</Text>
    const snap = (await read($, snapshot)) as Snapshot | null
    if (!snap) return <Text dimColor>Loading Jira...</Text>
    const cols = Math.max(30, Math.min(100, (e.props.bodyColumns ?? 50) - 2))
    const time = snap.refreshedAt ? new Date(snap.refreshedAt).toLocaleTimeString() : 'never'

    return (
      <Box flexDirection="column">
        {snap.boards.map(b => (
          <Box key={b.name} flexDirection="column" marginBottom={1}>
            <Text bold color="cyan">
              {b.name.toUpperCase()}  <Text dimColor>{b.error ? 'not loaded' : `${b.total} in flight`}</Text>
            </Text>
            {b.error && <Text color="red">{b.error}</Text>}
            {b.columns.map(c => (
              <Box key={c.name} flexDirection="column" marginTop={1}>
                <Text>
                  <Text bold>{c.name}</Text>{'  '}
                  <Text bold={c.over} color={c.over ? 'red' : c.limit !== null && c.count === c.limit ? 'yellow' : undefined} dimColor={!c.over && c.count === 0}>
                    {countLabel(c)}
                  </Text>
                </Text>
                {c.count === 0 && <Text dimColor>{'  empty'}</Text>}
                {c.items.map(i => {
                  const tag = `${ageLabel(i)}${i.aged ? ' AGED' : ''}`
                  const room = Math.max(8, cols - i.key.length - tag.length - 6)
                  return (
                    <Text key={i.key}>
                      {'  '}<Text dimColor>{i.key}</Text>{` ${clip(i.summary, room)} `}
                      <Text color={i.aged ? 'yellow' : undefined} dimColor={!i.aged}>{tag}</Text>
                      {i.waiting && <Text color="magenta">{' ⏸'}</Text>}
                    </Text>
                  )
                })}
                {c.more > 0 && <Text dimColor>{`  +${c.more} more`}</Text>}
              </Box>
            ))}
            {snap.waitingLabel && !b.error && (
              <Box flexDirection="column" marginTop={1}>
                <Text bold color="magenta">{`⏸ ${snap.waitingLabel}  ${b.waiting.length}`}</Text>
                {b.waiting.length === 0 && <Text dimColor>{'  none'}</Text>}
                {b.waiting.map(w => (
                  <Text key={w.key}>
                    {'  '}<Text dimColor>{w.key}</Text>{` ${clip(w.summary, Math.max(8, cols - w.key.length - w.status.length - 10))} `}
                    <Text dimColor>{`${w.status} ${ageLabel(w)}`}</Text>
                  </Text>
                ))}
              </Box>
            )}
            {b.truncated && <Text color="yellow">{`  Showing the first ${PAGE * MAX_PAGES} issues; counts are low.`}</Text>}
          </Box>
        ))}
        <Text dimColor>
          {`as of ${time} · aging ${snap.agingDays}d · ${cfg.refreshMinutes > 0 ? `every ${cfg.refreshMinutes}m` : 'manual, /wip refresh'}`}
        </Text>
        {snap.error && <Text color="red">{`error: ${snap.error}`}</Text>}
      </Box>
    )
  })
}
