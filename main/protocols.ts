import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { coreScheme, pluginScheme, pluginsHost, previewMessage, previewScheme, previewUrl, uiFont } from '@lengmoxxl/sdk/bridge';
import type { CoreHost } from './host';
import { pluginStylesheet } from './plugins';
import type { FontConfig } from './wangcai.api';

// A previewed page is made of inline scripts and remote assets, which the renderer's CSP forbids; serving it
// from its own scheme gives it a policy of its own, and the sandboxed frame keeps the page off the shell.
const PREVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline' http: https:; style-src 'unsafe-inline' http: https: data:; img-src http: https: data: blob:; font-src http: https: data:; connect-src http: https: data:; media-src http: https: data: blob:; frame-src http: https: data: blob:; base-uri 'none'";
// The frame is its own document, so Core writes its scrollbar rules there as well as into the shell.
const previewScrollbar = (foreground: string) => `html::-webkit-scrollbar, html *::-webkit-scrollbar { width: 10px; height: 10px; }
html::-webkit-scrollbar-track, html *::-webkit-scrollbar-track, html::-webkit-scrollbar-corner, html *::-webkit-scrollbar-corner { background: transparent; }
html::-webkit-scrollbar-thumb, html *::-webkit-scrollbar-thumb { background: transparent; }
[data-scrolling]::-webkit-scrollbar-thumb { background: color-mix(in srgb, ${foreground} 20%, transparent); }
[data-scrolling]::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, ${foreground} 40%, transparent); }
[data-scrolling]::-webkit-scrollbar-thumb:active,
html::-webkit-scrollbar-thumb:active, html *::-webkit-scrollbar-thumb:active { background: color-mix(in srgb, ${foreground} 50%, transparent); }
html::-webkit-scrollbar-button, html *::-webkit-scrollbar-button { display: none; }`;
// Writing the page into this document, rather than setting innerHTML, is what runs its scripts. The base font
// keeps an unstyled page readable next to the editor that the same file shows in source form; document.open()
// discards the document, so the style goes in afterwards and sits first, where the page's own rules override it.
const previewDocument = ({ family = uiFont, size = 13, lineHeight = 1.6 }: FontConfig = {}, foreground = '#808080') => {
  // A font family is serialized inside a script element, where a closing tag would end the script.
  const fontStyle = JSON.stringify({ fontFamily: family, fontSize: `${size}px`, lineHeight: String(lineHeight) }).replaceAll('<', '\\u003c');
  const scrollbarStyle = JSON.stringify(previewScrollbar(foreground)).replaceAll('<', '\\u003c');
  return `<!doctype html><meta charset="utf-8"><script>(() => {
    const follow = (event) => {
      if (globalThis.__wangcaiLinkTracker) return;
      if (!event.isTrusted || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const pathNodes = typeof event.composedPath === 'function' ? event.composedPath() : [event.target, document, window];
      const node = pathNodes.find((item) => item && /^(a|area)$/i.test(item.tagName ?? ''));
      if (!node) return;
      const attr = node.getAttribute('href') ?? node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (attr === null) return;
      const href = attr.trim();
      if (href.startsWith('#')) return;
      if (node.hasAttribute && node.hasAttribute('download')) return;
      // Patching event hooks is best-effort; frozen events and nodes keep their normal behavior.
      const originalPrevent = event.preventDefault.bind(event);
      let pagePrevented = false;
      let guardPrevented = false;
      let finished = false;
      let stopped = false;
      const restore = [];
      const finish = (afterStop) => {
        if (finished) return;
        finished = true;
        removeEventListener('click', onBubble, false);
        for (const undo of restore) undo();
        if (pagePrevented) return;
        if (!afterStop && event.defaultPrevented && !guardPrevented) return;
        if (!guardPrevented) {
          guardPrevented = true;
          originalPrevent();
        }
        queueMicrotask(() => {
          if (pagePrevented) return;
          let address;
          try {
            address = new URL(href, document.baseURI);
          } catch {
            // Malformed link text cannot become a URL; leave navigation untouched.
            return;
          }
          if (address.protocol === 'http:' || address.protocol === 'https:') {
            location.href = '${previewScheme}://' + address.href;
          }
        });
      };
      const stop = () => {
        if (stopped || finished) return;
        stopped = true;
        if (!event.defaultPrevented) {
          guardPrevented = true;
          originalPrevent();
        } else pagePrevented = true;
        queueMicrotask(() => finish(true));
      };
      const onBubble = (currentEvent) => {
        if (currentEvent === event) finish(false);
      };
      addEventListener('click', onBubble, false);
      try {
        event.preventDefault = function () {
          pagePrevented = true;
          return originalPrevent();
        };
      } catch {}
      try {
        const descriptor = Object.getOwnPropertyDescriptor(Event.prototype, 'returnValue');
        if (event instanceof Event && descriptor && descriptor.get && descriptor.set) {
          Object.defineProperty(event, 'returnValue', {
            configurable: true,
            get() { return descriptor.get.call(this); },
            set(value) { if (!value) pagePrevented = true; descriptor.set.call(this, value); },
          });
        }
      } catch {}
      const originalStop = event.stopPropagation.bind(event);
      const originalStopImmediate = event.stopImmediatePropagation.bind(event);
      try {
        event.stopPropagation = function () { originalStop(); stop(); };
      } catch {}
      try {
        event.stopImmediatePropagation = function () { originalStopImmediate(); stop(); };
      } catch {}
      try {
        const descriptor = Object.getOwnPropertyDescriptor(Event.prototype, 'cancelBubble');
        if (event instanceof Event && descriptor && descriptor.get && descriptor.set) {
          Object.defineProperty(event, 'cancelBubble', {
            configurable: true,
            get() { return descriptor.get.call(this); },
            set(value) { if (value) { event.stopPropagation(); return; } descriptor.set.call(this, value); },
          });
        }
      } catch {}
      for (const pathNode of pathNodes) {
        if (!pathNode) continue;
        let handler;
        try { handler = pathNode.onclick; } catch { continue; }
        if (typeof handler !== 'function' || handler.__wangcaiGuard) continue;
        const wrapped = function (wrappedEvent) {
          const result = handler.call(this, wrappedEvent);
          if (result === false) pagePrevented = true;
          return result;
        };
        try {
          Object.defineProperty(wrapped, '__wangcaiGuard', { value: true });
          pathNode.onclick = wrapped;
          restore.push(() => {
            try { if (pathNode.onclick === wrapped) pathNode.onclick = handler; } catch {}
          });
        } catch {}
      }
      if (event.cancelBubble) stop();
    };
    const idle = new WeakMap();
    const markScroll = (event) => {
      const target = event.target instanceof Element ? event.target : document.documentElement;
      target.setAttribute('data-scrolling', '');
      clearTimeout(idle.get(target));
      idle.set(target, setTimeout(() => target.removeAttribute('data-scrolling'), 5000));
    };
    const trackScroll = () => document.addEventListener('scroll', markScroll, { capture: true, passive: true });
    trackScroll();
    parent.postMessage('${previewMessage}', '*');
    addEventListener('message', (event) => {
      if (event.source !== parent || typeof event.data !== 'string') return;
      document.open();
      removeEventListener('click', follow, true);
      addEventListener('click', follow, true);
      document.write(event.data);
      document.close();
      trackScroll();
      const base = document.createElement('style');
      base.textContent = 'html {}';
      document.head.prepend(base);
      if (base.sheet) {
        Object.assign(base.sheet.cssRules[0].style, ${fontStyle});
        base.textContent = base.sheet.cssRules[0].cssText + '\\n' + ${scrollbarStyle};
      }
    });
  })();</script>`;
};

