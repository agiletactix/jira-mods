import { test, expect, mock } from 'claude-code/testing'

declare const setTimeout: (f: (v?: unknown) => void, ms: number) => unknown

const ok = (issues: unknown[]) => ({ status: 200, ok: true, headers: {}, text: JSON.stringify({ issues, isLast: true }) })
const fail = (status: number, text = '{}') => ({ status, ok: false, headers: {}, text })
// mock.clock starts at 0, so ages are measured back from the epoch.
const ago = (d: number) => new Date(0 - d * 86400000).toISOString()
const is = (key: string, status: string, days: number, labels: string[] = []) => ({
  key,
  fields: { summary: `Summary of ${key}`, status: { name: status }, labels, created: ago(60) },
  changelog: { histories: [{ created: ago(days), items: [{ field: 'status' }] }] },
})

const CONFIG = JSON.stringify({
  site: 'acme.atlassian.net', email: 'qa@example.com', tokenFile: '~/.fake-token',
  boards: [{ name: 'Main', project: 'ABC', statuses: [{ name: 'To Do', aging: false }, 'Editing', { name: 'Review', limit: 2 }] }],
  waitingLabel: 'waiting-on-me', agingDays: 7,
})

// Wires config + token + a fetch answer; returns a counter of fetches and the auth headers seen.
function wire (on: any, opts: { config?: string | null; fetch?: (url: string) => unknown; token?: () => string }) {
  mock.clock(on)
  const seen = { fetched: 0, auth: [] as string[], urls: [] as string[] }
  on('ui.open', async () => ({ value: { isPlaced: true } }))
  on('env.get', async () => ({ value: '/home/test' }))
  on('fs.exists', async () => ({ value: opts.config !== null }))
  on('fs.read', async (_$: any, e: { path: string }) => ({ value: e.path.endsWith('config.json') ? opts.config ?? CONFIG : opts.token ? opts.token() : 'fake-secret\n' }))
  on('http.fetch', async (_$: any, e: any) => {
    seen.fetched++
    seen.urls.push(e.url)
    seen.auth.push(String(e.init?.headers?.Authorization ?? e.headers?.Authorization ?? ''))
    return { value: opts.fetch ? opts.fetch(e.url) : ok([]) }
  })
  return seen
}

const AUTH = 'Basic cWFAZXhhbXBsZS5jb206ZmFrZS1zZWNyZXQ=' // qa@example.com:fake-secret

async function drawn ($: any): Promise<string> {
  const ui = await $.ui.mount({ plugin: 'wip-board', surface: 'terminal', component: 'Pane', props: {} as never, requestId: 'wip-board' })
  return JSON.stringify(await ui.drawn())
}

test('draws counts, an OVER limit, an empty status, aging and the waiting list', async ($, on) => {
  wire(on, { fetch: () => ok([is('ABC-1', 'Review', 10), is('ABC-2', 'Review', 1, ['waiting-on-me']), is('ABC-3', 'Review', 2), is('ABC-4', 'To Do', 40)]) })
  await $.command.run({ command: 'wip', args: '' } as never)
  const text = await drawn($)
  expect(text).toContain('4 in flight')
  expect(text).toContain('3/2 OVER')
  expect(text).toContain('Editing')
  expect(text).toContain('empty')
  expect(text).toContain('10d AGED')
  expect(text).toContain('waiting-on-me')
  expect(text).toContain('as of')
  expect(text).not.toContain('40d AGED')
})

test('missing config: setup message, Jira never called', async ($, on) => {
  const seen = wire(on, { config: null })
  const out = await $.command.run({ command: 'wip', args: '' } as never)
  expect(JSON.stringify(out)).toContain('/wip config')
  expect(seen.fetched).toBe(0)
  expect(await drawn($)).toContain('one-time setup')
})

test('placeholder or malformed config names the problem and never calls Jira', async ($, on) => {
  const seen = wire(on, { config: JSON.stringify({ site: 'http://acme.atlassian.net', email: 'qa@example.com', boards: [] }) })
  await $.command.run({ command: 'wip', args: '' } as never)
  const text = await drawn($)
  expect(text).toContain('needs attention')
  expect(text).toContain('plain https host')
  expect(seen.fetched).toBe(0)
})

test('bad token: clear message, no crash, the token never appears on screen', async ($, on) => {
  wire(on, { fetch: () => fail(401) })
  const out = await $.command.run({ command: 'wip', args: '' } as never)
  void out
  const text = await drawn($)
  expect(text).toContain('refused the login')
  expect(text).not.toContain('fake-secret')
  expect(JSON.stringify(out)).not.toContain('fake-secret')
})

test('unreadable token file: error names the path, not contents', async ($, on) => {
  wire(on, { token: () => { throw new Error('ENOENT') } })
  await $.command.run({ command: 'wip', args: '' } as never)
  await new Promise(r => setTimeout(r, 20))
  expect(await drawn($)).toContain('cannot read the token file ~/.fake-token')
})

test('/wip config writes a placeholder template once', async ($, on) => {
  wire(on, { config: null })
  let wrote = ''
  on('fs.write', async (_$: any, e: { text: string }) => { wrote = e.text; return { value: undefined } })
  const out = await $.command.run({ command: 'wip', args: 'config' } as never)
  expect(JSON.stringify(out)).toContain('Wrote')
  expect(wrote).toContain('your-site.atlassian.net')
  expect(wrote).not.toMatch(/token":\s*"[A-Za-z0-9]{20,}/)
})

