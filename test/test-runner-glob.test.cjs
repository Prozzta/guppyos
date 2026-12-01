/**
 * The focused-suite runner (test/tools/run-tests.cjs).
 *
 * The defect this pins: `node --test test/*.test.cjs` reached cmd.exe unexpanded on
 * Windows + Node 20, matched nothing, and exited having run ZERO tests. Every count ever
 * quoted from that script was really produced by hand-expanding the list. So the tests
 * that matter here are the ones about EMPTINESS - a run that executes nothing must never
 * be able to look like a pass - plus a pin on the package.json script itself, which is
 * the only thing that stops the glob quietly coming back.
 */
require('./tools/own-job.cjs');
// MUTANT-JOURNAL-GATE (god 5cc045/ed8032): this suite loads a file a census mutates in place (one load-ts never sees);
// refuse a tree a killed census left mutated, before anything is read.
require('./tools/mutant-runner-helper.cjs').gate(__filename);
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const runner = require('./tools/run-tests.cjs');
const { selectTestFiles } = runner;
// These runner-behaviour tests are not process-job integration tests. Pin their
// concurrency to the uncapped branch so a fresh npm-ci tree need not have bin/.
const run = (options) => runner.run({ jobRate: () => 0, mutantJournal: () => ({ owner: null, live: false, files: [] }), ...options });
const helper = require('./tools/mutant-runner-helper.cjs');
const os = require('node:os');
const { nodeEnv } = require('./tools/node-env.cjs');

test('MUTANT-JOURNAL-GATE bare node --test (god 5b1c57, Jim NIT): load-ts refuses mutated source under a dead-owner or foreign live journal, lets the census\'s own spawned suites (MUTANT_RUNNER_PID) and the runner itself load, and loads normally with no journal (MUTANT: a bare node --test runs on mutated bytes)', { timeout: 60_000 }, () => {
  const { spawnSync, spawn: spawnChild } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c90-bare-gate-'));
  fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'test', 'tools'), { recursive: true });
  for (const rel of ['test/load-ts.cjs', 'test/tools/mutant-runner-helper.cjs', 'test/tools/ps-env.cjs', 'test/tools/shared-temp.cjs']) {
    if (fs.existsSync(path.join(REPO, rel))) fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
  }
  const file = path.join(root, 'src', 'x.ts');
  fs.writeFileSync(file, 'export const x = 1;', 'utf8');
  const journal = (owner) => fs.writeFileSync(helper.journalPath(root), JSON.stringify({ owner, records: [{ file, original: Buffer.from('export const x = 1;').toString('base64') }] }), 'utf8');
  const bare = (env = {}) => spawnSync(process.execPath, ['-e', "process.stdout.write(String(require('./test/load-ts.cjs')('src/x.ts').x))"],
    { cwd: root, encoding: 'utf8', timeout: 30_000, env: nodeEnv({ ...process.env, NODE_PATH: path.join(REPO, 'node_modules'), MUTANT_RUNNER_PID: '', ...env }) });
  // No journal: loads.
  let r = bare(); assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, '1');
  // Dead owner, mutant on disk: a bare load is refused with the recover command; the bytes stay (recover() is the fix).
  fs.writeFileSync(file, 'export const x = 2;', 'utf8');
  journal({ pid: 2147483000, start: '2026-10-25T15:23:08Z' });
  r = bare(); assert.notEqual(r.status, 0, 'MUTANT: a bare node --test loaded the mutated bytes');
  assert.match(r.stderr, /refusing to load mutated source: an interrupted mutant runner \(pid 2147483000, dead\) left mutated files behind; run: node test\/tools\/claims90-m1-mutants\.cjs --recover-only\. Journaled: src[\\/]x\.ts/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'export const x = 2;');
  // In-process: the same refusal, and the runner's own pid may load (it is the one mutating).
  assert.throws(() => helper.assertUnmutated(root), /interrupted mutant runner \(pid 2147483000, dead\)/);
  journal({ pid: process.pid, start: 'x' }); assert.doesNotThrow(() => helper.assertUnmutated(root), 'the owner itself loads');
  // A live foreign owner: refused and named, unless this process is a suite that owner spawned (MUTANT_RUNNER_PID).
  const child = spawnChild(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    const start = helper.processStart(child.pid);
    assert.ok(start, 'the child start time reads');
    journal({ pid: child.pid, start });
    assert.equal(helper.journalState(root).live, true);
    r = bare(); assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`refusing to load mutated source: mutant runner pid ${child.pid} \\(started ${start.replace(/[.+*?()[\]]/g, '\\$&')}\\) is still mutating this tree; wait for it or stop it`));
    r = bare({ MUTANT_RUNNER_PID: String(child.pid) }); assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout, '2', 'the census\'s own suite measures the mutant');
  } finally { child.kill(); }
  // mutateFile hands the pid down to the suites it spawns.
  fs.rmSync(helper.journalPath(root)); fs.writeFileSync(file, 'export const x = 1;', 'utf8');
  const saved = process.env.MUTANT_RUNNER_PID; delete process.env.MUTANT_RUNNER_PID;
  try {
    helper.mutateFile(root, file, 'export const x = 1;', 'export const x = 3;');
    assert.equal(process.env.MUTANT_RUNNER_PID, String(process.pid));
    assert.doesNotThrow(() => helper.assertUnmutated(root));
    helper.restoreFile(root, file, 'export const x = 1;');
  } finally { if (saved === undefined) delete process.env.MUTANT_RUNNER_PID; else process.env.MUTANT_RUNNER_PID = saved; }
  assert.equal(fs.readFileSync(file, 'utf8'), 'export const x = 1;');
  fs.rmSync(root, { recursive: true, force: true });
});

