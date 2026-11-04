// Unit tests for wip-board's pure helpers. Fake data only: example.com addresses and ABC-123 style keys.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig, normalizeSite, buildJql, stripOrderBy, buildBoard, statusSince, changelogPartial, ageLabel, scrub, countLabel, jiraError, b64 } from '../mods/wip-board/hooks/wip.mjs'

const NOW = Date.parse('2026-10-26T12:00:00Z')
const ago = d => new Date(NOW - d * 86400000).toISOString()
const good = {
  site: 'acme.atlassian.net', email: 'qa@example.com',
  boards: [{ name: 'Main', project: 'ABC', statuses: ['To Do', { name: 'Review', limit: 2 }, { name: 'Done soon' }] }],
  waitingLabel: 'waiting-on-me', agingDays: 7,
}
const issue = (key, status, days, extra = {}) => ({
  key,
  fields: { summary: `Summary of ${key}`, status: { name: status }, labels: [], created: ago(60), ...extra },
  changelog: { histories: [{ created: ago(days), items: [{ field: 'status' }] }] },
})

test('site: bare host and full url normalise; non-https, userinfo and junk are refused', () => {
  assert.equal(normalizeSite('acme.atlassian.net'), 'https://acme.atlassian.net')
  assert.equal(normalizeSite('https://acme.atlassian.net/'), 'https://acme.atlassian.net')
  for (const bad of ['http://acme.atlassian.net', 'https://u:pw@evil.example.com', 'https://acme.atlassian.net@evil.example.com', 'a b', '']) {
    assert.equal(normalizeSite(bad), '', bad)
  }
})

test('config: a good one has no problems; refresh is manual by default and floored at 5 minutes', () => {
  const r = normalizeConfig(good)
  assert.deepEqual(r.problems, [])
  assert.equal(r.config.site, 'https://acme.atlassian.net')
  assert.equal(r.config.refreshMinutes, 0)
  assert.equal(normalizeConfig({ ...good, refreshMinutes: 1 }).config.refreshMinutes, 5)
  assert.equal(normalizeConfig({ ...good, refreshMinutes: 10 }).config.refreshMinutes, 10)
  assert.equal(r.config.boards[0].statuses[1].limit, 2)
  assert.equal(r.config.boards[0].statuses[0].limit, null)
})

test('config: empty, placeholder and malformed values give plain problems', () => {
  assert.ok(normalizeConfig({}).problems.length >= 3)
  assert.ok(normalizeConfig(null).problems.length >= 3)
  assert.ok(normalizeConfig({ ...good, site: 'your-site.atlassian.net' }).problems.some(p => /site/.test(p)))
  assert.ok(normalizeConfig({ ...good, email: 'you@example.com' }).problems.some(p => /email/.test(p)))
  assert.ok(normalizeConfig({ ...good, boards: [{ name: 'X', project: 'A B; drop', statuses: ['A'] }] }).problems.some(p => /project key/.test(p)))
  assert.ok(normalizeConfig({ ...good, boards: [{ name: 'X', project: 'ABC', statuses: [] }] }).problems.some(p => /statuses is empty/.test(p)))
})

test('jql: project or custom jql, statuses quoted, ORDER BY stripped', () => {
  const b = normalizeConfig(good).config.boards[0]
  assert.equal(buildJql(b), '(project = ABC) AND status in ("To Do", "Review", "Done soon") ORDER BY created ASC')
  const j = { name: 'J', project: '', jql: 'project in (A, B) ORDER BY rank', statuses: [{ name: 'Say "hi"', limit: null, aging: true }] }
  assert.equal(buildJql(j), '(project in (A, B)) AND status in ("Say \\"hi\\"") ORDER BY created ASC')
})

test('days in status: latest status change wins, created is the fallback', () => {
  assert.equal(statusSince({ fields: { created: ago(3) } }), Date.parse(ago(3)))
  const multi = issue('ABC-1', 'Review', 2)
  multi.changelog.histories.push({ created: ago(9), items: [{ field: 'status' }] }, { created: ago(1), items: [{ field: 'labels' }] })
  assert.equal(statusSince(multi), Date.parse(ago(2)))
})

test('board: counts, over-limit, aging, waiting, empty status, truncation of the list', () => {
  const cfg = normalizeConfig({ ...good, maxItemsPerStatus: 2 }).config
  const issues = [
    issue('ABC-1', 'Review', 10),
    issue('ABC-2', 'Review', 1, { labels: ['Waiting-On-Me'] }),
    issue('ABC-3', 'Review', 3),
    issue('ABC-4', 'To Do', 30),
    issue('ABC-5', 'Elsewhere', 1),
  ]
  const v = buildBoard(cfg.boards[0], issues, cfg, NOW)
  const [todo, review, empty] = v.columns
  assert.equal(v.total, 4)
  assert.equal(review.count, 3)
  assert.equal(review.over, true)
  assert.equal(countLabel(review), '3/2 OVER')
  assert.equal(review.items.length, 2)
  assert.equal(review.more, 1)
  assert.equal(review.items[0].key, 'ABC-1')
  assert.equal(review.items[0].aged, true)
  assert.equal(review.items[0].days, 10)
  assert.equal(todo.count, 1)
  assert.equal(countLabel(todo), '1')
  assert.equal(empty.count, 0)
  assert.equal(empty.over, false)
  assert.deepEqual(v.waiting.map(w => w.key), ['ABC-2'])
  assert.equal(v.waiting[0].status, 'Review')
})

