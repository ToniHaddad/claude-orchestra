// Small Node programs the mod runs as `node -e <script> <args...>`. A hooks
// module has no Node and $.fs writes text only, so folders and binary copies
// go through these. Every path is its own argv entry: no shell ever sees them.

// mkdir <dir>
export const MKDIR = `require('fs').mkdirSync(process.argv[1], { recursive: true })`

// append <file> <text>: creates the folder and the file as needed. One
// appendFileSync per line, so parallel players never lose each other's lines.
export const APPEND = `
const fs = require('fs'), path = require('path')
fs.mkdirSync(path.dirname(process.argv[1]), { recursive: true })
fs.appendFileSync(process.argv[1], process.argv[2])
`

// collect <player> <sinceMs> <stagingDir> <destNoExt>
// Finds the newest image a player made since <sinceMs> (in the staging dir it
// ran in, then the CLI's own image store), copies it to <destNoExt>.<ext>
// without overwriting, and prints the path. Antigravity finishes its image in
// a background agent after the run exits, so it is polled for up to 4 minutes.
export const COLLECT = `
const fs = require('fs'), path = require('path'), os = require('os')
const [player, sinceArg, staging, destNoExt] = process.argv.slice(1)
const since = Number(sinceArg) - 2000
const IMAGE = /\\.(png|jpe?g|webp)$/i
const store = player === 'codex'
  ? path.join(os.homedir(), '.codex', 'generated_images')
  : path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain')
function walk(dir, depth, out) {
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (depth > 0 && !e.name.startsWith('.')) walk(full, depth - 1, out) }
    else if (IMAGE.test(e.name)) {
      const t = fs.statSync(full).mtimeMs
      if (t > since) out.push({ full, t })
    }
  }
}
function newest() {
  for (const [dir, depth] of [[staging, 1], [store, 2]]) {
    const found = []
    walk(dir, depth, found)
    if (found.length) return found.sort((a, b) => b.t - a.t)[0].full
  }
}
const deadline = Date.now() + (player === 'gemini' ? 240000 : 10000)
let src = newest()
while (!src && Date.now() < deadline) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000)
  src = newest()
}
if (!src) { console.error('no new image found in ' + staging + ' or ' + store); process.exit(2) }
fs.mkdirSync(path.dirname(destNoExt), { recursive: true })
const ext = path.extname(src).toLowerCase()
let dest = destNoExt + ext, n = 2
while (fs.existsSync(dest)) dest = destNoExt + '-' + n++ + ext
fs.copyFileSync(src, dest)
console.log(dest)
`

// codex-models: prints the models Codex lists for this account, read from the
// catalogue the Codex CLI caches, as [{ id, label, hint, efforts }].
export const CODEX_MODELS = `
const fs = require('fs'), path = require('path'), os = require('os')
const file = path.join(os.homedir(), '.codex', 'models_cache.json')
const models = JSON.parse(fs.readFileSync(file, 'utf8')).models || []
console.log(JSON.stringify(models.filter(m => m.visibility === 'list').map(m => ({
  id: String(m.slug),
  label: String(m.display_name || m.slug),
  hint: String(m.description || ''),
  efforts: (m.supported_reasoning_levels || []).map(l => String(l.effort)),
}))))
`

