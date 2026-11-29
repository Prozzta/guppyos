'use strict';
require('../tools/own-job.cjs');

/**
 * HEAVY-LOCK-HELPER-TIMEOUT-FAILOPEN-108. On 2026-11-11 two test runs went ahead beside a held slot.
 * The preload asks the lock through a helper process (resources/heavy-preload.cjs, ask()); under
 * load the helper was slow to start, the parent's spawnSync killed it at 35 s (ETIMEDOUT), and
 * hold() read "no answer" as "the lock is unreachable" and ran unlocked, with the app alive.
 *
 * Now a run fails open only on what says the lock is not there: a refused connection (closed port),
 * a status that is not 200 (an older app), an answer that does not parse. Anything else that is not
 * an answer (a killed helper, a request the app did not answer in time, a reset connection) is
 * asked again: said once on stderr, one hive row (heavy-lock / lease-ask-again), still queued.
 *
 * Two more defects on the same path (card note 2026-11-28 11:38Z):
 *   - the helper is this file run by process.execPath: under an Electron binary only
 *     ELECTRON_RUN_AS_NODE makes that node, so ask() pins it in the helper's env;
 *   - an Electron MAIN process (no ELECTRON_RUN_AS_NODE) is an app: it neither leases nor spawns.
 *
 * How the cells reach those paths without waiting or launching an app: each run loads a PRELUDE (a
 * --require file written here) that wraps child_process.spawnSync BEFORE it requires the real
 * preload, which takes its spawnSync from the module at load. The prelude touches only the helper
 * call (args carry --guppy-heavy-helper), records it, and then:
 *   - slow:   swaps the helper for a script that never answers. The parent's own spawnSync timeout
 *             kills it: the real ETIMEDOUT. The REAL cell keeps the product's 35 s; the others pass a
 *             shorter kill (the same path, sooner), so the mutant census does not take minutes.
 *   - stall:  the real helper against a /heavy stub that does not answer the first request. The REAL
 *             cell keeps the helper's 30 s request timeout; the others pass a shorter one.
 *   - canned: answers the helper call itself and spawns nothing. The env-pin and Electron-main cells
 *             use it, so no cell (red-before and mutants included) can start a real Electron app.
 * The canned cells run a `run-tests.cjs` (a suite runner by name: it leases) that starts no child,
 * because they change this process's own ELECTRON_RUN_AS_NODE.
 *
 * Mutants that must die: MUTANT CENSUS at the bottom.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { readSource } = require('../read-source.cjs');

// The E2E plumbing of heavy-lock-opaque-196 (jail, fixtures, start, killTree, the real broker).
// Required before anything loads hooks.ts: it stubs electron.
const E2E = require('./opaque-196-e2e.cjs');
const { JAIL, start, sleep, killTree, broker } = E2E;
/** `p`, or 'timeout' after `ms`. The timer is cleared, so a settled cell holds the process for no longer. */
const within = (p, ms) => { let timer; return Promise.race([p, new Promise((r) => { timer = setTimeout(() => r('timeout'), ms); })]).finally(() => clearTimeout(timer)); };
const loadTs = require('../load-ts.cjs');

const REPO = path.resolve(__dirname, '..', '..');
const HJ = loadTs('src/main/heavyJob.ts');
const PRE = 'resources/heavy-preload.cjs';
const PRELOAD = path.join(REPO, 'resources', 'heavy-preload.cjs');
const H = { heavy: true, kind: 'suite' };
const ELECTRON_LEG = !!process.versions.electron;

const DIR = path.join(JAIL, 'hto');
fs.mkdirSync(DIR, { recursive: true });
const NEVER = path.join(DIR, 'never-answers.cjs');
fs.writeFileSync(NEVER, 'setTimeout(() => {}, 10 * 60_000);\n');
// A suite runner by its name (the preload leases for it); it starts no child process.
const RUNNER = path.join(DIR, 'run-tests.cjs');
fs.writeFileSync(RUNNER, 'process.exitCode = 0;\n');

