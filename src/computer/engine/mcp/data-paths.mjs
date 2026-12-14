import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

export function pluginDataPath(env = process.env) {
  const home = env.DSH_HOME;
  if (!home || !path.isAbsolute(home) || (process.platform === 'win32' && path.parse(home).root.length < 3))
    throw new Error('Budingx requires an absolute DSH_HOME');
  return path.join(home, 'dsh-computer-use-win');
}

// Windows can read through a cross-volume junction but refuse mkdir through
// it. Resolve the existing prefix even on the very first write.
export function pluginDataRoot(env = process.env) {
  const logical = pluginDataPath(env);
  let prefix = logical;
  for (;;) {
    try { return path.join(realpathSync.native(prefix), path.relative(prefix, logical)); }
    catch (error) {
      const parent = path.dirname(prefix);
      if (error.code !== 'ENOENT' || parent === prefix) throw error;
      if (lstatSync(prefix, {throwIfNoEntry:false})) return logical;
      prefix = parent;
    }
  }
}
