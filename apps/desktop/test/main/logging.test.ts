import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IPC_CHANNELS } from '@smuggler/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  captureProcessErrors,
  createAppLogger,
  createRateLimit,
  describeError,
  formatLogLine,
  LOG_MESSAGE_MAX_CHARS,
  parseRendererErrorReport,
  RENDERER_REPORT_LIMITS,
  RENDERER_REPORTS_PER_MINUTE,
  rendererReportText,
  teeConsole,
  type AppLogger,
  type ConsoleLike,
  type LogLevel,
  type ProcessLike,
} from '../../src/main/logging/app-logger';
import { registerLogsIpc } from '../../src/main/logging/logs-ipc';
import { createRedactor, MIN_IDENTITY_LENGTH } from '../../src/main/logging/redact';
import { createRotatingLog, LOG_KEEP_FILES, LOG_MAX_BYTES } from '../../src/main/logging/rotating-log';
import type { IpcHandleRegistry } from '../../src/main/run/run-ipc';

// M8 crash/error logging: masking, rotation, console/process capture and the logs IPC.

describe('redactor (never log secrets or personal data)', () => {
  const r = createRedactor({
    homeDir: 'C:\\Users\\jdoe',
    userName: 'jdoe',
    hostName: 'DESKTOP-ABC123',
    env: { GH_TOKEN: 'ghp_abcdefghijklmnopqrstuvwx', PATH: 'C:\\Windows', MY_API_KEY: 'k3y-v4lue-123', SHORT_TOKEN: 'abc' },
  });

  it('masks the home folder with either separator, case-insensitively', () => {
    expect(r.apply('player.db at C:\\Users\\jdoe\\AppData\\Roaming\\desktop\\player.db')).toBe('player.db at ~\\AppData\\Roaming\\desktop\\player.db');
    expect(r.apply('file:///C:/Users/jdoe/AppData/x.js')).toBe('file:///~/AppData/x.js');
    expect(r.apply('c:\\users\\JDOE\\x')).toBe('~\\x');
  });

  it('masks the user and computer names as whole words only', () => {
    expect(r.apply('user jdoe on DESKTOP-ABC123')).toBe('user [user] on [host]');
    expect(r.apply('jdoes and xjdoe stay')).toBe('jdoes and xjdoe stay');
  });

  it('masks secret-looking environment values, but not other variables or very short values', () => {
    expect(r.apply('token ghp_abcdefghijklmnopqrstuvwx used')).toBe('token [secret] used');
    expect(r.apply('key k3y-v4lue-123')).toBe('key [secret]');
    expect(r.apply('C:\\Windows stays')).toBe('C:\\Windows stays');
    expect(r.apply('abc stays')).toBe('abc stays');
  });

  it('masks e-mail addresses, bearer tokens, key=value secrets and GitHub tokens anywhere', () => {
    expect(r.apply('mail pilot.one@example.com now')).toBe('mail [email] now');
    expect(r.apply('Bearer abc.def-123')).toBe('Bearer [secret]');
    expect(r.apply('Authorization: Bearer abc.def-123')).toBe('Authorization: [secret]');
    expect(r.apply('"authorization":"Token xyz789", next')).toBe('"authorization":"[secret]", next');
    expect(r.apply('url?token=abc123&x=1')).toBe('url?token=[secret]&x=1');
    expect(r.apply('{"password": "hunter22"}')).toBe('{"password": "[secret]"}');
    expect(r.apply('gho_ABCDEFGHIJKLMNOPQRSTUVWX1234')).toBe('[secret]');
  });

  it('masks words added at runtime (pilot name, callsign); by default values under 3 chars are ignored', () => {
    const r2 = createRedactor({});
    r2.addWord('Sam Rivera', '[pilot]');
    r2.addWord('NIGHTJAR', '[callsign]');
    r2.addWord('AB', '[callsign]');
    r2.addWord('', '[pilot]');
    r2.addWord(null, '[pilot]');
    expect(r2.apply('[career] identity: NIGHTJAR (Sam Rivera) AB')).toBe('[career] identity: [callsign] ([pilot]) AB');
    expect(r2.apply('nightjar')).toBe('[callsign]');
  });

  it('identity values from 2 characters (callsigns are 2–12): exact case, whole words only, never 1 character', () => {
    const r2 = createRedactor({});
    r2.addWord('AT', '[callsign]', MIN_IDENTITY_LENGTH);
    r2.addWord('Q', '[pilot]', MIN_IDENTITY_LENGTH);
    expect(MIN_IDENTITY_LENGTH).toBe(2);
    expect(r2.apply('callsign AT landed')).toBe('callsign [callsign] landed');
    // A stack trace's "at", and AT inside a longer word, are left alone; so is a 1-character name.
    expect(r2.apply('    at Object.<anonymous> (x.js:1:2) ATLAS Q')).toBe('    at Object.<anonymous> (x.js:1:2) ATLAS Q');
  });

  it('a 2-character callsign registered through the app logger never reaches main.log', () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-logs-'));
    try {
      const file = createRotatingLog({ dir, name: 'main' });
      const logger = createAppLogger({ file, redactor: createRedactor({}), now: () => 0 });
      logger.addSensitive('ZX', '[callsign]');
      logger.write('info', 'main', 'pager: message for ZX');
      expect(readFileSync(file.path, 'utf8')).toBe('1970-01-01T00:00:00.000Z [info] [main] pager: message for [callsign]\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe.each([
    { what: 'a space', home: 'C:\\Users\\John Smith', user: 'John Smith', encodedUser: 'John%20Smith' },
    { what: 'a non-ASCII letter', home: 'C:\\Users\\Jörg', user: 'Jörg', encodedUser: 'J%C3%B6rg' },
  ])('a home folder with $what', ({ home, user, encodedUser }) => {
    const rh = createRedactor({ homeDir: home, userName: user });
    const forward = home.replace(/\\/g, '/');

    it('is masked as a raw path, a file:/// URL and a percent-encoded URL', () => {
      expect(rh.apply(`${home}\\AppData\\Roaming\\app\\player.db`)).toBe('~\\AppData\\Roaming\\app\\player.db');
      expect(rh.apply(`file:///${forward}/AppData/app/index.js:3:7`)).toBe('file:///~/AppData/app/index.js:3:7');
      const encoded = `file:///${encodeURI(forward)}/AppData/Local/app/resources/app.asar/out/renderer/index.js:12:5`;
      expect(encoded).toContain(encodedUser);
      expect(rh.apply(encoded)).toBe('file:///~/AppData/Local/app/resources/app.asar/out/renderer/index.js:12:5');
      // Lower-case hex and an encoded separator are masked too.
      expect(rh.apply(`${encodeURI(forward).toLowerCase().replace(/\//g, '%2f')}%2fx`)).toBe('~%2fx');
    });

    it('the user name is masked raw and percent-encoded, as a whole word', () => {
      expect(rh.apply(`user ${user} here`)).toBe('user [user] here');
      expect(rh.apply(`D:/Shared/${encodedUser}/notes`)).toBe('D:/Shared/[user]/notes');
      expect(rh.apply(`D:/Shared/${encodedUser.toLowerCase()}/notes`)).toBe('D:/Shared/[user]/notes');
    });
  });

  describe('JSON-escaped values (a stringified object, IPC payload or error)', () => {
    const rs = createRedactor({ homeDir: 'C:\\Users\\John Smith', userName: 'John Smith', hostName: 'PILOT-PC' });
    const rj = createRedactor({ homeDir: 'C:\\Users\\Jörg', userName: 'Jörg' });
    /** JSON with every non-ASCII character as \uXXXX (an ASCII-only encoder); `upper`: upper-case hex. */
    const asciiJson = (v: unknown, upper = false) =>
      JSON.stringify(v).replace(/[^\x00-\x7f]/g, (c) => {
        const hex = c.charCodeAt(0).toString(16).padStart(4, '0');
        return `\\u${upper ? hex.toUpperCase() : hex}`;
      });

    it('a doubled-backslash home path is masked to ~, with no part of the name left', () => {
      const line = JSON.stringify({ path: 'C:\\Users\\John Smith\\AppData\\x.db' });
      expect(line).toBe('{"path":"C:\\\\Users\\\\John Smith\\\\AppData\\\\x.db"}');
      const out = rs.apply(line);
      expect(out).toBe('{"path":"~\\\\AppData\\\\x.db"}');
      expect(out).not.toMatch(/john|smith/i);
    });

    it('\\u005c and \\u002f separators, and an escaped forward slash, are separators too (hex in either case)', () => {
      expect(rs.apply('"C:\\u005cUsers\\u005cJohn Smith\\u005cx"')).toBe('"~\\u005cx"');
      expect(rs.apply('"C:\\u005CUsers\\u005CJohn Smith"')).toBe('"~"');
      expect(rs.apply('"file:///C:\\u002fUsers\\u002FJohn Smith\\/x.js"')).toBe('"file:///~\\/x.js"');
      expect(rs.apply('"C:\\/Users\\/John Smith"')).toBe('"~"');
    });

    it('a non-ASCII home path and user name as \\uXXXX escapes, either hex case', () => {
      const raw = { path: 'C:\\Users\\Jörg\\AppData\\x.db', user: 'Jörg' };
      for (const upper of [false, true]) {
        const line = asciiJson(raw, upper);
        expect(line).toContain(upper ? 'J\\u00F6rg' : 'J\\u00f6rg');
        const out = rj.apply(line);
        expect(out).toBe('{"path":"~\\\\AppData\\\\x.db","user":"[user]"}');
        expect(out).not.toMatch(/j(?:ö|\\u00f6|%c3%b6)rg/i);
      }
      // Plain JSON keeps the ö raw: masked too.
      expect(rj.apply(JSON.stringify(raw))).toBe('{"path":"~\\\\AppData\\\\x.db","user":"[user]"}');
    });

    it('raw, percent-encoded and JSON-escaped forms mixed in one line are all masked', () => {
      const line = `opened C:\\Users\\Jörg\\a.db, file:///C:/Users/J%C3%B6rg/b.js and ${asciiJson({ p: 'C:\\Users\\Jörg\\c.json' })}; user Jörg, J%c3%b6rg, J\\u00f6rg`;
      expect(rj.apply(line)).toBe('opened ~\\a.db, file:///~/b.js and {"p":"~\\\\c.json"}; user [user], [user], [user]');
    });

    it('a name after a JSON escape (\\n, \\t, \\uXXXX) is a whole word; inside a longer word it is not', () => {
      expect(rs.apply('"failed\\nJohn Smith\\tPILOT-PC"')).toBe('"failed\\n[user]\\t[host]"');
      expect(rs.apply('JohnSmithers and John Smithers stay')).toBe('JohnSmithers and John Smithers stay');
      const r3 = createRedactor({ userName: 'John' });
      expect(r3.apply('JohnSmithers, xJohn and John_1 stay; "\\nJohn" goes')).toBe('JohnSmithers, xJohn and John_1 stay; "\\n[user]" goes');
    });

    it('the 2-character callsign stays exact-case and whole-word in JSON text', () => {
      const r2 = createRedactor({});
      r2.addWord('AT', '[callsign]', MIN_IDENTITY_LENGTH);
      expect(r2.apply('{"callsign":"AT","stack":"Error\\n    at f (x.js:1:2)\\nATLAS"}')).toBe('{"callsign":"[callsign]","stack":"Error\\n    at f (x.js:1:2)\\nATLAS"}');
    });

    it('an Error with a JSON-escaped stack, written through the app logger, is masked in the log file', () => {
      const dir = mkdtempSync(join(tmpdir(), 'smuggler-logs-'));
      try {
        const file = createRotatingLog({ dir, name: 'main' });
        const logger = createAppLogger({ file, redactor: createRedactor({ homeDir: 'C:\\Users\\Jörg', userName: 'Jörg', hostName: 'PILOT-PC' }), now: () => 0 });
        const err = new Error(`bad reply ${asciiJson({ from: 'PILOT-PC', file: 'C:\\Users\\Jörg\\AppData\\Roaming\\app\\player.db' })}`);
        err.stack = `Error: ${err.message}\n    at load (${asciiJson('C:\\Users\\Jörg\\app\\out\\main\\index.js:10:3').slice(1, -1)})`;
        logger.write('error', 'main', describeError(err));
        const text = readFileSync(file.path, 'utf8');
        expect(text).toContain('{"from":"[host]","file":"~\\\\AppData\\\\Roaming\\\\app\\\\player.db"}');
        expect(text).toContain('at load (~\\\\app\\\\out\\\\main\\\\index.js:10:3)');
        expect(text).not.toMatch(/j(?:ö|\\u00f6)rg|pilot-pc/i);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it('leaves text alone when there is nothing to mask', () => {
    expect(createRedactor().apply('[board] 12 jobs from KDSM')).toBe('[board] 12 jobs from KDSM');
  });
});

describe('rotating log file', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'smuggler-logs-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('[D] defaults: 1 MiB per file, 5 files', () => {
    expect(LOG_MAX_BYTES).toBe(1024 * 1024);
    expect(LOG_KEEP_FILES).toBe(5);
  });

  it('creates the folder and appends lines', () => {
    const logDir = join(dir, 'logs');
    const log = createRotatingLog({ dir: logDir, name: 'main' });
    log.write('one\n');
    log.write('two\n');
    expect(log.path).toBe(join(logDir, 'main.log'));
    expect(readFileSync(log.path, 'utf8')).toBe('one\ntwo\n');
  });

  it('rotates exactly when the next line would pass maxBytes, keeping `keep` files', () => {
    const log = createRotatingLog({ dir, name: 'main', maxBytes: 10, keep: 3 });
    log.write('aaaaa\n'); // 6 bytes
    log.write('bbbb\n'); // 6 + 5 = 11 > 10: rotate first
    expect(readFileSync(join(dir, 'main.1.log'), 'utf8')).toBe('aaaaa\n');
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toBe('bbbb\n');
    log.write('ccccc\n'); // 5 + 6 = 11 > 10: rotate
    log.write('ddddd\n'); // 6 + 6 > 10: rotate; the oldest (aaaaa) is dropped
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toBe('ddddd\n');
    expect(readFileSync(join(dir, 'main.1.log'), 'utf8')).toBe('ccccc\n');
    expect(readFileSync(join(dir, 'main.2.log'), 'utf8')).toBe('bbbb\n');
    expect(existsSync(join(dir, 'main.3.log'))).toBe(false);
  });

  it('does not rotate a line that fits exactly (size == maxBytes)', () => {
    const log = createRotatingLog({ dir, name: 'main', maxBytes: 10 });
    log.write('12345\n');
    log.write('678\n'); // 6 + 4 = 10: fits
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toBe('12345\n678\n');
    expect(existsSync(join(dir, 'main.1.log'))).toBe(false);
  });

  it('picks up the size of a file from an earlier session', () => {
    writeFileSync(join(dir, 'main.log'), '123456789'); // 9 bytes
    const log = createRotatingLog({ dir, name: 'main', maxBytes: 10 });
    log.write('xx\n');
    expect(readFileSync(join(dir, 'main.1.log'), 'utf8')).toBe('123456789');
    expect(statSync(join(dir, 'main.log')).size).toBe(3);
  });

  it('never throws on a write failure and reports the first one only', () => {
    // A file where the folder should be: mkdir and append both fail.
    const blocker = join(dir, 'blocked');
    writeFileSync(blocker, 'x');
    const errors: unknown[] = [];
    const log = createRotatingLog({ dir: blocker, name: 'main', onError: (e) => errors.push(e) });
    expect(() => log.write('a\n')).not.toThrow();
    expect(() => log.write('b\n')).not.toThrow();
    expect(errors).toHaveLength(1);
  });
});

/** A logger that records the lines it would write. */
function recordingLogger(): AppLogger & { lines: { level: LogLevel; scope: string; message: string }[] } {
  const lines: { level: LogLevel; scope: string; message: string }[] = [];
  return { dir: 'C:/synthetic/logs', lines, write: (level, scope, message) => lines.push({ level, scope, message }), addSensitive: () => {} };
}

describe('app logger', () => {
  it('formats one line per message, with the time, level and scope; stacks are indented', () => {
    expect(formatLogLine(Date.UTC(2026, 11, 2, 10, 0, 0), 'error', 'main', 'boom\nat a\r\nat b')).toBe('2026-12-02T10:00:00.000Z [error] [main] boom\n    at a\n    at b\n');
  });

  it('cuts a message over 16 KiB', () => {
    const line = formatLogLine(0, 'info', 'main', 'x'.repeat(LOG_MESSAGE_MAX_CHARS + 5));
    expect(line).toContain('[5 more chars cut]');
    expect(line.length).toBeLessThan(LOG_MESSAGE_MAX_CHARS + 100);
  });

  it('masks every line before it reaches the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'smuggler-logs-'));
    try {
      const file = createRotatingLog({ dir, name: 'main' });
      const logger = createAppLogger({ file, redactor: createRedactor({ homeDir: 'C:\\Users\\jdoe' }), now: () => 0 });
      logger.addSensitive('NIGHTJAR', '[callsign]');
      logger.write('info', 'main', 'opened C:\\Users\\jdoe\\player.db for NIGHTJAR');
      expect(readFileSync(file.path, 'utf8')).toBe('1970-01-01T00:00:00.000Z [info] [main] opened ~\\player.db for [callsign]\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('describes errors with their stack, and other values readably', () => {
    const err = new Error('bad thing');
    expect(describeError(err)).toContain('bad thing');
    expect(describeError(err)).toContain('logging.test');
    expect(describeError({ a: 1 })).toContain('a: 1');
    expect(describeError('plain')).toContain('plain');
  });
});

describe('console tee', () => {
  it('writes log/info/warn/error to the file (debug only to the terminal) and keeps the terminal output', () => {
    const terminal: string[] = [];
    const target: ConsoleLike = {
      debug: (...a) => terminal.push(`debug ${a.join(' ')}`),
      log: (...a) => terminal.push(`log ${a.join(' ')}`),
      info: (...a) => terminal.push(`info ${a.join(' ')}`),
      warn: (...a) => terminal.push(`warn ${a.join(' ')}`),
      error: (...a) => terminal.push(`error ${a.join(' ')}`),
    };
    const logger = recordingLogger();
    const undo = teeConsole(logger, target);
    target.info('[board] %d jobs', 12);
    target.log('plain');
    target.warn('careful');
    target.error('failed:', new Error('x'));
    target.debug('noise');
    expect(terminal).toEqual(['info [board] %d jobs 12', 'log plain', 'warn careful', 'error failed: Error: x', 'debug noise']);
    expect(logger.lines.map((l) => `${l.level} ${l.message.split('\n')[0]}`)).toEqual(['info [board] 12 jobs', 'info plain', 'warn careful', 'error failed: Error: x']);
    undo();
    target.info('after');
    expect(logger.lines).toHaveLength(4);
  });

  it('a logger that throws never breaks the caller', () => {
    const target: ConsoleLike = { debug: () => {}, log: () => {}, info: () => {}, warn: () => {}, error: () => {} };
    teeConsole({ dir: '', write: () => { throw new Error('disk full'); }, addSensitive: () => {} }, target);
    expect(() => target.error('x')).not.toThrow();
  });
});

describe('process crash capture', () => {
  it('logs uncaught exceptions (monitor only) and unhandled rejections as errors; undo removes the listeners', () => {
    const proc = new EventEmitter();
    const logger = recordingLogger();
    const undo = captureProcessErrors(logger, proc as unknown as ProcessLike);
    proc.emit('uncaughtExceptionMonitor', new Error('main blew up'), 'uncaughtException');
    proc.emit('unhandledRejection', new Error('nobody caught me'));
    proc.emit('unhandledRejection', 'a string reason');
    expect(logger.lines.map((l) => l.level)).toEqual(['error', 'error', 'error']);
    expect(logger.lines[0]?.message).toContain('Uncaught exception (uncaughtException): Error: main blew up');
    expect(logger.lines[1]?.message).toContain('Unhandled promise rejection: Error: nobody caught me');
    expect(logger.lines[2]?.message).toContain('a string reason');
    undo();
    expect(proc.listenerCount('uncaughtExceptionMonitor')).toBe(0);
    expect(proc.listenerCount('unhandledRejection')).toBe(0);
  });
});

describe('renderer error reports', () => {
  it('accepts only well-formed reports', () => {
    expect(parseRendererErrorReport(null)).toBeNull();
    expect(parseRendererErrorReport([])).toBeNull();
    expect(parseRendererErrorReport({ kind: 'crash', message: 'x' })).toBeNull();
    expect(parseRendererErrorReport({ kind: 'error', message: 42 })).toBeNull();
    expect(parseRendererErrorReport({ kind: 'error', message: 'x', stack: 5, source: '' })).toEqual({ kind: 'error', message: 'x', stack: null, source: null });
  });

  it('cuts long fields to the [D] limits', () => {
    const r = parseRendererErrorReport({
      kind: 'unhandledrejection',
      message: 'm'.repeat(RENDERER_REPORT_LIMITS.message + 1),
      stack: 's'.repeat(RENDERER_REPORT_LIMITS.stack + 1),
      source: 'u'.repeat(RENDERER_REPORT_LIMITS.source + 1),
    });
    expect(r?.message).toHaveLength(2000);
    expect(r?.stack).toHaveLength(8000);
    expect(r?.source).toHaveLength(500);
  });

  it('does not repeat the message when the stack already holds it', () => {
    expect(rendererReportText({ kind: 'error', message: 'TypeError: x is undefined', stack: 'TypeError: x is undefined\n  at f', source: 'app.js:1:2' })).toBe(
      'Uncaught error at app.js:1:2:\nTypeError: x is undefined\n  at f',
    );
    expect(rendererReportText({ kind: 'unhandledrejection', message: '"nope"', stack: null, source: null })).toBe('Unhandled promise rejection: "nope"');
  });

  it('rate limit: [D] 20 a minute, then refused until the next window; counts the dropped ones', () => {
    let t = 0;
    const limit = createRateLimit(RENDERER_REPORTS_PER_MINUTE, 60_000, () => t);
    expect(RENDERER_REPORTS_PER_MINUTE).toBe(20);
    for (let i = 0; i < 20; i += 1) expect(limit.take()).toBe(true);
    expect(limit.take()).toBe(false);
    expect(limit.take()).toBe(false);
    t = 59_999;
    expect(limit.take()).toBe(false);
    expect(limit.dropped()).toBe(3);
    expect(limit.dropped()).toBe(0);
    t = 60_000;
    expect(limit.take()).toBe(true);
  });
});

/** A fake ipcMain that keeps the handlers. */
function fakeIpc(): IpcHandleRegistry & { call(channel: string, ...args: unknown[]): unknown } {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  return {
    handle: (channel, listener) => handlers.set(channel, listener),
    call: (channel, ...args) => {
      const h = handlers.get(channel);
      if (!h) throw new Error(`no handler for ${channel}`);
      return h({}, ...args);
    },
  };
}

describe('logs IPC', () => {
  it('opens the logs folder (creating it first) and reports shell errors', async () => {
    const ipc = fakeIpc();
    const opened: string[] = [];
    const ensured: string[] = [];
    let shellError = '';
    registerLogsIpc(ipc, recordingLogger(), {
      openPath: (p) => {
        opened.push(p);
        return Promise.resolve(shellError);
      },
      ensureDir: (p) => ensured.push(p),
      now: () => 0,
    });
    await expect(ipc.call(IPC_CHANNELS.logsOpenFolder)).resolves.toEqual({ ok: true });
    expect(opened).toEqual(['C:/synthetic/logs']);
    expect(ensured).toEqual(['C:/synthetic/logs']);
    shellError = 'Failed to open path';
    await expect(ipc.call(IPC_CHANNELS.logsOpenFolder)).resolves.toEqual({ ok: false, error: 'Failed to open path' });
  });

  it('writes renderer reports as errors, rejects malformed ones, and notes dropped ones', () => {
    const ipc = fakeIpc();
    const logger = recordingLogger();
    let t = 0;
    registerLogsIpc(ipc, logger, { openPath: () => Promise.resolve(''), ensureDir: () => {}, now: () => t });
    ipc.call(IPC_CHANNELS.logsReportError, { kind: 'error', message: 'Error: x', stack: null, source: null });
    expect(logger.lines).toEqual([{ level: 'error', scope: 'renderer', message: 'Uncaught error: Error: x' }]);
    expect(() => ipc.call(IPC_CHANNELS.logsReportError, 'not a report')).toThrow(TypeError);
    for (let i = 0; i < 25; i += 1) ipc.call(IPC_CHANNELS.logsReportError, { kind: 'error', message: `e${i}`, stack: null, source: null });
    expect(logger.lines).toHaveLength(20);
    t = 60_000;
    ipc.call(IPC_CHANNELS.logsReportError, { kind: 'error', message: 'later', stack: null, source: null });
    expect(logger.lines.slice(-2).map((l) => l.message)).toEqual(['6 renderer error report(s) dropped (more than 20 a minute)', 'Uncaught error: later']);
  });
});
