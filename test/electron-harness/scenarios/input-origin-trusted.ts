/**
 * SCENARIO - MODEL-NOT-KEPT-191 T1. A person's keystroke, not a script's.
 *
 * input-origin.ts drives xterm with `dispatchEvent(new KeyboardEvent(...))`. That event is
 * untrusted, and a script dispatch runs NO microtask checkpoint between listeners, so a window
 * closed by `queueMicrotask` in the capture listener is still open when xterm's handler emits.
 * A real key is a trusted dispatch: the browser runs a checkpoint after EACH listener callback.
 * Here the keys come from main through Chromium's input pipeline (`harness.key`, which is
 * `webContents.sendInputEvent`), and the instrument is the same as input-origin.ts: the
 * production terminalPool with a bridge stub that records the origin each byte left with.
 */
import { acquireTerminal, attachTerminal } from '../../../src/renderer/src/components/terminalPool';
// A namespace import so the same scenario also bundles against a tree WITHOUT the mouse half
// (the red-before run on 1.1.108): a missing export reads null instead of failing the build.
import * as inputOrigin from '../../../src/renderer/src/components/inputOrigin';
const isMouseGestureActive = (): boolean | null =>
  (inputOrigin as unknown as { isMouseGestureActive?: () => boolean }).isMouseGestureActive?.() ?? null;
import { automaticDeliveryEligibility, type TerminalInputState } from '../../../src/shared/inputProvenance';

declare global {
  interface Window {
    __harnessRun: () => Promise<void>;
    harness: {
      report: (payload: unknown) => void;
      key: (keyCode: string, char?: string) => Promise<boolean>;
      mouse: (type: 'mouseDown' | 'mouseMove' | 'mouseUp' | 'mouseWheel', x: number, y: number, held?: boolean, deltaY?: number) => Promise<boolean>;
      click: (x: number, y: number) => Promise<boolean>;
      focusEmulation: (enabled: boolean) => Promise<boolean>;
      cdpMouse: (type: 'mouseMoved' | 'mouseWheel', x: number, y: number, deltaY?: number, held?: boolean) => Promise<boolean>;
    };
    cth: Record<string, unknown>;
  }
}

interface Sent { id: string; data: string; origin: string }
const sent: Sent[] = [];
/** Every input-state mirror the pool sent to main, as main would have stored it. */
const states: Record<string, unknown>[] = [];
/** The pool's pty-output subscriber, kept so an arm can deliver program output itself. */
const ptyData = new Map<string, (chunk: unknown) => void>();

function installBridgeStub(): void {
  const unsub = () => () => { /* nothing subscribed */ };
  window.cth = {
    onPtyData: (id: string, cb: (chunk: unknown) => void) => { ptyData.set(id, cb); return () => { ptyData.delete(id); }; },
    onPtyExit: unsub(), onPtyRelaunch: unsub(),
    writePty: (id: string, data: string, origin: string) => { sent.push({ id, data, origin }); return Promise.resolve({ ok: true }); },
    redrawPty: () => { /* no pty */ }, resizePty: () => { /* no pty */ },
    copyToClipboard: () => { /* unused */ },
    readClipboard: () => Promise.resolve(''),
    statAbs: () => Promise.resolve(null), revealPath: () => Promise.resolve(),
    reportTerminalInputState: (_id: string, state: Record<string, unknown>) => { states.push({ ...state }); return Promise.resolve({ ok: true }); }
  };
}

const tick = () => new Promise<void>((r) => { setTimeout(r, 0); });

