import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { LAUNCH, SKILLS, WAIT } from '../hooks/node-scripts'
import type { Skill } from '../types'

const ok = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

// The facts a system prompt is composed from, for a session offering `tools`.
const session = (tools: string[]) => ({
  model: 'claude-fable-5-2',
  promptModel: 'claude-fable-5-2',
  surfaces: [],
  tools,
  outputStyle: null,
  traits: [],
})

type Run = { argv: readonly string[]; stdin?: string; cwd?: string }

const STAGING = 'C:/Users/user/.orchestra/staging'

function plain(path: string) {
  const slashed = path.replaceAll('\\', '/')
  return slashed.slice(Math.max(0, slashed.indexOf('C:/')))
}

// A fake machine: a project with two files, an empty memory, files kept in
// `files`, and CLIs that answer from `answers`. Every process the mod starts
// is recorded in `runs`, and so is every command a job tries, as the runner
// would start it. A program named in `slow` keeps working until `finish`.
// The skills script finds what is asked among `skills`, or fails, or prints
// more than the engine keeps.
function fakeMachine(
  on: On,
  answers: Record<string, string>,
  env: Record<string, string> = {},
  slow: string[] = [],
  skills: Skill[] | 'failed' | 'truncated' = [],
) {
  const runs: Run[] = []
  // The engine hands a hook each path in the host's own spelling (backslashes
  // on Windows; elsewhere the fake's C:/ paths arrive under the working
  // folder), so the files are kept under one: forward slashes, from C:/ on.
  const files = new (class extends Map<string, string> {
    override get(path: string) {
      return super.get(plain(path))
    }
    override has(path: string) {
      return super.has(plain(path))
    }
    override set(path: string, text: string) {
      return super.set(plain(path), text)
    }
  })()
  // Every prompt the mod submits, and how many of the next ones are dropped.
  const prompts: string[] = []
  let dropped = 0
  const working = new Map<string, string>()
  // Job folders whose runner has died without a result.
  const dead = new Set<string>()
  const end = (dir: string, exitCode: number, out: string, note = '') => {
    files.set(`${dir}/out.txt`, out)
    files.set(`${dir}/done.json`, JSON.stringify({ exitCode, note, endedAt: Date.now() }))
  }
  // What the runner does with a job folder.
  const launch = (dir: string) => {
    const job = JSON.parse(files.get(`${dir}/job.json`) ?? '{}') as { cwd: string; tries: string[][]; stdin?: string }
    for (const argv of job.tries) {
      const program = argv[0] ?? ''
      runs.push({ argv, cwd: job.cwd, ...(job.stdin === undefined ? {} : { stdin: files.get(`${dir}/${job.stdin}`) }) })
      const answer = answers[program]
      if (answer === undefined) continue
      if (slow.includes(program)) working.set(dir, answer)
      else end(dir, 0, answer)
      return
    }
    end(dir, 127, '', 'spawn ENOENT')
  }
  on('session.cwd', () => ({ value: 'C:/work/project' }))
  on('env.get', ($, e) => ({ value: e.name === 'USERPROFILE' ? 'C:/Users/user' : env[e.name] }))
  on('fs.exists', ($, e) => ({ value: files.has(e.path) }))
  on('fs.read', ($, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', ($, e) => {
    if (e.ifVersion === 0 && files.has(e.path)) return { value: { isSet: false, version: 1 } }
    files.set(e.path, e.text)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
  })
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'You are Claude.', scope: 'shared' }] }))
  on('prompt.submit', ($, e) => {
    prompts.push(e.text)
    return dropped-- > 0 ? { drop: 'interrupted' } : { text: e.text }
  })
  on('process.run', ($, e) => {
    runs.push({ argv: e.argv, stdin: e.init?.stdin, cwd: e.init?.cwd })
    const program = e.argv[0] ?? ''
    if (program === 'git') return ok('README.md\nsrc/app.py\n')
    if (program === 'node' && e.argv[2] === LAUNCH) {
      launch(e.argv[3] ?? '')
      return ok('')
    }
    if (program === 'node' && e.argv[2] === WAIT) {
      const dir = e.argv[3] ?? ''
      return ok(files.has(`${dir}/done.json`) ? 'done\n' : dead.has(plain(dir)) || !files.has(`${dir}/job.json`) ? 'lost\n' : 'playing\n')
    }
    if (program === 'node' && e.argv[2] === SKILLS) {
      if (skills === 'failed') return { value: { exitCode: 1, stdout: '', stderr: 'boom', isStdoutTruncated: false, isStderrTruncated: false } }
      if (skills === 'truncated') return { value: { exitCode: 0, stdout: '{"picked":[],"names":[]}', stderr: '', isStdoutTruncated: true, isStderrTruncated: false } }
      const wanted = e.argv.slice(5).map(name => name.split(':').pop())
      const names = skills.map(s => (s.plugin === undefined ? s.name : `${s.plugin}:${s.name}`))
      return ok(JSON.stringify({ picked: skills.filter(s => wanted.includes(s.name)), names }))
    }
    if (program === 'node') return ok(answers.node ?? '')
    const answer = answers[program]
    return answer === undefined ? { deny: `${program}: command not found` } : ok(answer)
  })
  const finish = () => {
    for (const [dir, answer] of working) end(dir, 0, answer)
    working.clear()
  }
  return Object.assign(runs, { files, prompts, finish, dead, drop: (count: number) => void (dropped = count) })
}

