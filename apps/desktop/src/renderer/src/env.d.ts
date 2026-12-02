import type { SmugglerApi } from '@smuggler/shared';

declare global {
  interface Window {
    /** Exposed by the preload script (key: PRELOAD_API_KEY). Missing outside Electron. */
    smuggler?: SmugglerApi;
  }
}

export {};