// Keep the BOM and @charset before the scope, and leave the plugin's rules in their original encoding.
function scopedStylesheet(id: string, data: ArrayBuffer) {
  const bytes = Buffer.from(data);
  const lead = /^(?:\xff\xfe|\xfe\xff)|^(?:\xef\xbb\xbf)?\s*(?:@charset\s+"[^"]*"\s*;)?/.exec(bytes.toString('latin1', 0, 64))![0];
  const encode = (text: string) => {
    if (lead === '\xff\xfe') return Buffer.from(text, 'utf16le');
    if (lead === '\xfe\xff') return Buffer.from(text, 'utf16le').swap16();
    return text;
  };
  return new Blob([
    bytes.subarray(0, lead.length),
    encode(`@scope ([data-plugin-scope=${JSON.stringify(id)}]) {`),
    bytes.subarray(lead.length),
    encode('}'),
  ]);
}

// `wangcai-preview://https://example.com/...` arrives with the first slash of the address parsed as the host
// separator (`host === 'https'`, `pathname === '//example.com/...'`), so the two join back into the address.
export const externalTarget = (requestUrl: string) => {
  const url = new URL(requestUrl);
  if (url.protocol !== `${previewScheme}:` || (url.host !== 'http' && url.host !== 'https') || !url.pathname.startsWith('//')) return undefined;
  try {
    return new URL(`${url.host}:${url.pathname}${url.search}${url.hash}`);
  } catch {
    // A malformed wrapped address is not an external target.
    return undefined;
  }
};

