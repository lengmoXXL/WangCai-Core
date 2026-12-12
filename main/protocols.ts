import { isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { pluginScheme, pluginsHost, previewMessage, previewScheme, previewUrl, uiFont } from '@lengmoxxl/sdk/bridge';
import type { CoreHost } from './host';
import { pluginStylesheet } from './plugins';
import type { FontConfig } from './wangcai.api';

// A previewed page is made of inline scripts and remote assets, which the renderer's CSP forbids; serving it
// from its own scheme gives it a policy of its own, and the sandboxed frame keeps the page off the shell.
const PREVIEW_CSP = "default-src 'none'; script-src 'unsafe-inline' http: https:; style-src 'unsafe-inline' http: https: data:; img-src http: https: data: blob:; font-src http: https: data:; connect-src http: https: data:; media-src http: https: data: blob:; frame-src http: https: data: blob:; base-uri 'none'";
// Writing the page into this document, rather than setting innerHTML, is what runs its scripts. The base font
// keeps an unstyled page readable next to the editor that the same file shows in source form; document.open()
// discards the document, so the style goes in afterwards and sits first, where the page's own rules override it.
const previewDocument = ({ family = uiFont, size = 13, lineHeight = 1.6 }: FontConfig = {}) => {
  // A font family is serialized inside a script element, where a closing tag would end the script.
  const fontStyle = JSON.stringify({ fontFamily: family, fontSize: `${size}px`, lineHeight: String(lineHeight) }).replaceAll('<', '\\u003c');
  return `<!doctype html><meta charset="utf-8"><script>
    parent.postMessage('${previewMessage}', '*');
    addEventListener('message', (event) => {
      document.open();
      document.write(event.data);
      document.close();
      const base = document.createElement('style');
      base.textContent = 'html {}';
      document.head.prepend(base);
      if (base.sheet) Object.assign(base.sheet.cssRules[0].style, ${fontStyle});
    });
  </script>`;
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

export function registerProtocols(host: Pick<CoreHost, 'protocol' | 'fetch'>, directoryOf: (id: string) => Promise<string | undefined>, font?: FontConfig) {
  // Serves a loaded plugin's files to the renderer; the directories exist once loading is done.
  host.protocol.handle(pluginScheme, async (request) => {
    const url = new URL(request.url);
    if (url.host !== pluginsHost) return new Response('Not found', { status: 404 });
    const [, id, ...parts] = decodeURIComponent(url.pathname).split('/');
    const directory = await directoryOf(id);
    if (!directory) return new Response('Not found', { status: 404 });
    const file = parts.join('/');
    const path = resolve(directory, file);
    const local = relative(directory, path);
    if (!local || local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) return new Response('Not found', { status: 404 });
    const response = await host.fetch(pathToFileURL(path).toString());
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    headers.set('Cache-Control', 'no-store');
    if (!response.ok || file !== pluginStylesheet) return new Response(response.body, { status: response.status, headers });
    headers.delete('Content-Length');
    return new Response(scopedStylesheet(id, await response.arrayBuffer()), { status: response.status, headers });
  });
  host.protocol.handle(previewScheme, (request) => request.url === previewUrl
    ? new Response(previewDocument(font), { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PREVIEW_CSP } })
    : new Response('Not found', { status: 404 }));
}