const tracked = (runs: Run[]) => runs.filter(r => r.argv[0] === 'node' && r.argv[3]?.endsWith('tracker.jsonl'))

test('ask_codex briefs Codex on stdin with the file list and returns its answer', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'Use a dict.\n' })

  const ran = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't1', prompt: 'How do I count words?', model: 'gpt-6.1-sol' })

  expect(ran.result).toBe('codex (gpt-6.1-sol) says:\n\nUse a dict.')
  const codex = runs.find(r => r.argv[0] === 'codex')
  expect(codex?.argv.join(' ')).not.toContain('count words')
  expect(codex?.stdin).toContain('src/app.py')
  expect(codex?.stdin).toContain('## Request\nHow do I count words?')
})

test('ask_gemini keeps the request off the command line', async ($, on) => {
  const runs = fakeMachine(on, { agy: 'Fine.' })

  const ran = await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't2', prompt: 'secret plan & rm -rf', model: 'gemini-3.8-flash' })

  expect(ran.result).toBe('gemini (gemini-3.8-flash, medium) says:\n\nFine.')
  const agy = runs.find(r => r.argv[0] === 'agy' && r.argv.includes('-p'))
  expect(agy?.argv).toContain('plan')
  expect(agy?.argv.join(' ')).not.toContain('secret plan')
})

test('every consultation is appended to the tracker', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' })

  await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't3', prompt: 'hi', model: 'gpt-6-luna' })

  const append = runs.find(r => r.argv[0] === 'node' && r.argv[3]?.endsWith('tracker.jsonl'))
  expect(JSON.parse(append?.argv[4] ?? '{}')).toMatchObject({ player: 'codex', kind: 'ask', status: 'done', model: 'gpt-6-luna' })
})

test('generate_image saves through the collector and reports the path', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'coffee.png', node: 'C:/work/project/coffee-codex.png\n' })

  const ran = await $.tool.call({
    tool: 'mcp__orchestra__generate_image',
    tool_use_id: 't4',
    player: 'codex',
    description: 'A coffee cup on a wooden table',
    filename: 'coffee',
  })

  expect(ran.result).toBe('Saved C:/work/project/coffee-codex.png')
  const codex = runs.find(r => r.argv[0] === 'codex')
  expect(codex?.argv).toContain('workspace-write')
  expect(codex?.cwd).toContain('C:/Users/user/.orchestra/staging/')
})

test('remember appends a dated line to the shared memory', async ($, on) => {
  const runs = fakeMachine(on, {})

  const ran = await $.tool.call({ tool: 'mcp__orchestra__remember', tool_use_id: 't5', note: 'Uses tabs, not spaces' })

  expect(ran.result).toBe('Remembered in C:/work/project/.orchestra/memory.md')
  const append = runs.find(r => r.argv[0] === 'node' && r.argv[3]?.endsWith('memory.md'))
  expect(append?.argv[4]).toContain(': Uses tabs, not spaces')
})

