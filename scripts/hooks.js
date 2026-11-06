// Points git at the committed hooks (.githooks/), in this package's own checkout only: installed as a
// dependency it is not a git root of its own, so it changes nothing
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';


let here = process.cwd(),
    root = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

if (root.status === 0 && path.relative(path.resolve(root.stdout.trim()), here) === '' && existsSync(path.join(here, '.githooks', 'pre-commit'))) {
    spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'inherit' });
}