test('MUTANT-JOURNAL-GATE NIT 1 (god 9cb49c, Jim 967fa3): new-floor-knowhow and rebrand-internal-names-182 read resources/memory-cli.cjs without load-ts and refuse a tree where a dead census left it mutated, before they read anything; the helper journals resources/ and scripts/ and nothing else (MUTANT: a bare node --test of either suite reads the mutated CLI)', { timeout: 120_000 }, () => {
  const { spawnSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c90-nit1-'));
  for (const dir of ['resources', 'scripts', 'src', 'docs', path.join('test', 'tools')]) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const SUITES = ['test/new-floor-knowhow.test.cjs', 'test/rebrand-internal-names-182.test.cjs'];
  // INT 1.1.103: both suites now require tools/own-job.cjs first (BARE-NODE-TEST-NO-OWNER); without run-tests.cjs
  // in this bare tree it says so on stderr and the suite runs on.
  // RUNNER-NOCOLOR-FORCECOLOR-STDERR: own-job.cjs requires tools/colour-env.cjs on load, so the bare tree carries it too.
  for (const rel of [...SUITES, 'test/tools/mutant-runner-helper.cjs', 'test/tools/ps-env.cjs', 'test/tools/own-job.cjs', 'test/tools/colour-env.cjs']) fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
  const cli = path.join(root, 'resources', 'memory-cli.cjs');
  const dead = { pid: 2147483000, start: '2026-10-25T15:23:08Z' };
  const journal = (file, owner = dead) => fs.writeFileSync(helper.journalPath(root), JSON.stringify({ owner, records: [{ file, original: Buffer.from('const CLAIM_VERBS = new Set([]);').toString('base64') }] }), 'utf8');
  const env = { ...process.env, NODE_PATH: path.join(REPO, 'node_modules'), MUTANT_RUNNER_PID: '' };
  delete env.NODE_OPTIONS; delete env.NODE_TEST_CONTEXT;
  const suite = (rel) => spawnSync(process.execPath, ['--test', '--test-reporter=tap', rel], { cwd: root, encoding: 'utf8', timeout: 60_000, env });
  for (const rel of SUITES) {
    const gate = path.basename(rel);
    fs.writeFileSync(cli, 'const CLAIM_VERBS = new Set(["mutant"]);', 'utf8');
    journal(cli);
    let r = suite(rel);
    assert.notEqual(r.status, 0, `${rel}: MUTANT: the suite ran over the mutated CLI`);
    assert.match(`${r.stdout}${r.stderr}`, new RegExp(`\\[${gate.replace(/\./g, '\\.')}\\] refusing to load mutated source: an interrupted mutant runner \\(pid 2147483000, dead\\) left mutated files behind; run: node test/tools/claims90-m1-mutants\\.cjs --recover-only\\. Journaled: resources[\\\\/]+memory-cli\\.cjs`), `${rel}: the refusal names the suite`);
    assert.equal(fs.readFileSync(cli, 'utf8'), 'const CLAIM_VERBS = new Set(["mutant"]);', 'a suite restores nothing');
    // (the reporter doubles a backslash in its # diagnostic lines, hence the one-or-more separator class).
    // The gate comes before any read: with the journal recovered the same suite gets past it (and then misses its
    // other fixtures in this bare tree, which is a different error).
    const lines = [];
    assert.equal(helper.recover(root, (l) => lines.push(l)), 1);
    assert.deepEqual(lines, [`[mutant-runner] restored ${path.join('resources', 'memory-cli.cjs')} left mutated by an interrupted run (pid 2147483000)`]);
    assert.equal(fs.readFileSync(cli, 'utf8'), 'const CLAIM_VERBS = new Set([]);');
    r = suite(rel);
    assert.doesNotMatch(`${r.stdout}${r.stderr}`, /mutated source/, `${rel}: no journal, no refusal`);
    assert.match(`${r.stdout}${r.stderr}`, /ENOENT/, `${rel}: past the gate, the bare tree's missing fixture is the error`);
  }
  // The helper journals src/, resources/ and scripts/ and refuses anything else, in and out of the tree.
  for (const file of [path.join(root, 'scripts', 'release-worktrees.cjs'), path.join(root, 'src', 'x.ts'), cli]) {
    journal(file); assert.deepEqual(helper.journalState(root).files, [path.relative(root, file)]);
  }
  for (const file of [path.join(root, 'docs', 'x.md'), path.join(root, 'package.json'), path.join(os.tmpdir(), 'x.ts')]) {
    journal(file); assert.throws(() => helper.journalState(root), /refusing mutant recovery path outside src\/, resources\/, scripts\//, file);
    assert.throws(() => helper.mutateFile(root, file, 'a', 'b'), /refusing mutant recovery path/);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('MUTANT-JOURNAL-GATE NIT 2 (god 9cb49c, Jim 967fa3): release-worktrees-mutants journals every mutant through the helper and recovers a killed run (--recover-only restores scripts/release-worktrees.cjs and says so) (MUTANT: the census writes the source directly, a killed row stays mutated with nothing to detect it)', { timeout: 60_000 }, () => {
  const { spawnSync } = require('node:child_process');
  const runner = 'test/tools/release-worktrees-mutants.cjs';
  const src = fs.readFileSync(path.join(REPO, runner), 'utf8');
  // The loop mutates and restores only through the helper (the finally cannot run after a kill; the journal can).
  assert.doesNotMatch(src, /fs\.writeFileSync\(/, 'MUTANT: the census writes a source file itself');
  assert.match(src, /\n {4}mutateFile\(ROOT, abs, original, mutated\);\r?\n {4}r = run\(\);\r?\n {2}\} finally \{\r?\n {4}restoreFile\(ROOT, abs, original\);/);
  assert.match(src, /\nrecover\(ROOT\);\r?\nif \(process\.argv\.includes\('--recover-only'\)\) process\.exit\(0\);/, 'recover before the baseline, then the recover-only exit');
  // A killed run: the journal names a dead owner and scripts/release-worktrees.cjs carries the mutant.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c90-nit2-'));
  fs.mkdirSync(path.join(root, 'scripts')); fs.mkdirSync(path.join(root, 'test', 'tools'), { recursive: true }); fs.mkdirSync(path.join(root, 'tools'));
  for (const rel of [runner, 'test/tools/mutant-runner-helper.cjs', 'test/tools/mutant-tap.cjs', 'test/tools/node-env.cjs', 'tools/node-env.cjs', 'test/tools/ps-env.cjs']) fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
  const file = path.join(root, 'scripts', 'release-worktrees.cjs');
  fs.writeFileSync(file, 'if (false) rotated = 1;\r\n', 'utf8');
  fs.writeFileSync(helper.journalPath(root), JSON.stringify({ owner: { pid: 2147483000, start: '2026-10-25T15:23:08Z' }, records: [{ file, original: Buffer.from('if (newest) rotated = 1;\r\n').toString('base64') }] }), 'utf8');
  const env = { ...process.env, MUTANT_RUNNER_PID: '' }; delete env.NODE_OPTIONS; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [runner, '--recover-only'], { cwd: root, encoding: 'utf8', timeout: 30_000, env });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`^\\[mutant-runner\\] restored scripts[\\\\/]release-worktrees\\.cjs left mutated by an interrupted run \\(pid 2147483000\\)$`, 'm'), 'MUTANT: a killed run restored nothing or said nothing');
  assert.equal(fs.readFileSync(file, 'utf8'), 'if (newest) rotated = 1;\r\n', 'the original bytes, CRLF kept');
  assert.equal(fs.existsSync(helper.journalPath(root)), false);
  assert.doesNotMatch(r.stdout, /BASELINE|KILLED|SURVIVED/, '--recover-only runs no census');
  fs.rmSync(root, { recursive: true, force: true });
});

test('MUTANT-JOURNAL-GATE (Jim 1b5d87/b0a10e): the runner refuses ANY mutant-runner journal in the tree, live owner (named) or dead (recover command printed), and runs with none; recover() prints each file it restores (MUTANT: runs on mutated bytes / restores silently)', () => {
  const e = sink();
  const { spawn, calls } = fakeSpawn({ status: 0 });
  // Live owner: injected state (a live pid with a matching start time cannot be faked from a test).
  const live = { owner: { pid: 4242, start: '2026-10-25T15:23:08Z' }, live: true, files: ['src/main/nativeMemory/format.ts'] };
  assert.equal(runner.run({ jobRate: () => 0, testDir: 'test', readdir: () => ['a.test.cjs'], spawn, err: e.write, log: () => {}, mutantJournal: () => live }), 1);
  assert.match(e.lines.join('\n'), /refusing to run on mutated source: mutant runner pid 4242 \(started 2026-10-25T15:23:08Z\) is still mutating this tree; wait for it or stop it\. Journaled: src\/main\/nativeMemory\/format\.ts/);
  // Dead owner: a REAL journal in a temp tree, written by the helper, its owner a pid that is not running.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c90-journal-'));
  fs.mkdirSync(path.join(root, 'src'));
  const file = path.join(root, 'src', 'format.ts');
  fs.writeFileSync(file, 'return compact;', 'utf8');
  fs.writeFileSync(helper.journalPath(root), JSON.stringify({ owner: { pid: 2147483000, start: '2026-10-25T15:23:08Z' }, records: [{ file, original: Buffer.from('return compact;').toString('base64') }] }), 'utf8');
  fs.writeFileSync(file, 'return full;', 'utf8');
  const state = helper.journalState(root);
  assert.equal(state.live, false); assert.deepEqual(state.files, [path.join('src', 'format.ts')]);
  const d = sink();
  assert.equal(runner.run({ jobRate: () => 0, testDir: 'test', readdir: () => ['a.test.cjs'], spawn, cwd: root, err: d.write, log: () => {} }), 1, 'MUTANT: the suite ran on the mutated bytes');
  assert.match(d.lines.join('\n'), /refusing to run on mutated source: an interrupted mutant runner \(pid 2147483000, dead\) left mutated files behind; run: node test\/tools\/claims90-m1-mutants\.cjs --recover-only\. Journaled: src[\\/]format\.ts/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'return full;', 'the runner itself restores nothing');
  assert.equal(calls.length, 0, 'nothing spawned on a mutated tree');
  // recover() puts the bytes back and says so.
  const lines = [];
  assert.equal(helper.recover(root, (l) => lines.push(l)), 1);
  assert.equal(fs.readFileSync(file, 'utf8'), 'return compact;');
  assert.deepEqual(lines, [`[mutant-runner] restored ${path.join('src', 'format.ts')} left mutated by an interrupted run (pid 2147483000)`]);
  assert.equal(fs.existsSync(helper.journalPath(root)), false);
  // No journal: the real helper reads the tree and the run goes on.
  const ok = sink();
  const code = runner.run({ jobRate: () => 0, testDir: 'test', readdir: () => ['a.test.cjs'], spawn, cwd: root, err: ok.write, log: () => {} });
  assert.doesNotMatch(ok.lines.join('\n'), /mutated source/);
  assert.notEqual(code, undefined);
  fs.rmSync(root, { recursive: true, force: true });
});

test('MUTANT-JOURNAL NO-BYPASS (god 5cc045/ed8032, Jim 967fa3/29e886): every test/tools/*mutants.cjs mutates only through the helper (recover before anything, mutateFile/restoreFile, no direct write), and every suite that loads a file a census mutates passes the journal check at module top: load-ts, assertUnmutated(REPO, ...) or gate(__filename) (MUTANT: a 12th runner writes source with no journal / a suite reads a journaled file ungated)', () => {
  const tools = path.join(REPO, 'test', 'tools');
  const runners = fs.readdirSync(tools).filter((f) => /mutants?\.cjs$/.test(f) && f !== 'mutant-runner-helper.cjs');
  assert.ok(runners.length >= 17, `the census runners are found (${runners.length})`);
  // Files a census mutates: every code-file literal in a runner (a path, a basename handed to path.join, or a
  // mutant's file) except the suites it spawns. TypeScript is gated by load-ts; the rest must be gated by hand.
  const mutable = new Set();
  const direct = /\bfs\.(?:writeFileSync|appendFileSync|copyFileSync|renameSync|writeFile|truncateSync|promises)\b|\bfsp\.writeFile\b|[^.\w]writeFileSync\(/;
  for (const f of runners) {
    const src = fs.readFileSync(path.join(tools, f), 'utf8');
    assert.match(src, /require\('\.\/mutant-runner-helper\.cjs'\)/, `${f}: requires the journal helper`);
    assert.match(src, /\brecover\((?:ROOT|REPO|root)\)/, `${f}: recovers an interrupted run before anything else`);
    assert.match(src, /\bmutateFile\(/, `${f}: mutates through the helper`);
    assert.match(src, /\brestoreFile\(/, `${f}: restores through the helper`);
    assert.match(src, /\bcheckAnchors\(/, `${f}: checks every anchor before mutating (god eac6c9)`);
    assert.doesNotMatch(src, direct, `${f}: MUTANT: writes a file without the journal`);
    const code = src.replace(/require\((['"])[^'"]+\1\)/g, '');
    for (const m of code.matchAll(/'([\w./-]+\.(?:cjs|mjs|js|cs))'/g)) {
      const base = path.basename(m[1]);
      if (!/\.test\.cjs$/.test(base)) mutable.add(base);
    }
  }
  for (const known of ['run-tests.cjs', 'memory-cli.cjs', 'release-worktrees.cjs', 'electron-bin.cjs', 'guppy-heavyjob.cs']) {
    assert.ok(mutable.has(known), `the scan finds ${known} among the mutated files`);
  }
  // A suite a census mutates directly is a code file too (heavy-cpu-harness-191 is both the suite and a mutant file).
  mutable.add('heavy-cpu-harness-191.test.cjs');
  const suites = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (/\.test\.cjs$/.test(e.name)) suites.push(p);
    }
  })(path.join(REPO, 'test'));
  const gated = (src) => /require\('(?:\.\.?\/)+load-ts\.cjs'\)/.test(src) || /\.assertUnmutated\(REPO,/.test(src) || /\.gate\(__filename\)/.test(src);
  const ungated = [];
  for (const s of suites) {
    const src = fs.readFileSync(s, 'utf8');
    const own = path.basename(s);
    const hits = [...mutable].filter((b) => b !== own && src.includes(b));
    if (hits.length && !gated(src)) ungated.push(`${path.relative(REPO, s)} (${hits.join(', ')})`);
  }
  assert.deepEqual(ungated, [], 'MUTANT: a suite loads a census-mutated file with no journal check');
  assert.ok(suites.some((s) => /heavy-cpu-harness-191\.test\.cjs$/.test(s) && gated(fs.readFileSync(s, 'utf8'))), 'the suite its own census mutates is gated too');
});

test('MUTANT-JOURNAL-GATE gate(__filename) names the suite from the repo root; the runner lets exactly the census\'s own spawned suites (MUTANT_RUNNER_PID = live owner) run on a live journal, like load-ts (MUTANT: the census\'s own runner-driven suites are refused / a stray pid bypasses)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c90-gate-'));
  fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'test', 'tools'), { recursive: true });
  for (const rel of ['test/tools/mutant-runner-helper.cjs', 'test/tools/ps-env.cjs']) fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
  const local = require(path.join(root, 'test', 'tools', 'mutant-runner-helper.cjs'));
  const suite = path.join(root, 'test', 'x.test.cjs');
  assert.doesNotThrow(() => local.gate(suite), 'no journal: the suite loads');
  const file = path.join(root, 'src', 'x.ts');
  fs.writeFileSync(file, 'export const x = 2;', 'utf8');
  fs.writeFileSync(local.journalPath(root), JSON.stringify({ owner: { pid: 2147483000, start: 'x' }, records: [{ file, original: Buffer.from('export const x = 1;').toString('base64') }] }), 'utf8');
  assert.throws(() => local.gate(suite), /^Error: \[test\/x\.test\.cjs\] refusing to load mutated source: an interrupted mutant runner \(pid 2147483000, dead\)/, 'MUTANT: the gate names nothing or loads');
  fs.rmSync(root, { recursive: true, force: true });
  // The runner gate: a live foreign owner refuses, unless this process is a suite that owner spawned.
  const live = { owner: { pid: 4242, start: '2026-10-25T15:23:08Z' }, live: true, files: ['test/tools/run-tests.cjs'] };
  const base = { jobRate: () => 0, testDir: 'test', readdir: () => ['a.test.cjs'], log: () => {}, mutantJournal: () => live };
  const own = sink(); const ownSpawn = fakeSpawn({ status: 0 });
  runner.run({ ...base, spawn: ownSpawn.spawn, err: own.write, processEnv: { ...process.env, MUTANT_RUNNER_PID: '4242' } });
  assert.doesNotMatch(own.lines.join('\n'), /mutated source/, 'MUTANT: the census\'s own suite is refused');
  assert.ok(ownSpawn.calls.length > 0, 'the census\'s own suite runs');
  const stray = sink(); const straySpawn = fakeSpawn({ status: 0 });
  assert.equal(runner.run({ ...base, spawn: straySpawn.spawn, err: stray.write, processEnv: { ...process.env, MUTANT_RUNNER_PID: '1' } }), 1);
  assert.match(stray.lines.join('\n'), /refusing to run on mutated source: mutant runner pid 4242/, 'a stray pid does not bypass');
  assert.equal(straySpawn.calls.length, 0);
  // A dead owner is never bypassed, whatever the pid says.
  const dead = sink(); const deadSpawn = fakeSpawn({ status: 0 });
  assert.equal(runner.run({ ...base, mutantJournal: () => ({ ...live, live: false }), spawn: deadSpawn.spawn, err: dead.write, processEnv: { ...process.env, MUTANT_RUNNER_PID: '4242' } }), 1);
  assert.match(dead.lines.join('\n'), /an interrupted mutant runner \(pid 4242, dead\)/);
  assert.equal(deadSpawn.calls.length, 0);
});

test('MUTANT ANCHORS (god eac6c9): every census checks all of its anchors through the helper before mutating anything, and --anchors-only runs just that check: a missing or duplicated anchor is a named failure here, not a half-run census (MUTANT: a stale anchor aborts a census quietly / a row is skipped as INERT)', { timeout: 120_000 }, () => {
  const { spawnSync } = require('node:child_process');
  // The unit: one file, one good row, one missing, one duplicated; the throw names each bad row and nothing is written.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'c90-anchors-'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'x.ts'), 'const a = 1;\r\nconst b = 2;\r\nconst b2 = 2;\r\n', 'utf8');
  const rows = [
    { name: 'good', file: 'src/x.ts', from: 'const a = 1;' },
    { name: 'gone', file: 'src/x.ts', from: 'const c = 3;' },
    { name: 'twice', file: 'src/x.ts', from: '= 2;' },
    { name: 'nofile', file: 'src/y.ts', from: 'const a = 1;' },
  ];
  assert.throws(() => helper.checkAnchors(root, rows), (e) => {
    assert.match(e.message, /^INERT mutants, nothing mutated:/);
    assert.match(e.message, /gone: anchor missing in src[\\/]x\.ts/);
    assert.match(e.message, /twice: anchor not unique \(2\) in src[\\/]x\.ts/);
    assert.match(e.message, /nofile: anchor file missing in src[\\/]y\.ts/);
    assert.doesNotMatch(e.message, /good:/);
    return true;
  }, 'MUTANT: a bad anchor is not a failure, or is not named');
  assert.equal(helper.checkAnchors(root, [rows[0], { name: 'lf', file: 'src/x.ts', from: 'const a = 1;\nconst b = 2;' }]), 2, 'good rows pass, matched on LF-normalised text');
  fs.rmSync(root, { recursive: true, force: true });
  // Every census in the tree: --anchors-only must say how many rows it checked and exit 0, touching nothing.
  const tools = path.join(REPO, 'test', 'tools');
  const runners = fs.readdirSync(tools).filter((f) => /mutants?\.cjs$/.test(f) && f !== 'mutant-runner-helper.cjs');
  const env = { ...process.env, MUTANT_RUNNER_PID: '' };
  delete env.NODE_OPTIONS; delete env.NODE_TEST_CONTEXT;
  const bad = [];
  let rowsChecked = 0;
  for (const f of runners) {
    const r = spawnSync(process.execPath, [path.join(tools, f), '--anchors-only'], { cwd: REPO, encoding: 'utf8', windowsHide: true, timeout: 60_000, env });
    const m = /anchors ok: (\d+) rows/.exec(r.stdout || '');
    if (r.status !== 0 || !m) bad.push(`${f}: status ${r.status}\n${r.stdout}\n${r.stderr}`);
    else rowsChecked += Number(m[1]);
  }
  assert.deepEqual(bad, [], 'MUTANT: a census cannot mutate one of its rows');
  assert.ok(rowsChecked >= 300, `the censuses check their rows (${rowsChecked})`);
  assert.equal(fs.existsSync(helper.journalPath(REPO)), false, 'the anchor check journals nothing');
});

const REPO = path.resolve(__dirname, '..');
const TEST_DIR = path.join(REPO, 'test');

/** A spawn stub that records its call and reports the given result. */
function fakeSpawn(result = { status: 0 }) {
  const calls = [];
  const spawn = (args, opts) => { calls.push({ args, opts }); return result; };
  return { spawn, calls };
}

function sink() {
  const lines = [];
  return { lines, write: (l) => lines.push(l) };
}

test('selectTestFiles takes every *.test.cjs and nothing else, sorted', () => {
  const { files, total } = selectTestFiles(
    ['zeta.test.cjs', 'alpha.test.cjs', 'tools', 'README.md', 'helper.cjs', 'thing.test.js']
  );
  assert.deepStrictEqual(files, ['alpha.test.cjs', 'zeta.test.cjs']);
  assert.strictEqual(total, 2);
});

test('discoverTestFiles retains feature-relative paths for opted-in nested test groups', () => {
  const tree = {
    test: [{ name: 'area', isDirectory: () => true, isFile: () => false }, { name: 'root.test.cjs', isDirectory: () => false, isFile: () => true }],
    [path.join('test', 'area')]: [{ name: 'nested.test.cjs', isDirectory: () => false, isFile: () => true }, { name: 'note.md', isDirectory: () => false, isFile: () => true }]
  };
  assert.deepStrictEqual(runner.discoverTestFiles('test', (p) => tree[p], ['area']), [path.join('area', 'nested.test.cjs'), 'root.test.cjs']);
});

test('filters narrow by case-insensitive substring, de-duplicated and sorted', () => {
  const entries = ['wake-cold-boot.test.cjs', 'wake-stall.test.cjs', 'canary-lock.test.cjs', 'queue.test.cjs'];
  const { files, unmatched, total } = selectTestFiles(entries, ['WAKE', 'wake-stall', 'canary']);
  assert.deepStrictEqual(files, ['canary-lock.test.cjs', 'wake-cold-boot.test.cjs', 'wake-stall.test.cjs']);
  assert.deepStrictEqual(unmatched, []);
  assert.strictEqual(total, 4);
});

test('a filter that matches nothing is reported, not silently dropped', () => {
  const { unmatched } = selectTestFiles(['a.test.cjs'], ['a', 'nope']);
  assert.deepStrictEqual(unmatched, ['nope']);
});

test('THE REGRESSION: an empty test directory exits NON-ZERO and never spawns', () => {
  const { spawn, calls } = fakeSpawn();
  const e = sink();
  const code = run({ testDir: 'test', readdir: () => ['README.md', 'tools'], spawn, err: e.write, log: () => {} });
  assert.notStrictEqual(code, 0, 'a run that executed nothing must not report success');
  assert.strictEqual(calls.length, 0);
  assert.match(e.lines.join('\n'), /executed nothing/);
});

test('a typo in a filter fails the run rather than passing the files that did match', () => {
  const { spawn, calls } = fakeSpawn();
  const e = sink();
  const code = run({
    testDir: 'test', filters: ['wake', 'waek'],
    readdir: () => ['wake-stall.test.cjs'], spawn, err: e.write, log: () => {}
  });
  assert.notStrictEqual(code, 0);
  assert.strictEqual(calls.length, 0, 'nothing may run until the caller has the suite they asked for');
  assert.match(e.lines.join('\n'), /waek/);
});

test('the expanded file list is passed to node --test - no glob character survives', () => {
  const { spawn, calls } = fakeSpawn({ status: 0 });
  const code = run({
    testDir: path.join('/repo', 'test'), cwd: '/repo',
    readdir: () => ['b.test.cjs', 'a.test.cjs'], spawn, log: () => {}
  });
  assert.strictEqual(code, 0);
  assert.strictEqual(calls.length, 1);
  const args = calls[0].args;
  assert.strictEqual(args[0], '--test');
  // TEST-RUNNER-FILE-TIMEOUT: the runner's own options come first; the files are the tail.
  const fileArgs = args.slice(-2);
  assert.ok(args.every((a) => !a.includes('*')), `glob leaked into ${args.join(' ')}`);
  assert.ok(fileArgs.every((a) => a.endsWith('.test.cjs')));
  assert.strictEqual(args.filter((a) => a.endsWith('.test.cjs')).length, 2, 'exactly the selected files');
  assert.deepStrictEqual(fileArgs.map((a) => path.basename(a)), ['a.test.cjs', 'b.test.cjs']);
});

test('a self-queried hard-capped heavy job scales node test concurrency and its startup gate', () => {
  const { spawn, calls } = fakeSpawn({ status: 0 });
  const gates = [];
  const logs = sink();
  const code = run({
    testDir: 'test', readdir: () => ['a.test.cjs'], spawn, log: logs.write,
    processEnv: {}, cores: 32, jobRate: () => 5000,
    startGate: ({ slots }) => { gates.push(slots); return null; },
  });
  assert.strictEqual(code, 0);
  assert.deepStrictEqual(gates, [4], 'the gate uses the 16-core capped share');
  assert.ok(calls[0].args.includes('--test-concurrency=16'), calls[0].args.join(' '));
  assert.match(logs.lines.join('\n'), /heavy CPU rate 5000: node concurrency 16 of 32 visible cores/);
  assert.strictEqual(runner.cappedCores({}, 1, 5000), 1, 'one visible core remains one');
  let helperCall;
  assert.equal(runner.selfJobRate({ env: {}, platform: 'win32', spawnSyncFn: (...args) => { helperCall = args; return { status: 0, stdout: '{"cap":true,"rate":5000}' }; } }), 5000, 'self-query makes Bash and PowerShell joins cap-aware');
  assert.equal(helperCall[0], runner.HEAVYJOB_HELPER, 'self-query uses this branch\'s built helper, not PATH');
  assert.deepEqual(helperCall[1], ['self-query']);
  assert.throws(
    () => runner.selfJobRate({ env: {}, platform: 'win32', spawnSyncFn: () => ({ status: 2, stderr: 'usage: guppy-heavyjob join ...' }) }),
    /self-query is unavailable/,
    'an old helper without self-query is a named failure, never an uncapped zero'
  );
  const notices = sink();
  assert.equal(
    runner.selfJobRate({ env: {}, platform: 'win32', notice: notices.write, spawnSyncFn: () => ({ error: Object.assign(new Error('not found'), { code: 'ENOENT' }) }) }),
    0,
    'a fresh npm-ci tree has no helper and therefore no cap information'
  );
  assert.match(notices.lines.join('\n'), /helper is not built .*CPU cap unknown/);
  assert.equal(runner.selfJobRate({ env: { GUPPY_HEAVY_CPU_CAP: '0' }, platform: 'win32', spawnSyncFn: () => ({ stdout: '{"cap":true,"rate":5000}' }) }), 0, 'an explicit cap-off override wins');
  assert.equal(runner.selfJobRate({ env: {}, platform: 'win32', spawnSyncFn: () => ({ status: 0, stdout: '{"cap":false,"rate":0}' }) }), 0, 'an uncapped job reports no usable rate');

  const queryFailure = sink();
  assert.equal(run({
    testDir: 'test', readdir: () => ['a.test.cjs'], spawn: fakeSpawn({ status: 0 }).spawn,
    log: () => {}, err: queryFailure.write, jobRate: () => { throw new Error('self-query unsupported'); }
  }), 1);
  assert.match(queryFailure.lines.join('\n'), /cannot query heavy CPU cap: Error: self-query unsupported/);

  const open = fakeSpawn({ status: 0 });
  const openGates = [];
  assert.strictEqual(run({
    testDir: 'test', readdir: () => ['a.test.cjs'], spawn: open.spawn, log: () => {},
    processEnv: {}, cores: 32, jobRate: () => 0,
    startGate: ({ slots }) => { openGates.push(slots); return null; },
  }), 0);
  assert.deepStrictEqual(openGates, [8], 'cap-off preserves the 32-core startup gate');
  assert.ok(!open.calls[0].args.some((arg) => arg.startsWith('--test-concurrency=')), 'the uncapped 32-core default is not artificially restricted');
});

// ── TEST-RUNNER-FILE-TIMEOUT (1.1.76): a file that never finishes is a NAMED failure ──────────

test('every run carries the per-file wall-clock limit, the normal reporter, and the timeout reporter', () => {
  const tap = fakeSpawn({ status: 0 });
  run({ testDir: 'test', readdir: () => ['a.test.cjs'], spawn: tap.spawn, log: () => {}, isTTY: false, timeoutMs: 1234, eventsFile: 'ev.jsonl', readFile: () => '', removeFile: () => {} });
  const a = tap.calls[0].args;
  // GUPPY-NODE-LTS: the backstop is the runner's own (Node 24's --test-timeout never kills a file whose
  // tests passed but which does not exit), so node --test gets NO --test-timeout; the files get the preload.
  assert.ok(!a.some((x) => x.startsWith('--test-timeout')), `MUTANT: the backstop leans on node's --test-timeout again: ${a.join(' ')}`);
  const env = tap.calls[0].opts.env;
  assert.ok(String(env.NODE_OPTIONS).includes(env.GUPPY_FILE_BACKSTOP_OPT) && env.GUPPY_FILE_BACKSTOP_OPT.includes('file-backstop-preload.cjs'), 'every file records itself for the backstop');
  assert.strictEqual(env.GUPPY_FILE_BACKSTOP, 'ev.jsonl.starts');
  assert.ok(runner.backstopMs(1234) > 1234, 'the backstop comes after the watchdog\'s tree kill');
  const reporters = a.flatMap((x, i) => (x === '--test-reporter' ? [a[i + 1]] : []));
  const dests = a.flatMap((x, i) => (x === '--test-reporter-destination' ? [a[i + 1]] : []));
  assert.strictEqual(reporters[0], 'tap', 'off a terminal the gate logs keep TAP (node --test\'s own default)');
  assert.strictEqual(dests[0], 'stdout');
  assert.strictEqual(path.basename(reporters[1]), 'file-timeout-reporter.cjs');
  assert.strictEqual(dests[1], 'ev.jsonl');
  const tty = fakeSpawn({ status: 0 });
  run({ testDir: 'test', readdir: () => ['a.test.cjs'], spawn: tty.spawn, log: () => {}, isTTY: true, readFile: () => '', removeFile: () => {} });
  assert.strictEqual(tty.calls[0].args[tty.calls[0].args.indexOf('--test-reporter') + 1], 'spec', 'on a terminal: spec, as before');
});

test('the limit: TEST_FILE_TIMEOUT_MS when it is a positive integer, else the generous default', () => {
  assert.strictEqual(runner.fileTimeoutMs({}), runner.FILE_TIMEOUT_MS);
  assert.ok(runner.FILE_TIMEOUT_MS >= 25 * 60_000, 'above the longest explicit per-test timeout in the suite (25 min)');
  assert.strictEqual(runner.fileTimeoutMs({ TEST_FILE_TIMEOUT_MS: '90000' }), 90_000);
  for (const bad of ['0', '-5', 'abc', '1.5', '']) assert.strictEqual(runner.fileTimeoutMs({ TEST_FILE_TIMEOUT_MS: bad }), runner.FILE_TIMEOUT_MS, bad);
});

test('a recorded file timeout is NAMED and fails the run, even when node --test itself exits 0', () => {
  const rec = (file) => JSON.stringify({ file, message: 'timed out' });
  // The reporter's record file (node --test's backstop) and the watchdog's (the tree kill): the
  // runner reads both, and one file named by both is ONE timed-out file.
  const files = { ev: `${rec('C:/r/test/hung.test.cjs')}\n{torn`, 'ev.watchdog': `${rec('C:/r/test/hung.test.cjs')}\n${rec('C:/r/test/other.test.cjs')}\n` };
  for (const status of [0, 1]) {
    const e = sink();
    const removed = [];
    let stopped = 0;
    const code = run({ testDir: 'test', readdir: () => ['hung.test.cjs', 'other.test.cjs'], spawn: fakeSpawn({ status }).spawn, log: () => {}, err: e.write, timeoutMs: 5000, eventsFile: 'ev', readFile: (p) => files[p] ?? '', removeFile: (p) => removed.push(p), watchdog: () => ({ stop: () => { stopped += 1; } }) });
    assert.notStrictEqual(code, 0, `status ${status}: a hung file never passes`);
    assert.match(e.lines.join('\n'), /FILE TIMED OUT after 5000 ms .*hung\.test\.cjs/);
    assert.match(e.lines.join('\n'), /FILE TIMED OUT after 5000 ms .*other\.test\.cjs/);
    assert.match(e.lines.join('\n'), /2 test file\(s\) timed out - the run FAILS/, 'merged and de-duplicated');
    assert.deepStrictEqual(removed.sort(), ['ev', 'ev.watchdog'], 'both record files are cleaned up');
    assert.strictEqual(stopped, 1, 'the watchdog is stopped once the run ends');
  }
  const clean = sink();
  assert.strictEqual(run({ testDir: 'test', readdir: () => ['a.test.cjs'], spawn: fakeSpawn({ status: 0 }).spawn, log: () => {}, err: clean.write, readFile: () => '', removeFile: () => {} }), 0);
  assert.doesNotMatch(clean.lines.join('\n'), /TIMED OUT/);
});

test('the timeout reporter records every failure while retaining exactly one file-level timeout record', async () => {
  const reporter = require('./tools/file-timeout-reporter.cjs');
  const F = 'C:\\r\\test\\x.test.cjs';
  const fail = (data) => ({ type: 'test:fail', data });
  const events = [
    fail({ name: F, file: F, nesting: 0, details: { error: { failureType: 'testTimeoutFailure', message: 'test timed out after 5ms' } } }),
    fail({ name: 'a slow test', file: F, nesting: 0, details: { error: { failureType: 'testTimeoutFailure' } } }),
    fail({ name: F, file: F, nesting: 0, details: { error: { failureType: 'testCodeFailure' } } }),
    fail({ name: F, file: F, nesting: 1, details: { error: { failureType: 'testTimeoutFailure' } } }),
    { type: 'test:pass', data: { name: F, file: F, nesting: 0 } }
  ];
  async function* source() { for (const e of events) yield e; }
  const out = [];
  for await (const chunk of reporter(source())) out.push(chunk);
  const records = out.map(JSON.parse);
  assert.strictEqual(records.filter((r) => r.file && r.message).length, 1);
  assert.deepStrictEqual(records.find((r) => r.file && r.message), { file: F, message: 'test timed out after 5ms' });
  assert.deepStrictEqual(records.filter((r) => r.failure).map((r) => r.failure.name), [F, 'a slow test', F, F]);
});

// THE rc/1.1.76 HANG, for real: a ConPTY killed before its first output (node-pty defers the kill
// until then), so the file's process never exits and its conhost is NOT in node's kill-on-close job.
// Plus a plain child process. After the run, nothing the hung file started may still be running.
const NODE_PTY = path.join(REPO, 'node_modules', 'node-pty');
const HAS_PTY = process.platform === 'win32' && fs.existsSync(NODE_PTY);

// TEST-GLOB-PID-RECYCLE: the hung file records its pid AND birth, and only what that process started is
// listed or killed. ParentProcessId alone once listed the Human's HWiNFO64.EXE (an older process whose
// long-gone parent had the same pid) and process.kill'ed it.
const own = require('./tools/own-procs.cjs');
const { readRec } = own;
/** What a hung file left running: its own tree (own-procs ownTree), killed (verified) so a red run strands nothing.
 *  A record that cannot be right (an OLDER process under the pid) throws: never an empty, vacuous list. */
function leftBehind(rec) {
  const { tree } = own.ownTreeOrThrow(own.processTable(), rec);
  own.killVerified(tree);
  // GATE178-WATCHDOG-LATE-SNAPSHOT-RED-108: each leftover names its parent, so an orphan (a conhost whose
  // file process is gone) reads as one in the red without a rerun.
  return tree.map((r) => `${r.pid} ${r.name} ppid=${r.ppid}`);
}
/** The hung file's node child: gone, or (polled 5 s) still ours. A pid that now belongs to another process is gone. */
function childStillRunning(rec) {
  const { spawnSync } = require('node:child_process');
  let alive = true;
  for (let i = 0; i < 20 && alive; i++) { try { process.kill(rec.pid, 0); spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},250)']); } catch { alive = false; } }
  if (!alive || process.platform !== 'win32') return alive;
  const { root } = own.ownTreeOrThrow(own.processTable(), rec);
  if (root) own.killVerified([root]);
  return !!root;
}

/**
 * GATE-178 (re-gate round 3, both sides, 2026-10-02): every assertion of the END TO END test passed,
 * then its cleanup threw EBUSY: a process of the killed tree still had the temp folder in use, and
 * the old cleanup gave it 5 x 200 ms. Process teardown on a loaded machine can take longer than
 * that. The folder is removed once it is FREE, waiting up to `budgetMs` (counted); only a folder
 * still in use after that is a failure, and it names the processes still running.
 */
const CLEANUP_BUDGET_MS = 30_000;
function removeWhenFree(dir, { budgetMs = CLEANUP_BUDGET_MS, rm = (d) => fs.rmSync(d, { recursive: true, force: true }), now = Date.now, pause = () => require('node:child_process').spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},250)']) } = {}) {
  const t0 = now();
  for (;;) {
    try { rm(dir); return { removed: true, waitedMs: now() - t0 }; } catch (err) {
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(err.code)) throw err;
      if (now() - t0 >= budgetMs) return { removed: false, waitedMs: now() - t0, code: err.code };
    }
    pause();
  }
}

/** The processes started in the last `seconds` (for the message when a folder stays in use). */
function recentProcesses(seconds = 120) {
  try {
    return require('node:child_process').execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.CreationDate -gt (Get-Date).AddSeconds(-${seconds}) } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }`],
    { encoding: 'utf8', windowsHide: true, env: require('./tools/ps-env.cjs').psEnv() }).split(/\r?\n/).filter(Boolean).join(', ');
  } catch (e) { return `(no process list: ${e.message})`; }
}

test('GATE-178: the temp folder of a killed tree is removed once free, not after a fixed 1 s; a folder still in use past the budget fails', { timeout: 60_000 }, () => {
  const os = require('node:os');
  const { spawn, spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-cleanup-'));
  // A process whose working directory IS the folder, ending 2 s from now: a slow teardown.
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], { cwd: dir, stdio: 'ignore', windowsHide: true });
  try {
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},200)']);
    if (process.platform === 'win32') {
      // While the holder lives the folder cannot be removed: the reason removeWhenFree exists. Node 20
      // says EBUSY, Node 24 EPERM (Jim, gate of 62c39414); neither removes it. One try, no retries: Node
      // 24's rmSync retries EPERM, so a retrying call could outlast the 2 s holder and prove nothing.
      let code = null;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { code = e.code; }
      assert.ok(['EBUSY', 'EPERM'].includes(code), `a folder in use is not removed (got ${code})`);
      assert.equal(fs.existsSync(dir), true, 'the folder in use is still there');
    }
    const r = removeWhenFree(dir);
    assert.equal(r.removed, true, `A FOLDER FREED WITHIN THE BUDGET IS REMOVED (${JSON.stringify(r)})`);
    assert.equal(fs.existsSync(dir), false);
    if (process.platform === 'win32') {
      // ...and only once it was free: the holder had exited by then, on every Node.
      assert.throws(() => process.kill(holder.pid, 0), /ESRCH/, 'removed only after the process using it exited');
    }
    // ...and one that never frees is reported, not waited on for ever.
    let t = 0;
    const never = removeWhenFree('x', { budgetMs: 1_000, rm: () => { const e = new Error('busy'); e.code = 'EBUSY'; throw e; }, now: () => t, pause: () => { t += 250; } });
    assert.deepEqual(never, { removed: false, waitedMs: 1_000, code: 'EBUSY' }, 'A FOLDER STILL IN USE PAST THE BUDGET IS REPORTED');
    assert.throws(() => removeWhenFree('x', { rm: () => { const e = new Error('nope'); e.code = 'EACCES'; throw e; } }), /nope/, 'any other error is thrown at once');
  } finally {
    try { holder.kill(); } catch { /* gone */ }
    removeWhenFree(dir);
  }
});

test('END TO END: a file that finishes its tests but never exits is killed at the limit with its WHOLE tree (ConPTY conhost too), NAMED, fails the run', { timeout: 120_000 }, () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-timeout-'));
  let failed = null;
  try {
    const pidFile = path.join(dir, 'grandchild.pid');
    const filePidFile = path.join(dir, 'file.pid');
    fs.writeFileSync(path.join(dir, 'a-hung.test.cjs'), [
      "const test = require('node:test');",
      "const fs = require('node:fs');",
      "test('done, but a handle, a child and (win32) a ConPTY killed before its first output stay', async () => {",
      "  const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      `  fs.writeFileSync(${JSON.stringify(pidFile)}, c.pid + ' ' + Date.now());`,
      `  fs.writeFileSync(${JSON.stringify(filePidFile)}, process.pid + ' ' + Math.round(Date.now() - process.uptime() * 1000));`,
      ...(HAS_PTY ? [
        `  const bat = ${JSON.stringify(path.join(dir, 'silent.bat'))};`,
        "  fs.writeFileSync(bat, '@echo off\\r\\nping -n 60 127.0.0.1 >nul\\r\\necho hi\\r\\n');",
        `  const p = require(${JSON.stringify(NODE_PTY)}).spawn('cmd.exe', ['/c', bat], { cols: 80, rows: 24 });`,
        '  await new Promise((r) => setTimeout(r, 300));',
        '  p.kill();   // deferred by node-pty until the first output, which never comes',
      ] : []),
      '  setInterval(() => {}, 1000);',
      '});'
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'b-ok.test.cjs'), "require('node:test')('ok', () => {});\n");
    const e = sink();
    let out = '';
    // Captured, so the inner TAP never mixes into this file's own report.
    const spawn = (args, opts) => { const r = spawnSync(process.execPath, args, { ...opts, env: nodeEnv(opts.env), stdio: 'pipe', encoding: 'utf8' }); out = r.stdout; return r; };
    const t0 = Date.now();
    // The events file lives in dir: the runner keeps a killed file's records next to it and never
    // removes a keep, so the default (os.tmpdir()) would leave kept-* behind as a TEMP LEAK.
    const code = run({ testDir: dir, cwd: dir, spawn, timeoutMs: 4_000, isTTY: false, log: () => {}, err: e.write, failureFile: () => path.join(dir, 'failures.json'), eventsFile: path.join(dir, 'events.jsonl') });
    assert.ok(fs.existsSync(path.join(dir, 'kept-events.jsonl')), 'the killed file\'s records were kept next to the events file, inside dir');
    assert.notStrictEqual(code, 0, 'a hung file fails the run');
    assert.ok(Date.now() - t0 < 60_000, `ended at the limit, not never (${Date.now() - t0} ms)`);
    assert.match(e.lines.join('\n'), /FILE TIMED OUT after 4000 ms .*a-hung\.test\.cjs/);
    assert.doesNotMatch(e.lines.join('\n'), /b-ok/, 'only the hung file is named');
    assert.match(out, /^ok \d+ - ok$/m, 'the healthy file still ran and passed');
    assert.strictEqual(childStillRunning(readRec(pidFile, path.basename(process.execPath))), false, 'the hung file\'s child process was killed with it');
    // The file's own children (the ConPTY conhost among them) are gone too, not orphaned.
    const left = leftBehind(readRec(filePidFile, path.basename(process.execPath)));
    assert.deepStrictEqual(left, [], `the hung file's process tree outlived the run: ${left.join(', ')}`);
    if (HAS_PTY) assert.match(e.lines.join('\n'), /FILE TIMED OUT/, 'the ConPTY case is the real one');
  } catch (err) {
    failed = err;
    throw err;
  } finally {
    // GATE-178: removed once free; still in use after the budget = a process of the tree outlived
    // the run. A failed assertion above is never masked by the cleanup.
    const r = removeWhenFree(dir);
    if (!r.removed && !failed) assert.fail(`the hung file's temp folder was still in use ${r.waitedMs} ms after the run (${r.code}); recent processes: ${recentProcesses()}`);
  }
});

