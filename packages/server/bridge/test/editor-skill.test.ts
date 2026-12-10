/**
 * The editor skill ships as a template: no per-user profile and no personal path in it, a lookup for the user's own profiles,
 * and the README names every piece (the skills link, beats, the heavy lock, the editor), so a fresh user finds them.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './script-helpers.ts';

const SKILL = path.join(ROOT, 'skills/once-upon-editor');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

test('the skill has front matter, a template and a lookup of the user profiles', () => {
  const text = readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  assert.match(text, /^---\nname: once-upon-editor\ndescription: ".+"\n---\n/);
  assert.ok(existsSync(path.join(SKILL, 'repos/_template.md')));
  assert.ok(existsSync(path.join(SKILL, 'repos/_user-template.md')));
  assert.equal(
    text.match(/<home>\/editor\/<current directory name>\.md/g)?.length,
    1,
    'the lookup is written once',
  );
  assert.match(text, /`repos\/<current directory name>\.md` next to this file/);
});

test('nothing in the skill names a person, a personal path or a private repo', () => {
  const files = [
    'SKILL.md',
    ...readdirSync(path.join(SKILL, 'repos')).map((name) => `repos/${name}`),
  ];
  for (const rel of files) {
    const text = readFileSync(path.join(SKILL, rel), 'utf8');
    const loose =
      rel === 'repos/_user-template.md'
        ? /Configuration|ClariFi|\/Users\/|OneDrive|shank-eric|Eric/
        : /Configuration|ClariFi|\/Users\/|OneDrive|\.larmor|Larmor|shank-eric|Eric/;
    assert.doesNotMatch(text, loose, rel);
  }
  assert.deepEqual(readdirSync(path.join(SKILL, 'repos')).sort(), [
    '_template.md',
    '_user-template.md',
    'once-upon-a-diff.md',
  ]);
});

test('the README and AGENTS.md name the link script, beats, the heavy lock and the editor skill', () => {
  const readme = read('README.md');
  for (const name of [
    'scripts/link-skills.sh',
    'scripts/link-agents.sh',
    'once-upon beat',
    'once-upon heavy',
    'once-upon-editor',
    '~/.once-upon/editor/',
  ]) {
    assert.ok(readme.includes(name), `README names ${name}`);
  }
  const agents = read('AGENTS.md');
  for (const name of ['once-upon beat', 'once-upon heavy']) {
    assert.ok(agents.includes(name), `AGENTS.md names ${name}`);
  }
  assert.doesNotMatch(agents, /~\/Configuration/);
  // every skill in skills/ is one link-skills.sh links, because it links the folder's contents
  assert.match(read('scripts/link-skills.sh'), /skills\/\*\//);
  assert.match(read('scripts/install-cli.sh'), /link-skills\.sh/);
  assert.match(read('scripts/install-cli.sh'), /link-agents\.sh/);
  assert.match(read('scripts/install-cli.sh'), /--no-agents/);
  assert.match(read('scripts/link-agents.sh'), /agents\/\*\.md/);
});

test('the editor skill points at the agents skill for types and effort, and keeps the link-agents tell', () => {
  const text = readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  assert.match(text, /`once-upon-agents` "Agent types, effort and checks"/);
  assert.match(text, /`scripts\/link-agents\.sh`/);
  assert.match(text, /`once-upon-helper` agent \(effort medium\)/);
  assert.doesNotMatch(text, /`lookup`|`backlog-clerk`|`research`|clerk/);
});

test('the agents skill launches each role by its type and keeps the general-purpose fallback and the per-call effort', () => {
  const text = read('skills/once-upon-agents/SKILL.md');
  assert.match(text, /`general-purpose`/);
  assert.match(text, /--general/);
  assert.match(text, /Pass effort on every Agent call/);
  assert.match(text, /`once-upon-author` \(authors and fixers\)/);
  assert.match(text, /Defaults: Sonnet high, critics Opus high, helpers Sonnet medium/);
  assert.doesNotMatch(text, /`lookup`|`backlog-clerk`|`research`|clerk/);
});

test('the lean-types bullet keeps relay from changing the type and sends a self-telling author to general-purpose', () => {
  const text = readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  assert.match(
    text,
    /The relay line never changes the type: the lean types stay lean with voice on or off/,
  );
  assert.match(
    text,
    /tells its own story launches its authors as `general-purpose`, because `once-upon-author` has no once-upon skill/,
  );
});

test('every deploy command the skill writes starts with a program, not a VAR=value word (once-upon deploy runs no shell)', () => {
  let seen = 0;
  for (const rel of ['SKILL.md', 'repos/_template.md', 'repos/once-upon-a-diff.md']) {
    const text = readFileSync(path.join(SKILL, rel), 'utf8');
    for (const match of text.matchAll(/once-upon deploy (\S+) (\S+)/g)) {
      seen += 1;
      assert.doesNotMatch(match[2], /^[A-Za-z_]\w*=/, `${rel}: ${match[0]}`);
    }
  }
  const profile = readFileSync(path.join(SKILL, 'repos/once-upon-a-diff.md'), 'utf8');
  assert.match(
    profile,
    /once-upon deploy <name> scripts\/deploy-local\.sh --yes --batch main <sha>/,
  );
  assert.match(
    profile,
    /Fast-forward, `\.\.\. scripts\/deploy-local\.sh --yes <branch>`, only when the user says so/,
  );
  assert.ok(seen >= 3, 'the skill, the template and the profile each write one');
});

test('the claim/start ordering is dispatch’s: the skill and AGENTS.md "Backlog cards" point at dispatch and handback, not the by-hand rules', () => {
  const skill = readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  const agents = read('AGENTS.md');
  const cards = agents.slice(
    agents.indexOf('## Backlog cards'),
    agents.indexOf('## The live bridge'),
  );
  for (const [where, text] of [
    ['SKILL.md', skill],
    ['AGENTS.md Backlog cards', cards],
  ] as const) {
    assert.match(text, /once-upon dispatch/, `${where} names dispatch`);
    assert.match(text, /once-upon handback/, `${where} names handback`);
    assert.ok(!/claim the card before/i.test(text), `${where}: no claim-before-start rule by hand`);
    assert.ok(!text.includes('an author started on a card with no claim is refused'), where);
  }
  // (AGENTS.md keeps the line for an author that takes a card itself, with no editor)
  assert.ok(!skill.includes('backlog claim <id> --agent'), 'the skill types no claim');
  // the repo profiles no longer carry the lines the editor typed the commands from
  for (const rel of ['repos/_template.md', 'repos/once-upon-a-diff.md']) {
    const text = readFileSync(path.join(SKILL, rel), 'utf8');
    assert.doesNotMatch(text, /^- (Claim|Agent command)/m, rel);
  }
  // what a brief used to carry by hand is in the generated brief and the agent types
  assert.doesNotMatch(skill, /Every brief carries the beat line/);
  assert.match(skill, /brief-extra\.md/);
});

test('the editor starts no cleanup agent: the deploy cleans up the landed worktree, branch and notes files', () => {
  const skill = readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  assert.doesNotMatch(skill, /dispatch <card> --role helper --name cleanup-/);
  assert.doesNotMatch(skill, /agent start cleanup-<branch>/);
  assert.match(skill, /the deploy cleans up after itself/);
});

test('the skill says a general-purpose launch asks dispatch for it (--general), which carries the standing rules', () => {
  const skill = readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8');
  assert.match(skill, /--general/);
  assert.doesNotMatch(skill, /are in the agent types, not in each brief/);
});

test('the deploy gate still runs the full suite: the batch block of deploy-local.sh runs plain `yarn test`, and the skill and AGENTS.md say authors leave it to the deploy', () => {
  const script = read('scripts/deploy-local.sh');
  const batch = script.slice(
    script.indexOf('quiet "yarn install"'),
    script.indexOf('quiet "build"'),
  );
  assert.match(
    batch,
    /quiet "test" bash -c "cd '\$WT' && yarn test"$/m,
    'the gate runs plain yarn test',
  );
  assert.match(batch, /quiet "typecheck" bash -c "cd '\$WT' && yarn typecheck"$/m);
  assert.match(read('AGENTS.md'), /the deploy gate[^\n]*runs them/);
  assert.match(
    readFileSync(path.join(SKILL, 'SKILL.md'), 'utf8'),
    /the deploy gate is the only place the full suite runs/,
  );
});

test('the once-upon-agents skill gives a session outside the editor beats, card-joined runs, the heavy lock and plan-first, with no person in it', () => {
  const text = read('skills/once-upon-agents/SKILL.md');
  assert.match(text, /^---\nname: once-upon-agents\ndescription: ".+"\n---\n/);
  for (const part of [
    'once-upon beat',
    'once-upon heavy',
    'ONCE_UPON_PATH',
    '--card',
    'run_in_background',
    'Node 24',
    'handback',
    '--from-notes',
    'auto-beat.sh',
  ]) {
    assert.ok(text.includes(part), `the skill names ${part}`);
  }
  assert.doesNotMatch(
    text,
    /Configuration|ClariFi|\/Users\/|OneDrive|\.larmor|Larmor|shank-eric|Eric/,
  );
  assert.ok(read('README.md').includes('once-upon-agents'));
});

test('the editor skill launches the storyteller after the fixer round, and the agents skill carries the review flow and labels judgment calls "Agent review"', () => {
  const text = read('skills/once-upon-editor/SKILL.md');
  assert.match(
    text,
    /storyteller does not launch with the critic: it comes after the fixer round/i,
  );
  assert.match(text, /chapter comment starting "Agent review:"/);
  assert.match(text, /work across more than one package/);
  const agents = read('skills/once-upon-agents/SKILL.md');
  assert.match(agents, /the storyteller runs after the fix round, on the final head/);
  assert.match(agents, /chapter comment starting "Agent review:"/);
  assert.match(agents, /agent start --self --role fixer --card <id>/);
  assert.match(agents, /agent finish --self --commit <sha>/);
  assert.match(agents, /Otherwise the card stays in Agent checks/);
  assert.match(agents, /New work on a reviewed or approved branch is an author run/);
  assert.match(agents, /round 2 of the same card, fixes by `dispatch <card> --role fixer`/);
  assert.match(agents, /SendMessage is only for a one-line answer[^\n]*about 100k or less/);
  assert.match(agents, /if the user has read some of it, file `once-upon update --story <id>`/);
  assert.match(text, /`update` only if the user has read some of it, otherwise re-tell/);
  assert.match(agents, /Any round that changes code[^\n]*is a fresh agent through `dispatch`/);
  assert.match(agents, /After story approval, ship the way the repo says/);
  assert.doesNotMatch(agents, /A repo that ships by PR/);
  assert.doesNotMatch(agents, /when it is resumed after it handed back/);
});

test('the screens step (SKILL.md 3e) and its docs say the shoot verb takes the browser lane itself, with only flags the verb has', () => {
  const skill = read('skills/once-upon/SKILL.md');
  const step = skill.slice(skill.indexOf('3e. **Screens'), skill.indexOf('4. **Tell the story,**'));
  assert.ok(step.length > 200, 'SKILL.md has a 3e step before step 4');
  assert.match(step, /never wrap it in `once-upon heavy`/);
  assert.match(step, /no `page\.route`/);
  assert.match(step, /screens-gaps\.md/);
  assert.match(step, /Not shot:/);
  assert.match(step, /Screens: skipped \(no recipe/);
  assert.match(step, /node scripts\/screens-app\.mjs --urls/);
  assert.match(read('agents/once-upon-storyteller.md'), /Screens: skipped \(no recipe/);
  const usage = read('packages/server/cli/src/commands/story-verbs.ts');
  for (const flag of step
    .match(/story shoot [^`]*/g)
    ?.join(' ')
    .match(/--[a-z-]+/g) ?? []) {
    assert.ok(usage.includes(`[${flag}`) || usage.includes(`${flag} `), `the verb has ${flag}`);
  }
  assert.match(read('agents/once-upon-storyteller.md'), /step 3e/);
  for (const rel of [
    'docs/checks.md',
    'README.md',
    'AGENTS.md',
    'skills/once-upon-editor/repos/_template.md',
  ]) {
    assert.match(read(rel), /story shoot/, rel);
  }
});
