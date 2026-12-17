// `window.cloudy` for the pages, over Tauri: the same three things the Electron preload gave them.
//   call(name, ...args)  one core call (the shell's `cloudy` command; commands.rs) → a promise of its answer
//   onUpdate(fn)         the core's pushes: the window state (main window), "show again" (tray panel)
//   platform             "darwin", "win32" or "linux" (set by the shell before the page loads)
// and two the pages need here instead of the browser's own `confirm` and `alert`:
//   ask(text, ok?, cancel?)  a native question → a promise of true when OK was chosen
//   tell(text)               a native note
// A classic script before the page's modules, so `window.cloudy` exists when they run. Nothing here may use inline
// code or styles (the content security policy in tauri.conf.json forbids them).
(() => {
  const tauri = window.__TAURI__;
  const here = tauri.webviewWindow.getCurrentWebviewWindow();
  // Bytes (a picture) go as a plain list of numbers: typed arrays do not survive the trip as such.
  const plain = (v) => (ArrayBuffer.isView(v) ? Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength))
    : v instanceof ArrayBuffer ? Array.from(new Uint8Array(v)) : v);
  const call = (name, ...args) => tauri.core.invoke('cloudy', { name, args: args.map(plain) });
  const listeners = new Set();
  void here.listen('cloudy:update', (e) => { for (const fn of listeners) fn(e.payload); });
  window.cloudy = Object.freeze({
    platform: window.__CLOUDY_PLATFORM__ || 'linux',
    call,
    onUpdate: (fn) => { listeners.add(fn); },
    ask: (text, ok, cancel) => call('ask', String(text), ok, cancel).then((yes) => yes === true, () => false),
    tell: (text) => { void call('tell', String(text)).catch(() => {}); },
  });
})();