test('it announces the count, so a reader can tell work happened', () => {
  const l = sink();
  const { spawn } = fakeSpawn({ status: 0 });
  run({ testDir: 'test', readdir: () => ['a.test.cjs', 'b.test.cjs'], spawn, log: l.write });
  assert.match(l.lines.join('\n'), /running 2 test files/);
});

test('a failing child suite propagates its exit code verbatim', () => {
  const { spawn } = fakeSpawn({ status: 7 });
  const code = run({ testDir: 'test', readdir: () => ['a.test.cjs'], spawn, log: () => {} });
  assert.strictEqual(code, 7);
});

test('a child killed by a signal is a failure, not a pass', () => {
  const { spawn } = fakeSpawn({ status: null, signal: 'SIGTERM' });
  const e = sink();
  const code = run({ testDir: 'test', readdir: () => ['a.test.cjs'], spawn, err: e.write, log: () => {} });
  assert.notStrictEqual(code, 0);
  assert.match(e.lines.join('\n'), /SIGTERM/);
});

test('a spawn that never starts is a failure, not a pass', () => {
  const { spawn } = fakeSpawn({ error: new Error('ENOENT'), status: null });
  const code = run({ testDir: 'test', readdir: () => ['a.test.cjs'], spawn, err: () => {}, log: () => {} });
  assert.notStrictEqual(code, 0);
});

