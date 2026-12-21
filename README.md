# claude-orchestra

A Claude Code mod that makes Claude the conductor in every session. The task
goes to the session's model; it decides who does each piece (itself, a Claude
subagent on Haiku, Sonnet or Opus, **OpenAI Codex** through `codex exec`, or
**Google Gemini** through Antigravity's `agy -p`), on which model and effort,
and reviews what comes back. Either outside player can also draw images into
the project.

## The problem

The strongest models are slow and draw on limited quota, and small models
give weak answers on hard problems. Sending everything to one model wastes
one or the other. Choosing by hand for every piece of work does not last a
day. This mod puts the choice in the system prompt, so it is made for every
task, and gives the session the tools to reach two other vendors' models.

## Always on

Nothing has to be typed. A `prompt.compose` hook adds one section,
`orchestra:routing`, to the system prompt of every session that can delegate.
It lists the players and the models this machine has today and gives the rule:
the cheapest model that will do the piece well, one step up only when a result
falls short, never everything to one model, and a one-line "Routing: ..." note
in the reply.

Fable receives every task and decides who heads it: itself when the task
needs its level, or one Opus subagent it names head for long, well-understood
work. Claude subagents are the first choice for delegated pieces. Codex and
Gemini are called only when a piece needs what they are best at (Codex: code;
Gemini: very large reads and anything visual) or when an independent view is
worth the wait.

