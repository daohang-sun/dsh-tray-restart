#!/usr/bin/env node
/**
 * Command line for the tray-restart installer.
 *
 *   node tools/tray-restart.mjs status    # report patch state without writing
 *   node tools/tray-restart.mjs apply     # patch the desktop shell now
 *   node tools/tray-restart.mjs restore   # put the shipped shell back
 *
 * Optional: `--asar <path>` targets a packed `app.asar`, `--main <path>` an unpacked
 * `app/lib/main.js`; omitting both uses this Desktop installation.
 */
import { applyPatch, inspectStatus, restorePatch, shellTarget } from '../lib/patcher.js';

const args = process.argv.slice(2);
const command = args[0];
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const asarPath = option('--asar');
const mainPath = option('--main');
const target = { asarPath, mainPath };
const log = (message) => console.log(message);

if (!['status', 'apply', 'restore'].includes(command)) {
  console.error('usage: node tools/tray-restart.mjs <status|apply|restore> [--asar <path> | --main <path>]');
  process.exit(2);
}

if (asarPath === undefined && mainPath === undefined && shellTarget() === undefined) {
  console.error('no packaged DSH Desktop shell found; pass --asar <path> or --main <path>');
  process.exit(2);
}

if (command === 'status') {
  console.log(JSON.stringify(inspectStatus(target), null, 2));
} else if (command === 'apply') {
  const result = applyPatch({ ...target, log });
  console.log(JSON.stringify(result, null, 2));
  if (!['patched', 'updated', 'already-patched', 'native'].includes(result.state)) process.exit(1);
} else {
  const result = restorePatch({ ...target, log });
  console.log(JSON.stringify(result, null, 2));
  if (result.state !== 'restored' && result.state !== 'not-patched') process.exit(1);
}