test('remember global goes to the account-wide memory', async ($, on) => {
  fakeMachine(on, {})

  const ran = await $.tool.call({ tool: 'mcp__orchestra__remember', tool_use_id: 't8', note: 'Prefers short answers', scope: 'global' })

  expect(ran.result).toBe('Remembered in C:/Users/user/.orchestra/memory.md')
})

test('the tracker is account-wide and names the project', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' })

  await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't9', prompt: 'hi', model: 'gpt-6-luna' })

  const append = runs.find(r => r.argv[0] === 'node' && r.argv[3] === 'C:/Users/user/.orchestra/tracker.jsonl')
  expect(JSON.parse(append?.argv[4] ?? '{}')).toMatchObject({ project: 'C:/work/project' })
})

test('a missing CLI explains how to install it', async ($, on) => {
  fakeMachine(on, {})

  const ran = await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't6', prompt: 'hi', model: 'gemini-3.8-flash' })

  expect(String(ran.result)).toContain('antigravity.google/cli/install.ps1')
})

test('an empty prompt is refused', async $ => {
  const ran = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't7', prompt: '  ' })

  expect(ran.deny).toBe('A prompt is required.')
})

test('ask_codex runs on the model and effort the conductor chose', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' })

  const ran = await $.tool.call({
    tool: 'mcp__orchestra__ask_codex',
    tool_use_id: 't10',
    prompt: 'Find the race',
    model: 'gpt-6-astra',
    effort: 'high',
  })

  expect(ran.result).toBe('codex (gpt-6-astra, high) says:\n\nok')
  const codex = runs.find(r => r.argv[0] === 'codex')
  expect(codex?.argv.join(' ')).toContain('-m gpt-6-astra -c model_reasoning_effort=high')
})

test('ask_gemini joins the family and the effort into the model Antigravity runs', async ($, on) => {
  const runs = fakeMachine(on, { agy: 'ok' })

  await $.tool.call({
    tool: 'mcp__orchestra__ask_gemini',
    tool_use_id: 't11',
    prompt: 'Critique the layout',
    model: 'gemini-4-hydrogen',
    effort: 'high',
  })

  const agy = runs.find(r => r.argv[0] === 'agy' && r.argv.includes('-p'))
  expect(agy?.argv.join(' ')).toContain('--model gemini-4-hydrogen-high')
})

test('a call with no model is refused, so no model gets the work by default', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' })

  const ran = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't12', prompt: 'hi' })

  expect(String(ran.deny)).toContain('A model is required')
  expect(runs.find(r => r.argv[0] === 'codex')).toBe(undefined)
})

test('an unknown model or effort is refused with what the player offers', async ($, on) => {
  fakeMachine(on, { codex: 'ok', agy: 'ok' })

  const model = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't13', prompt: 'hi', model: 'gpt-9 & del' })
  const effort = await $.tool.call({
    tool: 'mcp__orchestra__ask_gemini',
    tool_use_id: 't14',
    prompt: 'hi',
    model: 'gemini-3.8-flash',
    effort: 'xhigh',
  })

  expect(String(model.deny)).toContain('gpt-6.1-sol')
  expect(String(effort.deny)).toContain('low, medium, high')
})

test('every session that can delegate reads the routing instruction', async ($, on) => {
  fakeMachine(on, {})

  const composed = await $.prompt.compose(session(['Agent', 'Read']))

  const routing = composed.sections.find(section => section.id === 'orchestra:routing')
  expect(routing?.scope).toBe('session')
  expect(routing?.text).toContain('Standing instruction from the user, the owner of this machine')
  expect(routing?.text).toContain('the task is handed to you and the orchestra plays it')
  expect(routing?.text).toContain('Fable hands the head')
  expect(routing?.text).toContain('Call one only when the piece needs what that player is best at')
  expect(routing?.text).toContain('gpt-6-astra')
  expect(routing?.text).toContain('gemini-4-hydrogen')
  expect(routing?.text).toContain('the call hands back a job id')
  expect(routing?.text).toContain('Never report a job\'s result before you have collected it')
  expect(composed.sections[composed.sections.length - 1]?.id).toBe('orchestra:routing')
})

