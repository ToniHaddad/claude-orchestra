// Runs the real launcher, runner and wait scripts on this machine:
//   node tests/runner-smoke.cjs [--codex]
// `claude plugin test` fakes them, so this is what shows that a job really
// starts apart from its caller, tries the next command when one is missing,
// is stopped with everything it started, and is reported lost when its runner
// dies. --codex adds one small real Codex call. Prints PASS or FAIL per check.
const fs = require('fs'), os = require('os'), path = require('path')
const { spawnSync } = require('child_process')

const source = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'node-scripts.ts'), 'utf8')
const S = new Function(source.replace(/export const/g, 'const') + '; return { LAUNCH, RUNNER, WAIT }')()
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestra smoke '))
const node = (script, args, env) => spawnSync(process.execPath, ['-e', script, ...args], { encoding: 'utf8', env: env || process.env })
const isWindows = process.platform === 'win32'
let failures = 0
const check = (name, isOk, detail) => {
  if (!isOk) failures++
  console.log((isOk ? 'PASS ' : 'FAIL ') + name + (isOk ? '' : ': ' + detail))
}
const read = (dir, file) => {
  try { return fs.readFileSync(path.join(dir, file), 'utf8').trim() } catch { return '' }
}
function launch(name, job, env) {
  const dir = path.join(base, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'request.md'), job.request || 'hello')
  fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ cwd: dir, maxMs: 60000, ...job }))
  const startedAt = Date.now()
  const run = node(S.LAUNCH, [dir, S.RUNNER], env)
  check(name + ': the launcher returns at once', run.status === 0 && Date.now() - startedAt < 5000, run.stderr)
  return dir
}
const wait = (dir, seconds) => node(S.WAIT, [dir, String(seconds)]).stdout.trim()
const done = dir => JSON.parse(read(dir, 'done.json') || '{}')

const echo = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>setTimeout(()=>console.log('got:'+s.trim()),2500))"
const a = launch('next-try', { tries: [['no-such-program-here', 'x'], [process.execPath, '-e', echo]], stdin: 'request.md' })
check('next-try: still playing after a second', wait(a, 1) === 'playing', wait(a, 0))
check('next-try: done, with stdin read by the second command', wait(a, 20) === 'done' && done(a).exitCode === 0 && read(a, 'out.txt') === 'got:hello', read(a, 'done.json') + read(a, 'out.txt'))

const b = launch('missing', { tries: [['no-such-program-here'], ['nor-this-one']] })
check('missing: exit 127 when nothing starts', wait(b, 20) === 'done' && done(b).exitCode === 127, read(b, 'done.json'))

// The child starts a grandchild that would write a file after the limit.
const late = path.join(base, 'late.txt')
const grand = `setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(late)},'late'),5000)`
const parent = `console.log('partial');require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'inherit'});setTimeout(()=>{},60000)`
const c = launch('limit', { tries: [[process.execPath, '-e', parent]], maxMs: 1500 })
check('limit: exit 124 and the output so far kept', wait(c, 20) === 'done' && done(c).exitCode === 124 && read(c, 'out.txt') === 'partial', read(c, 'done.json'))
spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},6000)'])
check('limit: what the child started was stopped with it', !fs.existsSync(late), 'the grandchild lived on')

const lost = path.join(base, 'lost')
fs.mkdirSync(lost)
fs.writeFileSync(path.join(lost, 'job.json'), '{}')
const gone = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim()
fs.writeFileSync(path.join(lost, 'runner.json'), JSON.stringify({ pid: Number(gone) }))
check('lost: a job whose runner is gone is reported lost', wait(lost, 5) === 'lost', wait(lost, 0))

if (isWindows) {
  // A batch shim on PATH, in a folder with a space; a decoy of the same name
  // in the job's own folder, which Windows itself would start first.
  const shims = path.join(base, 'shim folder')
  fs.mkdirSync(shims)
  fs.writeFileSync(path.join(shims, 'smoketool.cmd'), '@echo off\r\necho real %*\r\n')
  const dir = path.join(base, 'shim')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'smoketool.cmd'), '@echo off\r\necho decoy\r\n')
  fs.writeFileSync(path.join(dir, 'smoketool.exe'), 'not a program')
  const d = launch('shim', { tries: [['smoketool', 'model_x=1']] }, { ...process.env, PATH: shims + path.delimiter + process.env.PATH })
  check('shim: found on PATH, not in the working folder', wait(d, 20) === 'done' && read(d, 'out.txt') === 'real model_x=1', read(d, 'done.json') + read(d, 'out.txt') + read(d, 'err.txt'))
  const e = launch('shim-unsafe', { tries: [['smoketool', 'a & echo injected']] }, { ...process.env, PATH: shims + path.delimiter + process.env.PATH })
  check('shim: an argument the shell would read is refused', wait(e, 20) === 'done' && done(e).exitCode === 127 && !read(e, 'out.txt').includes('injected'), read(e, 'done.json') + read(e, 'out.txt'))
}

if (process.argv.includes('--codex')) {
  const argv = ['codex', 'exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-c', 'model_reasoning_effort=low', '-']
  const f = launch('codex', { tries: [argv], stdin: 'request.md', maxMs: 300000, request: 'Reply with exactly the word PONG and nothing else. Do not read any file.' })
  check('codex: a real call answers through the runner', wait(f, 240) === 'done' && read(f, 'out.txt') === 'PONG', read(f, 'done.json') + read(f, 'err.txt').slice(-300))
}

console.log(failures === 0 ? 'All checks passed.' : failures + ' check(s) failed. Job folders: ' + base)
if (failures === 0) fs.rmSync(base, { recursive: true, force: true })
process.exit(failures === 0 ? 0 : 1)
