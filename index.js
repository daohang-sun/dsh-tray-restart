/**
 * Host half of dsh-tray-restart.
 *
 * DSH Desktop's tray menu is native Electron shell code — inside `app.asar`, or in
 * `resources\app` when the archive has been unpacked — so it cannot be extended by a Host plugin at
 * runtime. This row instead installs the tray entry into the shell on every Host start, and takes
 * it back out when the plugin is disabled or removed: the next DSH start then shows the stock menu.
 */
import fs from 'node:fs';
import path from 'node:path';
import { applyPatch, restorePatch } from './lib/patcher.js';

const BUNDLE = 'dsh-tray-restart';

/**
 * The directory of the profile this Host belongs to.
 *
 * The Host process does not inherit `DSH_PROFILE_DIR` (only the shells it spawns do), but it runs
 * with the profile directory as its working directory.
 */
function profileDirectory() {
  const explicit = process.env.DSH_PROFILE_DIR;
  if (typeof explicit === 'string' && explicit !== '') return explicit;
  const cwd = process.cwd();
  try {
    if (JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'))?.dsh?.profile !== undefined) return cwd;
  } catch {
    // Not a profile directory.
  }
  return undefined;
}

/**
 * Whether the profile still selects this bundle and does not disable its row.
 *
 * Disabling a plugin or bundle rewrites the profile before the reload that disposes this fiber, so
 * `false` means the user turned it off. During an ordinary Host shutdown, and during the reload that
 * follows editing these files, the profile still selects it — which keeps the shell patched.
 *
 * @returns `true`, `false`, or `undefined` when the profile cannot be read.
 */
function stillSelected() {
  const dir = profileDirectory();
  if (dir === undefined) return undefined;
  let bundles;
  try {
    bundles = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))?.dsh?.profile?.bundles;
  } catch {
    return undefined;
  }
  if (!Array.isArray(bundles)) return undefined;
  if (!bundles.includes(BUNDLE)) return false;
  try {
    const patch = fs.readFileSync(path.join(dir, 'cordis.patch.yml'), 'utf8');
    return !rowDisabled(patch, BUNDLE) && !rowDisabled(patch, `include:${BUNDLE}`);
  } catch {
    return true;
  }
}

/** Whether one loader patch entry (`- id: <id>` … `disabled: true`) disables that row. */
function rowDisabled(text, id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const start = new RegExp(`^\\s*-(?=\\s)`, 'gmu');
  const blocks = text.split(start);
  return blocks.some((block) => {
    if (!new RegExp(`^\\s*id:\\s*['"]?${escaped}['"]?\\s*$`, 'mu').test(block)) return false;
    return /^\s+disabled:\s*true\s*$/mu.test(block);
  });
}

export function apply(ctx) {
  const log = (message) => console.info(`[dsh-tray-restart] ${message}`);
  const result = applyPatch({ log });
  if (result.state === 'patched' || result.state === 'updated') {
    console.info(`[dsh-tray-restart] wrote the desktop shell patch (${result.asarPath ?? result.mainPath}); restart DSH Desktop to see the tray entry`);
  } else if (result.state === 'already-patched' || result.state === 'native') {
    console.info(`[dsh-tray-restart] tray restart entry ready (${result.state})`);
  } else if (result.state !== 'unavailable') {
    console.warn(`[dsh-tray-restart] tray patch not applied: ${result.state}${result.reason === undefined ? '' : ` (${result.reason})`}`);
  }

  // Disabling or removing the plugin puts the shipped shell back. The guard keeps a normal Host
  // shutdown, and the reload after editing these files, from undoing the patch.
  ctx.effect(() => () => {
    if (stillSelected() !== false) return;
    const restored = restorePatch({ log });
    if (restored.state === 'restored') {
      log(`removed the tray entry from ${restored.asarPath ?? restored.mainPath}; it disappears after the next DSH start`);
    } else if (restored.state !== 'not-patched') {
      log(`shell not restored: ${restored.state}${restored.reason === undefined ? '' : ` (${restored.reason})`}`);
    }
  });
}
