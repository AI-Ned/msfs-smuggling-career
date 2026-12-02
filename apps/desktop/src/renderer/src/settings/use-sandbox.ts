import type { SandboxState, SmugglerApi } from '@smuggler/shared';
import { useEffect, useState } from 'react';

/** The career's Settings → Sandbox state (M8 item 2): fetched once, then kept current by sandbox:updated pushes. */
export function useSandbox(
  api: Pick<SmugglerApi, 'getSandbox' | 'onSandboxUpdated'> | undefined,
  initial: SandboxState | null = null,
): [SandboxState | null, (state: SandboxState) => void] {
  const [state, setState] = useState<SandboxState | null>(initial);
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    let pushed = false;
    const off = api.onSandboxUpdated((s) => {
      pushed = true;
      if (!cancelled) setState(s);
    });
    api.getSandbox().then(
      (s) => {
        if (!cancelled && !pushed) setState(s);
      },
      (err: unknown) => console.error('sandbox:get failed', err),
    );
    return () => {
      cancelled = true;
      off();
    };
  }, [api]);
  return [state, setState];
}