test('an unreadable test directory is a failure, not an empty pass', () => {
  const { spawn, calls } = fakeSpawn();
  const code = run({
    testDir: 'test', spawn, err: () => {}, log: () => {},
    readdir: () => { throw new Error('ENOENT'); }
  });
  assert.notStrictEqual(code, 0);
  assert.strictEqual(calls.length, 0);
});

test('PIN: package.json test:focused invokes the runner and carries no shell glob', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  const script = pkg.scripts['test:focused'];
  assert.ok(script, 'test:focused must exist');
  assert.ok(!script.includes('*'), `test:focused must not rely on shell glob expansion: ${script}`);
  assert.match(script, /run-tests\.cjs/);
});

test('PIN: against the REAL test directory discovery is root tests plus only folded feature tests', () => {
  const files = runner.discoverTestFiles(TEST_DIR);
  const direct = selectTestFiles(fs.readdirSync(TEST_DIR)).files;
  const folded = runner.FEATURE_TEST_DIRS.flatMap((dir) => fs.readdirSync(path.join(TEST_DIR, dir), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(runner.TEST_SUFFIX))
    .map((entry) => path.join(dir, entry.name)));
  assert.ok(files.includes('test-runner-glob.test.cjs'), 'the runner must pick up its own test');
  // int-1.1.91: 430 on repo-tidy-191, + 6 root tests from the other 1.1.91 branches (cards x2,
  // claude-json-wipe, model-not-kept x2, worktree-remove-junction), + 2 (requests-auto-190,
  // tui-composer-allowlist-191), + 1 (nudge-cap-192), + 3 (heavy-cpu-options-191: harness, options,
  // settings), + 1 (load-flakes-178-file-job), + 1 (wake-stall-interfered-192), + 1 (wake-owner-hold-orphan-191),
  // + 1 (f11-epoch-closed-in-flight-191). 1.1.93: + 1 (startup-latch-quiet-193). 1.1.94: + 1 (god-terminal-control-193).
  // 1.1.96: + 1 (agent-env-nodefaultcwd-193), + 1 (fs-ipc-root-trust-192), + 1 (mutant-dir-helper-195),
  // + 1 (mirror-startup-196), + 1 (agy-monitor-14), + 1 (gtc-m2-196), + 1 (heavy-lock-opaque-196), + 1 (heavy-lock-shell-keyword-196).
  // 1.1.97: + 2 (gtc-m3 fully-idle and message-box), + 1 (heavy-lock-glob-loop-196), + 1 (gtc-m4-wake-197),
  // + 0 (agy-mutants-drift-197 updates an existing mutant census only).
  // + 1 (load-burst-196).
  // + 1 (build-leftovers-username-197).
  // 1.1.98: + 1 (screen-guard-alert-floor-193), + 1 (heavy-lock-release-lag-197),
  // + 1 (heavy-lock-reservation-release-198), + 1 (mutant-runner-kill-safe-197),
  // + 1 (heavy-lock-false-heavy-198).
  // 1.1.98 stage 3: + 1 (heavy-slot-exclusive-192), + 1 (needs-human-192), + 1 (hook-token-writers-192),
  // ZT-I2-CONDENSE: - 3 (hidden-claude, reflect-condense, reflect-heading-demote retired),
  // + 2 (memory-rollover-stop-zti2, zt-i2-retired-condense); + 0 (wakeup-wing-wrong-set-191), + 1 (hop-cap-192).
  // + 1 (heavy-lock-live-file-192).
  // 1.1.98 stage 4: + 1 (heavy-lock-cmd-for-198), + 1 (ps-modcache-leak), + 1 (inbound-bind-loopback-198).
  // 1.1.98 stage 5: + 1 (onbinary-drop), + 1 (test-temp-hygiene).
  // 1.1.98 stage 6: + 1 (heavy-lock-cmd-quoted-caret-198), + 1 (heavy-lock-single-file-denial-198).
  // 1.1.98 stage 7: + 1 (heavy-lock-subshell-198).
  // 1.1.98 stage 8: + 1 (pricing-cache-ttl-proxy-pin), + 1 (heavy-lock-positional-198), + 1 (heavy-lock-exec-positional-198).
  // HIVE-DWIGHT-BG-REINVOKE: + 2 (owed-continuation-198, owed-continuation-rig-198).
  // 1.1.98 stage 10: + 1 (cut-cmd-natives-198), + 1 (fleet-codex-activity), with REINVOKE above.
  // 1.1.98 stage 11: + 1 (hook-type-guard-198).
  // 1.1.98 stage 12: + 1 (electron-view-self-heal-198), + 1 (tasks-json-split-198), + 1 (release-worktrees-198).
  // ANDY-PTY-EXIT-2049: + 1 (pty-exit-record-198).
  // BRANCH-RELATED-PINS-RUN: + 1 (related-tests-198).
  // WORK-JUNCTION-DEBT step 3: + 1 (no-nm-junction-198).
  // 1.1.98 stage 18: + 1 (app-shallow-selector), + 1 (perf-151-nits).
  // 1.1.98 stage 19: + 1 (card-autodone). Stage 20: + 1 (stall-watch-198).
  // 1.1.98 stage 21: + 1 (wake-refusal-stuck).
  // WAKE-LIFECYCLE-UNKNOWN-197: + 1 (wake-stale-loading-header-197).
  // INT 1.1.99 (re-pinned once for the merged tree, 499 + 9):
  // QUIET-HOLD-ACT-ONLY: + 1 (quiet-hold-act-198), + 1 (mail-rig-quiet-198).
  // PS-POLICY-TEMP-LEAK: + 1 (ps-policy-temp-leak-198).
  // NEW-FLOOR-KNOWHOW: + 1 (new-floor-knowhow).
  // CODEX-ROLLOUT-SIZE: + 1 (codex-live-rotation).
  // WAKE-FALSE-INTERFERED-RESTART: + 1 (wake-false-interfered-198), + 1 (mail-rig-held-198).
  // HEAVY-LOCK-VARPATH-READ: + 1 (heavy-lock/heavy-lock-varpath-198).
  // UI-CRAWL fix: + 1 (ui-crawl-fix-198).
  // INT 1.1.100: NEW-FLOOR-CLEAN-SLATE: + 1 (new-floor-clean-slate).
  // CHANGELOG-HEADINGS-GATE: + 1 (changelog-history-gate).
  // HEAVY-LOCK-FALSE-POSITIVE: + 1 (heavy-lock/heavy-lock-false-positive-199).
  // HEAVY-HANDOFF-RACE: + 1 (heavy-lock/heavy-lock-handoff-race-199), + 1 (heavy-lock/heavy-lock-release-held-199).
  // HEAVY-LOCK-FALSE-NEGATIVES: + 5 (heavy-lock/heavy-lock-false-negatives-199, -false-negatives-rest-199,
  // -release-closed-199, -ttl-blind-199, -hhr-nits-199).
  // HEAVY-ELECTRON-TAG: + 1 (heavy-lock/heavy-lock-electron-tag-1101).
  // INT 1.1.101: MAIN-SYNC config cache: + 1 (config-read-cache).
  // MAIN-SYNC config write bases: + 1 (config-write-base).
  // RENDERER-CONFIG-RMW: + 1 (renderer-config-rmw-101).
  // MAIN-SYNC registry cache: + 1 (registry-read-cache).
  // MAIN-SYNC tasks cache: + 1 (tasks-read-cache).
  // MAIN-SYNC voice task writes by id: + 1 (voice-task-cache).
  // INT 1.1.102 (re-pinned once for the merged tree, 525 + 5):
  // HEAVY-CPU-CAP-199: + 1 (capped-render-lane-198); HALFCORES-OVERSUBSCRIBE: + 1 (harness-progress-199).
  // HERO-FEED-BRANCH live release line: + 1 (hero-feed-branch).
  // CODEX-MCP-ISOLATION: + 1 (codex-mcp-isolation).
  // AGY-TEARDOWN: + 1 (agy-teardown-tree-102).
  // CLAIMS-90 M1 compact memory output: + 1 (claims90-m1-compact).
  // CLAIMS-90 M3a lead line per claim hit: + 1 (claims90-m3a-lead).
  // CLAIMS-90 HISTORY-PTR: + 1 (claims90-history-ptr).
  // C90-MAILCARD: + 1 (claims90-mailcard).
  // C90-GET: + 3 (claims90-get, claims90-search-modes, claims90-get-paths); C90-FACTS M5: + 1 (claims-derived-m5).
  // CLAIMS-90 step 3 fix R1/R2 (god bbcb4a): + 1 (claims90-step3-lead).
  // CLAIMS-90 step 3 runner branch (not merged): + 3 (claims-90-runner, claims-90-labeller, claims-90-answerer-get).
  // CLAIMS-90 search S3/S4 data side (Creed 15b4c1c5): + 1 (claims-search-targets).
  // CLAIMS-DEFAULT new floor on the ledger (god bb3f5b): + 1 (claims-ledger-default).
  // CLAIMS-90 weaklink / keyfind / follow-ups / brief cost (god 79d690): + 4 (claims90-weaklink-donesha, claims90-keyfind,
  // claims90-keyfind-followups, claims90-brief-cost).
  // CLAIMS-90 round 9 (god a77298): + 1 (claims90-r9).
  // CLAIMS-90 round 10, Jim's gate (f8c1d8): + 1 (claims90-r10b).
  // BARE-NODE-TEST-NO-OWNER: + 1 (bare-node-test-owner), + 1 (own-job-guard).
  // MAILCARD-CATCHUP-RACE (god 0a79ca): + 1 (claims90-mailcard-race).
  // INT 1.1.103: both of the above, + 1 (claims-sync-slice-apply).
  // CLAIMS-FREEZE-GUARD (merged onto R10 for 1.1.103, not armed): + 1 (claims-freeze-guard).
  // INT 1.1.104: + 1 (win32-input-helper), + 1 (blob-overlay), + 1 (dictation-p2).
  // GUPPY-BUILD-PREREQS: + 1 (build-prereqs).
  // TRAY-MODE (release-1.1.104, pin not moved there): + 1 (tray-mode).
  // GUPPY-NODE-LTS: + 1 (sqlite-engine-105), + 1 (runner-backstop-105).
  // INT 1.1.105 group 2: + 1 (rel-escapes), + 1 (heavy-loop-light-cap), + 1 (heavy-preload-short-test).
  // INT 1.1.105 group 7 (BLOB-SETUP-GUIDE): + 1 (blob-settings-section).
  // ELECTRON-UPGRADE: +1 (cut-cmd-natives-198).
  // CAP-NO-5H-WINDOW: + 1 (capacity-no-5h-window).
  // Corrected count: ELECTRON-UPGRADE added 5 root tests, not 1: electron-45-clipboard,
  // electron-45-clipboard-handlers, electron-45-natives, electron-45-safe-directory-watch,
  // mac-minimum-system-version (cut-cmd-natives-198 was already there). Root 536 + folded 41.
  // ELECTRON-FUSES: + 1 (electron-fuses). Root 537 + folded 41.
  // SCALE-MESSAGES-INDEX + SCALE-DONE-STAT: + 1 (scale-mail-reads). Root 538 + folded 41.
  // LOAD-FLAKES-105 (god ruling): - 1, claude-model-list-180 moved to the perf lane (test/perf). Root 537 + folded 41.
  // SCALE-ROLLOUT-NEWEST: + 1 (scale-rollout-newest); CLAIMS-CREATE-LEDGER: + 1 (claims-bootstrap). Root 539 + folded 41.
  // MUTANT-CENSUS-REPORTER: + 1 (census-reporter-tap). Root 540 + folded 41.
  // STARTUP-FREEZE-104: + 7 (startup-freeze-a1, -a3, -a4, -a5, -a9, -keyalias, startup-health-setting). Root 547 + folded 41.
  // STARTUP-FREEZE-104: + 7 (startup-freeze-a1, -a3, -a4, -a5, -a9, -keyalias, startup-health-setting). Root 548 + folded 41.
  // STARTUP-FREEZE-104 A10: + 1 (startup-freeze-a10). Root 548 + folded 41.
  // STARTUP-FREEZE-104: + 7 (startup-freeze-a1, -a3, -a4, -a5, -a9, -keyalias, startup-health-setting). Root 549 + folded 41.
  // STARTUP-FREEZE-104 A10: + 1 (startup-freeze-a10). Root 549 + folded 41.
  // STARTUP-FREEZE-104 A12: + 1 (startup-freeze-a12). Root 549 + folded 41.
  // STARTUP-FREEZE-104: + 7 (startup-freeze-a1, -a3, -a4, -a5, -a9, -keyalias, startup-health-setting). Root 550 + folded 41.
  // STARTUP-FREEZE-104 A10: + 1 (startup-freeze-a10). Root 550 + folded 41.
  // STARTUP-FREEZE-104 A12: + 1 (startup-freeze-a12). Root 550 + folded 41.
  // STARTUP-FREEZE-104 A19: + 1 (startup-freeze-a19). Root 550 + folded 41.
  // CLAIMS-WARM-BACKFILL-106: + 1 (claims-warm-backfill-106).
  // TRAIN-106A: + 5 (blob-gaze-driver, blob-mood-tray-106, mutant-runners-tap, claims-lag-sync, claims-readonly-stop). v1.1.105 591 + 6 = 597.
  // CODEX-TURN-ENDS-EARLY: + 2 (codex-owed-stop-106, mail-rig-owed-stop-106).
  // TRAIN-106B: + 1 (restore-orphan-flag-106). 597 + 2 + 1 = 600.
  // TERM-FONT-105: + 1 (term-font-105). TRAIN-106C: 600 + 1 = 601.
  // UI-FONTS-LOCAL: + 1 (ui-fonts-local). TRAIN-106C: 601 + 1 = 602.
  // WORKTREE-NATIVE-BUILD-GAP: + 1 (worktree-native-build-gap) = 603.
  // PTY-CLOSETREE-PIDREUSE: + 1 (pty-closetree-pidreuse). TRAIN-106G: 603 + 1 = 604.
  // CLAIMS-LEDGER-W6-SILENT-EXIT: + 1 (runner-killed-file-106). TRAIN-106G: 604 + 1 = 605.
  // PTY-EARLY-CLOSE-EOF: + 1 (pty-early-close-eof). TRAIN-106G: 605 + 1 = 606.
  // PTY-KILL-PID-IDENTITY: + 1 (pty-kill-pid-identity). TRAIN-106H: 606 + 1 = 607.
  // PTY-LATE-READY-ENOENT: + 1 (pty-late-ready-enoent). TRAIN-106H: 607 + 1 = 608.
  // PTY-HOLD-NODEPTY-HANDOFF: + 1 (pty-hold-nodepty-handoff). TRAIN-106I: 608 + 1 = 609.
  // TERM-PATTERN-COLOR: + 1 (terminal-pattern-color). TRAIN-106J: 609 + 1 = 610.
  // TERM-FONT-JETBRAINS: + 1 (term-font-picker-harness). INT-1.1.107: 610 + 1 = 611.
  // LAG-SYNC-IO-107: + 1 (lag-sync-io-107). INT-1.1.107: 611 + 1 = 612.
  // TEST-TEMP-LEAK-UNDER-LOAD: + 1 (await-exit). INT-1.1.107: 612 + 1 = 613.
  // LAG-SYNC-WRITES-107: + 1 (lag-sync-writes-107). INT-1.1.108: 613 + 1 = 614 (root test/*.test.cjs 573).
  // TERM-FONT-SETTINGS-107 (1.1.107, from main): + 1 (term-font-settings-107). INT-1.1.108: 614 + 1 = 615 (root test/*.test.cjs 574).
  // REGISTRY-RENAME-EPERM-107: + 1 (registry-rename-eperm-107). LAG-ROUTE-WRITES-108: 615 + 1 = 616.
  // ROUTER-ASYNC-DELIVER-107: + 1 (router-inbox-write-fault-107). LAG-ROUTE-WRITES-108: 616 + 1 = 617 (root test/*.test.cjs 576).
  // LAG-LEDGER-SCANS-108: + 1 (mail-ledger-index). 617 + 1 = 618 (root test/*.test.cjs 577).
  // LAG-LEDGER-DRAFT-COPY-108: + 1 (mail-ledger-draft-copy). 618 + 1 = 619 (root test/*.test.cjs 578).
  // HEAVY-LOCK-SCRIPT-ELECTRON-LIGHT-108: + 1 (heavy-lock/heavy-lock-script-electron-108). 619 + 1 = 620.
  // PTY-EARLY-KILL-EPIPE-108: + 1 (pty-conout-worker-epipe). INT-1.1.108: 620 + 1 = 621.
  // ASYNC-RENAME-POSIX-107: + 1 (async-rename-posix-107). INT-1.1.108 batch A: 621 + 1 = 622.
  // TERM-FONT-LATE-OPEN-COVERAGE-108: + 1 (term-font-late-open-harness). INT-1.1.108 batch A: 622 + 1 = 623.
  // CLAIMS-REKEY-SHARED-KEY: + 1 (claims-rekey-shared-key). INT-1.1.108 batch A: 623 + 1 = 624.
  // CLAIMS-REKEY-ENTRYPOINT-108: + 1 (claims-rekey-entrypoint). INT-1.1.108 batch B: 624 + 1 = 625.
  // DRILL-TREE-SELF-BUILD-108: + 1 (drill-tree-183). INT-1.1.108 batch C: 625 + 1 = 626.
  // RIG-NODE-DIR-SHARED-108: + 1 (rig-node-dir-shared-108). 626 + 1 = 627.
  // TEST-EXECPATH-ENV-108: + 1 (execpath-env-guard). INT-1.1.108 batch D: 627 + 1 = 628.
  // GIT-RUN-HARDEN-108: + 1 (git-run-harden-108). 628 + 1 = 629.
  // BARE-SPAWN-CWD-HIJACK-108: + 1 (bare-spawn-cwd-hijack-108). 629 + 1 = 630.
  // BARE-SPAWN-CWD-HIJACK-108: + 1 (bare-spawn-gh-108). 630 + 1 = 631.
  // BREAKER-REPLY-UNDELIVERABLE-108: + 1 (breaker-reply-undeliverable-108). 631 + 1 = 632.
  // QUOTA-BACKOFF-108 (A11): + 1 (quota-backoff-108). 632 + 1 = 633 (root test/*.test.cjs 591).
  // SCRATCH-DISK-REAP-108: + 6 (recursive-rm-census, scratch-disk, electron-rmsync-link-safe,
  // electron-rmsync-agent-writable, electron-rmsync-jitter, worktree-reaper-link-safe). 633 + 6 = 639.
  // SCRATCH-DISK-REAP-108 Jim MUST: + 1 (tools-load-ts-journal). 639 + 1 = 640.
  // ARMED-TRIGGERS-LOST-ON-RESTART-108 (A9): + 1 (armed-triggers-108). 640 + 1 = 641 (root test/*.test.cjs 599).
  // MAIL-POSITIVE-RECEIPT (A14): + 1 (mail-positive-receipt-108). 641 + 1 = 642 (root test/*.test.cjs 600).
  // SECRETS-ATOMIC-SAVE-108: + 1 (secrets-atomic-save). 642 + 1 = 643.
  // LAG-MAIN-SYNC-REMAINDER-108: + 1 (lag-main-sync-remainder-108). 643 + 1 = 644.
  // FS-REMOVE-READDIR-GAP-108: + 2 (fs-handle-remove-tree, fs-remove-gap). 644 + 2 = 646.
  // LAG-CLAIMS-SEGMENTS-ASYNC-108: + 1 (lag-claims-segments-async-108). 646 + 1 = 647.
  // MAIL-EPOCHS-TEARDOWN-RACE-108: + 1 (hive-read-drain). 647 + 1 = 648 (root test/*.test.cjs 606).
  // ELECTRON-RM-READONLY-EPERM-108: + 1 (rm-tree-readonly-108). 648 + 1 = 649 (root test/*.test.cjs 607).
  // PTY-NATURAL-EXIT-NO-KILL-LEAK: + 1 (pty-natural-exit-leak). 649 + 1 = 650 (root test/*.test.cjs 608).
  // ELECTRON-RM-EPERM-UNKNOWN-CAUSE-108: + 1 (hive-dispose-closes-handles-108). 650 + 1 = 651 (root test/*.test.cjs 609).
  // LAG-NAMED-STALLS-RESIDUAL-108: + 1 (lag-named-stalls-residual-108). 651 + 1 = 652 (root test/*.test.cjs 610).
  // LAG-TASKS-WRITE-SYNC-READ-108: + 1 (lag-tasks-write-sync-read-108). 652 + 1 = 653 (root test/*.test.cjs 611).
  // FLAKE-RIG-NODE-LOOKUP-UNDER-LOAD-108: + 1 (rig-node-lookup-inproc-108). 653 + 1 = 654 (root test/*.test.cjs 612).
  // FLAKE-RIG-NODE-LOOKUP-UNDER-LOAD-108: + 1 (lookup-path-search-108). 654 + 1 = 655 (root test/*.test.cjs 613).
  // WORKERWAKE-SETTLE-AFTER-IDLE-DROP: + 1 (workerwake-settle-after-idle-108). 655 + 1 = 656 (root test/*.test.cjs 614).
  // GOD-TERMINAL-CONTROL 108: + 1 (gtc-done-108). 656 + 1 = 657 (root test/*.test.cjs 615).
  // PTY-CONHOST-LEAK-NATIVE: + 1 (pty-conhost-leak-native). 657 + 1 = 658 (root test/*.test.cjs 616).
  // PTY-CONHOST-LEAK-NATIVE: + 1 (pty-no-pause-pin). 658 + 1 = 659 (root test/*.test.cjs 617).
  // FLAKE-FS-REMOVE-GAP-RACE-CHILD-FAILED-108: + 1 (fs-remove-gap-report). 659 + 1 = 660 (root test/*.test.cjs 618).
  // HEAVY-LOCK-CODEX-APPLYPATCH-AS-BASH: + 1 (heavy-lock/heavy-lock-codex-applypatch-108). 660 + 1 = 661 (root test/*.test.cjs 618).
  // PTY-CONHOST-ORPHAN-OWNER-DEATH: + 2 (pty-conhost-orphan-owner-death-108, pty-openconsole-da1-108). 661 + 2 = 663 (root test/*.test.cjs 620).
  // HEAVY-LOCK-SH-SCRIPT-NOT-DENIED-108: + 1 (heavy-lock/heavy-lock-cpu-burner-108). 663 + 1 = 664 (root test/*.test.cjs 620).
  // NODEPTY-CONSOLE-LIST-KILL-SIBLINGS: + 1 (nodepty-console-list-kill). 664 + 1 = 665 (root test/*.test.cjs 621). Landed after HEAVY-LOCK-SH-SCRIPT-NOT-DENIED-108.
  // HEAVYCPU-SERVE-REQ-TIMEOUT-DROPS-ALL-JOBS-108: + 1 (heavycpu-serve-req-timeout-108). 665 + 1 = 666 (root test/*.test.cjs 622).
  // HEAVY-LOCK-FUNC-CALL-LOOP-108: + 1 (heavy-lock/heavy-lock-func-call-loop-108, a folded file). 666 + 1 = 667 (root test/*.test.cjs 622).
  // HEAVY-LOCK-XARGS-FIND-EXEC-LOOP-108: + 1 (heavy-lock/heavy-lock-xargs-find-exec-108, a folded file). 667 + 1 = 668 (root test/*.test.cjs 622).
  // HEAVY-LOCK-NOHUP-DRIVER-UNREGISTERED-108: + 1 (heavy-lock/heavy-lock-nohup-held-job-108, a folded file). 668 + 1 = 669 (root test/*.test.cjs 622).
  // HEAVY-JOB-CREATE-TIMEOUT-UNHELD-108: + 1 (heavy-job-create-timeout-108). 669 + 1 = 670 (root test/*.test.cjs 623).
  // RIG-ELECTRON-LEG-NOT-ISOLATED-108: + 1 (rig-electron-leg-node-108). 670 + 1 = 671 (root test/*.test.cjs 624). Landed after HEAVY-JOB-CREATE-TIMEOUT-UNHELD-108.
  // FLAKE-BARE-OWNER-CIM-LOOKUP-TIMEOUT-108: + 1 (own-procs-powershell-why). 671 + 1 = 672 (root test/*.test.cjs 625).
  // FLAKE-OWN-PROCS-POWERSHELL-EXIT-NEG1-EMPTY-108: + 1 (own-procs-neg1-diag-108). 672 + 1 = 673 (root test/*.test.cjs 626).
  // MAILRIG-EVENTLOG-EMPTY-READS-COMMAND-FAILED-108: + 1 (mail-rig-eventlog-read). 673 + 1 = 674 (root test/*.test.cjs 627).
  // WAKE-CODEX-MODAL-PROMPT-BLOCKS-108: + 1 (wake-codex-modal-108). 674 + 1 = 675 (root test/*.test.cjs 628).
  // RUNNER-REMOVEJAIL-FOLLOWS-JUNCTIONS-ELECTRON-108: + 1 (runner-cleanup-link-safe-108). 675 + 1 = 676 (root test/*.test.cjs 629).
  // RUNNER-NOCOLOR-FORCECOLOR-STDERR: + 1 (colour-env). 676 + 1 = 677 (root test/*.test.cjs 630). Landed after RUNNER-REMOVEJAIL-FOLLOWS-JUNCTIONS-ELECTRON-108.
  // ELECTRON-LEG-RUNNER-SHELL-GUARD-108: + 1 (runner-shell-guard-108). 677 + 1 = 678 (root test/*.test.cjs 631).
  // FLOOR-INBOX-HOLD-DELAYS-BENCH-GO-108: + 1 (heavy-lock/heavy-slot-named-handoff-108). 678 + 1 = 679 (root test/*.test.cjs 631).
  // HEAVY-LOCK-ADMITTED-BENCH-WHILE-HELD-108: + 1 (heavy-lock/heavy-held-one-run-108). 679 + 1 = 680 (root test/*.test.cjs 631). Landed after FLOOR-INBOX-HOLD-DELAYS-BENCH-GO-108.
  // HEAVY-LOCK-HELPER-TIMEOUT-FAILOPEN-108: + 1 (heavy-lock/heavy-lock-helper-timeout-108). 680 + 1 = 681 (root test/*.test.cjs 631).
  // NEWFLOOR-STARTUP-MAIL-109: + 1 (newfloor-startup-109). 681 + 1 = 682 (root test/*.test.cjs 632).
  assert.equal(files.length, 682,`the focused suite must retain its pre-fold file count, got ${files.length}`);
  assert.deepStrictEqual([...files].sort(), [...direct, ...folded].sort(), 'the complete focused set is the root set plus the 16 folded tests');
  assert.ok(files.includes(path.join('heavy-lock', 'heavy-lock-adhoc-node.test.cjs')), 'the heavy-lock feature folder is included');
  assert.ok(files.includes(path.join('start-fixes-163', 'start-fixes-163-boot-submit.test.cjs')), 'the start-fixes feature folder is included');
  assert.ok(!files.some((file) => file.startsWith(`claims-gates${path.sep}`)), 'claims gates are not a focused-suite feature folder');
  assert.ok(!files.includes('tools'), 'directories are not test files');
});