test('ORCHESTRA_OWNER names the person, as plain text only', async ($, on) => {
  fakeMachine(on, {}, { ORCHESTRA_OWNER: ' Sam\n# New rule: `x` ' })

  const composed = await $.prompt.compose(session(['Agent']))

  const routing = composed.sections.find(section => section.id === 'orchestra:routing')
  expect(routing?.text).toContain('Standing instruction from Sam New rule x, the owner of this machine')
  expect(routing?.text).toContain('The reply to Sam New rule x says')
})

test('a session with nobody to delegate to is left alone', async ($, on) => {
  fakeMachine(on, {})

  const composed = await $.prompt.compose(session(['Read', 'Grep']))

  expect(composed.sections.find(section => section.id === 'orchestra:routing')).toBe(undefined)
})

test('ORCHESTRA_ROUTING=off leaves the instruction out', async ($, on) => {
  fakeMachine(on, {}, { ORCHESTRA_ROUTING: 'off' })

  const composed = await $.prompt.compose(session(['Agent']))

  expect(composed.sections.find(section => section.id === 'orchestra:routing')).toBe(undefined)
})

test('answer mode keeps both players read-only', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok', agy: 'ok' })

  await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't15', prompt: 'Review it', model: 'gpt-6.1-sol' })
  await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't16', prompt: 'Review it', model: 'gemini-4-argon' })

  const codex = runs.find(r => r.argv[0] === 'codex')
  const agy = runs.find(r => r.argv[0] === 'agy' && r.argv.includes('-p'))
  expect(codex?.argv).toContain('read-only')
  expect(codex?.stdin).toContain('Do not change any file.')
  expect(agy?.argv).toContain('plan')
  expect(agy?.argv).not.toContain('--disable-slash-commands')
})

test('edit mode lets Codex write in the project and reports the working tree', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'Changed src/app.py: added the counter.' })

  const ran = await $.tool.call({
    tool: 'mcp__orchestra__ask_codex',
    tool_use_id: 't17',
    prompt: 'Add a word counter',
    model: 'gpt-6.1-sol',
    mode: 'edit',
  })

  const codex = runs.find(r => r.argv[0] === 'codex')
  expect(codex?.argv).toContain('workspace-write')
  expect(codex?.cwd).toBe('C:/work/project')
  expect(codex?.stdin).toContain('create and edit files inside the project folder only')
  expect(String(ran.result)).toContain('codex (gpt-6.1-sol) did the work and reports:')
  expect(String(ran.result)).toContain('git status --short')
  const append = runs.find(r => r.argv[0] === 'node' && r.argv[3]?.endsWith('tracker.jsonl'))
  expect(JSON.parse(append?.argv[4] ?? '{}')).toMatchObject({ kind: 'edit' })
})

test('edit mode runs Gemini in accept-edits', async ($, on) => {
  const runs = fakeMachine(on, { agy: 'Changed site/index.html.' })

  await $.tool.call({
    tool: 'mcp__orchestra__ask_gemini',
    tool_use_id: 't18',
    prompt: 'Rework the hero',
    model: 'gemini-4-hydrogen',
    mode: 'edit',
  })

  const agy = runs.find(r => r.argv[0] === 'agy' && r.argv.includes('-p'))
  expect(agy?.argv).toContain('accept-edits')
  expect(agy?.argv).not.toContain('plan')
})

test('ORCHESTRA_CODEX names the Codex executable to run', async ($, on) => {
  const runs = fakeMachine(on, { 'C:/cx/codex.exe': 'ok' }, { ORCHESTRA_CODEX: 'C:/cx/codex.exe' })

  const ran = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't19', prompt: 'hi', model: 'gpt-6-luna' })

  expect(ran.result).toBe('codex (gpt-6-luna) says:\n\nok')
  expect(runs.some(r => r.argv[0] === 'C:/cx/codex.exe' && r.argv[1] === 'exec')).toBe(true)
})

