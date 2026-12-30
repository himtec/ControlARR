import './net-defaults';
import { APP_VERSION } from './version';

/**
 * One program, several jobs:
 *
 *   controlarr                  the web server (default)
 *   controlarr supervise        Docker image: start the helper and the web server as two processes
 *   controlarr helper           the Docker helper (see src/helper/helper.ts)
 *   controlarr helper pair-code show a new one-time pairing code for a helper on another machine
 *   controlarr helper unpair    make a helper forget every server it was paired with
 *   controlarr set-password     set or reset the login password
 *   controlarr auth on|off      switch the password login on or off
 *   controlarr version
 */
const [cmd = 'serve', ...rest] = process.argv.slice(2);

const HELP = `ControlARR ${APP_VERSION}

Usage: controlarr [command]

  serve                 Run the web server (the default)
  set-password          Set or reset the login password. Reads it from the terminal,
                        or from standard input when piped. Signs every device out.
  auth on|off           Switch the password login on or off
  helper                Run the Docker helper (helper mode, for another machine)
  helper pair-code      Show a new one-time code to pair this helper with a server
  helper unpair         Forget every server this helper was paired with
  version               Print the version
`;

switch (cmd) {
  case 'serve':
    await (await import('./serve')).serve();
    break;
  case 'supervise':
    (await import('./supervise')).supervise();
    break;
  case 'helper':
    await (await import('./helper/main')).helperMain(rest);
    break;
  case 'set-password':
  case 'auth':
    await (await import('./cli')).authCommand(cmd, rest);
    break;
  case 'version':
  case '--version':
  case '-v':
    console.log(APP_VERSION);
    break;
  case 'help':
  case '--help':
  case '-h':
    console.log(HELP);
    break;
  default:
    console.error(`Unknown command: ${cmd}\n\n${HELP}`);
    process.exit(2);
}
