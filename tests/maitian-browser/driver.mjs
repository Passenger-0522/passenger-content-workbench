// Optional, isolated Chromium regression tests. No browser dependency in
// the running workbench. A local or global Playwright install is enough.
import { createRequire } from 'node:module';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const paths = [process.cwd(), path.dirname(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim())];
export const { chromium } = require(require.resolve('playwright', { paths }));
