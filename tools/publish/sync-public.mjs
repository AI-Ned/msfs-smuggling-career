#!/usr/bin/env node
/**
 * Builds the public source tree as one squashed commit on the local `public`
 * branch, without touching the working tree, the real index or any other
 * branch. The public repository gets this branch's history only.
 *
 *   node tools/publish/sync-public.mjs [--ref <ref>] [--message <text>] [--dry-run] [--push]
 *
 * Steps:
 *  1. Read the ref's tree (default `master`) into a temporary index
 *     (GIT_INDEX_FILE in a temp folder).
 *  2. `git rm --cached` the paths that stay private (EXCLUDED below).
 *  3. Run the guards (below). If any fails, stop: nothing is written.
 *  4. `git write-tree`, then `git commit-tree` authored and committed by the
 *     public identity (set through GIT_AUTHOR_* / GIT_COMMITTER_* for that one
 *     call, dated in UTC), with the current tip of `public` as the parent, if
 *     it exists. An existing `public` is trusted only if every commit on it
 *     has the public identity and it shares no history with the source ref.
 *  5. `git update-ref refs/heads/public`, and print the push command.
 *
 * --dry-run prints the file count, the excluded paths and the guard results,
 * and writes nothing. The script never pushes unless --push is given, and then
 * only to the `github` remote when it is the public repository, with the fixed
 * refspec refs/heads/public:refs/heads/main and no force.
 *
 * The guards never print the private values they look for (addresses, user
 * name, home folder), only the files where they were found.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

/** Author and committer of every public commit (GitHub's no-reply address for the account). */
const PUBLIC_IDENTITY = { name: 'AI-Ned', email: '67223760+AI-Ned@users.noreply.github.com' };
const PUBLIC_IDENT_LINE = `${PUBLIC_IDENTITY.name} <${PUBLIC_IDENTITY.email}>`;
const PUBLIC_REF = 'refs/heads/public';
const PUSH_REMOTE = 'github';
/** The full refspec: a same-named tag or another ref can't stand in for either side. */
const PUSH_ARGS = ['push', PUSH_REMOTE, 'refs/heads/public:refs/heads/main'];
/** Replace refs (refs/replace/*) must never change what is read, committed or pushed. */
const NO_REPLACE = { GIT_NO_REPLACE_OBJECTS: '1' };
/** The only URLs the `github` remote may have for --push. */
const PUSH_URLS = [
  'https://github.com/AI-Ned/msfs-smuggling-career',
  'https://github.com/AI-Ned/msfs-smuggling-career.git',
  'git@github.com:AI-Ned/msfs-smuggling-career.git',
];
const DEFAULT_REF = 'master';

/**
 * Paths that are never published: the project's private planning, research
 * and agent files. `file` is an exact path, `dir` everything under it, and
 * `rootSuffix` a top-level file whose name ends with the suffix.
 */
const EXCLUDED = [
  { kind: 'file', path: 'CLAUDE.md' },
  { kind: 'dir', path: '.claude/' },
  { kind: 'file', path: 'BUILD_PLAN.md' },
  { kind: 'file', path: 'MANUAL_CHECKS.md' },
  { kind: 'file', path: 'Notes For AI.txt' },
  { kind: 'rootSuffix', path: '_DEEP_DIVE.md' },
];

/**
 * The deny-list file. It holds the reference game's name as
 * `REFERENCE_PRODUCT_NAME = '<name>'`; the guard reads it from there, and it is
 * the only published file allowed to contain that name.
 */
const DENY_LIST_FILE = 'packages/content/test/rule-zero.ts';
const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Key, certificate and environment files, by name. */
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\..*)?|id_rsa|id_ed25519|[^/]*\.(?:pfx|p12|key|pem|snk))$/i;
/** A PEM private key block, in any file. */
const PRIVATE_KEY_PATTERN = 'BEGIN [A-Z ]*PRIVATE KEY';
/** Credentials in an .npmrc (a plain .npmrc with settings only is fine). */
const NPMRC_AUTH_PATTERN = '_auth|_password';
/** [D] The OS user name is searched only when it has at least this many characters (shorter ones match ordinary words). */
const MIN_USER_NAME_CHARS = 4;

function describeRule(rule) {
  if (rule.kind === 'dir') return `${rule.path} (directory)`;
  if (rule.kind === 'rootSuffix') return `*${rule.path} (top level)`;
  return rule.path;
}