// skills <home> <project>: prints the skills installed for this machine and
// project, as [{ name, description, path, plugin? }], path the SKILL.md file.
// It looks in ~/.claude/skills, <project>/.claude/skills and every plugin that
// ~/.claude/plugins/installed_plugins.json lists, a few levels deep, and reads
// each SKILL.md's frontmatter. A folder or file that is missing is skipped.
export const SKILLS = `
const fs = require('fs'), path = require('path')
const [home, project] = process.argv.slice(1)
const found = [], seen = new Set()
function value(lines, key) {
  const i = lines.findIndex(line => line.startsWith(key + ':'))
  if (i < 0) return ''
  let text = lines[i].slice(key.length + 1).trim()
  if (text === '' || text === '>' || text === '|' || text === '>-' || text === '|-') {
    text = ''
    for (const line of lines.slice(i + 1)) {
      if (!/^\\s/.test(line)) break
      text += ' ' + line.trim()
    }
  }
  return text.trim().replace(/^(['"])(.*)\\1$/, '$2')
}
function add(file, plugin) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return }
  const head = /^---\\r?\\n([\\s\\S]*?)\\r?\\n---/.exec(text)
  const lines = head ? head[1].split(/\\r?\\n/) : []
  const name = value(lines, 'name') || path.basename(path.dirname(file))
  const key = (plugin || '') + ':' + name
  if (seen.has(key)) return
  seen.add(key)
  found.push({ name, description: value(lines, 'description').slice(0, 300), path: file, ...(plugin ? { plugin } : {}) })
}
function walk(dir, depth, plugin) {
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  // A folder that holds a SKILL.md is one skill: what is under it is its own.
  if (entries.some(e => e.isFile() && e.name === 'SKILL.md')) return add(path.join(dir, 'SKILL.md'), plugin)
  if (depth === 0) return
  for (const e of entries) {
    // Hidden folders are skipped, but for .claude, where some plugins keep their skills.
    const isSkipped = e.name === 'node_modules' || (e.name.startsWith('.') && e.name !== '.claude')
    if (e.isDirectory() && !isSkipped) walk(path.join(dir, e.name), depth - 1, plugin)
  }
}
walk(path.join(home, '.claude', 'skills'), 4)
if (project) walk(path.join(project, '.claude', 'skills'), 4)
let installed = {}
try { installed = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {} } catch {}
for (const [key, entries] of Object.entries(installed)) {
  for (const entry of [].concat(entries)) {
    if (entry && typeof entry.installPath === 'string') walk(entry.installPath, 6, key.split('@')[0])
  }
}
console.log(JSON.stringify(found))
`

// launch <jobDir> <runnerScript>: starts the runner as a process of its own
// and returns at once. The runner is tied to no call and no session, so no
// time limit of the engine's applies to it and it outlives a lost connection.
export const LAUNCH = `
const { spawn } = require('child_process')
const child = spawn(process.execPath, ['-e', process.argv[2], process.argv[1]], {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
})
child.unref()
`

