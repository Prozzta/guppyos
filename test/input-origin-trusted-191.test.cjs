'use strict';
require('./tools/own-job.cjs');

/**
 * MODEL-NOT-KEPT-191 T1 - a TRUSTED keystroke on a rendered terminal classifies HUMAN.
 *
 * On 1.1.90 every key a person typed left the renderer as CONTROL: the same-tick window was
 * closed by a microtask, and a trusted dispatch runs a microtask checkpoint after each
 * listener, so it closed before xterm's handler emitted the bytes. main then never set
 * lastHumanInputAt, every model the Human picked in a terminal was pinned 'auto' and dropped
 * at the next restart, and the HUMAN_INPUT_* guards never fired. input-origin-harness.test.cjs
 * could not see it: its keys are script-dispatched. These come through Chromium's input pipeline.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { runScenario } = require('./electron-harness/run.cjs');

const scenario = join(__dirname, 'electron-harness', 'scenarios', 'input-origin-trusted.ts');
// One Electron run serves both tests.
let once = null;
const result = () => (once ??= runScenario(scenario, { timeoutMs: 120_000 }));

test('MODEL-NOT-KEPT-191 T1: a trusted letter, arrow and Enter in a terminal leave as HUMAN', async () => {
  const r = await result();
  assert.equal(r.ok, true, `scenario failed: ${r.error ?? ''}`);
  assert.equal(r.focused, true, 'the terminal textarea had focus');
  // The instrument: the keys really were trusted, one keydown each.
  assert.deepEqual(r.trusted, [true, true, true], `the page saw three trusted keydowns (${JSON.stringify(r.trusted)})`);
  for (const [name, data] of [['letter', 'm'], ['right', '\x1b[C'], ['enter', '\r']]) {
    const k = r.keys[name];
    assert.ok(k.data.includes(data), `${name}: xterm emitted ${JSON.stringify(data)} (got ${JSON.stringify(k.data)})`);
    assert.deepEqual(k.origin, k.data.map(() => 'HUMAN'), `${name}: every byte left as HUMAN (got ${JSON.stringify(k.origin)})`);
  }
  // The self-test still passes: the new window is the same one for a script dispatch.
  assert.equal(r.selfTest, 'pass', 'the startup self-test passes on the fixed window');
});

test('MODEL-NOT-KEPT-191 T1: protocol replies stay CONTROL around a trusted key (the twelve reply sites)', async () => {
  const r = await result();
  assert.equal(r.ok, true, `scenario failed: ${r.error ?? ''}`);
  // Twelve queries written from inside a trusted key's dispatch. XTWINOPS 18t is off by default
  // (windowOptions), so eleven replies come back; the key's own byte is the one HUMAN.
  const human = r.replies.filter((x) => x.origin === 'HUMAN').map((x) => x.data);
  const control = r.replies.filter((x) => x.origin === 'CONTROL').map((x) => x.data);
  assert.deepEqual(human, ['x'], `only the typed x is HUMAN (got ${JSON.stringify(r.replies)})`);
  assert.equal(control.length, 11, `eleven protocol replies, all CONTROL (got ${JSON.stringify(control)})`);
  for (const c of control) assert.equal(c.charCodeAt(0), 0x1b, `${JSON.stringify(c)} is a reply`);
  for (const shape of [/c$/, /\$y$/, /0n$/, /R$/, /\$r/, /\]10;/, /\]11;/, /\]4;1;/]) {
    assert.ok(control.some((c) => shape.test(c)), `a ${shape} reply came back CONTROL`);
  }
  // Program output delivered INSIDE the key's dispatch, after xterm emitted: xterm parses it
  // synchronously (first write after user input), and its CPR reply must still be CONTROL.
  assert.equal(r.deliveredInDispatch, true, 'the output really was delivered inside the dispatch');
  assert.deepEqual(r.outputInDispatch, [{ origin: 'HUMAN', data: '\x1b[C' }, { origin: 'CONTROL', data: '\x1b[1;1R' }],
    `the arrow is HUMAN, the in-dispatch CPR reply CONTROL (got ${JSON.stringify(r.outputInDispatch)})`);
});

// MOUSE-TRACKING-WAKE-REFUSE-109 F4c. Claude fullscreen's ESC[?1000h ?1002h ?1006h, then a REAL
// press in the terminal, a drag to a point OUTSIDE it (seen only by xterm's document-level
// listener) and a release there. Every report leaves HUMAN; the mirrored state holds a gesture
// only while the button is down, so main refuses during the drag and is eligible again after.
const SGR = /^\x1b\[<\d+;\d+;\d+[Mm]$/;
const show = (x) => JSON.stringify(x);
test('MT109 F4c: a trusted press-drag-release under tracking is HUMAN, and refuses ONLY while held', async () => {
  const r = await result();
  assert.equal(r.ok, true, `scenario failed: ${r.error ?? ''}`);
  const m = r.mouse;
  assert.equal(m.mode, 'drag', 'the DECSETs turned on button-event tracking');
  assert.equal(m.outsideTerminal, true, 'the drag point is outside the terminal element');
  // Tracking on, nobody touching the mouse: an idle Claude fullscreen agent is ELIGIBLE.
  assert.equal(m.idle.mode, 'drag', 'the mirror carries the tracking mode');
  assert.equal(m.idle.mirrored, false, 'and no gesture');
  assert.deepEqual(m.idle.eligible, { eligible: true }, `tracking alone does not refuse (${show(m.idle)})`);
  for (const [name, wantGesture, final] of [['down', true, 'M'], ['drag', true, 'M'], ['up', false, 'm']]) {
    const p = m[name];
    assert.ok(p.sent.length >= 1, `${name}: xterm emitted a report (${show(p)})`);
    for (const s of p.sent) {
      assert.match(s.data, SGR, `${name}: an SGR report (${show(s)})`);
      assert.equal(s.origin, 'HUMAN', `${name}: the report has an OBSERVED origin, HUMAN (${show(s)})`);
    }
    assert.ok(p.sent[p.sent.length - 1].data.endsWith(final), `${name}: press/motion end M, release m (${show(p.sent)})`);
    assert.equal(p.gesture, wantGesture, `${name}: the page's gesture state`);
    assert.equal(p.mirrored, wantGesture, `${name}: the gesture mirrored to main`);
  }
  // The document-level drag report: still refused while the button is held.
  assert.deepEqual(m.drag.eligible, { eligible: false, reason: 'MOUSE_GESTURE', detail: 'drag' }, 'a held drag refuses');
  assert.deepEqual(m.down.eligible, { eligible: false, reason: 'MOUSE_GESTURE', detail: 'drag' }, 'a held press refuses');
  assert.deepEqual(m.up.eligible, { eligible: true }, 'released: eligible again');
  // Any-event hover and a wheel: HUMAN reports, no gesture, eligible.
  assert.ok(m.hover.sent.length >= 2, `hover and wheel emitted reports (${show(m.hover)}; sendInputEvent leg: ${show(m.hoverSendInput)})`);
  assert.ok(m.hover.seen.some((x) => /^mousemove:T:0:/.test(x)), `a TRUSTED buttonless move reached the page (${show(m.hover.seen)})`);
  assert.ok(m.hover.seen.some((x) => /^wheel:T:/.test(x)), `a TRUSTED wheel reached the page (${show(m.hover.seen)})`);
  for (const s of m.hover.sent) {
    assert.match(s.data, SGR, `hover/wheel: an SGR report (${show(s)})`);
    assert.equal(s.origin, 'HUMAN', `hover/wheel: HUMAN (${show(s)})`);
  }
  assert.equal(m.hover.mode, 'any');
  assert.equal(m.hover.mirrored, false, 'a hover or a wheel is not a gesture');
  assert.deepEqual(m.hover.eligible, { eligible: true });
  assert.equal(r.selfTest, 'pass', 'the three-half self-test (incl. the mouse half) passed');
});

// SIDE FINDING: focus reporting (ESC[?1004h, which OpenConsole requests itself). The ESC[I a real
// click-focus writes is CONTROL (emitted inside the nested focus dispatch, which is neither a
// key nor a mouse dispatch), so it never bumps the human generation, and the draft model's
// line buffer stops at ESC, so it is no draft either.
test('MT109 focus report: a trusted click-focus under ?1004h writes ESC[I as CONTROL and leaves the draft alone', async () => {
  const r = await result();
  assert.equal(r.ok, true, `scenario failed: ${r.error ?? ''}`);
  const f = r.focus;
  assert.equal(f.mode, 'none');
  assert.equal(f.focused, true, 'the click focused the terminal');
  assert.equal(f.hasFocus, true, `focus emulation gave the hidden page focus (${show(f)})`);
  assert.deepEqual(f.sent, [{ origin: 'CONTROL', data: '\x1b[I' }], `untracked: only the focus report, CONTROL (${show(f)})`);
  assert.equal(f.dirtyAfter, f.dirtyBefore, 'inputDirty unchanged');
  assert.equal(f.lineSame, true, 'the draft line buffer unchanged');
  const focusIn = f.trackedSent.filter((s) => s.data === '\x1b[I');
  assert.deepEqual(focusIn, [{ origin: 'CONTROL', data: '\x1b[I' }], `tracked: the focus report is CONTROL (${show(f)})`);
  const reports = f.trackedSent.filter((s) => s.data !== '\x1b[I');
  assert.ok(reports.length >= 2, `tracked: press and release reports (${show(f.trackedSent)})`);
  for (const s of reports) {
    assert.match(s.data, SGR);
    assert.equal(s.origin, 'HUMAN', `tracked: the click report is HUMAN (${show(s)})`);
  }
  assert.equal(f.trackedDirtyAfter, f.dirtyBefore, 'inputDirty unchanged by the tracked click');
  assert.equal(f.trackedLineSame, true, 'line buffer unchanged by the tracked click');
  assert.equal(f.gestureAfter, false, 'the click ended its gesture');
});
