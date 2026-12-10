// Builds the package that both stores take: the contents of the extension
// folder, zipped with manifest.json at the top level.
//
//   npm run pack        ->  dist/swarm-bee-redirect-<version>.zip
//
// The Chrome Web Store and addons.mozilla.org accept the same file. There is no
// build step, so the zip is also the source code that Mozilla's reviewers read.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'extension');
const { version } = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
const target = join(root, 'dist', `swarm-bee-redirect-${version}.zip`);

function filesIn(folder) {
  return readdirSync(folder)
    .sort()
    .flatMap((name) => {
      const path = join(folder, name);
      if (name.startsWith('.')) return [];
      return statSync(path).isDirectory() ? filesIn(path) : [relative(source, path)];
    });
}

mkdirSync(dirname(target), { recursive: true });
rmSync(target, { force: true });
// -X leaves out owner and timestamp extras from the entries.
execFileSync('zip', ['-X', '-q', target, ...filesIn(source)], { cwd: source });
console.log(`${relative(root, target)}  (${statSync(target).size} bytes, version ${version})`);
