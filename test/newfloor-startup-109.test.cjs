'use strict';
require('./tools/own-job.cjs');

/**
 * NEWFLOOR-STARTUP-MAIL-109. On floor C:/Brain (2026-12-01, 1.1.108) five workers hired from
 * Import JSONs sat idle until god typed a text into each terminal: a worker got no first turn,
 * its briefing (<goal>) was read from a roster.json the renderer writes about when SessionStart
 * fires, and the bundled md-* skills still said "Munder Difflin".
 *
 *   (A) main puts one start-up prompt on a FRESH worker's command line (Claude, and a Codex that
 *       starts idle), after "--", decided by that spawn's own resume outcome;
 *   (B) the goal travels in the spawn options and main holds it until the roster lists the agent;
 *   (C) the md-* skills say Guppy.
 *
 * Mutants that must die: MUTANT CENSUS at the bottom.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');
const { readSource } = require('./read-source.cjs');

const WS = loadTs('src/shared/workerStartup.ts');
const SG = loadTs('src/main/standingGoal.ts');
const CLAUDE = ['--model', 'opus', '--append-system-prompt', 'You are "Speck".\nHIVE PROTOCOL', '--remote-control', 'Speck'];
const CODEX = ['-c', 'check_for_update_on_startup=false', '--dangerously-bypass-approvals-and-sandbox'];
const fresh = (provider, name = 'Speck') => ({ fresh: true, name, provider });

const K = {};

// ─── (A) the args transform (pure) ──────────────────────────────────────────────────────────

K.claudeFreshGetsPromptLast = (M = WS) => {
  const r = M.withWorkerStartupArg(CLAUDE, fresh('claude'));
  assert.equal(r.onArgv, true, 'A FRESH CLAUDE WORKER GETS A START-UP PROMPT (onArgv)');
  assert.deepEqual(r.args.slice(0, CLAUDE.length), CLAUDE, 'every flag kept, in order');
  assert.deepEqual(r.args.slice(CLAUDE.length), ['--', M.workerStartupPrompt('Speck')], 'FRESH CLAUDE: "--" THEN THE PROMPT, LAST');
};
test('A: a fresh Claude worker gets the start-up prompt last, after "--"', () => K.claudeFreshGetsPromptLast());

K.codexFreshGetsPromptLast = (M = WS) => {
  const r = M.withWorkerStartupArg(CODEX, fresh('codex', 'Scetty'));
  assert.equal(r.onArgv, true, 'A FRESH CODEX WORKER GETS A START-UP PROMPT (onArgv)');
  assert.deepEqual(r.args, [...CODEX, '--', M.workerStartupPrompt('Scetty')], 'FRESH CODEX: "--" THEN THE PROMPT, LAST');
  assert.equal(M.withWorkerStartupArg([], fresh('codex')).onArgv, true, 'a bare codex too');
};
test('A: a fresh Codex worker gets the start-up prompt last, after "--"', () => K.codexFreshGetsPromptLast());

K.promptSaysWhatToDo = (M = WS) => {
  const p = M.workerStartupPrompt('Speck');
  assert.ok(p.startsWith("You're online as Speck, a worker on the Guppy hive."), 'names the worker and Guppy');
  assert.match(p, /memory wake-up/, 'THE PROMPT SENDS THE WORKER TO ITS START-UP STEPS');
  assert.match(p, /<goal> block[^\n]*briefing[^\n]*do what it says to do first/, 'THE PROMPT TELLS THE WORKER TO ACT ON ITS BRIEFING');
  assert.match(p, /Do not invent work\./, 'and to wait when there is nothing to do');
  assert.doesNotMatch(p, /munder|difflin/i);
  assert.equal(M.workerStartupPrompt('A\r\nB').split('\n')[0], "You're online as A B, a worker on the Guppy hive. Start now:", 'a name cannot break the first line');
};
test('A: the prompt names the worker, its start-up steps and its briefing', () => K.promptSaysWhatToDo());

K.resumeGetsNothing = (M = WS) => {
  // The decision is main's `fresh`, not a flag the transform happens to see.
  assert.deepEqual(M.withWorkerStartupArg(CLAUDE, { fresh: false, name: 'Speck', provider: 'claude' }), { args: CLAUDE, onArgv: false }, 'A RESUMED WORKER GETS NO START-UP PROMPT (by main\'s decision)');
  const claude = [...CLAUDE, '--resume', 'sid-1'];
  const r =M.withWorkerStartupArg(claude, { fresh: false, name: 'Speck', provider: 'claude' });
  assert.equal(r.onArgv, false, 'A RESUMED WORKER GETS NO START-UP PROMPT (onArgv)');
  assert.deepEqual(r.args, claude, 'A RESUMED WORKER GETS NO START-UP PROMPT');
  const codex = ['resume', 'sid-1', ...CODEX];
  assert.deepEqual(M.withWorkerStartupArg(codex, { fresh: false, name: 'Scetty', provider: 'codex' }), { args: codex, onArgv: false }, 'A RESUMED WORKER GETS NO START-UP PROMPT (codex)');
};
test('A: a resumed worker gets nothing', () => K.resumeGetsNothing());

K.relaunchIsIdempotent = (M = WS) => {
  const once = M.withWorkerStartupArg(CLAUDE, fresh('claude')).args;
  const twice = M.withWorkerStartupArg(once, fresh('claude', 'Renamed'));
  assert.deepEqual(twice.args, [...CLAUDE, '--', M.workerStartupPrompt('Renamed')], 'A RELAUNCH RE-RUN CARRIES ONE START-UP PROMPT, NOT TWO');
  // The relaunch resumed this time: the earlier prompt is taken off again.
  assert.deepEqual(M.withWorkerStartupArg(once, { fresh: false, name: 'Speck', provider: 'claude' }), { args: CLAUDE, onArgv: false }, 'A RELAUNCH THAT RESUMES DROPS THE EARLIER PROMPT');
};
test('A: a re-run with already built args carries one prompt; a resuming re-run carries none', () => K.relaunchIsIdempotent());

K.ownCommandLineWins = (M = WS) => {
  for (const flag of ['--resume', '-r', '--continue', '-c', '--print', '-p']) {
    const a = [...CLAUDE, flag];
    assert.deepEqual(M.withWorkerStartupArg(a, fresh('claude')), { args: a, onArgv: false }, `A COMMAND LINE THAT RESUMES OR RUNS HEADLESS IS LEFT ALONE (claude ${flag})`);
  }
  for (const a of [['resume', '--last'], ['exec', 'do it'], ['fix the build']]) {
    assert.deepEqual(M.withWorkerStartupArg(a, fresh('codex')), { args: a, onArgv: false }, `A CODEX SUBCOMMAND OR PROMPT OF THE HUMAN'S OWN IS LEFT ALONE (${a[0]})`);
  }
  // Codex's own "-c key=value" is a flag, not Claude's --continue.
  assert.equal(M.withWorkerStartupArg(['-c', 'a=b'], fresh('codex')).onArgv, true);
  const own = [...CLAUDE, '--', 'my own first prompt'];
  assert.deepEqual(M.withWorkerStartupArg(own, fresh('claude')), { args: own, onArgv: false }, 'A "--" PROMPT THAT IS NOT OURS IS KEPT AND NOT DOUBLED');
};
test('A: a command line that already decides the first turn is left alone', () => K.ownCommandLineWins());

test('A: the input array is never mutated', () => {
  const a = Object.freeze([...CLAUDE]);
  WS.withWorkerStartupArg(a, fresh('claude'));
  const b = Object.freeze(WS.withWorkerStartupArg(CLAUDE, fresh('claude')).args);
  WS.withWorkerStartupArg(b, { fresh: false, name: 'Speck', provider: 'claude' });
  assert.equal(b.length, CLAUDE.length + 2);
});

// ─── (A) the wiring ─────────────────────────────────────────────────────────────────────────

K.mainAddsItAfterBothResumeBlocks = (index = readSource('src/main/index.ts')) => {
  const call = index.indexOf('withWorkerStartupArg(opts.args ?? []');
  assert.ok(call > 0, 'MAIN CALLS withWorkerStartupArg');
  assert.equal(index.split('withWorkerStartupArg(').length - 1, 1, 'exactly one call site');
  const codexResume = index.indexOf('if (args[0] !== rsub) { opts.args = [rsub, sid, ...args]; didResume = true; }');
  const requireResume = index.indexOf('  if (opts.requireResume === true && !didResume) {');
  assert.ok(codexResume > 0 && requireResume > codexResume, 'found the resume blocks');
  assert.ok(call > requireResume, 'DECIDED AFTER BOTH RESUME BLOCKS (CLAUDE AND CODEX)');
  assert.ok(call < index.indexOf('ptyToAgent.set(opts.id, opts.hive.id);'), 'and before the PTY is spawned');
  assert.match(index, /withWorkerStartupArg\(opts\.args \?\? \[\], \{ fresh: !didResume, name: opts\.hive\.name, provider: claudeProvider \? 'claude' : 'codex' \}\);\n    opts\.args = w\.args;\n/, 'FRESH MEANS THIS SPAWN DID NOT RESUME, AND THE ARGS ARE USED');
  assert.match(index, /\n  if \(opts\.hive && !opts\.hive\.isGod && !opts\.hive\.isAssistant && \(claudeProvider \|\| \(provider === 'codex' && startsIdle\)\)\) \{\n    const w = withWorkerStartupArg\(/, 'WORKERS ONLY: CLAUDE, OR A CODEX THAT STARTS IDLE');
  assert.match(index, /if \(w\.onArgv\) hive\.appendLog\(\{ kind: 'worker-startup-argv', agentId: opts\.hive\.id, provider, chars: /, 'and the log says so');
  assert.match(index, /\n      seedPrompt = inj\.seedPrompt;\n      startsIdle = inj\.startsIdle === true;\n/, 'startsIdle comes from this spawn\'s injection');
};
test('A: main adds it in spawnAgentCore after both resume decisions, for workers only', () => K.mainAddsItAfterBothResumeBlocks());

K.codexInjectionSaysItStartsIdle = (hive = readSource('src/main/hive.ts')) => {
  assert.match(hive, /\n      if \(developerInstructionsSet\) return \{ args: \[\.\.\.preArgs\], env, startsIdle: true \};\n/, 'A CODEX WITH developer_instructions REPORTS startsIdle');
  assert.equal(hive.split('startsIdle: true').length - 1, 1, 'and no other injection does (they carry a prompt already)');
};
test('A: only the Codex developer_instructions injection reports startsIdle', () => K.codexInjectionSaysItStartsIdle());

// ─── (B) the goal: spawn options, held in main ──────────────────────────────────────────────

const GOAL = 'FIRST TURN: Inspect your assignment, repository and mail.';

K.heldGoalAnswersBeforeTheRoster = (M = SG) => {
  for (const roster of [null, undefined, [], [{ id: 'other', goal: 'not mine' }]]) {
    const g = new M.StandingGoals(() => roster);
    assert.equal(g.get('speck'), null);
    g.noteSpawn('speck', `  ${GOAL}\n`);
    assert.equal(g.get('speck'), GOAL, 'SESSIONSTART BEFORE THE ROSTER WRITE STILL CARRIES THE GOAL');
    assert.equal(g.get('uhera'), null, 'held per agent');
  }
};
test('B: with no roster entry yet, the goal the spawn carried answers', () => K.heldGoalAnswersBeforeTheRoster());

K.rosterWinsOnceItListsTheAgent = (M = SG) => {
  let roster = null;
  const g = new M.StandingGoals(() => roster);
  g.noteSpawn('speck', GOAL);
  roster = [null, 'junk', { id: 'speck', goal: ' edited in Edit Agent ' }];
  assert.equal(g.get('speck'), 'edited in Edit Agent', 'THE ROSTER WINS ONCE IT LISTS THE AGENT (an edit)');
  roster = [{ id: 'speck', goal: '   ' }];
  assert.equal(g.get('speck'), null, 'THE ROSTER WINS ONCE IT LISTS THE AGENT (a cleared goal)');
  roster = [{ id: 'speck' }];
  assert.equal(g.get('speck'), null, 'THE ROSTER WINS ONCE IT LISTS THE AGENT (no goal)');
};
test('B: once the roster lists the agent, the roster is the authority', () => K.rosterWinsOnceItListsTheAgent());

K.aSpawnWithoutAGoalHoldsNone = (M = SG) => {
  const g = new M.StandingGoals(() => null);
  g.noteSpawn('speck', GOAL);
  for (const none of [undefined, null, '', '  \n', 7, {}]) {
    g.noteSpawn('speck', GOAL);
    g.noteSpawn('speck', none);
    assert.equal(g.get('speck'), null, 'A LATER SPAWN WITHOUT A GOAL DROPS THE HELD ONE');
  }
  g.noteSpawn('speck', 'x'.repeat(5000));
  assert.equal(g.get('speck').length, 4000, 'THE HELD GOAL IS CAPPED LIKE A HIRE FILE\'S');
  assert.equal(M.STANDING_GOAL_MAX, 4000);
};
test('B: a spawn without a goal holds none; a held goal is capped at 4000', () => K.aSpawnWithoutAGoalHoldsNone());

K.mainHoldsTheGoalBeforeTheCliStarts = (index = readSource('src/main/index.ts')) => {
  assert.match(index, /\n      standingGoals\.noteSpawn\(opts\.hive\.id, opts\.goal\);\n      const inj = await hive\.ensureAgent\(/, 'MAIN HOLDS THE SPAWN\'S GOAL BEFORE THE AGENT IS PROVISIONED');
  assert.equal(index.split('standingGoals.noteSpawn(').length - 1, 1);
  assert.match(index, /\nconst standingGoals = new StandingGoals\(\(\) => roster\.read\(\)\?\.agents \?\? null\);\nfunction standingGoalFromRoster\(agentId: string\): string \| null \{\n  return standingGoals\.get\(agentId\);\n\}\n/, 'THE HOOK SERVER READS THROUGH THE HELD GOALS');
  assert.match(index, /type AgentSpawnOptions = SpawnOptions & \{[^}]*startFresh\?: boolean; goal\?: string \};/, 'goal is a spawn option of its own');
  assert.doesNotMatch(index, /hive: \{[^}]*\bgoal\b/, 'never inside the hive meta (ensureAgent spreads that into registry.json)');
};
test('B: main notes the goal before provisioning, and the hook server reads through it', () => K.mainHoldsTheGoalBeforeTheCliStarts());

const SITES = [
  ['src/renderer/src/components/AddAgentModal.tsx', /\n      resumeSessionId: resuming \? resumeSessionId\.trim\(\) : undefined,\n(?:      \/\/[^\n]*\n)*      goal: goal\.trim\(\) \|\| undefined,\n/],
  ['src/renderer/src/components/CommandCenterPanel.tsx', /\n        hive,\n        goal: a\.goal,\n        resume,\n/],
  ['src/renderer/src/hooks/useHive.ts', /\n          resume: true,\n          goal: a\.goal,\n          hive\n/],
  ['src/renderer/src/hooks/useRestoreTeam.ts', /\n            resume: true,\n            goal: a\.goal,\n            hive: \{ id: a\.id, /]
];
K.rendererSendsTheGoal = (override = {}) => {
  for (const [rel, pin] of SITES) assert.match(override[rel] ?? readSource(rel), pin, `THE RENDERER SENDS THE GOAL WITH THE SPAWN (${path.basename(rel)})`);
  assert.match(override.preload ?? readSource('src/preload/index.ts'), /export interface SpawnPtyOptions \{[\s\S]*?\n  goal\?: string;\n[\s\S]*?\n\}/, 'SpawnPtyOptions carries goal');
};
test('B: every renderer worker spawn sends the goal (hire, respawn, revive, restore)', () => K.rendererSendsTheGoal());

// ─── (C) the bundled skills say Guppy ───────────────────────────────────────────────────────

const SKILLS = path.join(__dirname, '..', 'resources', 'skills');
K.skillsSayGuppy = (read = (f) => fs.readFileSync(f, 'utf8')) => {
  const dirs = fs.readdirSync(SKILLS).filter((d) => d.startsWith('md-'));
  assert.ok(dirs.length >= 3, 'found the md-* skills');
  for (const d of dirs) {
    assert.doesNotMatch(read(path.join(SKILLS, d, 'SKILL.md')), /munder[ -]?difflin/i, `NO "MUNDER DIFFLIN" IN A BUNDLED SKILL (${d})`);
  }
  assert.match(read(path.join(SKILLS, 'md-hive-sync', 'SKILL.md')), /Guppy hive sync/);
};
test('C: no bundled md-* skill says "Munder Difflin"', () => K.skillsSayGuppy());

// ─── MUTANT CENSUS ──────────────────────────────────────────────────────────────────────────

function mutateText(rel, edits, tag) {
  let text = readSource(rel);
  for (const [from, to] of edits) {
    const hits = text.split(from).length - 1;
    assert.equal(hits, 1, `mutant ${tag}: edit target must match EXACTLY ONCE, matched ${hits}: ${JSON.stringify(from.slice(0, 80))}`);
    text = text.replace(from, () => to);
  }
  return text;
}

const WSF = 'src/shared/workerStartup.ts';
const SGF = 'src/main/standingGoal.ts';
const MUTANTS = [
  { name: 'no "--": the prompt follows the flags bare', file: WSF, module: true,
    edits: [["  out.push('--', workerStartupPrompt(o.name));", '  out.push(workerStartupPrompt(o.name));']],
    killer: 'claudeFreshGetsPromptLast', dies: /FRESH CLAUDE: "--" THEN THE PROMPT, LAST/ },
  { name: 'codex is never prompted (a flag-led line read as owning the turn)', file: WSF, module: true,
    edits: [["  return args.length > 0 && !args[0].startsWith('-');", '  return true;']],
    killer: 'codexFreshGetsPromptLast', dies: /A FRESH CODEX WORKER GETS A START-UP PROMPT/ },
  { name: 'a resume is prompted too', file: WSF, module: true,
    edits: [['  if (!o.fresh || ownsFirstTurn(out, o.provider)) return', '  if (ownsFirstTurn(out, o.provider)) return']],
    killer: 'resumeGetsNothing', dies: /A RESUMED WORKER GETS NO START-UP PROMPT/ },
  { name: 'no strip: a relaunch stacks a second prompt (or keeps the first on a resume)', file: WSF, module: true,
    edits: [['    if (isWorkerStartup(out[i + 1])) out.splice(i, 2);\n    else i += 1;', '    i += 1;']],
    killer: 'relaunchIsIdempotent', dies: /A RELAUNCH RE-RUN CARRIES ONE START-UP PROMPT, NOT TWO/ },
  { name: 'a user --continue is prompted over', file: WSF, module: true,
    edits: [["'--continue', '-c', ", '']],
    killer: 'ownCommandLineWins', dies: /LEFT ALONE \(claude --continue\)/ },
  { name: 'a codex subcommand gets a prompt appended', file: WSF, module: true,
    edits: [["  return args.length > 0 && !args[0].startsWith('-');", '  return false;']],
    killer: 'ownCommandLineWins', dies: /A CODEX SUBCOMMAND OR PROMPT OF THE HUMAN'S OWN IS LEFT ALONE/ },
  { name: 'the prompt does not mention the briefing', file: WSF, module: true,
    edits: [["  '2. If your context has a <goal> block, that is your briefing: read it and do what it says to do first (for example its FIRST TURN).',\n", '']],
    killer: 'promptSaysWhatToDo', dies: /THE PROMPT TELLS THE WORKER TO ACT ON ITS BRIEFING/ },
  { name: 'main: fresh decided as "resumed"', file: 'src/main/index.ts',
    edits: [['{ fresh: !didResume, name: opts.hive.name,', '{ fresh: didResume, name: opts.hive.name,']],
    killer: 'mainAddsItAfterBothResumeBlocks', dies: /FRESH MEANS THIS SPAWN DID NOT RESUME/ },
  { name: 'main: the built args are dropped', file: 'src/main/index.ts',
    edits: [['    opts.args = w.args;\n', '']],
    killer: 'mainAddsItAfterBothResumeBlocks', dies: /AND THE ARGS ARE USED/ },
  { name: 'main: god and the assistant are prompted as workers', file: 'src/main/index.ts',
    edits: [['if (opts.hive && !opts.hive.isGod && !opts.hive.isAssistant && (claudeProvider', 'if (opts.hive && (claudeProvider']],
    killer: 'mainAddsItAfterBothResumeBlocks', dies: /WORKERS ONLY/ },
  { name: 'hive: codex does not report startsIdle (no codex worker is prompted)', file: 'src/main/hive.ts',
    edits: [['return { args: [...preArgs], env, startsIdle: true };', 'return { args: [...preArgs], env };']],
    killer: 'codexInjectionSaysItStartsIdle', dies: /A CODEX WITH developer_instructions REPORTS startsIdle/ },
  { name: 'roster only, as 1.1.108 (the held goal is ignored)', file: SGF, module: true,
    edits: [['    return this.held.get(agentId) ?? null;', '    return null;']],
    killer: 'heldGoalAnswersBeforeTheRoster', dies: /SESSIONSTART BEFORE THE ROSTER WRITE STILL CARRIES THE GOAL/ },
  { name: 'the held goal beats the roster (an Edit Agent save is ignored)', file: SGF, module: true,
    edits: [['  get(agentId: string): string | null {\n', '  get(agentId: string): string | null {\n    if (this.held.has(agentId)) return this.held.get(agentId) ?? null;\n']],
    killer: 'rosterWinsOnceItListsTheAgent', dies: /THE ROSTER WINS ONCE IT LISTS THE AGENT/ },
  { name: 'a goal-less spawn keeps the earlier goal', file: SGF, module: true,
    edits: [['    else this.held.delete(agentId);\n', '']],
    killer: 'aSpawnWithoutAGoalHoldsNone', dies: /A LATER SPAWN WITHOUT A GOAL DROPS THE HELD ONE/ },
  { name: 'no cap on the held goal', file: SGF, module: true,
    edits: [['  return t ? t.slice(0, STANDING_GOAL_MAX) : null;', '  return t ? t : null;']],
    killer: 'aSpawnWithoutAGoalHoldsNone', dies: /THE HELD GOAL IS CAPPED/ },
  { name: 'main: the goal is never noted', file: 'src/main/index.ts',
    edits: [['      standingGoals.noteSpawn(opts.hive.id, opts.goal);\n', '']],
    killer: 'mainHoldsTheGoalBeforeTheCliStarts', dies: /MAIN HOLDS THE SPAWN'S GOAL BEFORE THE AGENT IS PROVISIONED/ },
  { name: 'main: the hook server reads the roster alone', file: 'src/main/index.ts',
    edits: [['  return standingGoals.get(agentId);\n', '  return null;\n']],
    killer: 'mainHoldsTheGoalBeforeTheCliStarts', dies: /THE HOOK SERVER READS THROUGH THE HELD GOALS/ },
  { name: 'renderer: the hire does not send the goal', file: 'src/renderer/src/components/AddAgentModal.tsx', override: true,
    edits: [['      goal: goal.trim() || undefined,\n      // Provision', '      // Provision']],
    killer: 'rendererSendsTheGoal', dies: /THE RENDERER SENDS THE GOAL WITH THE SPAWN \(AddAgentModal\.tsx\)/ }
];

test('MUTANT CENSUS: every mutant applies once and dies at the assertion that names its guarantee', async (t) => {
  for (const m of MUTANTS) {
    await t.test(`mutant: ${m.name}`, () => {
      const text = mutateText(m.file, m.edits, m.name);
      const arg = m.module ? loadTs.fromText(m.file, text) : m.override ? { [m.file]: text } : text;
      assert.throws(() => K[m.killer](arg), (e) => {
        assert.match(String(e && e.message), m.dies, `${m.name}: died for the wrong reason: ${e && e.message}`);
        return true;
      });
    });
  }
  await t.test('mutant: a skill says Munder Difflin again', () => {
    assert.throws(() => K.skillsSayGuppy((f) => fs.readFileSync(f, 'utf8').replace('(guppy)', '(munder-difflin)')), /NO "MUNDER DIFFLIN" IN A BUNDLED SKILL/);
  });
});
