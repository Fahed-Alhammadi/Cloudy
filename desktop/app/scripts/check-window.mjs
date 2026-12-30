// Runs JavaScript in the window of a packaged Cloudy, for check-package.mjs. Two ways, one per web view:
//   Windows  WebView2's DevTools port (WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS), over Node's own WebSocket
//   Linux    WebKit's WebDriver (`WebKitWebDriver`, package webkit2gtk-driver): it starts the app itself, and Tauri
//            allows it only when TAURI_WEBVIEW_AUTOMATION=true
// The Mac's web view has nothing like it. No packages needed.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const limit = (ms) => AbortSignal.timeout(ms);

/** The window's page over DevTools: waits up to `seconds` for it. */
export async function devTools(port, seconds) {
  let target;
  for (const end = Date.now() + seconds * 1000; !target; await sleep(500)) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: limit(3000) }).then((r) => r.json()).catch(() => []);
    target = list.find((t) => t.type === 'page' && t.url.includes('tauri.localhost') && !t.url.includes('flyout'));
    if (!target && Date.now() > end) throw new Error(`no window answered on DevTools port ${port} within ${seconds} s`);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = () => bad(new Error('DevTools refused the connection')); });
  let n = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
  ws.onclose = () => { for (const f of waiting.values()) f({ error: { message: 'the window is gone' } }); waiting.clear(); };
  const send = (method, params = {}) => new Promise((ok, bad) => {
    if (ws.readyState !== WebSocket.OPEN) { bad(new Error('the window is gone')); return; }
    const id = ++n;
    const timer = setTimeout(() => { waiting.delete(id); bad(new Error(`the window did not answer (${method})`)); }, 60_000);
    waiting.set(id, (d) => { clearTimeout(timer); if (d.error) bad(new Error(d.error.message)); else ok(d.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return {
    async run(js) {
      const r = await send('Runtime.evaluate', { expression: `(async () => (${js}))()`, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    async picture(file) { writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); },
    async close() { ws.close(); },
  };
}

/** Starts `program` through WebKitWebDriver. `showAgain` is called when no window came by itself (signed in: tray only). */
export async function webDriver({ program, env, port, log, showAgain }) {
  const driver = spawn('WebKitWebDriver', [`--port=${port}`], { env: { ...env, TAURI_WEBVIEW_AUTOMATION: 'true' }, stdio: ['ignore', log, log] });
  const failed = new Promise((_, bad) => driver.on('error', (e) => bad(new Error(`WebKitWebDriver: ${e.message}`))));
  failed.catch(() => {});
  const ask = async (method, path, body, ms = 90_000) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, body: body && JSON.stringify(body), signal: limit(ms) });
    const { value } = await r.json();
    if (!r.ok) throw new Error(`${value?.error}: ${value?.message}`);
    return value;
  };
  const stop = async () => { driver.kill(); };
  try {
    for (let i = 0; ; i++) {
      if (await Promise.race([failed, ask('GET', '/status', undefined, 2000).then(() => true, () => false)])) break;
      if (i > 40) throw new Error('WebKitWebDriver did not start');
      await sleep(250);
    }
    const again = setTimeout(showAgain, 8000);
    const session = await ask('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: program, args: [] } } } })
      .catch((e) => { throw new Error(e.name === 'TimeoutError' ? 'Cloudy opened no window within 90 s' : e.message); })
      .finally(() => clearTimeout(again));
    const at = `/session/${session.sessionId}`;
    await ask('POST', `${at}/timeouts`, { script: 60_000 });
    return {
      async run(js) {
        const script = `const done = arguments[arguments.length - 1]; (async () => (${js}))().then((v) => done({ v }), (e) => done({ e: String(e) }));`;
        const r = await ask('POST', `${at}/execute/async`, { script, args: [] });
        if (r.e) throw new Error(r.e);
        return r.v;
      },
      async picture(file) { writeFileSync(file, Buffer.from(await ask('GET', `${at}/screenshot`), 'base64')); },
      close: stop,
    };
  } catch (e) { await stop(); throw e; }
}
