// Registers ts-resolve-hook.mjs (see there). Used as `node --import ./scripts/register-ts-resolve.mjs`.
import { register } from 'node:module';

register('./ts-resolve-hook.mjs', import.meta.url);