test('aging: false on a status never flags it; exactly at the limit says FULL, not OVER', () => {
  const cfg = normalizeConfig({ ...good, boards: [{ name: 'M', project: 'ABC', statuses: [{ name: 'To Do', aging: false }, { name: 'Review', limit: 1 }] }] }).config
  const v = buildBoard(cfg.boards[0], [issue('ABC-1', 'To Do', 99), issue('ABC-2', 'Review', 0)], cfg, NOW)
  assert.equal(v.columns[0].items[0].aged, false)
  assert.equal(countLabel(v.columns[1]), '1/1 FULL')
  assert.equal(v.columns[1].over, false)
})

test('no waiting label configured: nothing is flagged waiting', () => {
  const cfg = normalizeConfig({ ...good, waitingLabel: '' }).config
  const v = buildBoard(cfg.boards[0], [issue('ABC-1', 'Review', 1, { labels: ['waiting-on-me'] })], cfg, NOW)
  assert.deepEqual(v.waiting, [])
})

test('jira errors are short sentences and never contain request headers or the token', () => {
  const secret = 'FAKE-token-1234'
  for (const s of [400, 401, 403, 429, 500]) {
    const m = jiraError(s, JSON.stringify({ errorMessages: ['The value "X" does not exist for the field status.'] }), 30)
    assert.ok(m.length < 220)
    assert.ok(!m.includes(secret) && !/Basic|Authorization/.test(m))
  }
  assert.match(jiraError(429, '', 30), /30s/)
  assert.match(jiraError(400, '{"errorMessages":["bad status"]}'), /bad status/)
})

test('b64 matches Buffer for ascii and unicode', () => {
  for (const s of ['qa@example.com:fake', 'a', 'ab', 'abc', 'é:ü€😀']) assert.equal(b64(s), Buffer.from(s).toString('base64'))
})

test('ORDER BY is stripped only when it is outside quotes', () => {
  assert.equal(stripOrderBy('project = A ORDER BY rank'), 'project = A')
  assert.equal(stripOrderBy('project = A order   by rank DESC'), 'project = A')
  assert.equal(stripOrderBy('summary ~ "order by me" AND project = A'), 'summary ~ "order by me" AND project = A')
  assert.equal(stripOrderBy("labels = 'order by' ORDER BY created"), "labels = 'order by'")
  assert.equal(stripOrderBy('summary ~ "say \\"order by\\" ok" ORDER BY rank'), 'summary ~ "say \\"order by\\" ok"')
  assert.equal(stripOrderBy('reorder by = 1'), 'reorder by = 1')
  const j = { name: 'J', project: '', jql: 'summary ~ "order by" ORDER BY rank', statuses: [{ name: 'A', limit: null, aging: true }] }
  assert.equal(buildJql(j), '(summary ~ "order by") AND status in ("A") ORDER BY created ASC')
})

test('a first-page-only changelog is "at most N days", never AGED', () => {
  const cfg = normalizeConfig(good).config
  const partial = issue('ABC-1', 'Review', 20)
  partial.changelog.total = 150 // Jira says 150 entries, we hold 1
  assert.equal(changelogPartial(partial), true)
  assert.equal(changelogPartial(issue('ABC-2', 'Review', 20)), false)
  const v = buildBoard(cfg.boards[0], [partial, issue('ABC-3', 'Review', 20)], cfg, NOW)
  const [p, whole] = v.columns[1].items.sort((a, b) => a.key.localeCompare(b.key))
  assert.equal(p.unsure, true)
  assert.equal(p.aged, false)
  assert.equal(ageLabel(p), '≤20d')
  assert.equal(whole.aged, true)
  assert.equal(ageLabel(whole), '20d')
})

test('scrub removes every secret form from a message', () => {
  assert.equal(scrub('echo Basic abcd1234 and fake-secret', ['fake-secret', 'abcd1234']), 'echo Basic [hidden] and [hidden]')
  assert.equal(scrub('nothing here', ['', 'ab']), 'nothing here')
})

test('text from Jira has control characters (terminal escapes) removed before it is drawn', () => {
  const board = { name: 'B', project: 'ABC', jql: '', statuses: [{ name: 'Review', limit: null, aging: true }] }
  const is = issue('ABC-9', 'Review', 2, { summary: 'Hello \u001b[31mred\u001b[0m\u0007 world' })
  const view = buildBoard(board, [is], { waitingLabel: '', agingDays: 7, maxItemsPerStatus: 6 }, NOW)
  assert.equal(view.columns[0].items[0].summary.includes('\u001b'), false)
  assert.equal(view.columns[0].items[0].summary.includes('\u0007'), false)
})
