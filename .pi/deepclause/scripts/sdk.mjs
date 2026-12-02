// Locate the installed SDK for validation/tests only. Production is deepclause serve.
import { access, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function sdkEntry() {
  if (process.env.DEEPCLAUSE_SDK) {
    return path.join(await realpath(process.env.DEEPCLAUSE_SDK), 'dist/index.js');
  }
  // A locally installed SDK (scripts/install.sh) wins over a stale global one.
  const local = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules', 'deepclause-sdk');
  try {
    await access(path.join(local, 'dist', 'index.js'));
    return path.join(local, 'dist', 'index.js');
  } catch { /* No local install; fall back to PATH. */ }
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    const binary = path.join(directory, process.platform === 'win32' ? 'deepclause.cmd' : 'deepclause');
    try {
      await access(binary);
      const target = await realpath(binary);
      const entry = path.resolve(path.dirname(target), '../index.js');
      await access(entry);
      return entry;
    } catch { /* Continue PATH search. */ }
  }
  throw new Error('Cannot locate installed deepclause SDK. Set DEEPCLAUSE_SDK to its package directory.');
}
export async function loadSDK() {
  return import(pathToFileURL(await sdkEntry()).href);
}