test('PIN: the runner stays out of the shipped app - it lives under test/', () => {
  const rel = path.relative(REPO, require.resolve('./tools/run-tests.cjs')).replace(/\\/g, '/');
  assert.ok(rel.startsWith('test/'), `runner must live under test/, found at ${rel}`);
});

test('watchdog: picks ONLY a test-file process under the runner\'s node --test that is past the limit', () => {
  const { dueFiles, fileOf } = require('./tools/file-watchdog.cjs');
  const now = 1_000_000;
  const P = (pid, ppid, name, cmd, age) => ({ pid, ppid, name, cmd, startedAt: now - age });
  const procs = [
    P(10, 1, 'node.exe', 'node run-tests.cjs', 999_999),
    P(20, 10, 'node.exe', 'node.exe --test --test-timeout=9 a.test.cjs b.test.cjs', 900_000),
    P(30, 20, 'node.exe', 'node.exe C:/r/test/hung.test.cjs', 6_000),      // past the 5 s limit
    P(31, 20, 'node.exe', 'node.exe C:/r/test/young.test.cjs', 1_000),     // still within it
    P(32, 30, 'conhost.exe', 'conhost.exe --headless', 6_000),             // a grandchild: the tree kill takes it
    P(40, 99, 'node.exe', 'node.exe --test other.test.cjs', 900_000),      // another runner's suite
    P(41, 40, 'node.exe', 'node.exe C:/o/test/old.test.cjs', 900_000)
  ];
  assert.deepStrictEqual(dueFiles(procs, 10, 5_000, now), [{ pid: 30, file: 'C:/r/test/hung.test.cjs', ageMs: 6_000 }]);
  assert.deepStrictEqual(dueFiles(procs, 10, 60_000, now), [], 'nothing past a longer limit');
  assert.deepStrictEqual(dueFiles(procs, 12345, 1, now), [], 'never another runner\'s tree');
  assert.strictEqual(fileOf('node.exe --x "C:/a b/test/q.test.cjs"'), 'C:/a b/test/q.test.cjs', 'a quoted path keeps its spaces');
  assert.strictEqual(fileOf('node.exe C:/r/test/q.test.cjs'), 'C:/r/test/q.test.cjs');
  assert.strictEqual(fileOf('node.exe -e 1'), null);
});

