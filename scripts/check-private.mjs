#!/usr/bin/env node
/**
 * Stops private details, secrets and wrong author names from getting into the repository.
 *
 *   node scripts/check-private.mjs --staged        files about to be committed (pre-commit hook)
 *   node scripts/check-private.mjs --all           every tracked file and every commit (CI)
 *   node scripts/check-private.mjs --message FILE  a commit message (commit-msg hook)
 *
 * The checks here are generic. A maintainer can add a personal word list that never enters
 * the repository: one word or phrase per line in the file named by CONTROLARR_PRIVATE_WORDS,
 * or in ~/.config/controlarr/private-words.txt. Lines starting with "re:" are regular
 * expressions; lines starting with "#" are comments. All matching ignores case.
 *
 * A line that has to contain something that looks like a secret (a fake key in a test) can be
 * excused by ending it with the comment:  private-check: allow
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const AUTHOR_NAME = 'himtec';
const AUTHOR_EMAIL = 'himtec@users.noreply.github.com';
/** GitHub's web interface writes the same private address with the account number in front. */
const AUTHOR_EMAIL_WEB = /^\d+\+himtec@users\.noreply\.github\.com$/;
const ALLOW = /private-check:\s*allow/;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** Things that look like credentials. */
const SECRET_PATTERNS = [
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI-style API key', /\bsk-[A-Za-z0-9]{32,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Telegram bot token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['JSON Web Token', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['password in a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`$<{]+:[^\s/@'"`$<{]{3,}@[A-Za-z0-9.-]+/i],
];

/** Things that point at a real home rather than an example. */
const PRIVACY_PATTERNS = [
  // Examples use 192.168.0.x to 192.168.2.x; another 192.168 network is probably someone's real one.
  ['a private address that is not an example range', /\b192\.168\.(?!(?:[012])\.)\d{1,3}\.\d{1,3}\b/],
  ['an e-mail address that is not a placeholder', /\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)\b|users\.noreply\.github\.com\b|[a-z0-9.-]*\.invalid\b|pam!|pve!|REALM!)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|net|org|io|dev|au|uk|de|me|co)\b/],
];

/**
 * A public IPv4 address is most likely somebody's real one. Examples and tests use the ranges
 * set aside for documentation (192.0.2.x, 198.51.100.x, 203.0.113.x) or a well-known DNS server.
 */
const IPV4 = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g;
const WELL_KNOWN = new Set(['1.1.1.1', '1.0.0.1', '8.8.8.8', '8.8.4.4', '9.9.9.9']);
function publicAddressIn(line) {
  for (const m of line.matchAll(IPV4)) {
    const [a, b, c, d] = m.slice(1).map(Number);
    if (a > 255 || b > 255 || c > 255 || d > 255) continue; // not an address
    if (c === 0 && d === 0) continue; // a version number such as 131.0.0.0
    const reserved =
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) ||
      (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
    if (!reserved && !WELL_KNOWN.has(m[0])) return true;
  }
  return false;
}

