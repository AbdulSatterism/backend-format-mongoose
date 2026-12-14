// Runs vitest from the directory's real path. On Windows, a shell opened in
// `d:\` instead of `D:\` makes Node load vitest twice, and every test file
// fails with "Vitest failed to find the runner".
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

const cwd = realpathSync.native(process.cwd());
const args = ['node_modules/vitest/vitest.mjs', ...process.argv.slice(2)];
const { status } = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' });
process.exit(status ?? 1);
