// Pure helpers for wip-board: config checking, JQL, and turning Jira issues into a board view.
// No engine calls in here, so tests/wip-board.test.mjs can run it with node.
// Original work by Danny J. Liu (no third-party code).

export const MIN_REFRESH_MINUTES = 5
const DAY = 86400000

export const TEMPLATE = {
  site: 'https://your-site.atlassian.net',
  email: 'you@example.com',
  tokenFile: '~/.atlassian-token',
  boards: [
    {
      name: 'My board',
      project: 'ABC',
      statuses: [
        { name: 'To Do', aging: false },
        { name: 'In Progress' },
        { name: 'In Review', limit: 5 },
      ],
    },
  ],
  waitingLabel: 'waiting-on-me',
  agingDays: 7,
  refreshMinutes: 0,
  maxItemsPerStatus: 6,
  autoOpen: true,
}

const str = (v, fallback = '') => (typeof v === 'string' && v.trim() ? v.trim() : fallback)

// Text that came from Jira is drawn in a terminal: drop control characters (escape sequences) before it is shown.
export const plain = v => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')

// "acme.atlassian.net" or "https://acme.atlassian.net/" -> "https://acme.atlassian.net".
// Returns '' when the result is not a plain https host, because the Basic auth header goes there.
export function normalizeSite (v) {
  let s = str(v)
  if (!s) return ''
  if (!/^[a-z]+:\/\//i.test(s)) s = 'https://' + s
  s = s.replace(/\/+$/, '')
  return /^https:\/\/[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:\d{1,5})?$/.test(s) ? s : ''
}

// Returns { config, problems }. Problems are plain sentences for the pane; config is only
// usable when problems is empty.
export function normalizeConfig (raw) {
  const problems = []
  const o = raw && typeof raw === 'object' ? raw : {}
  const site = normalizeSite(o.site)
  if (!str(o.site) || /your-site\.atlassian\.net/.test(str(o.site))) problems.push('site is not set (use your-site.atlassian.net).')
  else if (!site) problems.push('site must be a plain https host like your-site.atlassian.net. Nothing was sent to Jira.')
  const email = str(o.email)
  if (!email || email === TEMPLATE.email) problems.push('email is not set (the Atlassian account the token belongs to).')

  const boards = []
  const rawBoards = Array.isArray(o.boards) ? o.boards : []
  if (!rawBoards.length) problems.push('boards is empty: add at least one board with a name, a project or jql, and statuses.')
  rawBoards.forEach((b, i) => {
    const bo = b && typeof b === 'object' ? b : {}
    const name = str(bo.name, `Board ${i + 1}`)
    const project = str(bo.project)
    const jql = str(bo.jql)
    if (project && !/^[A-Za-z][A-Za-z0-9_]*$/.test(project)) problems.push(`board "${name}": project "${project}" is not a project key.`)
    else if (!project && !jql) problems.push(`board "${name}": give it a project key or a jql.`)
    const statuses = (Array.isArray(bo.statuses) ? bo.statuses : [])
      .map(s => (typeof s === 'string' ? { name: s } : s))
      .filter(s => s && str(s.name))
      .map(s => {
        const limit = Number(s.limit)
        return {
          name: str(s.name),
          limit: Number.isFinite(limit) && limit > 0 && s.limit !== null && s.limit !== '' ? Math.floor(limit) : null,
          aging: s.aging !== false,
        }
      })
    if (!statuses.length) problems.push(`board "${name}": statuses is empty.`)
    boards.push({ name, project, jql, statuses })
  })

  const refreshMinutes = Number(o.refreshMinutes)
  const config = {
    site,
    email,
    tokenFile: str(o.tokenFile, TEMPLATE.tokenFile),
    boards,
    waitingLabel: str(o.waitingLabel),
    agingDays: Number.isFinite(Number(o.agingDays)) && Number(o.agingDays) > 0 ? Number(o.agingDays) : 7,
    // 0 or missing means manual only; anything else is clamped to the 5 minute floor.
    refreshMinutes: refreshMinutes > 0 ? Math.max(MIN_REFRESH_MINUTES, refreshMinutes) : 0,
    maxItemsPerStatus: Number(o.maxItemsPerStatus) >= 1 ? Math.floor(Number(o.maxItemsPerStatus)) : 6,
    autoOpen: o.autoOpen !== false,
  }
  return { config, problems }
}

const q = s => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'

// Cuts the ORDER BY clause, but only an unquoted one: a status or text value that
// contains the words "order by" inside quotes is left alone.
export function stripOrderBy (jql) {
  let quote = ''
  for (let i = 0; i < jql.length; i++) {
    const c = jql[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else if (/^order\s+by\b/i.test(jql.slice(i)) && (i === 0 || /[\s)]/.test(jql[i - 1]))) return jql.slice(0, i).trim()
  }
  return jql.trim()
}

// The board's own JQL (or project) AND the listed statuses, oldest created first.
// Any ORDER BY in the board JQL is dropped so it cannot break the wrapping.
export function buildJql (board) {
  const base = board.jql ? stripOrderBy(board.jql) : `project = ${board.project}`
  const names = board.statuses.map(s => q(s.name)).join(', ')
  return `(${base || `project = ${board.project}`}) AND status in (${names}) ORDER BY created ASC`
}

// True when the changelog Jira sent is a first page only: some history entries are missing,
// so the newest status change may not be among them.
export function changelogPartial (issue) {
  const c = issue.changelog
  return !!(c && Array.isArray(c.histories) && Number(c.total) > c.histories.length)
}

// Latest status change from the changelog; falls back to when the issue was created.
export function statusSince (issue) {
  const hist = issue.changelog && Array.isArray(issue.changelog.histories) ? issue.changelog.histories : []
  let best = -Infinity
  for (const h of hist) {
    if (!(h.items || []).some(it => it.field === 'status')) continue
    const t = Date.parse(h.created)
    if (Number.isFinite(t) && t > best) best = t
  }
  if (best > -Infinity) return best
  const c = Date.parse(issue.fields && issue.fields.created)
  return Number.isFinite(c) ? c : null
}

// Removes every given secret from a message, so an error body that echoes a header cannot reach the screen.
export function scrub (msg, secrets) {
  let out = String(msg)
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[hidden]')
  return out
}

export const clip = (t, n) => (t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t)

// Issues from one board's search -> the view the pane draws.
export function buildBoard (board, issues, cfg, nowMs, truncated = false) {
  const label = cfg.waitingLabel.toLowerCase()
  const byStatus = new Map(board.statuses.map(s => [s.name.toLowerCase(), []]))
  const waiting = []
  for (const is of issues) {
    const f = is.fields || {}
    const sname = str(f.status && f.status.name)
    const list = byStatus.get(sname.toLowerCase())
    if (!list) continue
    const since = statusSince(is)
    const days = since !== null ? Math.max(0, Math.floor((nowMs - since) / DAY)) : 0
    // A first-page-only changelog means the newest change is missing, so the real age is at most
    // this many days. Show it as an upper bound and never flag it AGED.
    const unsure = changelogPartial(is)
    const isWaiting = !!label && (f.labels || []).some(l => String(l).toLowerCase() === label)
    const spec = board.statuses.find(s => s.name.toLowerCase() === sname.toLowerCase())
    const item = {
      key: plain(is.key),
      summary: plain(str(f.summary, '(no summary)')),
      days,
      unsure,
      aged: spec.aging && !unsure && days >= cfg.agingDays,
      waiting: isWaiting,
    }
    list.push(item)
    if (isWaiting) waiting.push({ key: item.key, summary: item.summary, status: spec.name, days, unsure })
  }
  const columns = board.statuses.map(s => {
    // Longest in status first, so the stuck work is the part that is not cut off.
    const items = byStatus.get(s.name.toLowerCase()).sort((a, b) => b.days - a.days)
    return {
      name: s.name,
      limit: s.limit,
      count: items.length,
      over: s.limit !== null && items.length > s.limit,
      items: items.slice(0, cfg.maxItemsPerStatus),
      more: Math.max(0, items.length - cfg.maxItemsPerStatus),
    }
  })
  return {
    name: board.name,
    error: null,
    total: columns.reduce((a, c) => a + c.count, 0),
    truncated,
    columns,
    waiting: waiting.sort((a, b) => b.days - a.days),
  }
}

// Days as drawn: "5d", or "≤5d" when the changelog was incomplete.
export const ageLabel = o => `${o.unsure ? '≤' : ''}${o.days}d`

// "At limit" (count === limit) is a warning; over is the alarm. Plain words so it reads without colour.
export function countLabel (col) {
  if (col.limit === null) return String(col.count)
  return `${col.count}/${col.limit}${col.over ? ' OVER' : col.count === col.limit ? ' FULL' : ''}`
}

// A short sentence for a Jira failure. Never includes headers, so the token cannot leak.
export function jiraError (status, text, retryAfter) {
  if (status === 401 || status === 403) return `Jira refused the login (${status}). Check email and the token in tokenFile.`
  if (status === 429) return `Jira rate limit (429). Backing off${retryAfter ? ` for ${retryAfter}s` : ''}.`
  if (status === 400) {
    let msg = ''
    try {
      const b = JSON.parse(text)
      msg = (b.errorMessages && b.errorMessages[0]) || Object.values(b.errors || {})[0] || ''
    } catch { /* not JSON */ }
    return `Jira rejected the query (400)${msg ? ': ' + clip(String(msg), 140) : ''}. Check the board's project, jql and status names.`
  }
  return `Jira error ${status}.`
}

// ---- base64 for the Basic header (module has no btoa) ----
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
export function b64 (s) {
  const bytes = []
  for (const ch of s) {
    let c = ch.codePointAt(0)
    if (c < 0x80) bytes.push(c)
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = bytes[i + 1]
    const c = bytes[i + 2]
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b || 0) >> 4)]
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c || 0) >> 6)]
    out += c === undefined ? '=' : B64[c & 63]
  }
  return out
}
