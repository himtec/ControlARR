import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Process 1 of the Docker image. It starts two separate processes and does nothing else:
 *
 *   helper   stays root, the only process that opens the Docker socket; listens on a Unix
 *            socket that only the web user's group can open. Started only when the Docker
 *            socket has been mounted into the container.
 *   web      runs as the unprivileged "node" user and never touches Docker.
 *
 * If the web process ends, the container ends (Docker restarts it). If the helper ends it is
 * started again, and the web part simply reports container control as unavailable meanwhile.
 */
/** Used for the web user when 1000 would collide with the owner or group of the Docker socket. */
const OTHER_ID = 10455;

export function supervise() {
  const script = process.argv[1];
  // The web part never runs as root: 0, or anything that is not a number, falls back to 1000.
  const id = (v: string | undefined) => (/^[1-9]\d{0,8}$/.test(v ?? '') ? Number(v) : 1000);
  let uid = id(process.env.CONTROLARR_UID);
  let gid = id(process.env.CONTROLARR_GID);
  const dockerSocket = process.env.CONTROLARR_HELPER_DOCKER_SOCKET ?? process.env.DOCKER_SOCKET ?? '/var/run/docker.sock';
  const helperSocket = process.env.CONTROLARR_HELPER_SOCKET ?? '/run/controlarr/helper.sock';
  const root = process.getuid?.() === 0;
  let stopping = false;
  let helper: ChildProcess | undefined;
  let helperStarts = 0;

  const hasDocker = () => {
    try {
      return fs.statSync(dockerSocket).isSocket();
    } catch {
      return false;
    }
  };

  const startHelper = () => {
    if (stopping) return;
    helperStarts += 1;
    helper = spawn(process.execPath, [script, 'helper'], {
      stdio: 'inherit',
      env: { ...process.env, CONTROLARR_HELPER_SOCKET: helperSocket, CONTROLARR_HELPER_SOCKET_GROUP: String(gid), CONTROLARR_HELPER_DOCKER_SOCKET: dockerSocket },
    });
    helper.on('exit', (code) => {
      if (stopping) return;
      // Back off so a helper that cannot start does not spin.
      const delay = Math.min(60_000, 2000 * helperStarts);
      console.error(`helper stopped (code ${code ?? 'signal'}); starting it again in ${Math.round(delay / 1000)} s`);
      setTimeout(startHelper, delay).unref();
    });
  };

  // The web user must be neither the owner nor in the group of the Docker socket, or it could
  // open the socket itself. On some hosts the docker group happens to have the same number.
  if (root) {
    try {
      const st = fs.statSync(dockerSocket);
      const free = [OTHER_ID, OTHER_ID + 1, OTHER_ID + 2].filter((n) => n !== st.uid && n !== st.gid)[0]!;
      if (st.uid === uid) uid = free;
      if (st.gid === gid) gid = free;
      if (st.mode & 0o006) console.error(`Warning: ${dockerSocket} can be opened by every user on the host, so the web part is not kept away from Docker. Fix its permissions on the host (660).`);
    } catch {
      /* no socket mounted */
    }
  }

  // Docker creates a missing bind-mounted data folder as root; the web part runs as a limited user.
  const dataDir = path.resolve(process.env.CONTROLARR_DATA ?? '/data');
  if (root) {
    fs.mkdirSync(dataDir, { recursive: true });
    const own = (p: string) => {
      const st = fs.lstatSync(p);
      if (st.uid !== uid || st.gid !== gid) fs.lchownSync(p, uid, gid);
      if (st.isDirectory()) for (const name of fs.readdirSync(p)) own(path.join(p, name));
    };
    own(dataDir);
    fs.chmodSync(dataDir, 0o700);
  }

  if (root && hasDocker()) {
    fs.mkdirSync(path.dirname(helperSocket), { recursive: true });
    startHelper();
  } else {
    fs.rmSync(helperSocket, { force: true });
    console.log(
      root
        ? 'Docker socket not mounted: container control is not available in this container.'
        : 'Not started as root: the helper is not started, so container control is not available in this container.',
    );
  }

  // The web part must not inherit anything that points at Docker.
  const webEnv: NodeJS.ProcessEnv = { ...process.env, CONTROLARR_HELPER_SOCKET: helperSocket };
  for (const k of Object.keys(webEnv)) if (k === 'DOCKER_HOST' || k === 'DOCKER_SOCKET' || k.startsWith('CONTROLARR_HELPER_') && k !== 'CONTROLARR_HELPER_SOCKET') delete webEnv[k];
  const web = spawn(process.execPath, [script, 'serve'], { stdio: 'inherit', env: webEnv, ...(root ? { uid, gid } : {}) });

  const stop = (signal: NodeJS.Signals) => {
    stopping = true;
    web.kill(signal);
    helper?.kill(signal);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  web.on('exit', (code, signal) => {
    stopping = true;
    helper?.kill('SIGTERM');
    process.exit(code ?? (signal ? 0 : 1));
  });
}
