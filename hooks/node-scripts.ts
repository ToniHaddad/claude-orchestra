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

// value(lines, key): one key of a SKILL.md's frontmatter, given its lines.
// Shared by the scripts that read skills, so they read a name the same way.
const FRONTMATTER = String.raw`
function value(lines, key) {
  const i = lines.findIndex(line => line.startsWith(key + ':'))
  if (i < 0) return ''
  let text = lines[i].slice(key.length + 1).trim()
  // A block scalar: > or |, with an optional chomping sign and indent digit.
  if (text === '' || /^[>|][+-]?[0-9]?[+-]?$/.test(text)) {
    const parts = []
    for (const line of lines.slice(i + 1)) {
      if (line.trim() !== '' && !/^\s/.test(line)) break
      parts.push(line.trim())
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim()
  }
  const quoted = /^(['"])(.*?)\1(\s+#.*)?$/.exec(text)
  if (quoted) return quoted[2]
  return text.replace(/\s+#.*$/, '').trim()
}
function frontmatter(file) {
  let text = ''
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '') } catch { return null }
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  return head ? head[1].split(/\r?\n/) : []
}
`

// skills <home> <project> <name...>: finds the installed skills a call asked
// for by name (`name` or `plugin:name`), and prints
//   { picked: [{ name, description, path, plugin? }], names: [label, ...] }
// picked: every installed skill whose name is one of the bare names asked
// (path its SKILL.md, plugin the plugin that ships it); names: the label of
// every installed skill (`plugin:name` or `name`), for the closest names when
// one is unknown. It looks in <project>/.claude/skills, then ~/.claude/skills
// (so a project's skill wins over the home folder's of the same name), then
// every plugin that ~/.claude/plugins/installed_plugins.json lists for the
// whole account or for this project, a few levels deep, and reads each
// SKILL.md's frontmatter. A folder or file that is missing is skipped.
export const SKILLS = String.raw`
const fs = require('fs'), path = require('path')
const [home, project, ...asked] = process.argv.slice(1)
const wanted = new Set(asked.map(name => name.split(':').pop()))
const picked = [], names = [], seen = new Set()
const same = (a, b) => path.resolve(a).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === path.resolve(b).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
${FRONTMATTER}
function add(file, plugin) {
  const lines = frontmatter(file)
  if (lines === null) return
  const name = value(lines, 'name') || path.basename(path.dirname(file))
  const label = plugin ? plugin + ':' + name : name
  if (seen.has(label)) return
  seen.add(label)
  names.push(label)
  if (wanted.has(name)) picked.push({ name, description: value(lines, 'description').slice(0, 300), path: file, ...(plugin ? { plugin } : {}) })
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
if (project) walk(path.join(project, '.claude', 'skills'), 4)
walk(path.join(home, '.claude', 'skills'), 4)
let installed = {}
try { installed = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8')).plugins || {} } catch {}
for (const [key, entries] of Object.entries(installed)) {
  for (const entry of [].concat(entries)) {
    if (!entry || typeof entry.installPath !== 'string') continue
    // One installed for the whole account (an entry with no scope is from before
    // scopes, so it is too), or for this project only.
    const isAccountWide = entry.scope === undefined || entry.scope === 'user'
    if (!isAccountWide && !(project && typeof entry.projectPath === 'string' && same(entry.projectPath, project))) continue
    walk(entry.installPath, 6, key.split('@')[0])
  }
}
console.log(JSON.stringify({ picked, names }))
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

// skill-search <query> <limit>: asks the public skills catalogue (skills.sh)
// and prints { skills: [{ id, source, skillId, name, installs }] }, or
// { error } when it cannot be reached or answers with something else. What it
// prints is third-party text: the mod checks every field before it uses one.
// Strings are cut short here only so that the output stays small.
export const SKILL_SEARCH = `
const [query, limit] = process.argv.slice(1)
const url = 'https://skills.sh/api/search?q=' + encodeURIComponent(query) + '&limit=' + encodeURIComponent(limit)
const field = v => (typeof v === 'string' ? v.slice(0, 300) : typeof v === 'number' ? v : null)
fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
  .then(async response => {
    if (!response.ok) throw new Error('the catalogue answered HTTP ' + response.status)
    const body = await response.json()
    if (!body || !Array.isArray(body.skills)) throw new Error('the catalogue answered without a list of skills')
    const skills = body.skills.slice(0, 50).map(s => (s && typeof s === 'object' ? s : {}))
    console.log(JSON.stringify({ skills: skills.map(s => ({ id: field(s.id), source: field(s.source), skillId: field(s.skillId), name: field(s.name), installs: field(s.installs) })) }))
  })
  .catch(error => console.log(JSON.stringify({ error: String((error && error.message) || error).slice(0, 300) })))
