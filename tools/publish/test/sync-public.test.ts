import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { REFERENCE_PRODUCT_NAME } from '../../../packages/content/test/rule-zero';

// tools/publish/sync-public.mjs against throwaway git repositories (fixtures
// built here; nothing touches this repository). Git runs with no global or
// system config, so the fixture's own user.email is the "personal" address.

const SCRIPT = join(import.meta.dirname, '..', 'sync-public.mjs');
const FIXTURE_EMAIL = 'fixture.person@example.com';
const PUBLIC_EMAIL = '67223760+AI-Ned@users.noreply.github.com';
const WORD = REFERENCE_PRODUCT_NAME;
const DEEP_DIVE = `FS_${WORD.toUpperCase()}_DEEP_DIVE.md`;

const scratch = mkdtempSync(join(tmpdir(), 'sync-public-test-'));
const emptyConfig = join(scratch, 'empty.gitconfig');
writeFileSync(emptyConfig, '');
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function write(repo: string, path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

function commitAll(repo: string, message: string): string {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD').trim();
}

let repoCount = 0;
/** A repository on master with public files, every private path and the deny-list file. */
function makeRepo(): string {
  repoCount += 1;
  const repo = join(scratch, `repo${repoCount}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'master');
  git(repo, 'config', 'user.name', 'Fixture Person');
  git(repo, 'config', 'user.email', FIXTURE_EMAIL);
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'config', 'commit.gpgsign', 'false');
  write(repo, 'README.md', '# public readme\n');
  write(repo, 'src/app.ts', 'export const x = 1;\n');
  write(repo, 'packages/content/test/rule-zero.ts', `export const REFERENCE_PRODUCT_NAME = '${WORD}';\n`);
  write(repo, 'CLAUDE.md', 'private rules\n');
  write(repo, 'BUILD_PLAN.md', 'private plan\n');
  write(repo, 'MANUAL_CHECKS.md', 'private checks\n');
  write(repo, 'Notes For AI.txt', 'private notes\n');
  write(repo, '.claude/agents/dev.md', 'private agent\n');
  write(repo, DEEP_DIVE, `private research on ${WORD}\n`);
  write(repo, 'docs/NOT_A_DEEP_DIVE.md', 'a public doc in a subfolder\n');
  commitAll(repo, 'initial');
  return repo;
}

function run(repo: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, env: ENV, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

const PUBLIC_FILES = ['README.md', 'docs/NOT_A_DEEP_DIVE.md', 'packages/content/test/rule-zero.ts', 'src/app.ts'];
const PRIVATE_FILES = ['.claude/agents/dev.md', 'BUILD_PLAN.md', 'CLAUDE.md', DEEP_DIVE, 'MANUAL_CHECKS.md', 'Notes For AI.txt'];

function publicFiles(repo: string, rev = 'public'): string[] {
  return git(repo, 'ls-tree', '-r', '--name-only', '-z', rev).split('\0').filter(Boolean).sort();
}

function hasPublic(repo: string): boolean {
  return spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/public'], { cwd: repo, env: ENV }).status === 0;
}

describe('sync-public --dry-run', () => {
  it('prints the file count, the excluded paths and the guards, and writes nothing', () => {
    const repo = makeRepo();
    const head = git(repo, 'rev-parse', 'HEAD');
    const r = run(repo, '--dry-run');
    expect(r.code, r.all).toBe(0);
    expect(r.out).toContain(`files in the public tree: ${PUBLIC_FILES.length}`);
    expect(r.out).toContain(`excluded paths (${PRIVATE_FILES.length}):`);
    for (const p of PRIVATE_FILES) expect(r.out).toContain(`    ${p}\n`);
    expect(r.out.match(/PASS {2}/g)).toHaveLength(8);
    expect(r.out).toContain('dry run, nothing written');
    expect(hasPublic(repo)).toBe(false);
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });
});

describe('sync-public', () => {
  it('commits the public tree without the excluded paths, as the public identity, with no parent the first time', () => {
    const repo = makeRepo();
    const r = run(repo);
    expect(r.code, r.all).toBe(0);
    expect(r.out).toContain('(first public commit)');
    expect(r.out).toContain('git push github refs/heads/public:refs/heads/main');
    expect(publicFiles(repo)).toEqual(PUBLIC_FILES);
    const meta = git(repo, 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%P', 'public').trim();
    expect(meta).toBe(`AI-Ned <${PUBLIC_EMAIL}>|AI-Ned <${PUBLIC_EMAIL}>|`);
    // Same file contents as master.
    expect(git(repo, 'show', 'public:src/app.ts')).toBe(git(repo, 'show', 'master:src/app.ts'));
  });

  it('leaves the working tree, the real index, HEAD and master untouched', () => {
    const repo = makeRepo();
    write(repo, 'src/app.ts', 'export const x = 2; // unstaged edit\n');
    write(repo, 'staged.txt', 'staged only\n');
    git(repo, 'add', 'staged.txt');
    write(repo, 'untracked.txt', 'untracked\n');
    const before = { status: git(repo, 'status', '--porcelain'), head: git(repo, 'rev-parse', 'HEAD', 'master'), branch: git(repo, 'branch', '--show-current') };

    expect(run(repo).code).toBe(0);

    expect(git(repo, 'status', '--porcelain')).toBe(before.status);
    expect(git(repo, 'rev-parse', 'HEAD', 'master')).toBe(before.head);
    expect(git(repo, 'branch', '--show-current')).toBe(before.branch);
    expect(readFileSync(join(repo, 'src/app.ts'), 'utf8')).toBe('export const x = 2; // unstaged edit\n');
    expect(readFileSync(join(repo, 'CLAUDE.md'), 'utf8')).toBe('private rules\n');
    // The public commit holds master's committed content only.
    expect(publicFiles(repo)).toEqual(PUBLIC_FILES);
  });

  it('chains a second run onto the previous public commit, and makes none when nothing changed', () => {
    const repo = makeRepo();
    expect(run(repo).code).toBe(0);
    const first = git(repo, 'rev-parse', 'public').trim();

    write(repo, 'src/more.ts', 'export const y = 2;\n');
    write(repo, 'BUILD_PLAN.md', 'private plan, edited\n');
    commitAll(repo, 'second');
    const r = run(repo, '--message', 'Second update');
    expect(r.code, r.all).toBe(0);
    const second = git(repo, 'rev-parse', 'public').trim();
    expect(second).not.toBe(first);
    expect(git(repo, 'log', '-1', '--format=%P|%s', 'public').trim()).toBe(`${first}|Second update`);
    expect(publicFiles(repo)).toEqual([...PUBLIC_FILES, 'src/more.ts'].sort());

    // A private-only change gives the same public tree: no new commit.
    write(repo, 'MANUAL_CHECKS.md', 'private checks, edited\n');
    commitAll(repo, 'third');
    const again = run(repo);
    expect(again.code, again.all).toBe(0);
    expect(again.out).toContain('already has this tree');
    expect(git(repo, 'rev-parse', 'public').trim()).toBe(second);
  });

  it('publishes another ref with --ref', () => {
    const repo = makeRepo();
    const old = git(repo, 'rev-parse', 'HEAD').trim();
    write(repo, 'src/later.ts', 'export const z = 3;\n');
    commitAll(repo, 'later');
    expect(run(repo, '--ref', old).code).toBe(0);
    expect(publicFiles(repo)).toEqual(PUBLIC_FILES);
  });

  it('fails on an unknown ref or option, and on a ref that looks like an option', () => {
    const repo = makeRepo();
    expect(run(repo, '--ref', 'no-such-branch').err).toMatch(/no such ref/);
    expect(run(repo, '--bogus').code).toBe(1);
    const dash = run(repo, '--ref', '-p');
    expect(dash.code).toBe(1);
    expect(dash.err).toMatch(/--ref must not start with '-'/);
    expect(hasPublic(repo)).toBe(false);
  });

  it('dates public commits in UTC (+0000)', () => {
    const repo = makeRepo();
    expect(run(repo).code).toBe(0);
    const [authored, committed] = git(repo, 'log', '-1', '--format=%ad|%cd', '--date=raw', 'public').trim().split('|');
    expect(authored).toMatch(/^\d+ \+0000$/);
    expect(committed).toMatch(/^\d+ \+0000$/);
  });
});

describe('an existing public branch must be clean', () => {
  function expectRefused(repo: string, problem: RegExp) {
    const before = git(repo, 'rev-parse', 'public');
    for (const args of [['--dry-run'], []]) {
      const r = run(repo, ...args);
      expect(r.code, r.all).toBe(1);
      expect(r.out).toMatch(/FAIL {2}existing public branch is clean/);
      expect(r.out).toMatch(problem);
      expect(r.all.toLowerCase()).not.toContain(FIXTURE_EMAIL);
    }
    expect(git(repo, 'rev-parse', 'public')).toBe(before);
  }

  it('refuses a public branch that was branched from master (private history, personal email)', () => {
    const repo = makeRepo();
    git(repo, 'branch', 'public', 'master');
    expectRefused(repo, /1 commit\(s\) on public are not authored and committed by the public identity/);
    expect(run(repo).out).toMatch(/public shares history with the source ref/);
  });

  it('refuses an unrelated public branch that has a commit by another identity', () => {
    const repo = makeRepo();
    const tree = git(repo, 'rev-parse', 'master^{tree}').trim();
    const orphan = git(repo, 'commit-tree', tree, '-m', 'hand-made').trim();
    git(repo, 'update-ref', 'refs/heads/public', orphan);
    expectRefused(repo, /not authored and committed by the public identity/);
  });

  it('refuses a public-identity branch that still shares history with master', () => {
    const repo = makeRepo();
    expect(run(repo).code).toBe(0);
    // Simulate a mistaken merge of master into public, authored as the public identity.
    const id = { GIT_AUTHOR_NAME: 'AI-Ned', GIT_AUTHOR_EMAIL: PUBLIC_EMAIL, GIT_COMMITTER_NAME: 'AI-Ned', GIT_COMMITTER_EMAIL: PUBLIC_EMAIL };
    const tree = git(repo, 'rev-parse', 'public^{tree}').trim();
    const r = spawnSync('git', ['commit-tree', tree, '-p', 'public', '-p', 'master', '-m', 'merge'], { cwd: repo, env: { ...ENV, ...id }, encoding: 'utf8' });
    git(repo, 'update-ref', 'refs/heads/public', r.stdout.trim());
    expectRefused(repo, /public shares history with the source ref/);
  });
});

describe('sync-public --push', () => {
  it('refuses without a github remote, or when it is not the public repository, before writing anything', () => {
    const repo = makeRepo();
    const none = run(repo, '--push');
    expect(none.code).toBe(1);
    expect(none.err).toMatch(/there is no 'github' remote/);

    for (const url of ['https://example.com/AI-Ned/msfs-smuggling-career.git', 'https://github.com/AI-Ned/msfs-smuggling-career.git.evil', join(scratch, 'bare.git')]) {
      spawnSync('git', ['remote', 'remove', 'github'], { cwd: repo, env: ENV });
      git(repo, 'remote', 'add', 'github', url);
      const r = run(repo, '--push');
      expect(r.code, url).toBe(1);
      expect(r.err).toMatch(/is not the public repository/);
    }
    expect(hasPublic(repo)).toBe(false);
  });

  it('refuses a correct fetch URL with a foreign push URL (remote.github.pushurl), alone or next to a correct one', () => {
    const repo = makeRepo();
    git(repo, 'remote', 'add', 'github', 'https://github.com/AI-Ned/msfs-smuggling-career.git');
    git(repo, 'config', 'remote.github.pushurl', join(scratch, 'elsewhere.git'));
    const alone = run(repo, '--push');
    expect(alone.code).toBe(1);
    expect(alone.err).toMatch(/a push URL of the 'github' remote is not the public repository/);

    git(repo, 'config', '--unset-all', 'remote.github.pushurl');
    git(repo, 'config', '--add', 'remote.github.pushurl', 'git@github.com:AI-Ned/msfs-smuggling-career.git');
    git(repo, 'config', '--add', 'remote.github.pushurl', 'https://example.com/mirror.git');
    const mixed = run(repo, '--push');
    expect(mixed.code).toBe(1);
    expect(mixed.err).toMatch(/is not the public repository/);
    expect(hasPublic(repo)).toBe(false);
  });
});

describe('sync-public guards (each aborts and writes nothing)', () => {
  function expectAbort(repo: string, guardName: RegExp, file: string) {
    const r = run(repo);
    expect(r.code, r.all).toBe(1);
    expect(r.out).toMatch(new RegExp(`FAIL {2}${guardName.source}`));
    expect(r.out).toContain(`          ${file}\n`);
    expect(r.err).toContain('ABORTED');
    expect(hasPublic(repo)).toBe(false);
    return r;
  }

  it('the personal email (any case) trips the email guard, which never prints the address', () => {
    const repo = makeRepo();
    write(repo, 'src/contact.ts', `// mail ${FIXTURE_EMAIL.toUpperCase()}\n`);
    commitAll(repo, 'leak');
    const r = expectAbort(repo, /no personal email/, 'src/contact.ts');
    expect(r.all.toLowerCase()).not.toContain(FIXTURE_EMAIL);
  });

  it('the email guard also finds the address in a binary file', () => {
    const repo = makeRepo();
    write(repo, 'assets/blob.bin', Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(FIXTURE_EMAIL), Buffer.from([0, 255])]));
    commitAll(repo, 'binary leak');
    expectAbort(repo, /no personal email/, 'assets/blob.bin');
  });

  it('addresses from the commit history count too, even when git user.email is the public no-reply address', () => {
    const repo = makeRepo();
    git(repo, 'config', 'user.email', PUBLIC_EMAIL);
    const other = 'second.author@example.org';
    write(repo, 'src/other.ts', '// nothing private here\n');
    git(repo, 'add', '-A');
    spawnSync('git', ['commit', '-q', '-m', 'by someone else'], {
      cwd: repo,
      env: { ...ENV, GIT_AUTHOR_EMAIL: other, GIT_COMMITTER_EMAIL: 'third.committer@example.net' },
    });
    write(repo, 'src/a.ts', `// ${other}\n`);
    write(repo, 'src/b.ts', '// third.committer@example.net\n');
    write(repo, 'src/c.ts', `// ${FIXTURE_EMAIL}\n`);
    commitAll(repo, 'mentions');
    const r = expectAbort(repo, /no personal email/, 'src/a.ts');
    expect(r.out).toContain('          src/b.ts\n');
    expect(r.out).toContain('          src/c.ts\n');
    for (const e of [other, 'third.committer@example.net', FIXTURE_EMAIL]) expect(r.all.toLowerCase()).not.toContain(e);
  });

  it('the public no-reply address itself is allowed', () => {
    const repo = makeRepo();
    write(repo, 'docs/AUTHORS.md', `AI-Ned <${PUBLIC_EMAIL}>\n`);
    commitAll(repo, 'authors');
    expect(run(repo, '--dry-run').code).toBe(0);
  });

  const osUser = userInfo().username;
  it.runIf(osUser.length >= 4)('the OS user name (as a whole word) trips its guard, which never prints it', () => {
    const repo = makeRepo();
    write(repo, 'src/who.ts', `// built by ${osUser.toUpperCase()} on this PC\n`);
    write(repo, 'src/longer.ts', `// ${osUser}extra is another word\n`);
    commitAll(repo, 'user');
    const r = expectAbort(repo, /no OS user name/, 'src/who.ts');
    expect(r.out).not.toContain('src/longer.ts');
    expect(r.all.toLowerCase()).not.toContain(osUser.toLowerCase());
  });

  it('the home folder path trips its guard in either slash form and JSON-escaped', () => {
    const home = homedir();
    const repo = makeRepo();
    write(repo, 'src/fwd.ts', `// ${home.replace(/\\/g, '/')}/x\n`);
    write(repo, 'src/back.json', JSON.stringify({ p: `${home.replace(/\//g, '\\')}\\x` }));
    commitAll(repo, 'home');
    const r = expectAbort(repo, /no home folder path/, 'src/fwd.ts');
    expect(r.out).toContain('          src/back.json\n');
    expect(r.all.toLowerCase()).not.toContain(home.toLowerCase());
    expect(r.all.toLowerCase()).not.toContain(home.replace(/\\/g, '/').toLowerCase());
  });

  it('private keys, key files and .npmrc credentials trip the secrets guard; a settings-only .npmrc passes', () => {
    const repo = makeRepo();
    write(repo, '.npmrc', 'save-exact=true\n');
    write(repo, 'a/id_rsa', 'x');
    write(repo, 'a/id_ed25519', 'x');
    write(repo, 'a/server.pem', 'x');
    write(repo, 'a/strong.snk', 'x');
    write(repo, 'a/.npmrc', '//registry.npmjs.org/:_authToken=x\n');
    // Built from parts so this test file holds no key header itself.
    write(repo, 'src/key.txt', ['-----BEGIN', 'OPENSSH PRIVATE KEY-----', '\nabc\n'].join(' '));
    commitAll(repo, 'keys');
    const r = expectAbort(repo, /no key, certificate, credential or \.env file/, 'a/id_rsa');
    for (const f of ['a/id_ed25519', 'a/server.pem', 'a/strong.snk', 'a/.npmrc', 'src/key.txt']) expect(r.out).toContain(`          ${f}\n`);
    expect(r.out).not.toContain('          .npmrc\n');
  });

  it("the reference game's name trips its guard outside the deny-list file (content or path)", () => {
    const repo = makeRepo();
    write(repo, 'src/clone.ts', `// a ${WORD.toUpperCase()} clone\n`);
    write(repo, `art/${WORD}-logo.txt`, 'no word inside\n');
    commitAll(repo, 'mention');
    const r = expectAbort(repo, /no reference-game name/, 'src/clone.ts');
    expect(r.out).toContain(`          art/${WORD}-logo.txt\n`);
    // rule-zero.ts holds the name too, and is allowed.
    expect(r.out).not.toContain('          packages/content/test/rule-zero.ts');
  });

  it('fails closed when the deny-list file is missing', () => {
    const repo = makeRepo();
    git(repo, 'rm', '-q', 'packages/content/test/rule-zero.ts');
    commitAll(repo, 'drop deny list');
    expectAbort(repo, /no reference-game name/, 'cannot read REFERENCE_PRODUCT_NAME from packages/content/test/rule-zero.ts in this ref');
  });

  it('key, certificate and .env files trip the secrets guard', () => {
    const repo = makeRepo();
    write(repo, 'certs/release.pfx', 'x');
    write(repo, 'certs/release.p12', 'x');
    write(repo, 'apps/server/.env', 'TOKEN=x');
    write(repo, '.env.local', 'TOKEN=x');
    write(repo, 'ssh/id.key', 'x');
    commitAll(repo, 'secrets');
    const r = expectAbort(repo, /no key, certificate, credential or \.env file/, 'certs/release.pfx');
    for (const f of ['certs/release.p12', 'apps/server/.env', '.env.local', 'ssh/id.key']) expect(r.out).toContain(`          ${f}\n`);
  });

  it('a file over 50 MB trips the size guard (exactly 50 MB passes)', () => {
    const repo = makeRepo();
    write(repo, 'big/at-limit.bin', Buffer.alloc(50 * 1024 * 1024));
    write(repo, 'big/over-limit.bin', Buffer.alloc(50 * 1024 * 1024 + 1));
    commitAll(repo, 'big');
    const r = expectAbort(repo, /no file over 50 MB/, 'big/over-limit.bin (50.0 MB)');
    expect(r.out).not.toContain('at-limit.bin');
  });

  it('an excluded path is removed even when it is a nested file under .claude/', () => {
    const repo = makeRepo();
    write(repo, '.claude/state/deep/x.txt', 'private\n');
    commitAll(repo, 'nested');
    expect(run(repo).code).toBe(0);
    expect(publicFiles(repo).some((p) => p.startsWith('.claude/'))).toBe(false);
  });
});
