// Runs the real skill fetch against a local git repository, and the real
// catalogue search once against the live catalogue:
//   node tests/skills-install-smoke.cjs
// `claude plugin test` fakes both scripts, so this is what shows that the
// fetch copies the one folder asked for, reports the commit, never overwrites,
// refuses a skill the repository does not hold, and leaves symbolic links
// behind. The search is a network check only: it prints how many results came
// back and asserts nothing about them. Prints PASS or FAIL per check.
const fs = require('fs'), os = require('os'), path = require('path')
const { spawnSync } = require('child_process')

const source = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'node-scripts.ts'), 'utf8')
const S = new Function(source.replace(/export const/g, 'const') + '; return { SKILL_FETCH, SKILL_SEARCH }')()
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestra install '))
let failures = 0
const check = (name, isOk, detail) => {
  if (!isOk) failures++
  console.log((isOk ? 'PASS ' : 'FAIL ') + name + (isOk ? '' : ': ' + detail))
}
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8' })

// The fixture: a repository with two skills, one named in its frontmatter
// only (its folder is called something else), and a link out of the skill.
const repo = path.join(base, 'repo')
write(path.join(repo, 'README.md'), 'Two skills.\n')
write(path.join(repo, 'skills', 'tidy-notes', 'SKILL.md'), '---\nname: tidy-notes\ndescription: Tidy notes.\n---\nSort by date.\n')
write(path.join(repo, 'skills', 'tidy-notes', 'scripts', 'sort.py'), 'print("sorted")\n')
write(path.join(repo, 'skills', 'tidy-notes', 'reference', 'rules.md'), 'One folder per month.\n')
write(path.join(repo, 'skills', 'words-folder', 'SKILL.md'), '---\nname: plain-words\ndescription: Plain words.\n---\nShort sentences.\n')
write(path.join(base, 'outside.txt'), 'Never copied.\n')
let canLink = true
try {
  fs.symlinkSync(path.join(base, 'outside.txt'), path.join(repo, 'skills', 'tidy-notes', 'outside-link.txt'))
} catch {
  canLink = false
}
git(repo, 'init', '-q')
git(repo, 'add', '-A')
git(repo, '-c', 'user.name=smoke', '-c', 'user.email=smoke@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'two skills')
const head = git(repo, 'rev-parse', 'HEAD').stdout.trim()

const skills = path.join(base, 'skills')
const fetch = (skill, n) => {
  const work = path.join(base, 'staging', String(n))
  const run = spawnSync(process.execPath, ['-e', S.SKILL_FETCH, repo, skill, skills, work], { encoding: 'utf8' })
  let out = {}
  try {
    out = JSON.parse(run.stdout)
  } catch {
    // checked below
  }
  return { run, out, work }
}

const first = fetch('tidy-notes', 1)
const copied = path.join(skills, 'tidy-notes')
check('the skill asked for is installed and reported', first.run.status === 0 && first.out.path === copied && first.out.folder === 'skills/tidy-notes', first.run.stdout + first.run.stderr)
check('the commit is reported', first.out.commit === head && /^[0-9a-f]{40}$/.test(head), first.out.commit + ' vs ' + head)
check('its files and folders are copied', fs.existsSync(path.join(copied, 'SKILL.md')) && fs.existsSync(path.join(copied, 'scripts', 'sort.py')) && fs.existsSync(path.join(copied, 'reference', 'rules.md')), JSON.stringify(first.out))
check('the files that are not markdown are named', first.out.hasScripts === true && JSON.stringify(first.out.scripts) === '["scripts/sort.py"]', JSON.stringify(first.out))
check('the other skill is not copied', !fs.existsSync(path.join(skills, 'plain-words')) && !fs.existsSync(path.join(skills, 'words-folder')), String(fs.readdirSync(skills)))
check('the clone is removed afterwards', !fs.existsSync(first.work), first.work)
if (canLink) {
  check('a symbolic link is not copied', !fs.existsSync(path.join(copied, 'outside-link.txt')) && first.out.skippedLinks === 1, JSON.stringify(first.out))
} else {
  console.log('SKIP a symbolic link is not copied: this machine cannot make symbolic links here')
}

fs.writeFileSync(path.join(copied, 'SKILL.md'), 'Changed by hand.\n')
const again = fetch('tidy-notes', 2)
check('an existing destination is refused and left alone', again.run.status === 1 && /already exists/.test(again.out.error || '') && fs.readFileSync(path.join(copied, 'SKILL.md'), 'utf8') === 'Changed by hand.\n', again.run.stdout)

const missing = fetch('never-there', 3)
check('a skill the repository does not hold is refused', missing.run.status === 1 && /has no skill "never-there"/.test(missing.out.error || '') && !fs.existsSync(path.join(skills, 'never-there')), missing.run.stdout)

const byName = fetch('plain-words', 4)
check('a skill named in its frontmatter only is found and installed under that name', byName.run.status === 0 && fs.existsSync(path.join(skills, 'plain-words', 'SKILL.md')) && byName.out.hasScripts === false, byName.run.stdout + byName.run.stderr)

fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 })

// The live catalogue, once: a network check, not an assertion on content.
const search = spawnSync(process.execPath, ['-e', S.SKILL_SEARCH, 'docx', '5'], { encoding: 'utf8', timeout: 30000 })
let listed = {}
try {
  listed = JSON.parse(search.stdout)
} catch {
  listed = { error: (search.stderr || search.stdout || 'no output').trim() }
}
console.log(Array.isArray(listed.skills) ? `NOTE the live catalogue answered "docx" with ${listed.skills.length} result(s)` : `NOTE the live catalogue could not be searched: ${listed.error}`)

console.log(failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