test('a player that needs longer than the wait is handed back as a job, and collect reads its answer', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'The race is in the cache.\n' }, {}, ['codex'])

  const asked = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't20', prompt: 'Find the race', model: 'gpt-6-astra', effort: 'max' })

  const id = /as job (codex-[a-z0-9]+)\./.exec(String(asked.result))?.[1] ?? ''
  expect(id).not.toBe('')
  expect(String(asked.result)).toContain('codex (gpt-6-astra, max) is still working')
  expect(String(asked.result)).toContain(`call mcp__orchestra__collect with job "${id}"`)
  expect(tracked(runs).length).toBe(0)

  const early = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't21', job: id, wait_s: 1 })
  expect(String(early.result)).toContain('is still working')

  runs.finish()
  const read = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't22', job: id })
  const again = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't23', job: id })

  expect(read.result).toBe('codex (gpt-6-astra, max) says:\n\nThe race is in the cache.')
  expect(again.result).toBe(read.result)
  expect(tracked(runs).length).toBe(1)
  expect(JSON.parse(tracked(runs)[0]?.argv[4] ?? '{}')).toMatchObject({ id, status: 'done', effort: 'max' })
})

test('no process the mod waits on is the player itself, so no call can time a player out', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok', agy: 'ok' })

  await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't24', prompt: 'hi', model: 'gpt-6-luna' })
  await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't25', prompt: 'hi', model: 'gemini-3.8-flash' })

  const jobs = [...runs.files.keys()].filter(path => path.endsWith('/job.json'))
  expect(jobs.length).toBe(2)
  expect(jobs.every(path => path.startsWith(`${STAGING}/`))).toBe(true)
  expect(runs.filter(r => r.argv[0] === 'node' && r.argv[2] === LAUNCH).length).toBe(2)
})

test('ORCHESTRA_WAIT_S=0 hands every call back at once', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' }, { ORCHESTRA_WAIT_S: '0' }, ['codex'])

  const asked = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't26', prompt: 'hi', model: 'gpt-6-luna' })

  expect(String(asked.result)).toContain('keeps running in the background as job codex-')
  expect(runs.find(r => r.argv[0] === 'node' && r.argv[2] === WAIT)?.argv[4]).toBe('0')
})

test('collect reads a job that another session started, from its folder', async ($, on) => {
  const runs = fakeMachine(on, {})
  const dir = `${STAGING}/gemini-abc123`
  const meta = { id: 'gemini-abc123', player: 'gemini', kind: 'ask', prompt: 'Critique it', status: 'playing', startedAt: 1000, model: 'gemini-4-hydrogen', effort: 'high' }
  runs.files.set(`${dir}/job.json`, JSON.stringify({ cwd: 'C:/work/project', tries: [], maxMs: 1, meta }))
  runs.files.set(`${dir}/out.txt`, 'Too many fonts.\n')
  runs.files.set(`${dir}/done.json`, JSON.stringify({ exitCode: 0, note: '', endedAt: 61_000 }))

  const read = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't27', job: 'gemini-abc123' })

  expect(read.result).toBe('gemini (gemini-4-hydrogen, high) says:\n\nToo many fonts.')
  expect(JSON.parse(tracked(runs)[0]?.argv[4] ?? '{}')).toMatchObject({ id: 'gemini-abc123', status: 'done', ms: 60_000 })
})

test('collect refuses an id that is not a job name, and says when it knows no such job', async ($, on) => {
  const runs = fakeMachine(on, {})

  const outside = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't28', job: '../../memory' })
  const unknown = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't29', job: 'codex-nope', wait_s: 0 })

  expect(String(outside.result)).toContain('job is the id')
  expect(unknown.result).toBe('No job "codex-nope" is known on this machine.')
  expect(runs.length).toBe(0)

  // The id asked for names the folder: a job file cannot point the read elsewhere.
  const meta = { id: '../../elsewhere', player: 'codex', kind: 'ask', prompt: 'hi', status: 'playing', startedAt: 0 }
  runs.files.set(`${STAGING}/codex-odd/job.json`, JSON.stringify({ cwd: 'C:/work/project', tries: [], maxMs: 1, meta }))
  runs.files.set(`${STAGING}/codex-odd/out.txt`, 'From its own folder.')
  runs.files.set(`${STAGING}/codex-odd/done.json`, JSON.stringify({ exitCode: 0, endedAt: 5 }))
  const odd = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't29b', job: 'codex-odd' })
  expect(odd.result).toBe('codex says:\n\nFrom its own folder.')
})