window.__harnessRun = async () => {
  const result: Record<string, unknown> = {};
  try {
    installBridgeStub();
    const root = document.getElementById('root')!;
    const entry = acquireTerminal('trusted');
    attachTerminal(entry, root);
    const term = entry.term;
    const ta = term.textarea!;
    for (let i = 0; i < 20 && entry.inputSelfTest === 'unknown'; i++) await tick();
    result.selfTest = entry.inputSelfTest;
    // Every keydown that reaches the page, as the page sees it: proves the keys are trusted.
    const trusted: boolean[] = [];
    window.addEventListener('keydown', (e) => { trusted.push(e.isTrusted); }, { capture: true });
    term.focus();
    result.focused = document.activeElement === ta;

    // The keys a person presses to switch a model in a TUI picker: a letter, an arrow, Enter.
    const keys: { name: string; keyCode: string; char?: string }[] = [
      { name: 'letter', keyCode: 'm', char: 'm' },
      { name: 'right', keyCode: 'Right' },
      { name: 'enter', keyCode: 'Return', char: '\r' }
    ];
    const out: Record<string, { origin: string[]; data: string[] }> = {};
    for (const k of keys) {
      sent.length = 0;
      await window.harness.key(k.keyCode, k.char);
      await tick();
      out[k.name] = { origin: sent.map((s) => s.origin), data: sent.map((s) => s.data) };
    }
    result.keys = out;
    result.trusted = trusted.slice();

    // The twelve protocol replies (InputHandler.ts DA1/DA2/DECRQM ansi+dec/DSR/CPR/DECXCPR/
    // XTWINOPS/DECRQSS, Terminal.ts OSC colour reports), each QUERIED FROM INSIDE a trusted
    // key's dispatch, the closest a reply can get to a human window. The window now lasts
    // the whole dispatch, so this is where a leak would show. Parsing runs on a later task
    // (WriteBuffer setTimeout), so every reply must still leave as CONTROL; the key, HUMAN.
    const queries = ['\x1b[c', '\x1b[>c', '\x1b[1$p', '\x1b[?1$p', '\x1b[5n', '\x1b[6n', '\x1b[?6n',
      '\x1b[18t', '\x1bP$qm\x1b\\', '\x1b]10;?\x1b\\', '\x1b]11;?\x1b\\', '\x1b]4;1;?\x1b\\'];
    sent.length = 0;
    window.addEventListener('keydown', () => { for (const q of queries) term.write(q); }, { capture: true, once: true });
    await window.harness.key('x', 'x');
    await new Promise<void>((r) => { term.write('', () => r()); });
    await new Promise<void>((r) => { setTimeout(r, 100); });
    result.replies = sent.map((s) => ({ origin: s.origin, data: s.data }));
    result.queries = queries.length;

    // Program output delivered INSIDE the key's dispatch, after xterm's handler emitted (xterm's
    // keydown is a CAPTURE listener on the textarea; a capture listener added there after it
    // runs right after it, which its stopPropagation does not prevent). xterm parses the first write after user input
    // synchronously, so without endInputWindowForOutput this CPR reply leaves as HUMAN.
    // Kills: "drop the output guard in the pool's onPtyData".
    sent.length = 0;
    const deliver = ptyData.get('trusted')!;
    let delivered = false;
    ta.addEventListener('keydown', () => { delivered = true; deliver('\x1b[6n'); }, { capture: true, once: true });
    await window.harness.key('Right');
    await new Promise<void>((r) => { term.write('', () => r()); });
    await new Promise<void>((r) => { setTimeout(r, 100); });
    result.deliveredInDispatch = delivered;
    result.selfTestAfter = entry.inputSelfTest;
    result.outputInDispatch = sent.map((s) => ({ origin: s.origin, data: s.data }));

    // MOUSE-TRACKING-WAKE-REFUSE-109. Claude fullscreen's own DECSETs, then REAL mouse input
    // through Chromium's pipeline. Each phase records: the bytes and their origins, whether the
    // page holds a gesture, and the eligibility main would compute from the LAST mirror it got.
    const flush = async () => {
      await new Promise<void>((r) => { term.write('', () => r()); });
      await new Promise<void>((r) => { setTimeout(r, 150); });
    };
    const lastState = () => states[states.length - 1] as unknown as TerminalInputState;
    // What the page itself saw, per phase: event type, trusted, buttons, target class. A phase
    // that emitted nothing then says whether the event never arrived or xterm ignored it.
    const seen: string[] = [];
    const see = (e: Event) => {
      const t = e.target as Element | null;
      seen.push(`${e.type}:${e.isTrusted ? 'T' : 'U'}:${(e as MouseEvent).buttons ?? '-'}:${t?.className || t?.nodeName || '?'}`);
    };
    for (const type of ['mousedown', 'mouseup', 'mousemove', 'wheel', 'focus', 'blur']) window.addEventListener(type, see, { capture: true });
    const phase = () => ({
      seen: seen.splice(0),
      hasFocus: document.hasFocus(),
      sent: sent.map((s) => ({ origin: s.origin, data: s.data })),
      gesture: isMouseGestureActive(),
      mirrored: lastState()?.mouseGestureActive,
      mode: lastState()?.mouseTrackingMode,
      eligible: automaticDeliveryEligibility(lastState())
    });
    const mouse: Record<string, unknown> = {};
    deliver('\x1b[?1000h\x1b[?1002h\x1b[?1006h');
    await flush();
    mouse.mode = term.modes.mouseTrackingMode;
    mouse.idle = phase();
    // A point inside the terminal, and a fixed overlay OUTSIDE it: a move over the overlay is
    // seen only by xterm's DOCUMENT-level drag listener, the case the old rule existed for.
    const box = term.element!.getBoundingClientRect();
    const inX = box.left + 40; const inY = box.top + 30;
    const over = document.createElement('div');
    over.style.cssText = 'position:fixed;right:0;bottom:0;width:60px;height:60px;z-index:9999;background:transparent';
    document.body.appendChild(over);
    const ob = over.getBoundingClientRect();
    const outX = ob.left + 30; const outY = ob.top + 30;
    mouse.outsideTerminal = !term.element!.contains(document.elementFromPoint(outX, outY));
    sent.length = 0;
    await window.harness.mouse('mouseDown', inX, inY);
    await flush();
    mouse.down = phase();
    sent.length = 0;
    // The held drag through CDP Input, which resolves when the renderer has handled it: a held
    // sendInputEvent move is frame-aligned and under suite load missed the settle (seen: []).
    await window.harness.cdpMouse('mouseMoved', outX, outY, undefined, true);
    await flush();
    mouse.drag = phase();
    sent.length = 0;
    await window.harness.mouse('mouseUp', outX, outY);
    await flush();
    mouse.up = phase();
    // Any-event tracking (1003): a HOVER move over the terminal and a wheel make reports with
    // no button held. They are HUMAN bytes and no gesture.
    deliver('\x1b[?1003h');
    await flush();
    sent.length = 0;
    await window.harness.mouse('mouseMove', inX + 20, inY + 20);
    await window.harness.mouse('mouseMove', inX + 40, inY + 40);
    await window.harness.mouse('mouseWheel', inX + 20, inY + 20, false, -120);
    await flush();
    // Diagnostic only: in the hidden window these never reached the page (seen: []).
    mouse.hoverSendInput = phase();
    // The asserted drive: the same hover moves and wheel through CDP Input, still trusted.
    sent.length = 0;
    await window.harness.cdpMouse('mouseMoved', inX + 60, inY + 20);
    await window.harness.cdpMouse('mouseMoved', inX + 80, inY + 40);
    await window.harness.cdpMouse('mouseWheel', inX + 80, inY + 40, -120);
    await flush();
    mouse.hover = phase();
    over.remove();
    result.mouse = mouse;

    // SIDE FINDING: focus reporting (ESC[?1004h, which OpenConsole itself requests). A REAL click
    // into the blurred terminal focuses its textarea, and xterm writes ESC[I. It is emitted in
    // the nested focus dispatch, so it must leave as CONTROL (never a human generation bump) and
    // must not touch the draft model.
    deliver('\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l\x1b[?1004h');
    await flush();
    const focus: Record<string, unknown> = { mode: term.modes.mouseTrackingMode };
    // A hidden window has no OS focus, so focus events would never fire: emulate a focused page.
    await window.harness.focusEmulation(true);
    focus.hasFocus = document.hasFocus();
    term.blur();
    await flush();
    const dirtyBefore = entry.inputDirty;
    const lineBefore = entry.lineBuf;
    sent.length = 0;
    await window.harness.click(inX, inY);
    await flush();
    focus.focused = document.activeElement === ta;
    focus.sent = sent.map((s) => ({ origin: s.origin, data: s.data }));
    focus.dirtyBefore = dirtyBefore;
    focus.dirtyAfter = entry.inputDirty;
    focus.lineSame = entry.lineBuf === lineBefore;
    focus.seen = seen.splice(0);
    // The same click with Claude's tracking on: its report is HUMAN, the focus report CONTROL.
    deliver('\x1b[?1000h\x1b[?1006h');
    await flush();
    term.blur();
    await flush();
    sent.length = 0;
    await window.harness.click(inX, inY);
    await flush();
    focus.trackedSent = sent.map((s) => ({ origin: s.origin, data: s.data }));
    focus.trackedDirtyAfter = entry.inputDirty;
    focus.trackedLineSame = entry.lineBuf === lineBefore;
    focus.gestureAfter = isMouseGestureActive();
    focus.trackedSeen = seen.splice(0);
    result.focus = focus;
    result.ok = true;
  } catch (e) {
    result.ok = false;
    result.error = String((e as Error)?.stack ?? e);
  }
  window.harness.report(result);
};
