const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

let fixtures;
function plugin(id, files, keys) {
  fixtures ??= mkdtempSync(join(tmpdir(), 'wangcai-mock-'));
  const directory = join(fixtures, id);
  mkdirSync(directory, { recursive: true });
  // Core loads main.cjs even for a plugin that only draws a view.
  let main = files['main.cjs'] ?? 'exports.activate = () => {};\n';
  if (keys) main += `exports.keys = ${JSON.stringify(keys)};\n`;
  for (const [name, text] of Object.entries({ ...files, 'main.cjs': main })) writeFileSync(join(directory, name), text);
  return { id, directory };
}
process.once('exit', () => { if (fixtures) rmSync(fixtures, { recursive: true, force: true }); });

module.exports = { plugin };
