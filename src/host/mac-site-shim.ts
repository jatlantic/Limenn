// limenn Mac app: what the chat-site script (src/content/main.ts) needs of the extension APIs, inside a chat view.
// Injected by the app into a private WebKit content world, so the site's own JavaScript can neither see this
// object nor the message handler behind it. Deliberately minimal: no storage (the placeholder vault never
// enters a chat view, answers and files are restored in limenn's own pages) and only the few messages the native
// side accepts from a chat view (answer, answer-status, answer-outputs, chat-title, status; see SiteMessages.swift).
type Listener = (msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown;
interface Handler {
  postMessage(body: string): Promise<unknown>;
}

const site = (globalThis as unknown as { webkit?: { messageHandlers?: { limennSite?: Handler } } }).webkit?.messageHandlers?.limennSite;

if (site) {
  const listeners = new Set<Listener>();
  const empty = async () => ({});
  const noStorage = { get: empty, set: async () => {}, remove: async () => {}, onChanged: { addListener() {} } };

  Object.defineProperty(globalThis, 'chrome', {
    value: {
      runtime: {
        id: 'limenn',
        async sendMessage(msg: unknown) {
          const r = await site.postMessage(JSON.stringify(msg));
          return typeof r === 'string' && r ? JSON.parse(r) : undefined;
        },
        onMessage: { addListener: (fn: Listener) => void listeners.add(fn) },
      },
      storage: { local: noStorage, session: noStorage, onChanged: { addListener() {} } },
    },
    writable: false,
    configurable: false,
  });

  Object.defineProperty(globalThis, '__limennSiteDispatch', {
    value: (msgJson: string): Promise<string | null> =>
      new Promise((resolve) => {
        const msg = JSON.parse(msgJson);
        let answered = false;
        let later = false;
        const sendResponse = (r: unknown) => {
          if (answered) return;
          answered = true;
          resolve(JSON.stringify(r === undefined ? null : r));
        };
        for (const fn of [...listeners]) {
          try {
            if (fn(msg, { id: 'limenn' }, sendResponse) === true) later = true;
          } catch (e) {
            console.error(e);
          }
          if (answered) return;
        }
        if (!later) resolve(null);
      }),
    writable: false,
    configurable: false,
  });
}