/** Lines that credit anyone or anything but the author. */
const ATTRIBUTION_PATTERNS = [
  ['a co-author line', /^\s*co-authored-by:/im],
  ['a "generated with" line', /generated (with|by) \[?(claude|chatgpt|copilot|cursor|an? (ai|llm))/i],
  ['an AI session link', /https?:\/\/(claude\.ai|chatgpt\.com|chat\.openai\.com)\/\S+/i],
  ['an AI vendor e-mail address', /noreply@anthropic\.com/i],
];

/** Files that must never be committed, whatever they contain. */
const FORBIDDEN_FILES = [
  [/(^|\/)\.env(\..*)?$/, 'environment file', /\.env\.example$/],
  [/\.(jks|keystore|p12|pfx|pem|key)$/i, 'key or keystore'],
  [/(^|\/)docker\/data\//, 'server data folder'],
  [/(^|\/)(config|events)\.json$/, 'server settings file', /(tsconfig|capacitor\.config)\.json$/],
  [/(^|\/)secret\.key$/, 'encryption key'],
  [/(^|\/)PROGRESS\.md$/, 'working notes'],
];

function loadPrivateWords() {
  const file = process.env.CONTROLARR_PRIVATE_WORDS || path.join(os.homedir(), '.config', 'controlarr', 'private-words.txt');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => (l.startsWith('re:') ? new RegExp(l.slice(3), 'i') : new RegExp(l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')));
}

const privateWords = loadPrivateWords();
const problems = [];
const report = (where, what) => problems.push(`${where}: ${what}`);

/** Licence texts of other projects are kept word for word, with their authors' names and addresses. */
const THIRD_PARTY_TEXT = 'THIRD-PARTY-LICENSES.md';

function checkText(where, text, { attribution = true } = {}) {
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    if (ALLOW.test(line)) return;
    const at = `${where}:${i + 1}`;
    for (const [name, re] of SECRET_PATTERNS) if (re.test(line)) report(at, `looks like a secret (${name})`);
    if (where !== THIRD_PARTY_TEXT) {
      for (const [name, re] of PRIVACY_PATTERNS) if (re.test(line)) report(at, name);
      if (publicAddressIn(line)) report(at, 'a public IP address that is not a documentation address');
    }
    // The word itself is not printed: this output ends up in CI logs.
    privateWords.forEach((re, n) => re.test(line) && report(at, `matches private word list entry ${n + 1}`));
    if (attribution) for (const [name, re] of ATTRIBUTION_PATTERNS) if (re.test(line)) report(at, name);
  });
}

function checkFileName(file) {
  for (const [re, what, except] of FORBIDDEN_FILES) if (re.test(file) && !(except && except.test(file))) report(file, `${what} must not be committed`);
  privateWords.forEach((re, n) => re.test(file) && report(file, `file name matches private word list entry ${n + 1}`));
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

function checkFiles(files, read) {
  for (const file of files) {
    checkFileName(file);
    // The lock file is generated and full of hashes that trip the secret patterns; this file holds the patterns themselves.
    if (file === 'pnpm-lock.yaml' || file === 'scripts/check-private.mjs') continue;
    let buf;
    try {
      buf = read(file);
    } catch {
      continue; // deleted or a submodule
    }
    if (isBinary(buf)) continue;
    checkText(file, buf.toString('utf8'));
  }
}

function checkIdentity(name, email, where) {
  if (name !== AUTHOR_NAME || (email !== AUTHOR_EMAIL && !AUTHOR_EMAIL_WEB.test(email))) report(where, `author or committer is "${name} <${email}>", expected "${AUTHOR_NAME} <${AUTHOR_EMAIL}>"`);
}

const mode = process.argv[2];

if (mode === '--staged') {
  const files = git('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0').filter(Boolean);
  checkFiles(files, (f) => execFileSync('git', ['show', `:${f}`], { maxBuffer: 64 * 1024 * 1024 }));
  const ident = (kind) => /^(.*) <(.*)> \d+ [+-]\d+$/.exec(git('var', kind).trim());
  for (const kind of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    const m = ident(kind);
    if (m) checkIdentity(m[1], m[2], kind);
  }
} else if (mode === '--all') {
  const files = git('ls-files', '-z').split('\0').filter(Boolean);
  checkFiles(files, (f) => fs.readFileSync(f));
  let log = '';
  try {
    log = git('log', '--all', '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B%x1e');
  } catch {
    /* no commits yet */
  }
  for (const entry of log.split('\x1e')) {
    const [hash, an, ae, cn, ce, body] = entry.trim().split('\x1f');
    if (!hash) continue;
    const where = `commit ${hash.slice(0, 9)}`;
    checkIdentity(an, ae, `${where} author`);
    // GitHub's own committer appears on merges made in its web interface.
    if (!(cn === 'GitHub' && ce === 'noreply@github.com')) checkIdentity(cn, ce, `${where} committer`);
    checkText(`${where} message`, body ?? '');
  }
} else if (mode === '--message') {
  const text = fs
    .readFileSync(process.argv[3], 'utf8')
    .split(/\r?\n/)
    .filter((l) => !l.startsWith('#'))
    .join('\n');
  checkText('commit message', text);
} else {
  console.error('Usage: check-private.mjs --staged | --all | --message FILE');
  process.exit(2);
}

if (problems.length) {
  console.error(`check-private: ${problems.length} problem${problems.length === 1 ? '' : 's'} found\n`);
  for (const p of problems.slice(0, 200)) console.error(`  ${p}`);
  if (problems.length > 200) console.error(`  … and ${problems.length - 200} more`);
  console.error('\nNothing was committed. Fix the lines above, or end a line with "private-check: allow" if it is a deliberate fake.');
  process.exit(1);
}
console.log(`check-private: ok${privateWords.length ? ` (with ${privateWords.length} private word list entries)` : ' (generic checks only)'}`);
