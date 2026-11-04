import { test, expect, mock } from 'claude-code/testing'

declare const setTimeout: (f: (v?: unknown) => void, ms: number) => unknown

const search = (issues: unknown[]) => ({
  status: 200,
  ok: true,
  headers: {},
  text: JSON.stringify({ issues, isLast: true }),
})

test('draws one row per epic with counts, points and teams', async ($, on) => {
  mock.clock(on)
  on('ui.open', async () => ({ value: { isPlaced: true } }) as never)
  let calls = 0
  const mem: Record<string, unknown> = {}
  on('store.get', async (_$, e) => ({ value: mem[(e as { key: string }).key] }) as never)
  on('store.set', async (_$, e) => { const x = e as { key: string; value: unknown }; mem[x.key] = x.value; return { value: undefined } as never })
  on('model.complete', async () => { calls++; return { value: { isAnswered: true, text: JSON.stringify({ status: 'At risk', why: 'Demo risk sentence.', highlights: ['One highlight'], risks: [{ risk: 'Partner dependency', owner: 'platform', ask: 'unblock' }], changed: ['scope grew'], decisions: '', dataQuality: [] }), usage: { input_tokens: 500, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } } as never })
  const CONFIG = JSON.stringify({ siteUrl: 'https://acme.atlassian.net', email: 'qa@example.com', tokenFile: '~/.fake-token', epicJql: 'project = ABC AND issuetype = Epic', storyPointsField: 'customfield_10016' })
  on('env.get', async (_$, e) => ({ value: (e as { name: string }).name === 'HOME' ? '/home/test' : undefined }) as never)
  on('fs.exists', async () => ({ value: true }) as never)
  on('fs.read', async (_$, e) => ({ value: (e as { path: string }).path.endsWith('config.json') ? CONFIG : 'fake-secret\n' }) as never)
  on('http.fetch', async (_$, e) => {
    const url = (e as { url: string }).url
    if (url.includes('parent%20in')) {
      return { value: search([
        { key: 'PIN-1', fields: { parent: { key: 'ABC-1' }, project: { key: 'PIN' }, status: { statusCategory: { key: 'done' } }, customfield_10016: 3 } },
        { key: 'DPL-1', fields: { parent: { key: 'ABC-1' }, project: { key: 'DPL' }, status: { statusCategory: { key: 'indeterminate' } }, customfield_10016: 5 } },
      ]) } as never
    }
    return { value: search([{ key: 'ABC-1', fields: { summary: 'Demo Epic' } }]) } as never
  })

  await $.command.run({ command: 'epics', args: '' } as never)
  const ui = await $.ui.mount({ plugin: 'epic-progress', surface: 'terminal', component: 'Pane', props: {} as never, requestId: 'epic-progress' })
  const text = JSON.stringify(await ui.drawn())
  expect(text).toContain('Demo Epic')
  expect(text).toContain('1 of 2 done')
  expect(text).toContain('3/8 pts')
  expect(text).toContain('PIN 1/1')
  expect(text).toContain('DPL 0/1')
  await new Promise(r => setTimeout(r, 50))
  expect(JSON.stringify(await ui.drawn())).toContain('AT RISK')
  expect(calls).toBe(1)
  await $.command.run({ command: 'epics', args: '' } as never)
  await new Promise(r => setTimeout(r, 50))
  expect(calls).toBe(1)
  await $.command.run({ command: 'epics', args: 'refresh' } as never)
  await new Promise(r => setTimeout(r, 50))
  expect(calls).toBe(2)
})

test('without a config it shows the first-run setup message and never calls Jira', async ($, on) => {
  mock.clock(on)
  on('ui.open', async () => ({ value: { isPlaced: true } }) as never)
  on('env.get', async () => ({ value: '/home/test' }) as never)
  on('fs.exists', async () => ({ value: false }) as never)
  let fetched = 0
  on('http.fetch', async () => { fetched++; return { value: search([]) } as never })

  const out = await $.command.run({ command: 'epics', args: '' } as never)
  expect(JSON.stringify(out)).toContain('/epics setup')
  expect(fetched).toBe(0)
  const ui = await $.ui.mount({ plugin: 'epic-progress', surface: 'terminal', component: 'Pane', props: {} as never, requestId: 'epic-progress' })
  expect(JSON.stringify(await ui.drawn())).toContain('one-time setup')
})

for (const bad of ['http://acme.atlassian.net', 'acme.atlassian.net', 'https://user:pw@evil.example.com', 'https://acme.atlassian.net@evil.example.com']) {
  test(`rejects siteUrl ${bad} with a setup message and never calls Jira`, async ($, on) => {
    mock.clock(on)
    on('ui.open', async () => ({ value: { isPlaced: true } }) as never)
    on('env.get', async () => ({ value: '/home/test' }) as never)
    on('fs.exists', async () => ({ value: true }) as never)
    on('fs.read', async (_$, e) => ({ value: (e as { path: string }).path.endsWith('config.json') ? JSON.stringify({ siteUrl: bad, email: 'qa@example.com', epicJql: 'project = ABC' }) : 'fake-secret\n' }) as never)
    let fetched = 0
    on('http.fetch', async () => { fetched++; return { value: search([]) } as never })

    const out = await $.command.run({ command: 'epics', args: '' } as never)
    expect(fetched).toBe(0)
    const ui = await $.ui.mount({ plugin: 'epic-progress', surface: 'terminal', component: 'Pane', props: {} as never, requestId: 'epic-progress' })
    expect(JSON.stringify(await ui.drawn())).toContain('must start with https://')
    void out
  })
}
