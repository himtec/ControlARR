#!/usr/bin/env node
// Builds the release file for installs without Docker:
//   release/controlarr.tar.gz          the program, the web app, the installer and the `controlarr` command
//   release/controlarr.tar.gz.sha256   its checksum
//   release/install.sh                 the installer on its own, for "curl … | sudo bash"
//   release/proxmox.sh                 the Proxmox installer
//   release/compose.yml, manage.sh, controlarr.env.example   the Docker Compose setup
// The Docker image is built from the same two build steps (see Dockerfile).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });
const version = /APP_VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(root, 'apps/gateway/src/version.ts'), 'utf8'))[1];

if (!process.argv.includes('--no-build')) {
  run('pnpm', ['--filter', '@controlarr/web', 'build']);
  run('pnpm', ['--filter', '@controlarr/gateway', 'build']);
}

const out = path.join(root, 'release');
const stage = path.join(out, 'controlarr');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'bin'), { recursive: true });
fs.copyFileSync(path.join(root, 'apps/gateway/dist/controlarr.mjs'), path.join(stage, 'controlarr.mjs'));
fs.cpSync(path.join(root, 'apps/web/dist'), path.join(stage, 'web'), { recursive: true });
fs.copyFileSync(path.join(root, 'install/controlarr'), path.join(stage, 'bin/controlarr'));
fs.copyFileSync(path.join(root, 'install/install.sh'), path.join(stage, 'install.sh'));
fs.chmodSync(path.join(stage, 'bin/controlarr'), 0o755);
fs.chmodSync(path.join(stage, 'install.sh'), 0o755);
for (const f of ['LICENSE', 'THIRD-PARTY-LICENSES.md', 'README.md', 'CHANGELOG.md']) fs.copyFileSync(path.join(root, f), path.join(stage, f));
fs.writeFileSync(path.join(stage, 'VERSION'), version + '\n');

const tarball = path.join(out, 'controlarr.tar.gz');
// Fixed owner and order, so the same sources give the same file.
run('tar', ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', '-czf', tarball, '-C', out, 'controlarr']);
const sum = createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
fs.writeFileSync(tarball + '.sha256', `${sum}  controlarr.tar.gz\n`);
for (const [from, to] of [
  ['install/install.sh', 'install.sh'],
  ['install/proxmox.sh', 'proxmox.sh'],
  ['docker/compose.yml', 'compose.yml'],
  ['docker/manage.sh', 'manage.sh'],
  ['docker/.env.example', 'controlarr.env.example'],
]) fs.copyFileSync(path.join(root, from), path.join(out, to));
fs.rmSync(stage, { recursive: true });
console.log(`release/controlarr.tar.gz  ${version}  ${(fs.statSync(tarball).size / 1e6).toFixed(1)} MB  sha256 ${sum}`);