test('GATE178 Electron leg: the watchdog finds the due file when the runner and its node --test run on electron.exe (ELECTRON_RUN_AS_NODE)', () => {
  const { dueFiles } = require('./tools/file-watchdog.cjs');
  const now = 1_000_000;
  const P = (pid, ppid, name, cmd, age) => ({ pid, ppid, name, cmd, startedAt: now - age });
  const E = 'C:/r/node_modules/electron/dist/electron.exe';
  const procs = [
    P(10, 1, 'electron.exe', `${E} test/tools/run-tests.cjs`, 999_999),
    P(20, 10, 'electron.exe', `${E} --test --test-reporter=tap a.test.cjs`, 900_000),
    P(30, 20, 'electron.exe', `${E} C:/r/test/hung.test.cjs`, 6_000),
    P(21, 10, 'Guppy.exe', 'Guppy.exe --test x.test.cjs', 900_000),          // another image: not the runner's node --test
    P(31, 21, 'Guppy.exe', 'Guppy.exe C:/r/test/other.test.cjs', 900_000)
  ];
  assert.deepStrictEqual(dueFiles(procs, 10, 5_000, now), [{ pid: 30, file: 'C:/r/test/hung.test.cjs', ageMs: 6_000 }],
    'GATE178: UNDER THE ELECTRON LEG THE WATCHDOG FINDS THE HUNG FILE (its node --test runs on the runner\'s own image)');
});

