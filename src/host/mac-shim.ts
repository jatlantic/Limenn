// limenn Mac app: the extension APIs the shared pages use (chrome.storage, chrome.runtime, chrome.tabs, …), provided
// by the native app over a single WebKit message handler. The app injects this script at document start into its
// own pages only (workspace, review, settings, the core router and the engine), before any page code runs.
//
// This is a thin transport, not a security boundary: every operation is checked again on the native side
// (mac/Sources), which also decides what a chat-site view may receive. Wire format: JSON strings both ways.
import type { MacLaunch } from './mac-types';

type Listener = (...args: any[]) => unknown;
type Json = string;

interface Handler {
  postMessage(body: string): Promise<unknown>;
}

const launch = (globalThis as unknown as { __limennMac?: MacLaunch }).__limennMac;
const handler = (globalThis as unknown as { webkit?: { messageHandlers?: { limenn?: Handler } } }).webkit?.messageHandlers?.limenn;

if (launch && handler) install(launch, handler);

function install(launch: MacLaunch, handler: Handler) {
  /** One native call. The native side answers with a JSON string, or rejects with an error message. */
  async function call<T = unknown>(op: string, args: Record<string, unknown> = {}): Promise<T> {
    const reply = await handler.postMessage(JSON.stringify({ op, ...args }));
    return (typeof reply === 'string' && reply ? JSON.parse(reply) : undefined) as T;
  }

  const event = () => {
    const listeners = new Set<Listener>();
    return {
      listeners,
      addListener: (fn: Listener) => void listeners.add(fn),
      removeListener: (fn: Listener) => void listeners.delete(fn),
      hasListener: (fn: Listener) => listeners.has(fn),
    };
  };

  // ---------- storage ----------
  type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;
  const storageChanged = event();

  function area(name: 'local' | 'session') {
    const changed = event();
    return {
      changed,
      async get(keys?: string | string[] | Record<string, unknown> | null) {
        const defaults = keys && typeof keys === 'object' && !Array.isArray(keys) ? keys : {};
        const wanted = keys == null ? null : typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        const raw = await call<Record<string, Json>>('storage.get', { area: name, keys: wanted });
        const out: Record<string, unknown> = { ...defaults };
        for (const [k, v] of Object.entries(raw ?? {})) out[k] = JSON.parse(v);
        return out;
      },
      async set(items: Record<string, unknown>) {
        const enc: Record<string, Json> = {};
        for (const [k, v] of Object.entries(items)) if (v !== undefined) enc[k] = JSON.stringify(v);
        await call('storage.set', { area: name, items: enc });
      },
      async remove(keys: string | string[]) {
        await call('storage.remove', { area: name, keys: typeof keys === 'string' ? [keys] : keys });
      },
      async clear() {
        await call('storage.clear', { area: name });
      },
      onChanged: { addListener: changed.addListener, removeListener: changed.removeListener, hasListener: changed.hasListener },
    };
  }
  const local = area('local');
  const session = Object.assign(area('session'), { setAccessLevel: async () => {} });

  // ---------- runtime messaging ----------
  const onMessage = event();
  const ORIGIN = 'limenn://app/';
  const getURL = (path: string) => new URL(path.replace(/^\/+/, ''), ORIGIN).href;

  /** Resolves with the first answer from another limenn page; rejects when no page listens (like Chrome). */
  async function sendMessage(msg: unknown) {
    return (await call('runtime.send', { msg: JSON.stringify(msg) })) ?? undefined;
  }

  /** Chrome's onMessage contract: the first listener that calls sendResponse answers; `return true` = answer later. */
  function dispatch(msgJson: Json, senderJson: Json): Promise<Json | null> {
    const msg = JSON.parse(msgJson);
    const sender = JSON.parse(senderJson);
    return new Promise((resolve) => {
      let answered = false;
      let later = false;
      const sendResponse = (r: unknown) => {
        if (answered) return;
        answered = true;
        resolve(JSON.stringify(r === undefined ? null : r));
      };
      for (const fn of [...onMessage.listeners]) {
        try {
          if (fn(msg, sender, sendResponse) === true) later = true;
        } catch (e) {
          console.error(e);
        }
        if (answered) return;
      }
      if (!later) resolve(null);
    });
  }

  // ---------- install / startup / alarms (used by the core router only) ----------
  const onInstalled = event();
  const onStartup = event();
  const fire = (e: ReturnType<typeof event>, ...args: unknown[]) => setTimeout(() => e.listeners.forEach((fn) => fn(...args)), 0);
  if (launch.role === 'core') {
    // Registered by the router's top-level code, which runs before this timer.
    if (launch.firstRun) fire(onInstalled, { reason: 'install' });
    else {
      fire(onInstalled, { reason: 'update' });
      fire(onStartup);
    }
  }
  const alarmTimers = new Map<string, ReturnType<typeof setInterval>>();
  const onAlarm = event();
  const alarms = {
    async create(name: string, info: { periodInMinutes?: number; delayInMinutes?: number }) {
      clearInterval(alarmTimers.get(name));
      const every = Math.max(1, info.periodInMinutes ?? info.delayInMinutes ?? 1) * 60_000;
      alarmTimers.set(name, setInterval(() => onAlarm.listeners.forEach((fn) => fn({ name })), every));
    },
    async clear(name: string) {
      clearInterval(alarmTimers.get(name));
      return alarmTimers.delete(name);
    },
    onAlarm: { addListener: onAlarm.addListener, removeListener: onAlarm.removeListener },
  };

  const chromeShim = {
    storage: {
      local,
      session,
      onChanged: { addListener: storageChanged.addListener, removeListener: storageChanged.removeListener, hasListener: storageChanged.hasListener },
    },
    runtime: {
      id: 'limenn',
      getURL,
      getManifest: () => ({ name: 'limenn', version: launch.version, manifest_version: 3 }),
      sendMessage,
      onMessage: { addListener: onMessage.addListener, removeListener: onMessage.removeListener, hasListener: onMessage.hasListener },
      onInstalled: { addListener: onInstalled.addListener },
      onStartup: { addListener: onStartup.addListener },
      openOptionsPage: () => call('ui.show', { page: 'settings' }),
      getContexts: (filter: { contextTypes?: string[]; documentUrls?: string[] }) => call('runtime.contexts', { types: filter.contextTypes ?? [], urls: filter.documentUrls ?? [] }),
      ContextType: { TAB: 'TAB', OFFSCREEN_DOCUMENT: 'OFFSCREEN_DOCUMENT', SIDE_PANEL: 'SIDE_PANEL' },
      getPlatformInfo: async () => ({ os: 'mac', arch: 'arm' }),
    },
    offscreen: {
      Reason: { WORKERS: 'WORKERS' },
      createDocument: (o: { url: string }) => call('offscreen.create', { url: getURL(o.url) }),
    },
    tabs: {
      create: (p: { url: string; active?: boolean }) => call('tabs.create', { url: getURL(p.url), active: p.active !== false }),
      get: (id: number) => call('tabs.get', { id }),
      update: (id: number, p: { url?: string; active?: boolean }) => call('tabs.update', { id, url: p.url, active: p.active }),
      query: (q: { url?: string | string[]; active?: boolean }) =>
        call('tabs.query', { url: q.url == null ? null : typeof q.url === 'string' ? [q.url] : q.url, active: q.active ?? null }),
      async sendMessage(id: number, msg: unknown) {
        return (await call('tabs.send', { id, msg: JSON.stringify(msg) })) ?? undefined;
      },
    },
    windows: {
      getCurrent: async () => ({ id: 1, focused: true }),
      update: (_id: number, _p: object) => call('ui.focus'),
    },
    sidePanel: {
      setPanelBehavior: async () => {},
      open: () => call('ui.show', { page: 'review' }),
      close: () => call('ui.hide', { page: 'review' }),
    },
    alarms,
  };

  Object.defineProperty(globalThis, 'chrome', { value: chromeShim, writable: false, configurable: false });

  // Entry points for the native side (called with callAsyncJavaScript / evaluateJavaScript).
  Object.defineProperty(globalThis, '__limennNative', {
    value: Object.freeze({
      dispatch,
      storageChanged(areaName: 'local' | 'session', changesJson: Json) {
        const raw = JSON.parse(changesJson) as Record<string, { oldValue?: Json; newValue?: Json }>;
        const changes: Changes = {};
        for (const [k, v] of Object.entries(raw)) {
          changes[k] = {};
          if (v.oldValue != null) changes[k].oldValue = JSON.parse(v.oldValue);
          if (v.newValue != null) changes[k].newValue = JSON.parse(v.newValue);
        }
        const a = areaName === 'local' ? local : session;
        a.changed.listeners.forEach((fn) => fn(changes));
        storageChanged.listeners.forEach((fn) => fn(changes, areaName));
      },
    }),
    writable: false,
    configurable: false,
  });

  // Mac-only services (folder access, OCR) for the engine and the review panel; see src/host/mac.ts.
  Object.defineProperty(globalThis, '__limennCall', { value: call, writable: false, configurable: false });
}