function isExcluded(path) {
  return EXCLUDED.some((rule) => {
    if (rule.kind === 'file') return path === rule.path;
    if (rule.kind === 'dir') return path.startsWith(rule.path);
    return !path.includes('/') && path.endsWith(rule.path);
  });
}

function usage() {
  return 'usage: node tools/publish/sync-public.mjs [--ref <ref>] [--message <text>] [--dry-run] [--push]';
}

function parseArgs(argv) {
  const opts = { ref: DEFAULT_REF, message: null, dryRun: false, push: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--push') opts.push = true;
    else if (a === '--ref' || a === '--message') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value\n${usage()}`);
      // A ref starting with '-' would be read by git as an option.
      if (a === '--ref' && v.startsWith('-')) throw new Error(`--ref must not start with '-': ${v}`);
      if (a === '--ref') opts.ref = v;
      else opts.message = v;
      i += 1;
    } else if (a === '--help' || a === '-h') {
      console.log(usage());
      process.exit(0);
    } else throw new Error(`unknown option ${a}\n${usage()}`);
  }
  if (opts.dryRun && opts.push) throw new Error('--dry-run and --push cannot be combined');
  return opts;
}

/** The repository's top level; every git call runs there, so paths are repo-relative wherever the script is started. */
let repoRoot = process.cwd();

/** Runs git and returns stdout. `ok` lists extra exit codes that are not errors (git grep exits 1 on no match). */
function git(args, { env = {}, input, ok = [] } = {}) {
  const r = spawnSync('git', args, {
    cwd: repoRoot,
    env: { ...process.env, ...NO_REPLACE, ...env },
    input,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  if (r.status !== 0 && !ok.includes(r.status)) {
    throw new Error(`git ${args[0]} failed (exit ${r.status}): ${r.stderr.trim()}`);
  }
  return { stdout: r.stdout, status: r.status };
}

function tryRev(rev) {
  const r = git(['rev-parse', '--verify', '--quiet', '--end-of-options', rev], { ok: [1] });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** The temporary index's entries: { mode, sha, path }. */
function listIndex(env) {
  return git(['ls-files', '-s', '-z'], { env })
    .stdout.split('\0')
    .filter((line) => line !== '')
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode, sha] = line.slice(0, tab).split(' ');
      return { mode, sha, path: line.slice(tab + 1) };
    });
}

/**
 * Paths in the temporary index whose content matches any of `needles`
 * (any case, binary files included). Fixed strings unless `regex`; `word`
 * matches whole words only; `pathspecs` limits the files searched.
 */
function grepIndex(env, needles, { regex = false, word = false, pathspecs = [] } = {}) {
  if (needles.length === 0) return [];
  const args = ['grep', '--cached', '-z', '-l', '-i', regex ? '-E' : '-F'];
  if (word) args.push('-w');
  for (const n of needles) args.push('-e', n);
  const r = git([...args, '--', ...pathspecs], { env, ok: [1] });
  return r.stdout.split('\0').filter((p) => p !== '');
}

function blobSizes(entries) {
  const blobs = entries.filter((e) => e.mode !== '160000');
  if (blobs.length === 0) return new Map();
  const out = git(['cat-file', '--batch-check=%(objectsize)'], { input: blobs.map((e) => e.sha).join('\n') + '\n' }).stdout.trim().split('\n');
  return new Map(blobs.map((e, i) => [e.path, Number(out[i])]));
}

function denyWord(commit) {
  const r = git(['show', `${commit}:${DENY_LIST_FILE}`], { ok: [128] });
  if (r.status !== 0) return null;
  const m = /REFERENCE_PRODUCT_NAME\s*=\s*'([^']+)'/.exec(r.stdout);
  return m ? m[1] : null;
}

/** Every author and committer address in the source ref's history, plus git user.email, minus the public no-reply address. */
function personalEmails(commit) {
  const fromLog = git(['log', '--format=%ae%n%ce', commit]).stdout.split('\n');
  const configured = git(['config', 'user.email'], { ok: [1] }).stdout;
  const all = [...fromLog, configured].map((e) => e.trim().toLowerCase()).filter((e) => e !== '');
  return [...new Set(all)].filter((e) => e !== PUBLIC_IDENTITY.email.toLowerCase());
}

/**
 * Problems with an existing `public` branch (empty when it is absent or clean):
 * every commit on it must be authored and committed by the public identity,
 * and it must share no history with the source commit. Only short hashes are
 * printed, never the identities found.
 */
function publicBranchProblems(sourceCommit) {
  const tip = tryRev(PUBLIC_REF);
  if (tip === null) return [];
  const problems = [];
  const lines = git(['log', '--format=%h%x09%an <%ae>%x09%cn <%ce>', tip]).stdout.split('\n').filter((l) => l !== '');
  const foreign = lines.filter((l) => {
    const [, author, committer] = l.split('\t');
    return author !== PUBLIC_IDENT_LINE || committer !== PUBLIC_IDENT_LINE;
  });
  if (foreign.length > 0) {
    const shown = foreign.slice(0, 5).map((l) => l.split('\t')[0]);
    problems.push(`${foreign.length} commit(s) on public are not authored and committed by the public identity: ${shown.join(', ')}${foreign.length > 5 ? ', ...' : ''}`);
  }
  const base = git(['merge-base', tip, sourceCommit], { ok: [1] });
  if (base.status === 0 && base.stdout.trim() !== '') {
    problems.push(`public shares history with the source ref (merge base ${base.stdout.trim().slice(0, 12)})`);
  }
  return problems;
}

function guard(name, failures, detail = '') {
  return { name, ok: failures.length === 0, failures, detail };
}

function runGuards(entries, env, commit) {
  const paths = entries.map((e) => e.path);
  const results = [];

  results.push(guard('no excluded path', paths.filter(isExcluded)));

  const emails = personalEmails(commit);
  results.push(guard('no personal email (commit history and git user.email)', grepIndex(env, emails), `(${emails.length} address(es) checked)`));

  let user;
  try {
    user = userInfo().username;
  } catch {
    user = ''; // no user name on this system: the guard is skipped below
  }
  if (user.length >= MIN_USER_NAME_CHARS) {
    results.push(guard('no OS user name (whole word)', grepIndex(env, [user], { word: true })));
  } else {
    results.push(guard('no OS user name', [], `(skipped: shorter than ${MIN_USER_NAME_CHARS} characters)`));
  }

  const home = homedir();
  if (home.replace(/[\\/]+$/, '').length > 3) {
    const forms = [...new Set([home, home.replace(/\\/g, '/'), home.replace(/\//g, '\\'), home.replace(/[\\/]/g, '\\\\')])];
    results.push(guard('no home folder path', grepIndex(env, forms)));
  } else {
    results.push(guard('no home folder path', [], '(skipped: home is a drive root)'));
  }

  const word = denyWord(commit);
  if (word === null) {
    results.push(guard('no reference-game name', [`cannot read REFERENCE_PRODUCT_NAME from ${DENY_LIST_FILE} in this ref`]));
  } else {
    const lower = word.toLowerCase();
    const hits = new Set([...grepIndex(env, [word]), ...paths.filter((p) => p.toLowerCase().includes(lower))]);
    hits.delete(DENY_LIST_FILE);
    results.push(guard(`no reference-game name (outside ${DENY_LIST_FILE})`, [...hits].sort()));
  }

  const secrets = new Set([
    ...paths.filter((p) => SECRET_FILE.test(p)),
    ...grepIndex(env, [PRIVATE_KEY_PATTERN], { regex: true }),
    ...grepIndex(env, [NPMRC_AUTH_PATTERN], { regex: true, pathspecs: ['*.npmrc'] }),
  ]);
  results.push(guard('no key, certificate, credential or .env file', [...secrets].sort()));

  const sizes = blobSizes(entries);
  const big = [...sizes].filter(([, size]) => size > MAX_FILE_BYTES).map(([p, size]) => `${p} (${(size / 1024 / 1024).toFixed(1)} MB)`);
  results.push(guard(`no file over ${MAX_FILE_BYTES / 1024 / 1024} MB`, big));

  results.push(guard('existing public branch is clean (public identity only, no shared history)', publicBranchProblems(commit)));

  return results;
}

/**
 * Refuses --push unless every URL `git push github` would use is the public
 * repository. `--push --all` lists the push URLs (remote.github.pushurl when
 * set, else the url), so a foreign pushurl behind a correct fetch url is caught.
 */
function checkPushRemote() {
  const r = git(['remote', 'get-url', '--push', '--all', PUSH_REMOTE], { ok: [2, 128] });
  const urls = r.status === 0 ? r.stdout.split('\n').map((u) => u.trim()).filter((u) => u !== '') : [];
  if (urls.length === 0) throw new Error(`--push: there is no '${PUSH_REMOTE}' remote; add it with git remote add ${PUSH_REMOTE} ${PUSH_URLS[1]}`);
  if (!urls.every((u) => PUSH_URLS.includes(u))) {
    throw new Error(`--push: a push URL of the '${PUSH_REMOTE}' remote is not the public repository (${PUSH_URLS.join(' or ')}); nothing was written`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  repoRoot = git(['rev-parse', '--show-toplevel']).stdout.trim();
  if (opts.push) checkPushRemote();
  const commit = tryRev(`${opts.ref}^{commit}`);
  if (commit === null) throw new Error(`no such ref: ${opts.ref}`);

  const tmp = mkdtempSync(join(tmpdir(), 'sync-public-'));
  const env = { GIT_INDEX_FILE: join(tmp, 'index') };
  try {
    git(['read-tree', commit], { env });
    const all = listIndex(env);
    const removed = all.filter((e) => isExcluded(e.path)).map((e) => e.path);
    if (removed.length > 0) {
      // --cached: the temporary index only. --force: its entries come from the ref, not HEAD,
      // so git's "staged content differs" safety check (meant for the real index) does not apply.
      git(['rm', '--cached', '--force', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        env: { ...env, GIT_LITERAL_PATHSPECS: '1' },
        input: removed.join('\0') + '\0',
      });
    }
    const entries = listIndex(env);
    const results = runGuards(entries, env, commit);

    console.log(`sync-public: ${opts.ref} (${commit.slice(0, 12)})`);
    console.log(`  files in the public tree: ${entries.length}`);
    console.log(`  excluded rules: ${EXCLUDED.map(describeRule).join(', ')}`);
    console.log(`  excluded paths (${removed.length}):`);
    for (const p of removed) console.log(`    ${p}`);
    console.log('  guards:');
    for (const r of results) {
      console.log(`    ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? ` ${r.detail}` : ''}`);
      for (const f of r.failures) console.log(`          ${f}`);
    }

    if (results.some((r) => !r.ok)) {
      console.error('sync-public: ABORTED, a guard failed (see above). Nothing was written.');
      return 1;
    }
    if (opts.dryRun) {
      console.log('sync-public: dry run, nothing written.');
      return 0;
    }

    const tree = git(['write-tree'], { env }).stdout.trim();
    const parent = tryRev(PUBLIC_REF);
    if (parent !== null && tryRev(`${parent}^{tree}`) === tree) {
      console.log(`sync-public: public (${parent.slice(0, 12)}) already has this tree; no new commit.`);
    } else {
      const message = opts.message ?? `Update public source (${new Date().toISOString().slice(0, 10)})`;
      const date = `${Math.floor(Date.now() / 1000)} +0000`;
      const identity = {
        GIT_AUTHOR_NAME: PUBLIC_IDENTITY.name,
        GIT_AUTHOR_EMAIL: PUBLIC_IDENTITY.email,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: PUBLIC_IDENTITY.name,
        GIT_COMMITTER_EMAIL: PUBLIC_IDENTITY.email,
        GIT_COMMITTER_DATE: date,
      };
      const args = ['commit-tree', '--no-gpg-sign', tree, '-m', message];
      if (parent !== null) args.push('-p', parent);
      const created = git(args, { env: identity }).stdout.trim();
      // The old value guards against a concurrent change ('' = the ref must not exist yet).
      git(['update-ref', '-m', 'sync-public', PUBLIC_REF, created, parent ?? '']);
      console.log(`sync-public: public -> ${created.slice(0, 12)}${parent ? ` (parent ${parent.slice(0, 12)})` : ' (first public commit)'}`);
    }

    if (opts.push) {
      // Checked again on the final tip, right before anything leaves this PC.
      const problems = publicBranchProblems(commit);
      if (problems.length > 0) throw new Error(`--push refused: ${problems.join('; ')}`);
      checkPushRemote();
      console.log(`sync-public: git ${PUSH_ARGS.join(' ')}`);
      execFileSync('git', PUSH_ARGS, { cwd: repoRoot, env: { ...process.env, ...NO_REPLACE }, stdio: 'inherit' });
    } else {
      console.log('To publish, run:');
      console.log(`  git ${PUSH_ARGS.join(' ')}`);
    }
    return 0;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(`sync-public: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