// runner <jobDir>: runs the job that <jobDir>/job.json describes,
//   { cwd, tries: [argv, ...], stdin?: <file in jobDir>, maxMs }
// trying each argv in turn until one starts. It writes runner.json ({ pid })
// as it starts, the child's output to out.txt and err.txt, and done.json
// ({ exitCode, note, endedAt }), whole, when the child has ended.
// 127: nothing could be started. 124: stopped at maxMs, with all it started.
//
// On Windows a bare program name is looked up on PATH alone. Windows itself
// would start one from the working folder first, and that folder is the
// project a player was sent to work in. A batch shim (npm installs Codex as
// one) runs through the shell by its full path, and only with plain arguments.
export const RUNNER = String.raw`
const { spawn, spawnSync } = require('child_process'), fs = require('fs'), path = require('path')
const dir = process.argv[1]
const at = name => path.join(dir, name)
const isWindows = process.platform === 'win32'
const system = name => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name)
let job
let isEnded = false
function finish(exitCode, note) {
  if (isEnded) return
  isEnded = true
  try {
    fs.writeFileSync(at('done.tmp'), JSON.stringify({ exitCode, note, endedAt: Date.now() }))
    fs.renameSync(at('done.tmp'), at('done.json'))
  } catch {
    // nowhere to say so: the wait script reports a runner that left no result
  }
  process.exit(0)
}
function locate(name) {
  if (!isWindows || /[\\/]/.test(name)) return name
  const endings = path.extname(name) ? [''] : ['.exe', '.com', '.cmd', '.bat']
  for (const folder of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue
    for (const ending of endings) {
      const full = path.join(folder, name + ending)
      try {
        if (fs.statSync(full).isFile()) return full
      } catch {
        // not in this folder
      }
    }
  }
  throw new Error('spawn ' + name + ' ENOENT')
}
function start(argv, stdio) {
  const program = locate(argv[0]), args = argv.slice(1)
  // Its own process group, so that stopping it stops what it started too.
  const options = { cwd: job.cwd, stdio, windowsHide: true, detached: !isWindows }
  if (!isWindows || !/\.(cmd|bat)$/i.test(program)) return spawn(program, args, options)
  if (args.some(arg => !/^[A-Za-z0-9_.,:=\\/-]+$/.test(arg))) throw new Error('an argument of ' + argv[0] + ' cannot pass through the shell')
  return spawn('"' + program + '"', args, { ...options, shell: process.env.ComSpec || system('cmd.exe') })
}
function stop(child) {
  try {
    if (isWindows) spawnSync(system('taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 15000 })
    else process.kill(-child.pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // already gone
    }
  }
}
function attempt(i) {
  const next = error => {
    if (i + 1 < job.tries.length) attempt(i + 1)
    else finish(127, String((error && error.message) || error))
  }
  const opened = []
  const open = (name, flags) => {
    const fd = fs.openSync(at(name), flags)
    opened.push(fd)
    return fd
  }
  let child, failure
  try {
    child = start(job.tries[i], [job.stdin ? open(job.stdin, 'r') : 'ignore', open('out.txt', 'w'), open('err.txt', 'w')])
  } catch (error) {
    failure = error
  }
  // The child holds its own copies now.
  for (const fd of opened) {
    try {
      fs.closeSync(fd)
    } catch {
      // closed already
    }
  }
  if (child === undefined) return next(failure)
  const timer = setTimeout(() => {
    stop(child)
    finish(124, 'stopped after ' + Math.round(job.maxMs / 60000) + ' minutes')
  }, job.maxMs)
  child.on('error', error => {
    clearTimeout(timer)
    // Only a child that never started leaves the next way to try.
    if (child.pid === undefined) next(error)
    else finish(1, String((error && error.message) || error))
  })
  child.on('exit', (code, signal) => {
    if (child.pid !== undefined) finish(code === null ? 1 : code, signal ? 'ended by ' + signal : '')
  })
}
process.on('uncaughtException', error => finish(1, String((error && error.message) || error)))
try {
  job = JSON.parse(fs.readFileSync(at('job.json'), 'utf8'))
  fs.writeFileSync(at('runner.json'), JSON.stringify({ pid: process.pid, startedAt: Date.now() }))
  attempt(0)
} catch (error) {
  finish(127, String((error && error.message) || error))
}
`

// wait <jobDir> <seconds>: returns once the job is no longer running or the
// seconds are up, and prints how it stands: "done", "playing", or "lost" (no
// result and no runner alive to write one: it was stopped, or never started).
export const WAIT = `
const fs = require('fs'), path = require('path')
const at = name => path.join(process.argv[1], name)
const deadline = Date.now() + Number(process.argv[2]) * 1000
function state() {
  if (fs.existsSync(at('done.json'))) return 'done'
  let runner
  try { runner = JSON.parse(fs.readFileSync(at('runner.json'), 'utf8')) } catch {}
  if (runner === undefined) {
    // Not started yet: the runner has half a minute from when the job was written.
    try { return Date.now() - fs.statSync(at('job.json')).mtimeMs < 30000 ? 'playing' : 'lost' } catch { return 'lost' }
  }
  try {
    process.kill(runner.pid, 0)
    return 'playing'
  } catch (error) {
    if (error.code === 'EPERM') return 'playing'
    return fs.existsSync(at('done.json')) ? 'done' : 'lost'
  }
}
let now = state()
while (now === 'playing' && Date.now() < deadline) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
  now = state()
}
console.log(now)
`