const PRELUDE = String.raw`
const cp = require('node:child_process');
const fs = require('node:fs');
const real = cp.spawnSync;
for (const [name, value] of Object.entries(cfg.env || {})) {
  for (const k of Object.keys(process.env)) if (k.toUpperCase() === name) delete process.env[k];
  if (value !== null) process.env[name] = value;
}
if (cfg.electron && !process.versions.electron) Object.defineProperty(process.versions, 'electron', { value: '0.0.0-cell', configurable: true, enumerable: true });
let acquires = 0;
cp.spawnSync = function htoSpawnSync(file, args, options) {
  if (!Array.isArray(args) || !args.includes('--guppy-heavy-helper')) return real.apply(this, arguments);
  const job = JSON.parse(options.input);
  const op = job.req.op;
  if (op === 'acquire') acquires++;
  const envKeys = Object.keys(options.env).filter((k) => k.toUpperCase() === 'ELECTRON_RUN_AS_NODE');
  fs.appendFileSync(cfg.log, JSON.stringify({ op, kill: options.timeout, timeoutMs: job.timeoutMs, runAsNode: envKeys.map((k) => [k, options.env[k]]), nodeOptions: 'NODE_OPTIONS' in options.env }) + '\n');
  if (cfg.canned) return { pid: 0, status: 0, signal: null, output: [], stdout: JSON.stringify(op === 'acquire' ? cfg.canned : { ok: true }), stderr: '' };
  if (op === 'acquire' && acquires <= (cfg.slow || 0)) return real.call(this, file, [cfg.never], cfg.killMs ? { ...options, timeout: cfg.killMs } : options);
  if (op === 'acquire' && cfg.httpMs && acquires <= (cfg.stall || 0)) return real.call(this, file, args, { ...options, input: JSON.stringify({ ...job, timeoutMs: cfg.httpMs }) });
  return real.apply(this, arguments);
};
require(cfg.preload);
`;