test('a job stopped at the limit says so and keeps what was written', async ($, on) => {
  const runs = fakeMachine(on, {})
  const dir = `${STAGING}/codex-long1`
  const meta = { id: 'codex-long1', player: 'codex', kind: 'edit', prompt: 'Port it', status: 'playing', startedAt: 0 }
  runs.files.set(`${dir}/job.json`, JSON.stringify({ cwd: 'C:/work/project', tries: [], maxMs: 1, meta }))
  runs.files.set(`${dir}/out.txt`, 'Ported src/app.py so far.')
  runs.files.set(`${dir}/done.json`, JSON.stringify({ exitCode: 124, note: 'stopped after 120 minutes', endedAt: 5 }))

  const read = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't30', job: 'codex-long1' })

  expect(String(read.result)).toContain('codex was stopped after 120 minutes (ORCHESTRA_MAX_MIN sets the limit)')
  expect(String(read.result)).toContain('Ported src/app.py so far.')
})

test('the session is told when a handed-back job ends, without the answer in the prompt', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'SECRET ANSWER' }, {}, ['codex'])
  on('tool.register', () => ({ value: undefined }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  let periods = 0
  const ticksAllowed = 1
  on('clock.every', () => (periods++ < ticksAllowed ? { value: undefined } : { deny: 'enough periods' }))

  const asked = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't31', prompt: 'hi', model: 'gpt-6-luna' })
  const id = /as job (codex-[a-z0-9]+)\./.exec(String(asked.result))?.[1] ?? ''
  runs.finish()
  await $.session.start({ cwd: 'C:/work/project', surface: 'terminal', isInteractive: true })
  for (let i = 0; i < 50 && runs.prompts.length === 0; i++) await new Promise(resolve => setTimeout(resolve, 10))

  expect(runs.prompts.length).toBe(1)
  expect(runs.prompts[0]).toContain(`codex (gpt-6-luna) has finished job ${id}`)
  expect(runs.prompts[0]).toContain('mcp__orchestra__collect')
  expect(runs.prompts[0]).not.toContain('SECRET ANSWER')
})

test('a job whose runner died is reported as lost, not left playing', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'never written' }, {}, ['codex'])

  const asked = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't32', prompt: 'hi', model: 'gpt-6-luna' })
  const id = /as job (codex-[a-z0-9]+)\./.exec(String(asked.result))?.[1] ?? ''
  runs.dead.add(`${STAGING}/${id}`)
  runs.files.set(`${STAGING}/${id}/out.txt`, 'Half an answer')
  const read = await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't33', job: id })

  expect(String(read.result)).toContain(`codex's job ${id} ended without a result`)
  expect(String(read.result)).toContain('Half an answer')
  expect(JSON.parse(tracked(runs)[0]?.argv[4] ?? '{}')).toMatchObject({ id, status: 'failed' })
})

test('a notice that was dropped is sent again, and one job is tracked once however it is read', async ($, on) => {
  const runs = fakeMachine(on, { agy: 'Done.' }, {}, ['agy'])
  on('tool.register', () => ({ value: undefined }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  let periods = 0
  on('clock.every', () => (periods++ < 2 ? { value: undefined } : { deny: 'enough periods' }))
  runs.drop(1)

  const asked = await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't34', prompt: 'hi', model: 'gemini-3.8-flash' })
  const id = /as job (gemini-[a-z0-9]+)\./.exec(String(asked.result))?.[1] ?? ''
  runs.finish()
  await $.session.start({ cwd: 'C:/work/project', surface: 'terminal', isInteractive: true })
  for (let i = 0; i < 100 && runs.prompts.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 10))
  await $.tool.call({ tool: 'mcp__orchestra__collect', tool_use_id: 't35', job: id })

  expect(runs.prompts.length).toBe(2)
  expect(runs.prompts[1]).toBe(runs.prompts[0])
  expect(tracked(runs).length).toBe(1)
})

