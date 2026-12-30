#!/usr/bin/env node
// Bundles the server (web server, helper and command line) into one file: apps/gateway/dist/controlarr.mjs.
// Every dependency is included, so a release needs Node.js and nothing else.
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const gateway = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(gateway, '../..');

await build({
  entryPoints: [path.join(gateway, 'src/main.ts')],
  outfile: path.join(gateway, 'dist/controlarr.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  alias: { '@controlarr/shared': path.join(root, 'packages/shared/src/index.ts') },
  // Some dependencies are CommonJS and call require() for Node's own modules.
  banner: { js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
  legalComments: 'none',
  logLevel: 'warning',
});