test('sends the Basic auth header built from email and token, to the configured site only', async ($, on) => {
  const seen = wire(on, { fetch: () => ok([]) })
  await $.command.run({ command: 'wip', args: '' } as never)
  expect(seen.auth.length).toBeGreaterThan(0)
  for (const a of seen.auth) expect(a).toBe(AUTH)
  for (const u of seen.urls) expect(u.startsWith('https://acme.atlassian.net/rest/api/3/')).toBe(true)
})

test('multi-page search follows nextPageToken and counts every page', async ($, on) => {
  const seen = wire(on, { fetch: (url) => {
    const first = !/nextPageToken=/.test(url)
    return { status: 200, ok: true, headers: {}, text: JSON.stringify(first
      ? { issues: [is('ABC-1', 'Review', 1), is('ABC-2', 'Review', 1)], isLast: false, nextPageToken: 'p2' }
      : { issues: [is('ABC-3', 'Review', 1)], isLast: true }) }
  } })
  await $.command.run({ command: 'wip', args: '' } as never)
  expect(seen.urls.length).toBe(2)
  expect(seen.urls[1]).toContain('nextPageToken=p2')
  const text = await drawn($)
  expect(text).toContain('3 in flight')
  expect(text).toContain('3/2 OVER')
  expect(text).not.toContain('counts are low')
})

test('the 5-page cap stops fetching and says the counts are low', async ($, on) => {
  let calls = 0
  const seen = wire(on, { fetch: () => {
    calls++
    return { status: 200, ok: true, headers: {}, text: JSON.stringify({ issues: [is('ABC-' + calls, 'To Do', 1)], isLast: false, nextPageToken: 'more' }) }
  } })
  await $.command.run({ command: 'wip', args: '' } as never)
  expect(seen.fetched).toBe(5)
  expect(await drawn($)).toContain('counts are low')
})

test('a 5xx shows a short error and does not crash', async ($, on) => {
  wire(on, { fetch: () => fail(503, '<html>upstream down</html>') })
  await $.command.run({ command: 'wip', args: '' } as never)
  const text = await drawn($)
  expect(text).toContain('Jira error 503')
  expect(text).not.toContain('upstream down')
})

test('an error body that echoes the Authorization value never reaches the pane', async ($, on) => {
  const body = JSON.stringify({ errorMessages: [`bad request, Authorization: ${AUTH} token fake-secret`] })
  wire(on, { fetch: () => fail(400, body) })
  const out = await $.command.run({ command: 'wip', args: '' } as never)
  const text = await drawn($)
  expect(text).toContain('rejected the query')
  for (const bad of ['fake-secret', 'cWFAZXhhbXBsZS5jb206ZmFrZS1zZWNyZXQ=']) {
    expect(text).not.toContain(bad)
    expect(JSON.stringify(out)).not.toContain(bad)
  }
})

test('a truncated changelog is completed from the issue changelog endpoint', async ($, on) => {
  const stale = is('ABC-1', 'Review', 30) // first page: an old change only
  ;(stale.changelog as any).total = 2
  const seen = wire(on, { fetch: (url) => url.includes('/issue/ABC-1/changelog')
    ? { status: 200, ok: true, headers: {}, text: JSON.stringify({ values: [{ created: ago(1), items: [{ field: 'status' }] }] }) }
    : ok([stale]) })
  await $.command.run({ command: 'wip', args: '' } as never)
  expect(seen.urls.some(u => u.includes('/issue/ABC-1/changelog?startAt=1'))).toBe(true)
  const text = await drawn($)
  expect(text).toContain('1d')
  expect(text).not.toContain('AGED')
  expect(text).not.toContain('≤')
})

test('if the changelog cannot be completed the age shows as at-most and is not flagged', async ($, on) => {
  const stale = is('ABC-1', 'Review', 30)
  ;(stale.changelog as any).total = 2
  wire(on, { fetch: (url) => (url.includes('/changelog') ? fail(500) : ok([stale])) })
  await $.command.run({ command: 'wip', args: '' } as never)
  const text = await drawn($)
  expect(text).toContain('≤30d')
  expect(text).not.toContain('AGED')
})

test('a 429 on the first board marks the remaining boards as skipped, reads Retry-After in any case', async ($, on) => {
  const two = JSON.stringify({
    site: 'acme.atlassian.net', email: 'qa@example.com', tokenFile: '~/.fake-token',
    boards: [{ name: 'One', project: 'ABC', statuses: ['To Do'] }, { name: 'Two', project: 'DEF', statuses: ['To Do'] }],
  })
  const seen = wire(on, { config: two, fetch: () => ({ status: 429, ok: false, headers: { 'Retry-After': '120' }, text: '' }) })
  await $.command.run({ command: 'wip', args: '' } as never)
  const text = await drawn($)
  expect(seen.fetched).toBe(1)
  expect(text).toContain('Backing off for 120s')
  expect(text).toContain('Two')
  expect(text).toContain('Skipped')
})

// Last on purpose: the back-off window lives in module state and the test clock starts at 0.
test('rate limit: says so, and an immediate second refresh does not call Jira again', async ($, on) => {
  const seen = wire(on, { fetch: () => ({ status: 429, ok: false, headers: { 'retry-after': '120' }, text: '' }) })
  await $.command.run({ command: 'wip', args: '' } as never)
  expect(await drawn($)).toContain('rate limit')
  const n = seen.fetched
  const out = await $.command.run({ command: 'wip', args: 'refresh' } as never)
  expect(seen.fetched).toBe(n)
  expect(JSON.stringify(out)).toContain('slow down')
})

