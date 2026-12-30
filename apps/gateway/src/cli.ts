import readline from 'node:readline';
import { loadConfig } from './config';
import { hashPassword, passwordProblem, writeAuthChange } from './auth';

/** Ask for a line without showing what is typed. */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = process.stdout;
    // readline echoes through _writeToOutput; replace it once the question has been printed.
    const quiet = rl as unknown as { _writeToOutput: (s: string) => void };
    rl.question(question, (answer) => {
      rl.close();
      out.write('\n');
      resolve(answer);
    });
    quiet._writeToOutput = () => undefined;
  });
}

async function readStdin(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data.replace(/\r?\n$/, '');
}

export async function authCommand(cmd: string, args: string[]) {
  const { dataDir, authOverride } = loadConfig();

  if (cmd === 'auth') {
    const want = args[0];
    if (want !== 'on' && want !== 'off') {
      console.error('Usage: controlarr auth on|off');
      process.exit(2);
    }
    if (authOverride) console.error(`Note: CONTROLARR_AUTH=${authOverride} is set and wins over this setting until it is removed.`);
    writeAuthChange(dataDir, { enabled: want === 'on' });
    console.log(want === 'on' ? 'The password login is on.' : 'The password login is off. Container control is off as well: it needs the login.');
    return;
  }

  let password: string;
  if (process.stdin.isTTY) {
    password = await askHidden('New password: ');
    const again = await askHidden('Repeat it: ');
    if (password !== again) {
      console.error('The two entries are different. Nothing was changed.');
      process.exit(1);
    }
  } else password = await readStdin();

  const problem = passwordProblem(password);
  if (problem) {
    console.error(`That password can't be used. ${problem}`);
    process.exit(1);
  }
  writeAuthChange(dataDir, { passwordHash: await hashPassword(password) });
  console.log('Password set. Every device has been signed out; sign in again with the new password.');
}
