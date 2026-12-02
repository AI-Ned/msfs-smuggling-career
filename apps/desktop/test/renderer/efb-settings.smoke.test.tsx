import { defaultPreferences, SETTINGS_TEXT } from '@smuggler/content';
import { EFB_DEFAULT_PORT, type EfbPortView, type UpdateState } from '@smuggler/shared';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EfbPortPanel, efbResultNote, efbStatusText } from '../../src/renderer/src/settings/EfbSettings';
import { SettingsScreen } from '../../src/renderer/src/settings/SettingsScreen';

// Render smoke tests (server-side rendering, no DOM) for Settings → EFB (the configurable EFB port). SYNTHETIC.

const t = SETTINGS_TEXT.efb;
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/'/g, '&#x27;').replace(/"/g, '&quot;');
const VIEW: EfbPortView = { port: EFB_DEFAULT_PORT, defaultPort: EFB_DEFAULT_PORT, envOverride: false, listen: 'listening', error: null, clients: 1 };
const UPDATE: UpdateState = { currentVersion: '0.0.1', disabledReason: 'dev', phase: 'idle', newVersion: null, percent: null, lastCheckedAtMs: null, error: null };
const set = async (port: number) => ({ ok: true as const, view: { ...VIEW, port } });

describe('Settings → EFB', () => {
  it('shows the port, the hint, the listening line with the tablets connected', () => {
    const html = renderToString(<EfbPortPanel view={VIEW} onSet={set} onView={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).toContain(`<h2>${t.heading}</h2>`);
    expect(html).toMatch(new RegExp(`name="efbPort"[^>]*value="${EFB_DEFAULT_PORT}"`));
    expect(html).toContain(esc(t.portHint(1024, 65535, EFB_DEFAULT_PORT)));
    expect(html).toContain(t.status.listening(EFB_DEFAULT_PORT, 1));
    // On the default already: USE DEFAULT is disabled, SAVE is not.
    expect(html).toMatch(/<button type="button" class="efb-port-reset" disabled="">/);
    expect(html).toMatch(/<button type="button" class="efb-port-save">/);
  });

  it('the status line: starting, listening (0, 1, n tablets), failed', () => {
    expect(efbStatusText({ ...VIEW, listen: 'starting' })).toBe(t.status.starting(EFB_DEFAULT_PORT));
    expect(efbStatusText({ ...VIEW, clients: 0 })).toContain('No tablet connected.');
    expect(efbStatusText({ ...VIEW, clients: 2 })).toContain('2 tablets connected.');
    expect(efbStatusText({ ...VIEW, listen: 'failed', error: 'listen EADDRINUSE' })).toBe(t.status.failed(EFB_DEFAULT_PORT, 'listen EADDRINUSE'));
    const failed = renderToString(<EfbPortPanel view={{ ...VIEW, listen: 'failed', error: 'listen EADDRINUSE' }} onSet={set} onView={() => {}} />);
    expect(failed).toContain('missions-warn');
  });

  it('the result lines', () => {
    expect(efbResultNote({ ok: true, view: { ...VIEW, port: 50123 } }, 50123)).toEqual({ text: t.saved(50123), isError: false });
    expect(efbResultNote({ ok: false, reason: 'invalid', message: '', view: VIEW }, null)).toEqual({ text: t.errors.invalid(1024, 65535), isError: true });
    expect(efbResultNote({ ok: false, reason: 'envOverride', message: '', view: VIEW }, 50123)).toEqual({ text: t.errors.envOverride, isError: true });
    expect(efbResultNote({ ok: false, reason: 'inUse', message: 'listen EADDRINUSE', view: VIEW }, 50123)).toEqual({ text: t.errors.inUse(50123, 'listen EADDRINUSE'), isError: true });
    const html = renderToString(<EfbPortPanel view={VIEW} onSet={set} onView={() => {}} initialNote={{ text: t.errors.inUse(50123, 'x'), isError: true }} />);
    expect(html).toContain('role="alert"');
  });

  it('SMUGGLER_EFB_PORT set: the field and buttons are disabled, with the reason', () => {
    const html = renderToString(<EfbPortPanel view={{ ...VIEW, port: 50000, envOverride: true }} onSet={set} onView={() => {}} />);
    expect(html).toMatch(/name="efbPort"[^>]*disabled=""[^>]*value="50000"/);
    expect(html).toMatch(/class="efb-port-save" disabled=""/);
    expect(html).toContain(esc(t.envOverride));
  });

  it('before the view loads: disabled, no status line', () => {
    const html = renderToString(<EfbPortPanel view={null} onSet={undefined} onView={() => {}} />);
    expect(html).not.toMatch(/undefined|NaN/);
    expect(html).not.toContain('role="status"');
  });

  it('is its own section of the Settings screen', () => {
    const html = renderToString(
      <SettingsScreen
        prefs={defaultPreferences()}
        onChange={undefined}
        onSaved={() => {}}
        update={UPDATE}
        onCheckUpdates={undefined}
        onUpdateState={() => {}}
        onOpenLogs={undefined}
        career={null}
        efb={<EfbPortPanel view={VIEW} onSet={set} onView={() => {}} />}
      />,
    );
    expect(html).toContain(`<section class="settings-section settings-efb" aria-label="${t.heading}">`);
  });
});