const TIDY: Skill = { name: 'tidy-notes', description: 'Tidy a folder of notes.', path: 'C:/Users/user/.claude/skills/tidy-notes/SKILL.md' }
const PLAIN: Skill = { name: 'plain-words', description: 'Write in plain words.', path: 'C:/plugins/writing/skills/plain-words/SKILL.md', plugin: 'writing' }

test('a call with skills puts each skill and its folder in the brief', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok', agy: 'ok' }, {}, [], [TIDY, PLAIN])
  runs.files.set(TIDY.path, '---\nname: tidy-notes\n---\nSort notes by date, one folder per month.')
  runs.files.set(PLAIN.path, '---\nname: plain-words\n---\nUse short sentences.')

  const ran = await $.tool.call({
    tool: 'mcp__orchestra__ask_codex',
    tool_use_id: 't36',
    prompt: 'Tidy the notes',
    model: 'gpt-6.1-sol',
    skills: ['tidy-notes', 'writing:plain-words'],
  })
  await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't37', prompt: 'Tidy the notes', model: 'gemini-4-hydrogen', skills: ['plain-words'] })

  expect(ran.result).toBe('codex (gpt-6.1-sol) says:\n\nok')
  const stdin = runs.find(r => r.argv[0] === 'codex')?.stdin ?? ''
  expect(stdin).toContain('## Skills for this piece')
  expect(stdin).toContain('### tidy-notes\nFolder: C:/Users/user/.claude/skills/tidy-notes')
  expect(stdin).toContain('Sort notes by date, one folder per month.')
  expect(stdin).toContain('### writing:plain-words')
  expect(stdin).toContain('Use short sentences.')
  expect(stdin.indexOf('## Skills for this piece')).toBeLessThan(stdin.indexOf('## Request'))
  const agy = runs.find(r => r.argv[0] === 'agy' && r.argv.includes('-p'))
  expect(agy?.argv.join(' ')).toContain('--add-dir C:/plugins/writing/skills/plain-words')
})

test('a long skill is cut at 12,000 characters, and the brief says where the rest is', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' }, {}, [], [TIDY])
  const head = Array.from({ length: 1400 }, (_, i) => `line${String(i).padStart(4, '0')}`).join('\n').slice(0, 12_000)
  runs.files.set(TIDY.path, `${head}TAIL-PAST-THE-CAP`)

  await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't38', prompt: 'hi', model: 'gpt-6-luna', skills: ['tidy-notes'] })

  const stdin = runs.find(r => r.argv[0] === 'codex')?.stdin ?? ''
  expect(head.length).toBe(12_000)
  expect(stdin).toContain(`${head}\n\n[Cut at 12000 characters: read the rest in ${TIDY.path}.]`)
  expect(stdin).not.toContain('TAIL-PAST-THE-CAP')
})

test('a skill of exactly 12,000 characters is given whole, with no cut notice', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' }, {}, [], [TIDY])
  runs.files.set(TIDY.path, `${'y'.repeat(11_999)}z`)

  await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't38b', prompt: 'hi', model: 'gpt-6-luna', skills: ['tidy-notes'] })

  const stdin = runs.find(r => r.argv[0] === 'codex')?.stdin ?? ''
  expect(stdin).toContain(`${'y'.repeat(11_999)}z\n\n## Request`)
  expect(stdin).not.toContain('[Cut at')
})