`

// skill-fetch <cloneUrl> <skill> <destRoot> <workDir>: installs one skill from
// a repository. It clones the repository's last commit into <workDir>, finds
// the one folder that holds the skill (its SKILL.md's frontmatter `name` is
// the skill, or, when the frontmatter names none, the folder's own name is),
// and copies that folder to <destRoot>/<skill>, regular files and folders
// only. Prints
//   { path, folder, commit, files, hasScripts, scriptCount, scripts: [...], skippedLinks }
// where scripts are the first 20 files that are not markdown, or { error } (exit 1).
//
// The URL it is given is the one it clones, and nothing it inherits changes
// that or what runs:
// - git runs without the person's own configuration (GIT_CONFIG_GLOBAL is the
//   null device, and configuration passed through the environment is dropped),
//   so no `insteadOf` rule rewrites the URL. The system's stays: Git for
//   Windows needs it for TLS.
// - A redirect is refused, so a repository moved away from a trusted owner,
//   which still answers at the old address, does not install.
// - Every git runs in <workDir>, a folder this script made: Windows looks for
//   a bare program name in the working folder first.
// - Links never come along: the checkout writes every link as a plain file,
//   and git's own index names which entries were links (mode 120000), so they
//   are left out whatever the checkout made of them.
// - It never overwrites, and never leaves half a skill: the copy is made in a
//   hidden folder beside the destination (the skills scan skips hidden
//   folders) and renamed into place only once it is whole and the
//   destination is still free. The clone is removed afterwards.
export const SKILL_FETCH = String.raw`
const fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process')
const [url, skill, destRoot, work] = process.argv.slice(1)
const dest = path.join(destRoot, skill)
const clone = path.join(work, 'repo')
const partialPrefix = '.' + skill + '.partial-'
const partial = path.join(destRoot, partialPrefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8))
const tidy = () => {
  try { fs.rmSync(partial, { recursive: true, force: true, maxRetries: 3 }) } catch {}
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 }) } catch {}
}
const fail = error => {
  tidy()
  console.log(JSON.stringify({ error }))
  process.exit(1)
}
${FRONTMATTER}
// Half-made copies of this skill that an earlier run left behind, an hour old or more.
try {
  for (const e of fs.readdirSync(destRoot, { withFileTypes: true })) {
    if (!e.name.startsWith(partialPrefix)) continue
    const old = path.join(destRoot, e.name)
    try { if (Date.now() - fs.lstatSync(old).mtimeMs > 3600000) fs.rmSync(old, { recursive: true, force: true, maxRetries: 3 }) } catch {}
  }
} catch {}
if (fs.existsSync(dest)) fail(dest + ' already exists: the orchestra never overwrites an installed skill.')
try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 }) } catch {}
fs.mkdirSync(work, { recursive: true })
// Git for Windows cannot open os.devNull's spelling (\\.\nul) as a file, but reads plain nul.
const none = process.platform === 'win32' ? 'nul' : os.devNull
const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_GLOBAL: none }
for (const key of Object.keys(env)) if (/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+|PARAMETERS)$/i.test(key)) delete env[key]
const git = args => spawnSync('git', args, { cwd: work, env, encoding: 'utf8', windowsHide: true, timeout: 240000, maxBuffer: 64 * 1024 * 1024 })
const cloned = git(['-c', 'http.followRedirects=false', '-c', 'core.symlinks=false', 'clone', '--depth', '1', '--quiet', '--', url, clone])
if (cloned.error || cloned.status !== 0) {
  const said = String((cloned.error && cloned.error.message) || cloned.stderr || '').trim()
  const moved = /redirect/i.test(said) ? 'the repository answers with a redirect (it may have moved to another owner), and redirects are refused: ' : ''
  fail('git clone failed: ' + moved + said.slice(-300))
}
const commit = String(git(['-C', clone, 'rev-parse', 'HEAD']).stdout || '').trim()
const found = []
function walk(dir, depth) {
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  if (entries.some(e => e.isFile() && e.name === 'SKILL.md')) {
    const named = value(frontmatter(path.join(dir, 'SKILL.md')) || [], 'name')
    if (named !== '' ? named === skill : path.basename(dir) === skill) found.push(dir)
    return
  }
  if (depth === 0) return
  for (const e of entries) if (e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules') walk(path.join(dir, e.name), depth - 1)
}
walk(clone, 6)
const inRepo = file => path.relative(clone, file).replace(/\\/g, '/') || '.'
if (found.length === 0) fail('the repository has no skill "' + skill + '".')
if (found.length > 1) fail('more than one folder holds a skill "' + skill + '": ' + found.map(inRepo).join(', '))
const folder = inRepo(found[0])
// What git itself records as a link, whatever the checkout wrote for it.
const listed = git(['-C', clone, 'ls-files', '-s', '-z', '--', folder])
if (listed.status !== 0) fail('git could not list the skill folder: ' + String(listed.stderr || '').trim().slice(-300))
const links = new Set(String(listed.stdout).split('\0').filter(entry => entry.startsWith('120000 ')).map(entry => entry.slice(entry.indexOf('\t') + 1)))
if (links.has((folder === '.' ? '' : folder + '/') + 'SKILL.md')) fail('the skill\'s SKILL.md is a link, which is never installed.')
let files = 0, skippedLinks = 0
const scripts = []
function copy(from, to) {
  fs.mkdirSync(to)
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name)
    if (e.isSymbolicLink() || links.has(inRepo(a))) skippedLinks++
    else if (e.isDirectory()) { if (e.name !== '.git' && e.name !== 'node_modules') copy(a, b) }
    else if (e.isFile()) {
      fs.copyFileSync(a, b, fs.constants.COPYFILE_EXCL)
      files++
      if (!/\.(md|markdown)$/i.test(e.name)) scripts.push(path.relative(partial, b).replace(/\\/g, '/'))
    }
  }
}
try {
  fs.mkdirSync(destRoot, { recursive: true })
  copy(found[0], partial)
  if (fs.existsSync(dest)) throw new Error(dest + ' appeared while the skill was copied: the orchestra never overwrites an installed skill')
  fs.renameSync(partial, dest)
} catch (error) {
  fail('the copy failed: ' + String((error && error.message) || error).slice(0, 300))
}
tidy()
console.log(JSON.stringify({ path: dest, folder, commit, files, hasScripts: scripts.length > 0, scriptCount: scripts.length, scripts: scripts.slice(0, 20), skippedLinks }))
`