Each call to Codex or Gemini takes a `mode`: `answer` (read-only) or `edit`
(the player does the work itself, writing inside the project folder: Codex's
`workspace-write` sandbox, Antigravity's `accept-edits`). An `edit` result
ends with `git status --short` so the head can review what changed.

A call to Codex or Gemini has no time limit. Each one runs as a job: a
process of its own, tied to no call and no session. The call waits two
minutes for the answer; a player that needs longer keeps working, the call
hands back a job id, and the head carries on with other pieces. When the job
ends the session is told, and `collect` reads the answer. A job outlives a
reload of the mod, a lost connection and the session itself: `collect` reads
it from its folder under `~/.orchestra/staging/`.

Installed skills reach every player. Before briefing a piece the head looks
for a skill that fits it. A Claude subagent loads the skill itself, by name.
Codex and Gemini cannot load skills, so a call to either takes `skills`: up to
three installed skill names (`name` or `plugin:name`). The mod finds each one
in `~/.claude/skills`, the project's `.claude/skills` and the installed
plugins, and puts its SKILL.md (up to 12,000 characters) and its folder into
the brief, under "Skills for this piece". Names only, never paths: an unknown
name is refused with the closest installed ones.

When no installed skill fits a specialised piece (an unfamiliar domain, a
niche format or API), the head searches the public skills catalogue,
[skills.sh](https://skills.sh), once for the task with `find_skills`. Every
result is checked field by field (it is third-party text) and says where it
comes from, how many installs it has, its link, and whether it is installed
already or its GitHub owner is on your trusted list. `install_skill` installs
one, from a trusted owner only: it clones the repository's last commit,
copies the one folder that holds the skill into `~/.claude/skills` (never
over a skill that is there, never a symbolic link), names its files that are
not markdown, and logs the commit in `~/.orchestra/skills.jsonl`. The head
can give it to Codex and Gemini at once; the session's own skill list shows
it from the next session on. Any other result is only shown to you, with its
link. After a specialised task with no skill that is likely to come back, the
head offers to draft one; you decide whether it is kept.

The trusted list is `~/.orchestra/trusted-sources.txt`: one GitHub owner per
line, `#` for comments, any case. It is written with `anthropics` and
`vercel-labs` when missing, and only you edit it. The mod refuses the
session's own Edit and Write tools on that file, however the path is spelled
or reached (a relative path, a link), and refuses a Bash or PowerShell
command that names it.

What this gate is, and is not: it stops the orchestra's own install tool from
fetching from an owner who is not on the list (the clone also ignores your
own git configuration and refuses redirects, so the URL it was given is the
one it fetches), and it blocks the ordinary ways a session would edit the
list. It is not a sandbox. A shell command can reach a file without naming
it, so a session that runs shell commands is still bound only by your own
Claude Code permission settings.

### Plan first

A task with real work in it starts with a plan, before anything is changed:
the steps and, for each, who plays it (which model), the skills, tools, MCP
servers and mods it uses, and the machine it runs on when you have more than
one. Where the session offers plan mode (`EnterPlanMode`), the plan is
written there; otherwise it is presented in the reply. Work starts once you
confirm the plan and the instructions, and from then on the orchestra
delivers the whole task without asking again, except for a step the plan did
not cover that is risky or cannot be undone. A quick question, a lookup or a
one-line edit gets no plan, nor does a task you said to do without one, nor a
subagent or a consulted player. `ORCHESTRA_PLAN=off` leaves this out.

### Your machines

If you work on more than one machine, describe them in
`~/.orchestra/devices.md`: one `## <host name>` section per machine, with what
it has, what it is best and weak at, and how to reach it. For example:

```markdown
## study-pc (Windows desktop)
Strong GPU, lots of disk: long builds, renders, large jobs.
Reach it over SSH as study-pc.

## attic-server
Always on, small CPU: services that must keep running.
```

The routing then gains a `## Devices` section with your text (up to 4,000
characters; a longer file is cut, with a note) and the rule: each piece runs
on the machine that fits it best, a small piece stays where the session is,
and the plan and the routing line name the machine. The mod compares the
machine's host name (`COMPUTERNAME`, else `HOSTNAME`, else the `hostname`
program) with the first word of each `##` heading, any case, and says which
machine the session runs on when one matches. Your text is read as your own
notes; control characters are taken out. `/orchestra-devices` shows the file
as the mod read it and the machine it took the session to be on. No file, no
section.

### Standing skills

Skills that belong to every task with real work in it, whatever the task,
go in `~/.orchestra/standing-skills.txt`, one per line (`name` or
`plugin:name`, `#` for comments, at most 10; a line that is not a skill name
is ignored):

```
# part of every task
tidy-notes
writing:plain-words   # keeps the docs readable
```

The `## Skills` section then names them: they go into the plan and each is
invoked at the point its own instructions say, but not for a quick question
or a lookup.

### Models

`ask_codex` and `ask_gemini` refuse a call that names no model, so no model
gets the work by default. The models come from `~/.orchestra/models.json`,
which the mod rebuilds once a day from Codex's own catalogue and
`agy models`; a session keeps the list it started with.

## What it adds

| Command | What it does |
|---|---|
| `/orchestra <task>` | Put one task to both players in parallel, compare, synthesize |
| `/codex [model] [effort] <q>`, `/gemini [model] [effort] <q>` | Ask one player directly |
| `/orchestra-collect <job id>` | Read the answer of a job that is running in the background |
| `/orchestra-models [refresh]` | Show the models each player offers, or ask the CLIs again |
| `/image [codex\|gemini\|both] <description>` | Draw an image into the current folder |
| `/remember [global] <note>` | Add to the shared memory |
| `/skills-find <query>` | Search the skills catalogue; marks trusted owners and installed skills |
| `/orchestra-memory` | Show the account-wide and project memory |
| `/orchestra-devices` | Show the devices file as the mod read it, and which machine this session is on |
| `/tracker` | Last 15 consultations and images, across all projects |
| `/orchestra-pane` | Live pane: who is playing, done, failed |

The model gets the same as tools: `ask_codex`, `ask_gemini`, `collect`,
`generate_image`, `remember`, and `find_skills` and `install_skill`.

Every player is briefed with the shared memory and the project's file list
(`git ls-files`) and can read the project's files. In `answer` mode both run
read-only (Codex `--sandbox read-only`, Antigravity `--mode plan`); in `edit`
mode they write inside the project folder. For images each runs in its own
staging folder, and the mod copies the finished file into the project.

## Setup

The mod needs Node.js on `PATH` (it writes its memory, tracker and staging
folders through `node`). Install and sign in to the two CLIs (either can be
left out; the mod says so when a missing one is called):

```
npm install -g @openai/codex                            # then run `codex` once to sign in
irm https://antigravity.google/cli/install.ps1 | iex    # then run `agy` once to sign in
```

Then add the mod:

```
claude plugin marketplace add ToniHaddad/claude-orchestra
claude plugin install orchestra@orchestra-mods --scope user
```

### Settings

All are environment variables, read on the machine the session runs on.

| Variable | What it does |
|---|---|
| `ORCHESTRA_OWNER` | The name the routing instruction uses for you. Unset: "the user". |
| `ORCHESTRA_ROUTING=off` | Leaves the standing instruction out. The tools and commands stay. |
| `ORCHESTRA_PLAN=off` | Leaves the plan-first section out of the standing instruction. |
| `ORCHESTRA_CODEX` | Full path of the Codex executable to run in place of the one on `PATH`. |
| `ORCHESTRA_WAIT_S` | Seconds a call waits for its answer before it hands back a job id. Unset: 120. `0`: every call comes back as a job at once. At most 540. |
| `ORCHESTRA_MAX_MIN` | Minutes after which a job still running is stopped, with everything it started. Unset: 120. |
| `ORCHESTRA_SKILLS_DIR` | Folder `install_skill` installs into. Unset: `~/.claude/skills`. |

## Where it keeps things

```
~/.orchestra/memory.md          about the owner, briefed in every project
~/.orchestra/tracker.jsonl      one line per call, with its model and effort
~/.orchestra/models.json        the models each player offers, rebuilt daily
~/.orchestra/staging/           per-request working folders (safe to delete)
~/.orchestra/trusted-sources.txt  GitHub owners skills may be installed from (yours to edit)
~/.orchestra/skills.jsonl       one line per skill installed: source, commit, path
~/.orchestra/devices.md         your machines and what each is best at (yours to write)
~/.orchestra/standing-skills.txt  skills every task with real work in it uses (yours to write)
<project>/.orchestra/memory.md  decisions about one project
```

All of it stays on your machine. A request leaves the machine only through
the Codex and Antigravity CLIs you signed in to, and it carries the brief
(your request, the shared memory and the project's file list). The mod's own
traffic is a skills search (the query goes to skills.sh) and a skill install
(a `git clone` from GitHub).

## Architecture

```
hooks/register.tsx      the mod: routing section, tools, commands, pane
hooks/node-scripts.ts   small `node -e` programs: folders, appends, image copies, the skills index, the catalogue search, the skill fetch, the job runner
types/index.d.ts        Player, Model, Catalog, Skill, Performance
tests/                  the mod run against a faked machine; smoke tests of the real job runner, skills script and skill fetch
```

- **Jobs, not awaited processes.** The engine ends any process a hook waits
  on after ten minutes, so a consultation is never one. The mod writes
  `job.json` and the brief into the job's staging folder and starts a
  detached Node runner, which runs the CLI with its output in `out.txt` and
  `err.txt` and writes `done.json` when it ends. The mod only ever waits on a
  small script that watches for that file. A runner that dies without a
  result is reported as lost, not left "playing".
- **No shell injection.** Codex gets its prompt on stdin, so its argv is
  fixed flags. On Windows the runner looks a bare program name up on `PATH`
  alone (Windows itself would start one from the project folder first), and
  runs npm's `.cmd` shim through the shell by its full path, refusing any
  argument the shell would read as more than a word. Antigravity takes a prompt argument, so the request is written
  to a file and `agy` is only told the file's path; it runs as a native
  binary, never through a shell.
- **Binary files without Node in the hooks.** The hooks runtime has no Node
  and `$.fs` writes text only, so folders, appends and image copies go
  through tiny `node -e` scripts (`hooks/node-scripts.ts`), every path its
  own argv entry.
- **Antigravity finishes images after it exits.** Its background agent saves
  into `~/.gemini/antigravity-cli/brain/<conversation>/`, so the collector
  polls there for up to 4 minutes.
- **Tests fake the machine** by answering `process.run`, `fs.*`, `env.get`
  and `session.cwd` in the test kit: no credits spent. Run them with
  `claude plugin test`. They fake the job runner too, so
  `node tests/runner-smoke.cjs` runs the real one (add `--codex` for one
  small real Codex call).
- **Codex on Windows needs a short install path.** Its sandbox helper cannot
  start from a path longer than 260 characters, and a global npm install
  under winget's Node folder is 274. Then every shell command Codex tries
  fails, in read-only mode too. Install a second copy under a short folder
  and name its executable in `ORCHESTRA_CODEX`:
  `npm install -g @openai/codex --prefix %LOCALAPPDATA%\codex-cli`, then
  `...\codex-cli\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe`.
- **Antigravity's plan mode needs slash commands on.** With
  `--disable-slash-commands`, `--mode plan` has no effect and `agy` can edit,
  so answer mode leaves the flag out.

## Working on it

```
git clone https://github.com/ToniHaddad/claude-orchestra
cd claude-orchestra
git config core.hooksPath .githooks
claude plugin test
```

The pre-commit hook refuses a commit that holds a word from your own private
list (`~/.orchestra/private-words.txt`, one regex per line, never committed).
It keeps personal details out of a public repo.

To run a local clone as the installed mod, add the folder as the
marketplace in place of the GitHub one: `claude plugin marketplace add .`

## What I learned

Google shut off the Gemini CLI for personal accounts on 2026-06-18
(`IneligibleTierError: UNSUPPORTED_CLIENT`) and pointed users to
Antigravity. Any tool built on a single vendor's CLI can break overnight, so
each player sits behind one function (`runCodex`, `runAgy`) and swapping a
backend is a small edit.

## What I'd improve

- Two image requests to the same player at once can pick up each other's
  file; tag requests so the collector matches by name.
- Stream partial output into the pane instead of waiting for exit.
- A vote round where each player critiques the others' answers.
- The setup lines are for Windows, where it was built and tested. The mod
  falls back to `HOME` and plain `PATH` lookups elsewhere, but macOS and
  Linux are untested.

## Licence

MIT. See [LICENSE](LICENSE).
