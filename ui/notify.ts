import type { LogLevel } from '@lengmoxxl/sdk/channel';
import { notifyLife } from '@lengmoxxl/sdk/bridge';

// The level reads as an icon; the card keeps the window's neutral border.
const ICONS: Record<LogLevel, string> = {
  info: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.5"/><path d="M8 7.5v3.5M8 5h.01"/></svg>',
  warn: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2 14.5 13.5H1.5Z"/><path d="M8 6.5v3M8 11.5h.01"/></svg>',
  error: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.5"/><path d="m6 6 4 4M10 6l-4 4"/></svg>',
};

/** What Core or a plugin says: cards in the corner of the window, newest nearest the corner, each going away on its
 * own or when it is clicked. They take no focus, so the keys stay where they were. */
export function notifications(corner: HTMLElement) {
  const stack = document.createElement('div');
  stack.className = 'notifications';
  stack.setAttribute('role', 'status');
  corner.append(stack);
  const off = window.wangcai.subscribe('core:notify', (value) => {
    const { plugin, level, message } = value as { plugin: string; level: LogLevel; message: string };
    const card = document.createElement('div');
    card.className = `notification ${level}`;
    const icon = document.createElement('span');
    icon.className = 'notification-icon';
    icon.innerHTML = ICONS[level];
    const body = document.createElement('div');
    body.className = 'notification-body';
    const source = document.createElement('div');
    source.className = 'notification-source';
    source.textContent = plugin;
    body.append(source);
    const text = document.createElement('div');
    text.className = 'notification-text';
    text.textContent = message;
    body.append(text);
    card.append(icon, body);
    const drop = () => { clearTimeout(timer); card.remove(); };
    const timer = setTimeout(drop, notifyLife);
    card.onclick = drop;
    stack.append(card);
  });
  return () => {
    off();
    stack.remove();
  };
}