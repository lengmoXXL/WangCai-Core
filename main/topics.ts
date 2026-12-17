// Plugin channels share the preload subscription channel with the global bus, so their topics carry private prefixes
// to keep a window event or a plugin ui event from reaching a global subscriber for the same name, and the other way
// around.
const prefix = '\u001f';
export const windowTopic = (topic: string) => `${prefix}window:${topic}`;
export const uiTopic = (id: string, topic: string) => `${prefix}ui:${id}:${topic}`;
