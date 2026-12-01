'use strict';

/**
 * The bridge a scenario gets. Deliberately small: report a result, resize the real
 * window, and ask main for the accessibility tree.
 *
 * A harness preload that exposed `require` or the whole `ipcRenderer` would let a
 * scenario reach around the renderer it is supposed to be measuring, and the first
 * convenient shortcut through it would end up being the thing under test.
 *
 * `resize` and `axTree` are here because neither is observable from inside the page:
 * a real responsive reading needs the real window to change size, not a div, and the
 * accessibility TREE is what the platform exposes to a screen reader rather than
 * what the DOM says - they differ, and #14 asks about the former.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('harness', {
  report: (payload) => ipcRenderer.send('harness:result', payload),
  progress: (payload) => ipcRenderer.send('harness:progress', payload),
  resize: (width, height) => ipcRenderer.invoke('harness:resize', { width, height }),
  axTree: () => ipcRenderer.invoke('harness:axtree'),
  // A trusted click at window coordinates, through Chromium's input pipeline.
  click: (x, y) => ipcRenderer.invoke('harness:click', { x, y }),
  // A trusted keystroke to the focused element (keyDown, char when printable, keyUp).
  key: (keyCode, char) => ipcRenderer.invoke('harness:key', { keyCode, char }),
  // One trusted mouse event at window coordinates (mouseDown / mouseMove / mouseUp / mouseWheel).
  mouse: (type, x, y, held, deltaY) => ipcRenderer.invoke('harness:mouse', { type, x, y, held, deltaY }),
  // CDP focus emulation, so a hidden window's page gets focus/blur events (MT109).
  focusEmulation: (enabled) => ipcRenderer.invoke('harness:focusEmulation', { enabled }),
  // A trusted hover move ('mouseMoved') or wheel ('mouseWheel') through CDP Input (MT109).
  cdpMouse: (type, x, y, deltaY, held) => ipcRenderer.invoke('harness:cdpMouse', { type, x, y, deltaY, ...(held ? { button: 'left', buttons: 1 } : {}) }),
  // The renderer process's own private / working-set MB, read by main (IMPACT-LOOP-171).
  metrics: () => ipcRenderer.invoke('harness:metrics'),
  cpu: () => ipcRenderer.invoke('harness:cpu'),
  // A PNG of the page at a content size (TES-GUPPY-FRAMING screenshots).
  capture: (width, height) => ipcRenderer.invoke('harness:capture', { width, height })
});