let serial = 0;
/** A --require file for one run: the prelude with its config, then the preload under test. */
function prelude(preload, cfg) {
  const n = ++serial;
  const log = path.join(DIR, `helper-calls-${n}.jsonl`);
  const file = path.join(DIR, `prelude-${n}.cjs`);
  fs.writeFileSync(file, `'use strict';\nconst cfg = ${JSON.stringify({ ...cfg, preload, log, never: NEVER })};\n${PRELUDE}`);
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { file, calls };
}
const newRoot = () => fs.mkdtempSync(path.join(DIR, 'root-'));
const hiveRows = (root) => (fs.existsSync(path.join(root, 'log.jsonl')) ? fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const rowsOf = (root, action) => hiveRows(root).filter((x) => x.kind === 'heavy-lock' && x.action === action);
const count = (text, re) => (String(text).match(re) || []).length;
const UNLOCKED = /\[guppy\] heavy lock unreachable, running unlocked/g;
const ASK_AGAIN = /\[guppy\] the heavy-job lock did not answer[^\n]*asking again, not running unlocked/g;
const fakeUrl = `http://127.0.0.1:9/ledger/a/${'0'.repeat(32)}`;   // canned cells: never contacted

/** A started run, with its stderr as it comes. */
function watch(run) {
  const w = { stderr: '' };
  run.child.stderr.on('data', (d) => { w.stderr += d; });
  return w;
}
/** The run's end, or `re` on its stderr, or `ms`: whichever is first. Never leaves the run alive on a miss. */
async function endOr(run, w, re, ms) {
  let timer;
  const saw = new Promise((resolve) => { timer = setInterval(() => { if (re && re.test(w.stderr)) resolve('saw'); }, 50); });
  const won = await within(Promise.race([run.done, saw]), ms);
  clearInterval(timer);
  if (won === 'saw' || won === 'timeout') { try { killTree(run); } catch { /* gone */ } await within(run.done, 20_000); }
  return won;
}

const K = {};

/**
 * Jim 13eff8 (1): the helper sleeps past the parent's kill while the broker is live and b holds
 * the slot. The outcome must not be lease-fail-open: a's run must still be waiting.
 */
K.slowHelper = async (t, preload = PRELOAD, { real = false } = {}) => {
  const b = await broker(t, HJ);
  b.lock.acquire('b', H, 'npm test', 'hb', false);
  const root = newRoot();
  const slow = real ? 1 : 2;
  const p = prelude(preload, { slow, ...(real ? {} : { killMs: 1_500 }) });
  const t0 = Date.now();
  const run = start([process.execPath, '--test', 'leaf.test.cjs'], { url: b.url('a'), preload: p.file, root });
  const w = watch(run);
  t.after(() => { if (run.child.exitCode === null) try { killTree(run); } catch { /* gone */ } });
  let looking = true;
  const queued = (async () => { while (looking) { if (b.lock.queueSnapshot().waiters.some((x) => x.agentId === 'a')) return 'queued'; await sleep(50); } return 'timeout'; })();
  const won = await within(Promise.race([run.done, queued]), real ? 110_000 : 60_000);
  looking = false;
  const state = () => `${p.calls().length} helper call(s), stderr: ${w.stderr.trim() || '(none)'}`;
  assert.ok(won === 'queued' || won === 'timeout', `A SLOW HELPER NEVER RUNS UNLOCKED: the run ended (code ${won && won.code}) beside b's held slot; ${state()}`);
  assert.equal(won, 'queued', `after the slow helper the run asks again and is queued behind b: ${state()}`);
  assert.equal(rowsOf(root, 'lease-fail-open').length, 0, `A SLOW HELPER NEVER RUNS UNLOCKED: a lease-fail-open row was written: ${JSON.stringify(hiveRows(root))}`);
  assert.equal(count(w.stderr, UNLOCKED), 0, `A SLOW HELPER NEVER RUNS UNLOCKED: ${w.stderr}`);
  assert.equal(run.child.exitCode, null, 'the run is still waiting');
  assert.ok(!b.logs.some((x) => x.action === 'lease' && x.agentId === 'a'), 'no lease while b holds the slot');
  const first = p.calls()[0];
  if (real) {
    assert.deepEqual([first.kill, first.timeoutMs], [35_000, 30_000], "the REAL cell keeps the product's bounds (a 30 s request, killed at 35 s)");
    assert.ok(Date.now() - t0 >= 35_000, `the REAL cell waited out the parent's 35 s kill (${Date.now() - t0} ms)`);
  }
  assert.ok(p.calls().filter((c) => c.op === 'acquire').length > slow, `IT ASKS AGAIN AFTER EVERY UNANSWERED REQUEST: ${state()}`);
  assert.equal(count(w.stderr, ASK_AGAIN), 1, `THE UNANSWERED LOCK IS SAID ONCE (${slow} request(s) went unanswered): ${w.stderr}`);
  assert.match(w.stderr, /did not answer \(Error: spawnSync .* ETIMEDOUT\)/, 'the line names the cause');
  assert.equal(rowsOf(root, 'lease-ask-again').filter((x) => x.agentId === 'a' && /ETIMEDOUT/.test(x.why)).length, 1, `AN UNANSWERED LOCK IS ONE HIVE ROW: ${JSON.stringify(hiveRows(root))}`);
  // b ends: a takes the slot it waited for, runs, and releases at exit.
  b.lock.callDone('b', 'hb');
  const r = await within(run.done, 60_000);
  assert.ok(r !== 'timeout' && r.code === 0, `the run takes the freed slot and passes: ${r === 'timeout' ? r : `code ${r.code} ${r.stderr}`}`);
  assert.ok(b.logs.some((x) => x.action === 'lease' && x.agentId === 'a'), 'THE RUN HOLDS THE SLOT IT WAITED FOR');
  assert.equal(b.lock.snapshot().length, 0, 'the lease is released at exit');
};
test('SLOW HELPER: a helper killed by the parent (compressed kill) while b holds the slot: the run asks again and stays queued, then takes the freed slot', { timeout: 150_000 }, (t) => K.slowHelper(t));
test('SLOW HELPER, REAL 35 s: the same with the product\'s own bounds', { timeout: 240_000 }, (t) => K.slowHelper(t, PRELOAD, { real: true }));

/** A /heavy stub: `first(req, res, n)` handles the first acquire; later ones answer held, a release ok. */
async function stub(t, first) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      let op = '?';
      try { op = JSON.parse(Buffer.concat(chunks).toString('utf8')).op; } catch { /* not ours */ }
      seen.push(op);
      if (op === 'acquire' && seen.filter((x) => x === 'acquire').length === 1) { first(req, res); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(op === 'acquire' ? { state: 'held', run: '1:1', leaseId: 'L1', why: 'stub' } : { ok: true }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  return { seen, url: `http://127.0.0.1:${srv.address().port}/ledger/a/${'0'.repeat(32)}` };
}

/** The card's red-before: a /heavy stub that stalls, then answers held, must end held with no fail-open row. */
K.stalledLock = async (t, preload = PRELOAD, { real = false } = {}) => {
  const s = await stub(t, () => { /* the first request is never answered */ });
  const root = newRoot();
  const p = prelude(preload, real ? {} : { stall: 1, httpMs: 1_000 });
  const run = start([process.execPath, '--test', 'leaf.test.cjs'], { url: s.url, preload: p.file, root });
  const w = watch(run);
  const won = await endOr(run, w, null, real ? 110_000 : 60_000);
  assert.notEqual(won, 'timeout', `the run ends once the stub answers: ${w.stderr}`);
  assert.equal(rowsOf(root, 'lease-fail-open').length, 0, `A LOCK THAT DOES NOT ANSWER IN TIME NEVER RUNS UNLOCKED: a lease-fail-open row was written: ${JSON.stringify(hiveRows(root))}`);
  assert.equal(count(w.stderr, UNLOCKED), 0, `A LOCK THAT DOES NOT ANSWER IN TIME NEVER RUNS UNLOCKED: ${w.stderr}`);
  if (real) assert.deepEqual([p.calls()[0].kill, p.calls()[0].timeoutMs], [35_000, 30_000], "the REAL cell keeps the product's bounds");
  assert.deepEqual(s.seen, ['acquire', 'acquire', 'release'], 'IT ASKS AGAIN, ENDS HELD, AND RELEASES AT EXIT');
  assert.equal(won.code, 0, w.stderr);
  assert.equal(count(w.stderr, ASK_AGAIN), 1, w.stderr);
  assert.equal(rowsOf(root, 'lease-ask-again').length, 1, 'one hive row');
};
test('STALLED LOCK: a /heavy stub that does not answer the first request (compressed request timeout), then answers held: the run ends held, no fail-open row', { timeout: 120_000 }, (t) => K.stalledLock(t));
test('STALLED LOCK, REAL 30 s: the same with the helper\'s own request timeout', { timeout: 240_000 }, (t) => K.stalledLock(t, PRELOAD, { real: true }));

K.resetConnection = async (t, preload = PRELOAD) => {
  const s = await stub(t, (req) => { req.socket.destroy(); });
  const root = newRoot();
  const run = start([process.execPath, '--test', 'leaf.test.cjs'], { url: s.url, preload, root });
  const w = watch(run);
  const won = await endOr(run, w, null, 60_000);
  assert.notEqual(won, 'timeout', w.stderr);
  assert.equal(rowsOf(root, 'lease-fail-open').length, 0, `A RESET CONNECTION IS NOT AN UNREACHABLE LOCK: a lease-fail-open row was written: ${JSON.stringify(hiveRows(root))}`);
  assert.deepEqual(s.seen, ['acquire', 'acquire', 'release'], 'it asks again, ends held, and releases');
  assert.equal(won.code, 0, w.stderr);
};
test('RESET: a connection the app drops without an answer is asked again, not failed open', { timeout: 120_000 }, (t) => K.resetConnection(t));

/**
 * Jim 13eff8 (2): what says the lock is not there still fails open, as designed (opaque-196 E2E
 * SHOULD 1 keeps its own cell). Each run here ends on its own; a run that starts asking again
 * instead is stopped at that line, so a mutant cannot leave a process asking for ever.
 */
async function failsOpen(t, preload, url, what) {
  const root = newRoot();
  const run = start([process.execPath, '--test', 'leaf.test.cjs'], { url, preload, root });
  const w = watch(run);
  const won = await endOr(run, w, /asking again, not running unlocked/, 60_000);
  assert.ok(won !== 'saw' && won !== 'timeout' && won.code === 0 && count(w.stderr, UNLOCKED) === 1,
    `${what} STILL FAILS OPEN: ${won === 'saw' ? 'it asked again instead' : won === 'timeout' ? 'it did not end' : `code ${won.code}`}; ${w.stderr}`);
  assert.equal(rowsOf(root, 'lease-fail-open').filter((x) => x.agentId === 'a').length, 1, `${what}: one hive row`);
  assert.equal(rowsOf(root, 'lease-ask-again').length, 0, `${what}: it did not ask again`);
  return rowsOf(root, 'lease-fail-open')[0];
}
K.closedPort = async (t, preload = PRELOAD) => {
  const srv = http.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  await new Promise((r) => srv.close(r));
  const row = await failsOpen(t, preload, `http://127.0.0.1:${port}/ledger/a/${'0'.repeat(32)}`, 'A CLOSED PORT');
  assert.match(row.why, /ECONNREFUSED/);
};
test('CLOSED PORT: a refused connection still fails open, with one hive row', { timeout: 120_000 }, (t) => K.closedPort(t));

K.notTheLock = async (t, preload = PRELOAD) => {
  const serve = async (answer) => {
    const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => answer(res)); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    t.after(() => srv.close());
    return `http://127.0.0.1:${srv.address().port}/ledger/a/${'0'.repeat(32)}`;
  };
  const row = await failsOpen(t, preload, await serve((res) => { res.writeHead(404); res.end('{}'); }), 'A STATUS THAT IS NOT 200');
  assert.match(row.why, /^status 404: /);
  await failsOpen(t, preload, await serve((res) => { res.writeHead(200); res.end('<html>not the lock</html>'); }), 'AN ANSWER THAT DOES NOT PARSE');
};
test('NOT THE LOCK: a 404 (an older app) and an answer that does not parse still fail open', { timeout: 120_000 }, (t) => K.notTheLock(t));

/** A canned run: the suite-runner fixture (it starts no child), every helper call answered by the prelude. */
async function canned(preload, cfg) {
  const root = newRoot();
  const p = prelude(preload, { canned: { state: 'held', run: '1:1', leaseId: 'L1', why: 'canned' }, ...cfg });
  const r = await within(start([process.execPath, RUNNER], { url: fakeUrl, preload: p.file, root }).done, 60_000);
  assert.ok(r !== 'timeout' && r.code === 0, `the canned run ends cleanly: ${r === 'timeout' ? r : `code ${r.code} ${r.stderr}`}`);
  return { calls: p.calls(), stderr: r.stderr, root };
}

K.envPin = async (t, preload = PRELOAD) => {
  // An inherited value that is not '1' (both legs), and no value at all. The second is the Node leg
  // only: on the Electron leg a process without the variable is an Electron main, which never asks
  // (the next cell), so there is no helper env to read.
  const shapes = [['true', 'an inherited value that is not 1']];
  if (!ELECTRON_LEG) shapes.push([null, 'no inherited value']);
  for (const [value, what] of shapes) {
    const r = await canned(preload, { env: { ELECTRON_RUN_AS_NODE: value } });
    assert.deepEqual(r.calls.map((c) => c.op), ['acquire', 'release'], `${what}: the run asked once and released at exit`);
    for (const c of r.calls) {
      assert.deepEqual(c.runAsNode, [['ELECTRON_RUN_AS_NODE', '1']], `THE HELPER'S ENV PINS ELECTRON_RUN_AS_NODE=1 (${what}, ${c.op}): ${JSON.stringify(c.runAsNode)}`);
      assert.equal(c.nodeOptions, false, 'the helper has no NODE_OPTIONS');
    }
  }
};
test('ENV PIN: the helper\'s spawnSync env carries ELECTRON_RUN_AS_NODE=1, whatever the process inherited', { timeout: 120_000 }, (t) => K.envPin(t));

K.electronMain = async (t, preload = PRELOAD) => {
  // process.versions.electron is real on the Electron leg and defined by the prelude on the Node leg.
  const main = await canned(preload, { electron: true, env: { ELECTRON_RUN_AS_NODE: null } });
  assert.deepEqual(main.calls, [], `AN ELECTRON MAIN PROCESS NEITHER LEASES NOR SPAWNS A HELPER: ${JSON.stringify(main.calls)}`);
  assert.deepEqual(hiveRows(main.root), [], 'and writes no hive row');
  const asNode = await canned(preload, { electron: true, env: { ELECTRON_RUN_AS_NODE: '1' } });
  assert.deepEqual(asNode.calls.map((c) => c.op), ['acquire', 'release'], `AN ELECTRON RUN-AS-NODE TEST RUN STILL ASKS: ${JSON.stringify(asNode.calls)}`);
};
test('ELECTRON MAIN: an Electron process without ELECTRON_RUN_AS_NODE neither leases nor spawns; with it, it asks as before', { timeout: 120_000 }, (t) => K.electronMain(t));

// ─── MUTANT CENSUS ──────────────────────────────────────────────────────────────────────────

const MUTANTS = [
  { name: "the 11-11 defect: the parent's kill of a slow helper reads as an unreachable lock",
    edits: [["a.unparsed === true || a.code === 'ECONNREFUSED';", "a.unparsed === true || a.code === 'ECONNREFUSED' || a.code === 'ETIMEDOUT';"]],
    killer: 'slowHelper', dies: /A SLOW HELPER NEVER RUNS UNLOCKED/ },
  { name: 'a request the app did not answer in time reads as an unreachable lock',
    edits: [["a.unparsed === true || a.code === 'ECONNREFUSED';", "a.unparsed === true || a.code === 'ECONNREFUSED' || a.code === 'ETIMEDOUT';"]],
    killer: 'stalledLock', dies: /A LOCK THAT DOES NOT ANSWER IN TIME NEVER RUNS UNLOCKED/ },
  { name: 'nothing is asked again (every non-answer fails open)',
    edits: [['    if (!unreachable(a)) {\n', '    if (false) {\n']],
    killer: 'resetConnection', dies: /A RESET CONNECTION IS NOT AN UNREACHABLE LOCK/ },
  { name: 'the unanswered lock is said on every request',
    edits: [['      if (!unanswered) {\n', '      if (true) {\n']],
    killer: 'slowHelper', dies: /THE UNANSWERED LOCK IS SAID ONCE/ },
  { name: 'an unanswered lock writes no hive row',
    edits: [["        hiveRow('lease-ask-again', why);\n", '']],
    killer: 'slowHelper', dies: /AN UNANSWERED LOCK IS ONE HIVE ROW/ },
  { name: 'a closed port is asked again for ever',
    edits: [[" || a.code === 'ECONNREFUSED';", ';']],
    killer: 'closedPort', dies: /A CLOSED PORT STILL FAILS OPEN: it asked again instead/ },
  { name: 'a 404 is asked again for ever',
    edits: [[' || !!a.status || ', ' || ']],
    killer: 'notTheLock', dies: /A STATUS THAT IS NOT 200 STILL FAILS OPEN: it asked again instead/ },
  { name: 'an answer that does not parse is asked again for ever',
    edits: [[' || a.unparsed === true || ', ' || ']],
    killer: 'notTheLock', dies: /AN ANSWER THAT DOES NOT PARSE STILL FAILS OPEN: it asked again instead/ },
  { name: 'the helper env is inherited, not pinned',
    edits: [["  env.ELECTRON_RUN_AS_NODE = '1';\n", '']],
    killer: 'envPin', dies: /THE HELPER'S ENV PINS ELECTRON_RUN_AS_NODE=1/ },
  { name: 'an inherited value wins over the pin',
    edits: [["  for (const k of Object.keys(env)) if (k.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[k];\n  env.ELECTRON_RUN_AS_NODE = '1';\n", "  if (!Object.keys(env).some((k) => k.toUpperCase() === 'ELECTRON_RUN_AS_NODE')) env.ELECTRON_RUN_AS_NODE = '1';\n"]],
    killer: 'envPin', dies: /THE HELPER'S ENV PINS ELECTRON_RUN_AS_NODE=1 \(an inherited value that is not 1/ },
  { name: 'an Electron main process leases',
    edits: [['if (electronMain) return;\n', '']],
    killer: 'electronMain', dies: /AN ELECTRON MAIN PROCESS NEITHER LEASES NOR SPAWNS A HELPER/ },
  { name: 'every Electron process leaves (a run-as-node test run never asks)',
    edits: [['const electronMain = !!process.versions.electron && !runAsNode(process.env);', 'const electronMain = !!process.versions.electron;']],
    killer: 'electronMain', dies: /AN ELECTRON RUN-AS-NODE TEST RUN STILL ASKS/ }
];

test('MUTANT CENSUS: every mutant applies once and dies at the assertion that names its guarantee', { timeout: 900_000 }, async (t) => {
  for (const m of MUTANTS) {
    await t.test(`mutant: ${m.name}`, async (st) => {
      let text = readSource(PRE);
      for (const [from, to] of m.edits) {
        const hits = text.split(from).length - 1;
        assert.equal(hits, 1, `mutant ${m.name}: edit target must match EXACTLY ONCE, matched ${hits}: ${JSON.stringify(from.slice(0, 80))}`);
        text = text.replace(from, () => to);
      }
      const p = path.join(DIR, `pre-${MUTANTS.indexOf(m)}.cjs`);
      fs.writeFileSync(p, text);
      await assert.rejects(async () => K[m.killer](st, p), (e) => {
        assert.match(String(e && e.message), m.dies, `${m.name}: died for the wrong reason: ${e && e.message}`);
        return true;
      });
    });
  }
});
