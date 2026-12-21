// Runs the real skills script on a made-up home folder and project:
//   node tests/skills-smoke.cjs
// `claude plugin test` fakes the script, so this is what shows that it finds
// skills where they are installed, lets a project's skill win over the home
// folder's, keeps to the plugins installed for this project or the whole
// account, and reads awkward frontmatter. Prints PASS or FAIL per check.
const fs = require('fs'), os = require('os'), path = require('path')
const { spawnSync } = require('child_process')

const source = fs.readFileSync(path.join(__dirname, '..', 'hooks', 'node-scripts.ts'), 'utf8')
const S = new Function(source.replace(/export const/g, 'const') + '; return { SKILLS }')()
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestra skills '))
let failures = 0
const check = (name, isOk, detail) => {
  if (!isOk) failures++
  console.log((isOk ? 'PASS ' : 'FAIL ') + name + (isOk ? '' : ': ' + detail))
}
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const skill = (name, description) => `---\nname: ${name}\ndescription: ${description}\n---\n\nThe ${name} skill.\n`

const home = path.join(base, 'home')
const project = path.join(base, 'project')
const other = path.join(base, 'other')
const plugins = path.join(base, 'plugins')
write(path.join(home, '.claude', 'skills', 'tidy-notes', 'SKILL.md'), skill('tidy-notes', 'From home.'))
write(path.join(project, '.claude', 'skills', 'tidy-notes', 'SKILL.md'), skill('tidy-notes', 'From the project.'))
write(
  path.join(home, '.claude', 'skills', 'odd', 'SKILL.md'),
  '\uFEFF---\r\nname: odd-one # what it is called\r\ndescription: >-\r\n  Folded over\r\n  two lines.\r\n---\r\nBody.\r\n',
)
write(path.join(plugins, 'user', 'skills', 'plain-words', 'SKILL.md'), skill('plain-words', '"Write in plain words."'))
write(path.join(plugins, 'user', '.claude', 'skills', 'hidden-one', 'SKILL.md'), skill('hidden-one', 'Kept under .claude.'))
write(path.join(plugins, 'user', 'node_modules', 'dep', 'SKILL.md'), skill('from-a-dependency', 'Never listed.'))
write(path.join(plugins, 'mine', 'skills', 'local-one', 'SKILL.md'), skill('local-one', 'For this project.'))
write(path.join(plugins, 'theirs', 'skills', 'never-seen', 'SKILL.md'), skill('never-seen', 'For another project.'))
write(
  path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
  JSON.stringify({
    version: 2,
    plugins: {
      'userplug@market': [{ scope: 'user', installPath: path.join(plugins, 'user') }],
      // The same project, spelled with other case and a trailing slash.
      'localplug@market': [{ scope: 'local', projectPath: project.toUpperCase() + '/', installPath: path.join(plugins, 'mine') }],
      'otherplug@market': [{ scope: 'project', projectPath: other, installPath: path.join(plugins, 'theirs') }],
    },
  }),
)

const asked = ['tidy-notes', 'odd-one', 'userplug:plain-words', 'hidden-one', 'local-one', 'never-seen']
const run = spawnSync(process.execPath, ['-e', S.SKILLS, home, project, ...asked], { encoding: 'utf8' })
let out = { picked: [], names: [] }
try {
  out = JSON.parse(run.stdout)
} catch {
  // checked below
}
const find = name => out.picked.filter(s => s.name === name)
check('the script ends well and prints { picked, names }', run.status === 0 && Array.isArray(out.picked) && Array.isArray(out.names), run.stderr + run.stdout)
check("the project's skill wins over the home folder's of the same name", find('tidy-notes').length === 1 && find('tidy-notes')[0].description === 'From the project.', JSON.stringify(find('tidy-notes')))
check('a BOM, CRLF lines, a commented name and a folded description are read', find('odd-one')[0]?.description === 'Folded over two lines.', JSON.stringify(out.picked))
check('a quoted description loses its quotes, and a plugin skill names its plugin', find('plain-words')[0]?.plugin === 'userplug' && find('plain-words')[0]?.description === 'Write in plain words.', JSON.stringify(find('plain-words')))
check("a plugin's skills under .claude/skills are found", find('hidden-one')[0]?.plugin === 'userplug', JSON.stringify(out.names))
check('a plugin installed for this project is included', find('local-one')[0]?.plugin === 'localplug', JSON.stringify(out.names))
check('a plugin installed for another project is left out', find('never-seen').length === 0 && !out.names.includes('otherplug:never-seen'), JSON.stringify(out.names))
check('node_modules is never searched', !out.names.some(n => n.includes('from-a-dependency')), JSON.stringify(out.names))
check('names lists every installed skill once, by label', ['tidy-notes', 'odd-one', 'userplug:plain-words', 'userplug:hidden-one', 'localplug:local-one'].every(n => out.names.includes(n)) && out.names.length === 5, JSON.stringify(out.names))
check('only the skills asked for are picked', out.picked.length === 5, JSON.stringify(out.picked.map(s => s.name)))

const empty = spawnSync(process.execPath, ['-e', S.SKILLS, path.join(base, 'no-home'), path.join(base, 'no-project'), 'tidy-notes'], { encoding: 'utf8' })
check('missing folders and files give an empty list, not a failure', empty.status === 0 && empty.stdout.trim() === '{"picked":[],"names":[]}', empty.stderr + empty.stdout)

fs.rmSync(base, { recursive: true, force: true })
console.log(failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`)
process.exit(failures === 0 ? 0 : 1)
