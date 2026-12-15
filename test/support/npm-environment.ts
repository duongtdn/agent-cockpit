/**
 * The environment of a test's own `npm` run: the process's, without the
 * settings pnpm passes to its scripts (`npm_config_*`), which npm warns about.
 */
export function environmentForNpm(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toLowerCase().startsWith('npm_config_')),
  );
}
