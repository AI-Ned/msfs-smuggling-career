// postcss-prefix-selector 1.16.1 ships no types; only the option the build uses (build.mjs) is declared.
declare module 'postcss-prefix-selector' {
  import type { PluginCreator } from 'postcss';

  const prefixSelector: PluginCreator<{ prefix: string }>;
  export default prefixSelector;
}