const inside = (root: string, path: string) => {
  const local = relative(root, path);
  return Boolean(local) && local !== '..' && !local.startsWith(`..${sep}`) && !isAbsolute(local);
};

export function registerCoreProtocol(host: Pick<CoreHost, 'protocol' | 'fetch'>, ui = join(__dirname, 'ui')) {
  host.protocol.handle(coreScheme, async (request) => {
    const url = new URL(request.url);
    const path = resolve(ui, decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html');
    if (!inside(ui, path)) return new Response('Not found', { status: 404 });
    return host.fetch(pathToFileURL(path).toString());
  });
}

export function registerProtocols(host: Pick<CoreHost, 'protocol' | 'fetch' | 'openExternal'>, directoryOf: (id: string) => Promise<string | undefined>, font?: FontConfig, foreground?: () => string) {
  // Serves a loaded plugin's files to the renderer; the directories exist once loading is done.
  host.protocol.handle(pluginScheme, async (request) => {
    const url = new URL(request.url);
    if (url.host !== pluginsHost) return new Response('Not found', { status: 404 });
    const [, id, ...parts] = decodeURIComponent(url.pathname).split('/');
    const directory = await directoryOf(id);
    if (!directory) return new Response('Not found', { status: 404 });
    const file = parts.join('/');
    const path = resolve(directory, file);
    if (!inside(directory, path)) return new Response('Not found', { status: 404 });
    const response = await host.fetch(pathToFileURL(path).toString());
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Cache-Control', 'no-store');
    if (!response.ok || file !== pluginStylesheet) return new Response(response.body, { status: response.status, headers });
    headers.delete('Content-Length');
    return new Response(scopedStylesheet(id, await response.arrayBuffer()), { status: response.status, headers });
  });
  host.protocol.handle(previewScheme, async (request) => {
    if (request.url === previewUrl) {
      return new Response(previewDocument(font, foreground?.()), { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PREVIEW_CSP } });
    }
    const target = externalTarget(request.url);
    if (!target) return new Response('Not found', { status: 404 });
    await host.openExternal(target.toString()).catch((error: unknown) => {
      // A failed browser launch must still keep the preview document, so the 204 answer stays.
      console.error('Open external link:', error);
    });
    // A 204 keeps the iframe's current document and state instead of replacing it with a restore page.
    return new Response(null, { status: 204 });
  });
}
