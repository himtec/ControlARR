import { Helper, HELPER_VERSION, PAIR_CODE_TTL_MS, PairState, createServer, listen, loadHelperConfig } from './helper';

/** `controlarr helper [pair-code|unpair]` */
export async function helperMain(args: string[]) {
  const cfg = loadHelperConfig();
  const pair = new PairState(cfg.stateDir);
  const minutes = Math.round(PAIR_CODE_TTL_MS / 60_000);

  if (args[0] === 'pair-code') {
    console.log(`Pairing code: ${pair.newCode()}`);
    console.log(`Valid for ${minutes} minutes, for one pairing. Enter it in ControlARR: Settings → Container control → Pair a helper.`);
    return;
  }
  if (args[0] === 'unpair') {
    pair.unpairAll();
    console.log('Done. Every paired server has been forgotten and must pair again.');
    return;
  }
  if (args.length) {
    console.error(`Unknown helper command: ${args[0]}`);
    process.exit(2);
  }

  const local = Boolean(cfg.socketPath);
  const server = createServer(cfg, new Helper(cfg), local ? undefined : pair);
  await listen(server, cfg);
  if (local) console.log(`ControlARR helper ${HELPER_VERSION} on ${cfg.socketPath} (this machine only)`);
  else {
    console.log(`ControlARR helper ${HELPER_VERSION} on ${cfg.host}:${cfg.port} · protected: ${cfg.protectedNames.join(', ') || 'none'}`);
    if (!pair.paired() && !cfg.token) {
      console.log(`Not paired yet. Pairing code: ${pair.newCode()}`);
      console.log(`Valid for ${minutes} minutes. Enter it in ControlARR: Settings → Container control → Pair a helper.`);
      console.log('For a new code later, run: controlarr helper pair-code');
    }
  }
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => server.close(() => process.exit(0)));
}