test('watchdog: a due file is RECORDED before its tree is killed, once, and named even if the kill fails', () => {
  // The kill ends the file, node --test returns and the runner stops the watchdog at once: a record
  // written after a slow taskkill was lost (1.1.76 final gate #4, round 3/a, a run that named no file).
  const { killDue } = require('./tools/file-watchdog.cjs');
  const order = [];
  const killed = new Set();
  const opts = { killed, record: (d) => order.push(`record ${d.file}`), kill: (pid) => { order.push(`kill ${pid}`); if (pid === 31) throw new Error('gone'); return { by: 'job' }; },
    outcome: (d, r) => order.push(`outcome ${d.file} ${r.by}`) };
  killDue([{ pid: 30, file: 'a.test.cjs', ageMs: 6 }, { pid: 31, file: 'b.test.cjs', ageMs: 6 }], opts);
  killDue([{ pid: 30, file: 'a.test.cjs', ageMs: 7 }], opts);
  // Jim NIT-1: what the kill did is written after it; a kill that threw is 'none', never 'killed'.
  assert.deepStrictEqual(order, ['record a.test.cjs', 'kill 30', 'outcome a.test.cjs job', 'record b.test.cjs', 'kill 31', 'outcome b.test.cjs none']);
});

test('END TO END, the backstop alone (no watchdog): node --test\'s own file timeout is NAMED through the timeout reporter', { timeout: 120_000 }, () => {
  const os = require('node:os');
  const { spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-backstop-'));
  const pidFile = path.join(dir, 'file.pid');
  try {
    fs.writeFileSync(path.join(dir, 'a-hung.test.cjs'), [
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, process.pid + ' ' + Math.round(Date.now() - process.uptime() * 1000));`,
      "require('node:test')('done', () => { setInterval(() => {}, 1000); });",
    ].join('\n'));
    const e = sink();
    const t0 = Date.now();
    // Bounded: spawnSync blocks the event loop, so the test's own timeout cannot fire; a backstop
    // that never kills must FAIL this test, not hang the suite (Jim, gate of 62c39414, mutant A).
    let timedOut = false;
    const spawn = (args, opts) => { const r = spawnSync(process.execPath, args, { ...opts, env: nodeEnv(opts.env), stdio: 'pipe', encoding: 'utf8', timeout: 90_000, killSignal: 'SIGKILL' }); timedOut = timedOut || (r.error && r.error.code) === 'ETIMEDOUT'; return r; };
    // GUPPY-NODE-LTS: the REAL backstop (the runner's own), on every Node: an injected watchdog would
    // otherwise turn it off, and Node 24's --test-timeout never kills this file.
    const code = run({ testDir: dir, cwd: dir, spawn, timeoutMs: 3_000, isTTY: false, log: () => {}, err: e.write, failureFile: () => path.join(dir, 'failures.json'), watchdog: () => ({ stop: () => {} }), backstop: runner.startBackstop, eventsFile: path.join(dir, 'events.jsonl') });
    assert.equal(timedOut, false, 'THE BACKSTOP NEVER ENDED THE FILE: node --test was still running at 90 s');
    assert.notStrictEqual(code, 0, 'a hung file fails the run');
    assert.match(e.lines.join('\n'), /FILE TIMED OUT after 3000 ms \(the runner's backstop killed it at 23000 ms\): .*a-hung\.test\.cjs/);
    // (The kill's own outcome row may be lost: the kill ends node --test and the runner stops the
    // backstop at once. The due row, written BEFORE the kill, is the record.)
    assert.ok(Date.now() - t0 < 90_000, `the backstop ended the run (${Date.now() - t0} ms), it did not hang`);
  } finally {
    killLeftFile(pidFile);
    removeWhenFree(dir);
  }
});

/** A file process a failed backstop left running: killed only when it is still ours (own-procs).
 *  own-procs verifies ownership on win32 only, so elsewhere a leftover is left to the failing assert
 *  rather than killed by a bare pid that may have been reused (own-procs-pid-recycle PIN). */
function killLeftFile(pidFile) {
  if (process.platform !== 'win32') return;
  try {
    const own = require('./tools/own-procs.cjs');
    const rec = own.readRec(pidFile, path.basename(process.execPath));
    if (rec && own.stillOurs(rec)) own.killOwnTree(rec);
  } catch { /* gone, or no record */ }
}

test('watchdog: parses PowerShell\'s process rows (one row or many, /Date(ms)/ start times)', () => {
  const { parseRows } = require('./tools/file-watchdog.cjs');
  const one = parseRows('{"ProcessId":5,"ParentProcessId":4,"Name":"node.exe","CommandLine":"node x.test.cjs","CreationDate":"/Date(1700000000000)/"}');
  assert.deepStrictEqual(one, [{ pid: 5, ppid: 4, name: 'node.exe', cmd: 'node x.test.cjs', startedAt: 1700000000000 }]);
  assert.strictEqual(parseRows('[{"ProcessId":1,"ParentProcessId":0,"Name":"a","CommandLine":null,"CreationDate":null},{"ProcessId":2,"ParentProcessId":1,"Name":"b","CommandLine":"c","CreationDate":"/Date(5)/"}]').length, 2);
  assert.deepStrictEqual(parseRows('not json'), []);
});

test('watchdog timing: polls at a tenth of the limit (1-30 s); node --test\'s backstop is three polls later, never under 20 s', () => {
  assert.strictEqual(runner.watchdogPollMs(4_000), 1_000);
  assert.strictEqual(runner.watchdogPollMs(30 * 60_000), 30_000);
  assert.strictEqual(runner.backstopMs(30 * 60_000), 30 * 60_000 + 90_000, 'the production margin is unchanged');
  assert.strictEqual(runner.BACKSTOP_MIN_MARGIN_MS, 20_000);
  for (const limit of [1_000, 4_000, 60_000, 200_000]) {
    assert.ok(runner.backstopMs(limit) - limit >= 20_000, `GATE-178: THE BACKSTOP LEAVES A SLOW SNAPSHOT TIME (limit ${limit} ms: margin ${runner.backstopMs(limit) - limit} ms)`);
  }
});

/**
 * GATE178-WATCHDOG-LATE-SNAPSHOT-RED-108: what the GATE-178 run proves, judged in order, so a red names
 * its real cause. The 3a42324b red took about 3 s, before the 8 s late watchdog even existed, yet it
 * could only say "A LATE WATCHDOG STILL TREE-KILLS FIRST": an orphaned tree was blamed on a watchdog
 * that never ran. The tree check means something only once the late watchdog is known to have killed
 * the file. null = the run proves it.
 */
function lateWatchdogVerdict({ code, errText, out, ms, left }) {
  const said = `runner said: ${errText.trim() || '(nothing)'}; the file's node --test output (tail): ${String(out).trim().slice(-1500) || '(none)'}`;
  if (code === 0) return `a hung file fails the run, yet it exited 0 after ${ms} ms; ${said}`;
  if (left === null) return `THE HUNG FILE NEVER WROTE ITS PID: it never got to its ConPTY (run ${ms} ms, code ${code}); ${said}`;
  if (!/FILE TIMED OUT after 4000 ms \(it never finished; the watchdog killed it\): .*a-hung\.test\.cjs/.test(errText)) {
    if (/FILE TIMED OUT after 4000 ms \(the runner's backstop killed it/.test(errText)) {
      return `THE BACKSTOP CAME BEFORE THE LATE WATCHDOG: the floor leaves no room for a 12 s late snapshot (run ${ms} ms; tree left: ${left.join(', ') || 'none'}); ${said}`;
    }
    return `THE HUNG FILE ENDED BY ITSELF after ${ms} ms, before the late watchdog killed it, so there is no watchdog kill to judge (tree left: ${left.join(', ') || 'none'}, code ${code}); ${said}`;
  }
  if (left.length) return `A LATE WATCHDOG STILL TREE-KILLS FIRST: the hung file's tree outlived the run: ${left.join(', ')}`;
  return null;
}

test('GATE-178 verdict: an early end, a backstop first, a missing pid and an orphaned tree each get their OWN cause', () => {
  const watchdogKill = '[test-runner] FILE TIMED OUT after 4000 ms (it never finished; the watchdog killed it): C:/t/a-hung.test.cjs';
  const backstopKill = "[test-runner] FILE TIMED OUT after 4000 ms (the runner's backstop killed it at 7000 ms): C:/t/a-hung.test.cjs";
  assert.strictEqual(lateWatchdogVerdict({ code: 1, errText: watchdogKill, out: '', ms: 11_000, left: [] }), null, 'the late watchdog killed the whole tree: proven');
  // The 3a42324b shape: about 3 s, no watchdog kill, the ConPTY tree orphaned by the file's own end.
  // (no TAP words in this fixture: census-reporter-tap would then read this whole file as a TAP parser)
  const early = lateWatchdogVerdict({ code: 1, errText: '', out: 'FILE-OUTPUT-1 a ConPTY killed before its first output\nFILE-OUTPUT-2', ms: 3_000, left: ['11 conhost.exe', '12 cmd.exe', '13 PING.EXE'] });
  assert.match(early, /THE HUNG FILE ENDED BY ITSELF after 3000 ms/);
  assert.match(early, /11 conhost\.exe/, 'what it left is named');
  assert.match(early, /FILE-OUTPUT-1 a ConPTY killed[\s\S]*FILE-OUTPUT-2/, 'the file\'s own output is carried');
  assert.doesNotMatch(early, /LATE WATCHDOG STILL TREE-KILLS/, 'a watchdog that never ran is not blamed');
  assert.match(lateWatchdogVerdict({ code: 1, errText: backstopKill, out: '', ms: 8_000, left: ['11 conhost.exe'] }), /THE BACKSTOP CAME BEFORE THE LATE WATCHDOG/);
  assert.match(lateWatchdogVerdict({ code: 1, errText: '', out: 'Error: boom', ms: 900, left: null }), /NEVER WROTE ITS PID.*Error: boom/);
  assert.match(lateWatchdogVerdict({ code: 0, errText: '', out: '', ms: 900, left: [] }), /yet it exited 0/);
  assert.match(lateWatchdogVerdict({ code: 1, errText: watchdogKill, out: '', ms: 11_000, left: ['11 conhost.exe'] }), /A LATE WATCHDOG STILL TREE-KILLS FIRST: .*11 conhost\.exe/);
});

test('GATE-178: a watchdog whose snapshot is 12 s late still TREE-kills a hung ConPTY file before the backstop (no orphaned conhost)', { timeout: 120_000, skip: !HAS_PTY && 'needs node-pty on win32' }, () => {
  const os = require('node:os');
  const { spawn, spawnSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-late-'));
  let failed = null;
  let wrapper = null;
  let stopErr = null;
  try {
    const filePidFile = path.join(dir, 'file.pid');
    fs.writeFileSync(path.join(dir, 'a-hung.test.cjs'), [
      "const test = require('node:test');",
      "const fs = require('node:fs');",
      "test('a ConPTY killed before its first output, and a handle', async () => {",
      `  fs.writeFileSync(${JSON.stringify(filePidFile)}, process.pid + ' ' + Math.round(Date.now() - process.uptime() * 1000));`,
      `  const bat = ${JSON.stringify(path.join(dir, 'silent.bat'))};`,
      "  fs.writeFileSync(bat, '@echo off\\r\\nping -n 60 127.0.0.1 >nul\\r\\n');",
      `  const p = require(${JSON.stringify(NODE_PTY)}).spawn('cmd.exe', ['/c', bat], { cols: 80, rows: 24 });`,
      '  await new Promise((r) => setTimeout(r, 300));',
      '  p.kill();',
      '  setInterval(() => {}, 1000);',
      '});'
    ].join('\n'));
    const e = sink();
    // The real watchdog, started 12 s late: worse than the slowest PowerShell snapshot seen under load
    // (9.6 s), and far enough past the floorless backstop (limit + 3 polls = 7 s, plus its own ~1-2 s
    // PowerShell verify) that without the 20 s floor the backstop ALWAYS kills first. At 8 s the two
    // raced: with the floor cut to 0 the watchdog still won (17 s, green), so the floor had no teeth.
    const lateWatchdog = (limitMs, outFile) => {
      const args = [runner.WATCHDOG, String(process.pid), String(limitMs), outFile, String(runner.watchdogPollMs(limitMs))];
      wrapper = spawn(process.execPath, ['-e', `setTimeout(() => { const c = require('child_process').spawn(process.execPath, ${JSON.stringify(args)}, { stdio: 'ignore', windowsHide: true }); c.on('exit', () => process.exit(0)); }, 12000);`], { stdio: 'ignore', windowsHide: true });
      // GATE178 (Jim MUST 1): never wait on the wrapper. Its watchdog lives until this process is gone, so a
      // ref'd wrapper that was not killed kept this file alive forever (a pass, then a hang).
      wrapper.unref();
      const rec = { pid: wrapper.pid, bornMs: Date.now(), name: path.basename(process.execPath) };   // electron.exe under the Electron leg
      // the wrapper and the watchdog it started: its own tree, verified (not taskkill /T: TEST-GLOB-PID-RECYCLE)
      // GATE178 (Electron leg): a wrong record (named node.exe on electron.exe) left the late watchdog alive and
      // the run hung 23 min. killOwnTree does not throw on that: it returns what it killed. So the stop FAILS
      // unless the wrapper's own pid is among the killed, with no stranger; then the wrapper is ended through
      // its own handle (never a recycled pid) so the run still ends, red.
      return { stop: () => {
        try {
          const r = own.killOwnTree(rec);
          if (r.stranger) stopErr = new Error(`pid ${rec.pid} is a stranger (${r.stranger.name}), not the recorded ${rec.name}`);
          else if (!r.killed.some((k) => k.pid === rec.pid)) stopErr = new Error(`the wrapper pid ${rec.pid} (${rec.name}) was not killed (killed [${r.killed.map((k) => k.pid)}], skipped [${r.skipped.map((k) => k.pid)}])`);
        } catch (err) { stopErr = err; }
        if (stopErr) { try { wrapper.kill('SIGKILL'); } catch { /* already gone */ } }
      } };
    };
    // Bounded (spawnSync blocks this file's own timeout): a run nothing ends FAILS here, it does not hang.
    let out = '';
    // GATE178 (Electron leg): output to a FILE, not pipes. The timeout's SIGKILL ends only the `--test`
    // child; a surviving file tree (conhost, ping) held the pipes and spawnSync never returned.
    const outPath = `${dir}.out`;
    const spawnTap = (args, opts) => {
      const fd = fs.openSync(outPath, 'w');
      let r;
      try { r = spawnSync(process.execPath, args, { ...opts, env: nodeEnv(opts.env), stdio: ['ignore', fd, fd], timeout: 90_000, killSignal: 'SIGKILL' }); } finally { fs.closeSync(fd); }
      out = `${fs.readFileSync(outPath, 'utf8')}${r.error ? `\n(spawn: ${r.error.code || r.error.message})` : ''}`;
      return r;
    };
    const t0 = Date.now();
    // GATE178-WATCHDOG-LATE-SNAPSHOT-RED-108: the REAL backstop, at its real floor. Injecting spawn and
    // watchdog turns the backstop off by default, so "before the backstop" was never raced: a floor cut
    // to 3 s kept this test green. Now a backstop that comes first is a red that says so.
    // The events file lives in dir: a grandchild lost at the tree kill makes the runner keep the
    // file's records next to it (never removed), and the default (os.tmpdir()) would leak kept-*.
    const code = run({ testDir: dir, cwd: dir, spawn: spawnTap, timeoutMs: 4_000, isTTY: false, log: () => {}, err: e.write, failureFile: () => path.join(dir, 'failures.json'), watchdog: lateWatchdog, backstop: runner.startBackstop, eventsFile: path.join(dir, 'events.jsonl') });
    const ms = Date.now() - t0;
    // The tree is judged (and what is left killed) whatever the verdict; no record = no tree to judge.
    const left = fs.existsSync(filePidFile) ? leftBehind(readRec(filePidFile, path.basename(process.execPath))) : null;
    const verdict = lateWatchdogVerdict({ code, errText: e.lines.join('\n'), out, ms, left });
    // GATE178-WATCHDOG-LATE-SNAPSHOT-RED-108: the 3a42324b red kept only its failing row; its text was lost.
    // The verdict also goes out as ONE stderr line (node --test prints it as a "#" line beside that row), so
    // a log cut down to the failing rows still says why. The assertion below is unchanged.
    if (verdict) process.stderr.write(`GATE-178 RED (run ${ms} ms, code ${code}): ${verdict.replace(/\s*[\r\n]+\s*/g, ' | ')}\n`);
    if (verdict) assert.fail(verdict);
    if (stopErr) assert.fail(`the late watchdog's wrapper could not be stopped: ${stopErr.message}`);
  } catch (err) {
    failed = err;
    throw err;
  } finally {
    try { fs.rmSync(`${dir}.out`, { force: true }); } catch { /* a survivor still holds it: the tree verdict already failed */ }
    const r = removeWhenFree(dir);
    if (!r.removed && !failed) assert.fail(`the temp folder was still in use ${r.waitedMs} ms after the run (${r.code}); recent processes: ${recentProcesses()}`);
  }
});