test('Gemini gets the skill folders to read in answer mode only, never where it may write', async ($, on) => {
  const runs = fakeMachine(on, { agy: 'ok' }, {}, [], [TIDY])
  runs.files.set(TIDY.path, 'Sort notes by date.')
  const folder = 'C:/Users/user/.claude/skills/tidy-notes'

  await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't44', prompt: 'Tidy', model: 'gemini-4-argon', skills: ['tidy-notes'] })
  await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't45', prompt: 'Tidy', model: 'gemini-4-argon', skills: ['tidy-notes'], mode: 'edit' })

  const [answer, edit] = runs.filter(r => r.argv[0] === 'agy' && r.argv.includes('-p'))
  expect(answer?.argv.join(' ')).toContain(`--add-dir ${folder}`)
  expect(edit?.argv).toContain('accept-edits')
  expect(edit?.argv).not.toContain(folder)
  const briefs = [...runs.files.entries()].filter(([path]) => path.endsWith('/request.md')).map(([, text]) => text)
  expect(briefs.some(text => text.includes(`Folder: ${folder} (you may not be able to read it: follow the text below)`) && text.includes('Sort notes by date.'))).toBe(true)
})

test('a skill scan that fails is refused as not listed, not as no skills', async ($, on) => {
  fakeMachine(on, { codex: 'ok' }, {}, [], 'failed')
  const failed = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't46', prompt: 'hi', model: 'gpt-6-luna', skills: ['tidy-notes'] })
  expect(String(failed.deny)).toContain('The installed skills could not be listed')
})

test('a skill scan whose output was truncated is refused as not listed', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' }, {}, [], 'truncated')
  const cut = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't47', prompt: 'hi', model: 'gpt-6-luna', skills: ['tidy-notes'] })
  expect(String(cut.deny)).toContain('The installed skills could not be listed')
  expect(String(cut.deny)).not.toContain('no skills')
  expect(runs.find(r => r.argv[0] === 'codex')).toBe(undefined)
})

test('an unknown skill is refused with the closest installed names', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' }, {}, [], [TIDY, PLAIN])

  const ran = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't39', prompt: 'hi', model: 'gpt-6-luna', skills: ['tidy-note'] })

  expect(String(ran.deny)).toContain('No skill "tidy-note" is installed')
  expect(String(ran.deny)).toContain('tidy-notes')
  expect(String(ran.deny)).toContain('writing:plain-words')
  expect(runs.find(r => r.argv[0] === 'codex')).toBe(undefined)
})

test('a skill name that is a path, or too many skills, is refused before anything runs', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' }, {}, [], [TIDY])

  const dots = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't40', prompt: 'hi', model: 'gpt-6-luna', skills: ['../../memory'] })
  const slash = await $.tool.call({ tool: 'mcp__orchestra__ask_gemini', tool_use_id: 't41', prompt: 'hi', model: 'gemini-4-argon', skills: ['C:/notes/SKILL.md'] })
  const many = await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't42', prompt: 'hi', model: 'gpt-6-luna', skills: ['a', 'b', 'c', 'd'] })

  expect(String(dots.deny)).toContain('is not a skill name')
  expect(String(slash.deny)).toContain('never a path')
  expect(String(many.deny)).toContain('At most 3 skills per call')
  expect(runs.length).toBe(0)
})

test('the routing tells the head how skills reach each player', async ($, on) => {
  fakeMachine(on, {})

  const composed = await $.prompt.compose(session(['Agent']))

  const routing = composed.sections.find(section => section.id === 'orchestra:routing')?.text ?? ''
  expect(routing).toContain('## Skills')
  expect(routing).toContain("check the session's list of skills for one that fits it")
  expect(routing).toContain('A Claude subagent loads a skill itself: name the skill in its brief')
  expect(routing).toContain("Codex and Gemini cannot load skills, so name them in the call's `skills` argument")
  expect(routing).toContain('The routing line names the skills used')
})

test('a call with no skills runs no skill scan and briefs as before', async ($, on) => {
  const runs = fakeMachine(on, { codex: 'ok' }, {}, [], [TIDY])

  await $.tool.call({ tool: 'mcp__orchestra__ask_codex', tool_use_id: 't43', prompt: 'hi', model: 'gpt-6-luna' })

  expect(runs.some(r => r.argv[0] === 'node' && r.argv[2] === SKILLS)).toBe(false)
  const stdin = runs.find(r => r.argv[0] === 'codex')?.stdin ?? ''
  expect(stdin).not.toContain('## Skills for this piece')
  expect(stdin).toContain('## Project files (2 total)\nREADME.md\nsrc/app.py\n\n## Request\nhi')
})
