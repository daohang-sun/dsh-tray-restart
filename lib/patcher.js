/**
 * Installs the "restart DeepSeek Harness" tray entry into the Windows desktop shell and keeps it
 * across DSH updates.
 *
 * The tray menu lives in the Electron main process, whose code is bundled into
 * `<install>/resources/app.asar` (`lib/main.js`). No Host-side extension point can add a native
 * tray entry at runtime, so this module rewrites that one archive entry in place: the entry keeps
 * its offset, shrinks (verbose bundler comments make room), and the archive header's size and
 * SHA-256 integrity fields are updated with same-length values. Every other archive entry stays
 * byte-identical, and the file length does not change, which is what makes the in-place rewrite
 * safe while the application is running. The new menu appears after DSH Desktop is restarted.
 *
 * Startup behavior: when DSH is updated the updater replaces app.asar, so the patch is gone. The
 * bundled Host plugin calls `applyPatch()` on every Host start and patches the new archive again;
 * the user then restarts DSH once (tray → 退出 → reopen) to see the menu entry again.
 */
import fsDefault from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import * as nodeModule from 'node:module';
import { RESTART_LABELS } from './labels.js';

/**
 * Electron's Node mode replaces `node:fs` with an asar-aware wrapper: asking it about
 * `<install>/resources/app.asar` reports a virtual directory, and opening that archive fails with
 * ENOENT. Electron also ships `original-fs`, the unwrapped implementation, which addresses the
 * archive file itself; plain Node (the CLI) simply uses `node:fs`.
 */
const fs = (() => {
  try {
    return createRequire(import.meta.url)('original-fs');
  } catch {
    return fsDefault;
  }
})();

/** Version of the shell mutation. Bump it when the injected code or menu layout changes. */
export const PATCH_VERSION = 2;
export const ENTRY = 'lib/main.js';

const MARKER = /\/\/ dsh-tray-restart v(\d+)/u;
const TRAY_CLASS = 'var DesktopTray = class {';
const TRAY_CREATE = 'new DesktopTray({';

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

function desktopResources() {
  const candidates = [];
  if (typeof process.resourcesPath === 'string' && process.resourcesPath !== '') {
    candidates.push(process.resourcesPath);
  }
  const install = process.env.DSH_INSTALL_DIR;
  if (typeof install === 'string' && install !== '') {
    const match = /^(.*?[\\/]resources)(?:[\\/]|$)/iu.exec(install);
    if (match !== null) candidates.push(match[1]);
  }
  if (typeof process.execPath === 'string' && process.execPath !== '') {
    candidates.push(path.join(path.dirname(process.execPath), 'resources'));
  }
  const desktopNode = process.env.DSH_DESKTOP_NODE_EXECUTABLE;
  if (typeof desktopNode === 'string' && desktopNode !== '') {
    candidates.push(path.join(path.dirname(desktopNode), 'resources'));
  }
  return candidates;
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/**
 * Where this install keeps the desktop shell code. A shipped install packs it into `app.asar`;
 * unpackers such as the purge bundle explode that archive into `resources\app`, and Electron then
 * loads `app\lib\main.js` directly. Both layouts carry the same main-process code.
 */
export function shellTarget() {
  if (process.platform !== 'win32') return undefined;
  for (const resources of desktopResources()) {
    // Electron prefers a packed archive over an unpacked directory of the same name.
    const asar = path.join(resources, 'app.asar');
    if (isFile(asar)) return { mode: 'asar', path: asar };
    const main = path.join(resources, 'app', 'lib', 'main.js');
    if (isFile(main)) return { mode: 'file', path: main };
  }
  return undefined;
}

/** The shell target named by an explicit option, or the packaged Desktop shell. */
function resolveTarget({ asarPath, mainPath } = {}) {
  if (asarPath !== undefined) return { mode: 'asar', path: asarPath };
  if (mainPath !== undefined) return { mode: 'file', path: mainPath };
  return shellTarget();
}

/** Diagnostics recorded when the packaged shell cannot be located. */
function detectionDiagnostics() {
  return {
    platform: process.platform,
    resourcesPath: process.resourcesPath,
    execPath: process.execPath,
    installDir: process.env.DSH_INSTALL_DIR,
    desktopNode: process.env.DSH_DESKTOP_NODE_EXECUTABLE,
    cwd: process.cwd(),
    candidates: desktopResources().map((resources) => {
      const asar = path.join(resources, 'app.asar');
      const main = path.join(resources, 'app', 'lib', 'main.js');
      return { asar, asarExists: isFile(asar), main, mainExists: isFile(main) };
    }),
  };
}

export function dataDirectory() {
  const home = (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== '')
    ? process.env.DSH_HOME
    : path.join(os.homedir(), '.dsh');
  return path.join(home, 'tray-restart');
}

function statusFile() {
  return path.join(dataDirectory(), 'status.json');
}

function backupFile() {
  return path.join(dataDirectory(), 'backup.json');
}

function backupEntryFile() {
  return path.join(dataDirectory(), 'lib-main.original.bin');
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * The backup written before the patch, but only when it is the backup of the entry currently
 * installed: `patchedHash` is the hash of what the archive holds now. That proves the installed
 * patch is ours and that rebuilding from `original` reproduces it byte for byte.
 */
function readBackupFor(patchedHash) {
  const meta = readJson(backupFile());
  if (meta === undefined || meta.patchedSha256 !== patchedHash) return undefined;
  try {
    const original = fs.readFileSync(backupEntryFile());
    if (sha256(original) !== meta.entrySha256) return undefined;
    return { meta, original };
  } catch {
    return undefined;
  }
}

function recordStatus(value) {
  try {
    writeJson(statusFile(), { updatedAt: new Date().toISOString(), ...value });
  } catch {
    // Status reporting is diagnostic only; never fail the patch because of it.
  }
}

/**
 * The whole reason an unpacked shell exists is that someone extracted the archive, so a plain file
 * is patched as plain text: no fixed entry size, no archive header, no integrity block.
 */
function readShellText(file) {
  const buffer = fs.readFileSync(file);
  const text = buffer.toString('utf8');
  if (Buffer.from(text, 'utf8').compare(buffer) !== 0) throw new Error(`${file} is not valid UTF-8`);
  return { buffer, text };
}

/** Version of the unpacked shell that owns `file`, when its manifest is readable. */
function readFileVersion(file) {
  try {
    const appDir = path.dirname(path.dirname(file));
    return JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version;
  } catch {
    return undefined;
  }
}

/**
 * Replace an unpacked shell file. A rename is atomic, but a running shell can hold `main.js` open
 * on Windows, so the fallback rewrites it in place; the caller verifies and rolls back on mismatch.
 */
function writeShellText(file, text) {
  const buffer = Buffer.from(text, 'utf8');
  const temp = `${file}.dsh-tray-restart.tmp`;
  fs.writeFileSync(temp, buffer);
  try {
    fs.renameSync(temp, file);
  } catch {
    fs.writeFileSync(file, buffer);
  } finally {
    try {
      fs.unlinkSync(temp);
    } catch {
      // Best effort: a leftover temp file next to the shell is harmless.
    }
  }
}

/** Read the archive header without touching any entry bytes. */
function openAsar(file) {
  const fd = fs.openSync(file, 'r+');
  const size = fs.fstatSync(fd).size;
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  const headerPayloadSize = head.readUInt32LE(4);
  const headerJsonLength = head.readUInt32LE(12);
  const headerStart = 16;
  const dataStart = 8 + headerPayloadSize;
  const headerBuffer = Buffer.alloc(headerJsonLength);
  fs.readSync(fd, headerBuffer, 0, headerJsonLength, headerStart);
  const headerText = headerBuffer.toString('utf8');
  const header = JSON.parse(headerText);
  return { fd, size, dataStart, headerStart, headerText, header };
}

function closeAsar(asar) {
  try {
    fs.closeSync(asar.fd);
  } catch {
    // Already closed.
  }
}

function entryOf(header, name = ENTRY) {
  const entry = name.split('/').reduce((node, part) => node?.files?.[part], header);
  if (entry === undefined || entry.files !== undefined) throw new Error(`archive has no file entry ${name}`);
  if (entry.integrity?.algorithm !== 'SHA256' || !Array.isArray(entry.integrity.blocks)) {
    throw new Error(`entry ${name} has no SHA-256 integrity record`);
  }
  if (entry.integrity.blocks.length !== 1) throw new Error(`entry ${name} spans multiple integrity blocks`);
  return entry;
}

function readEntryBuffer(asar, entry) {
  const buffer = Buffer.alloc(entry.size);
  fs.readSync(asar.fd, buffer, 0, entry.size, asar.dataStart + Number(entry.offset));
  return buffer;
}

function readArchiveVersion(asar) {
  try {
    const entry = entryOf(asar.header, 'package.json');
    return JSON.parse(readEntryBuffer(asar, entry).toString('utf8')).version;
  } catch {
    return undefined;
  }
}

/** Header text with this entry's size and integrity values replaced; byte length is preserved. */
function rewriteHeader(headerText, entry, nextSize, nextHash, nextBlock) {
  const anchor = `"size":${entry.size},"offset":"${entry.offset}"`;
  if (countOf(headerText, anchor) !== 1) throw new Error('archive header size anchor is not unique');
  let text = headerText.replace(anchor, `"size":${nextSize},"offset":"${entry.offset}"`);

  const hashAnchor = `"hash":"${entry.integrity.hash}"`;
  if (countOf(text, hashAnchor) !== 1) throw new Error('archive header hash anchor is not unique');
  text = text.replace(hashAnchor, `"hash":"${nextHash}"`);

  const blockAnchor = `"${entry.integrity.blocks[0]}"`;
  if (countOf(text, blockAnchor) !== 1) throw new Error('archive header block anchor is not unique');
  text = text.replace(blockAnchor, `"${nextBlock}"`);

  if (text.length !== headerText.length) throw new Error('rewritten header changed byte length');
  const parsed = JSON.parse(text);
  const next = entryOf(parsed, ENTRY);
  if (next.size !== nextSize || next.integrity.hash !== nextHash || next.integrity.blocks[0] !== nextBlock) {
    throw new Error('rewritten header failed validation');
  }
  return text;
}

/** Syntax-check the patched bundle before it replaces the shipped one. */
function validateSyntax(code) {
  const strip = nodeModule.stripTypeScriptTypes;
  if (typeof strip !== 'function') return { checked: false };
  // node:module raises an ExperimentalWarning on first use; keep Host logs clean for this call.
  const emitWarning = process.emitWarning;
  process.emitWarning = () => {};
  try {
    strip(code, { mode: 'strip' });
  } finally {
    process.emitWarning = emitWarning;
  }
  return { checked: true };
}

/**
 * Fit the patched bundle into the archive entry by dropping generated bundler region markers
 * (`//#region` / `//#endregion`). They are comments only; the code is unchanged.
 */
function fitToCapacity(text, capacity, log = () => {}) {
  let bytes = Buffer.byteLength(text);
  if (bytes <= capacity) return text;

  const marker = /^\/\/#(?:region|endregion).*$\n?/gmu;
  const matches = [...text.matchAll(marker)];
  const removals = [];
  for (let index = matches.length - 1; index >= 0 && bytes > capacity; index -= 1) {
    const match = matches[index];
    removals.push({ start: match.index, end: match.index + match[0].length });
    bytes -= Buffer.byteLength(match[0]);
  }
  removals.sort((left, right) => right.start - left.start);
  let fitted = text;
  for (const removal of removals) fitted = fitted.slice(0, removal.start) + fitted.slice(removal.end);
  log(`dropped ${removals.length} bundler region markers to fit the archive entry`);
  if (Buffer.byteLength(fitted) > capacity) {
    throw new Error(`patcher needs ${Buffer.byteLength(fitted)} bytes but the archive entry holds ${capacity}`);
  }
  return fitted;
}

function padToDigitWidth(text, capacity, log = () => {}) {
  let bytes = Buffer.byteLength(text);
  if (String(bytes).length === String(capacity).length) return text;
  const target = 10 ** (String(capacity).length - 1);
  if (bytes >= target) throw new Error('patched entry cannot keep the header byte length');
  log(`padded ${target - bytes} trailing spaces to keep the header byte length`);
  return text + ' '.repeat(target - bytes);
}

const RESTART_PROPERTY = (indent) => `${indent}restart: () => {\n`
  + `${indent}\tif (quitting) return;\n`
  + `${indent}\tapp.relaunch();\n`
  + `${indent}\tquitWithoutConfirmation();\n`
  + `${indent}},`;

/**
 * Restart entry. The label names the product like the shipped entries do
 * ("Open DeepSeek Harness" / "Quit DeepSeek Harness") and is resolved from the locale table at
 * menu build time, so a language change relabels the tray without a restart.
 */
const RESTART_ITEM = (indent) => `${indent}{\n`
  + `${indent}\t// dsh-tray-restart v${PATCH_VERSION}: injected restart entry\n`
  + `${indent}\tlabel: (() => {\n`
  + `${indent}\t\tconst labels = ${JSON.stringify(RESTART_LABELS)};\n`
  + `${indent}\t\tconst id = String(this.options.locale?.().id ?? "en").toLowerCase().split("-")[0];\n`
  + `${indent}\t\treturn labels[id] ?? labels.en;\n`
  + `${indent}\t})(),\n`
  + `${indent}\tclick: () => {\n`
  + `${indent}\t\tthis.options.restart();\n`
  + `${indent}\t}\n`
  + `${indent}},\n`
  + `${indent}{ type: "separator" },`;

/**
 * Inject the restart entry, its separator, and the restart action into the tray implementation.
 * Anchors are the shipped shell's own tray code, so a changed shell fails here instead of
 * producing a malformed menu.
 * @returns `{ action: 'patched' | 'already-patched' | 'native', text }`
 */
export function transformShellMain(text) {
  const marker = MARKER.exec(text);
  if (marker !== null) return { action: 'already-patched', version: Number(marker[1]), text };
  if (!text.includes('quitWithoutConfirmation') || !text.includes('let quitting')) {
    return { action: 'unsupported' };
  }

  const classIndex = text.indexOf(TRAY_CLASS);
  if (classIndex < 0) return { action: 'unsupported' };
  const classEnd = text.indexOf('\n};', classIndex);
  if (classEnd < 0) return { action: 'unsupported' };
  const classBlock = text.slice(classIndex, classEnd);
  if (classBlock.includes('this.options.restart();')) return { action: 'native' };

  const menuMatch = /(\n([\t ]+)\{\n[\t ]*label: messages\.quitApplication,\n[\t ]*click: \(\) => \{\n[\t ]*this\.options\.quit\(\);\n[\t ]*\}\n[\t ]*\}\n?)/u.exec(classBlock);
  if (menuMatch === null) return { action: 'unsupported' };
  const menuIndent = menuMatch[2];
  const withMenu = text.slice(0, classIndex + menuMatch.index)
    + `\n${RESTART_ITEM(menuIndent)}`
    + text.slice(classIndex + menuMatch.index);

  const createIndex = withMenu.indexOf(TRAY_CREATE);
  if (createIndex < 0) return { action: 'unsupported' };
  const createWindow = withMenu.slice(createIndex, createIndex + 4000);
  const quitMatch = /(\n([\t ]+)quit: \(\) => \{\n[\t ]*app\.quit\(\);\n[\t ]*\})/u.exec(createWindow);
  if (quitMatch === null) return { action: 'unsupported' };
  const quitIndent = quitMatch[2];
  if (createWindow.includes('restart:')) return { action: 'native' };
  const patched = withMenu.slice(0, createIndex + quitMatch.index)
    + `\n${RESTART_PROPERTY(quitIndent)}`
    + withMenu.slice(createIndex + quitMatch.index);

  return { action: 'patched', text: patched };
}

/** Inject the restart entry and fit the result into the archive entry. */
export function buildPatchedBundle(text, capacity, log = () => {}) {
  const transformed = transformShellMain(text);
  if (transformed.action !== 'patched') return transformed;
  let patchedText = fitToCapacity(transformed.text, capacity, log);
  patchedText = padToDigitWidth(patchedText, capacity, log);
  return { action: 'patched', text: patchedText };
}

/** Compute the current patch state without writing anything. */
export function inspectStatus(options = {}) {
  const target = resolveTarget(options);
  if (target === undefined) {
    return {
      state: 'unavailable',
      reason: 'no packaged DSH Desktop shell found (neither app.asar nor app/lib/main.js)',
      detection: detectionDiagnostics(),
    };
  }
  return target.mode === 'file' ? inspectShellFile(target.path) : inspectShellAsar(target.path);
}

function inspectShellFile(file) {
  try {
    const { buffer, text } = readShellText(file);
    const hash = sha256(buffer);
    const marker = MARKER.exec(text);
    const backup = marker === null ? undefined : readBackupFor(hash);
    let labelsCurrent;
    if (backup !== undefined) {
      try {
        const rebuilt = transformShellMain(backup.original.toString('utf8'));
        labelsCurrent = rebuilt.action === 'patched' && rebuilt.text === text;
      } catch {
        labelsCurrent = false;
      }
    }
    return {
      state: marker === null ? 'unpatched' : Number(marker[1]) >= PATCH_VERSION ? 'patched' : 'patched-older',
      mode: 'file',
      version: marker === null ? undefined : Number(marker[1]),
      labelsCurrent,
      mainPath: file,
      entrySize: buffer.length,
      entrySha256: hash,
      dshVersion: readFileVersion(file),
      backup: readJson(backupFile()),
      dataDirectory: dataDirectory(),
    };
  } catch (error) {
    return { state: 'error', reason: error instanceof Error ? error.message : String(error), mode: 'file', mainPath: file };
  }
}

function inspectShellAsar(target) {
  let asar;
  try {
    asar = openAsar(target);
    const entry = entryOf(asar.header);
    const content = readEntryBuffer(asar, entry);
    const hash = sha256(content);
    const text = content.toString('utf8');
    const marker = MARKER.exec(text);
    const backup = marker === null ? undefined : readBackupFor(hash);
    let labelsCurrent;
    if (backup !== undefined) {
      try {
        const rebuilt = buildPatchedBundle(backup.original.toString('utf8'), entry.size);
        labelsCurrent = rebuilt.action === 'patched' && rebuilt.text === text;
      } catch {
        labelsCurrent = false;
      }
    }
    return {
      state: marker === null ? 'unpatched' : Number(marker[1]) >= PATCH_VERSION ? 'patched' : 'patched-older',
      mode: 'asar',
      version: marker === null ? undefined : Number(marker[1]),
      labelsCurrent,
      asarPath: target,
      entrySize: entry.size,
      entrySha256: hash,
      integrityMatches: hash === entry.integrity.hash,
      dshVersion: readArchiveVersion(asar),
      backup: readJson(backupFile()),
      dataDirectory: dataDirectory(),
    };
  } catch (error) {
    return { state: 'error', reason: error instanceof Error ? error.message : String(error), mode: 'asar', asarPath: target };
  } finally {
    if (asar !== undefined) closeAsar(asar);
  }
}

/**
 * Patch the desktop shell when needed, in whichever layout this install uses.
 *
 * A patched shell is rebuilt from the backup whenever the installed patch is not byte-identical to
 * what this version would write, so an edited label table or a new PATCH_VERSION takes effect
 * without restoring first. A shell patched by something else is left alone.
 *
 * @param options.asarPath - explicit packed shell archive.
 * @param options.mainPath - explicit unpacked shell main file.
 * @param options.dryRun - compute the patch without writing.
 * @param options.log - diagnostic sink.
 */
export function applyPatch(options = {}) {
  const { dryRun = false, log = () => {} } = options;
  const target = resolveTarget(options);
  if (target === undefined) {
    const result = {
      state: 'unavailable',
      reason: 'no packaged DSH Desktop shell found (neither app.asar nor app/lib/main.js)',
      detection: detectionDiagnostics(),
    };
    if (!dryRun) recordStatus(result);
    return result;
  }
  return target.mode === 'file'
    ? applyShellFile(target.path, dryRun, log)
    : applyShellAsar(target.path, dryRun, log);
}

/** Patch an unpacked shell file as plain text; the injected code can grow the file freely. */
function applyShellFile(file, dryRun, log) {
  try {
    const { buffer, text } = readShellText(file);
    const currentHash = sha256(buffer);
    const marker = MARKER.exec(text);
    let baseText = text;
    let installedVersion;
    let createdAt;

    if (marker !== null) {
      installedVersion = Number(marker[1]);
      const backup = readBackupFor(currentHash);
      if (backup === undefined) {
        const stale = installedVersion < PATCH_VERSION;
        const result = {
          state: stale ? 'patched-stale' : 'already-patched',
          reason: stale
            ? `shell carries patch v${installedVersion} but no matching backup to rebuild it`
            : 'the installed shell already carries this tray patch',
          mode: 'file',
          mainPath: file,
          entrySize: buffer.length,
          dshVersion: readFileVersion(file),
        };
        if (!dryRun) recordStatus(result);
        return result;
      }
      baseText = backup.original.toString('utf8');
      createdAt = backup.meta.createdAt;
      log(installedVersion < PATCH_VERSION
        ? `upgrading tray patch v${installedVersion} to v${PATCH_VERSION}`
        : 'comparing the installed tray patch with the current label table');
    }

    const transformed = transformShellMain(baseText);
    if (transformed.action === 'native') {
      const result = { state: 'native', mode: 'file', mainPath: file, entrySize: buffer.length };
      if (!dryRun) recordStatus(result);
      return result;
    }
    if (transformed.action === 'unsupported') {
      const result = {
        state: 'unsupported',
        reason: 'desktop shell tray code changed; patch anchors no longer match',
        mode: 'file',
        mainPath: file,
        dshVersion: readFileVersion(file),
      };
      if (!dryRun) recordStatus(result);
      return result;
    }
    if (transformed.action !== 'patched') {
      const result = { state: transformed.action, mode: 'file', mainPath: file };
      if (!dryRun) recordStatus(result);
      return result;
    }

    const patchedText = transformed.text;
    if (installedVersion !== undefined && patchedText === text) {
      const result = { state: 'already-patched', mode: 'file', mainPath: file, entrySize: buffer.length, dshVersion: readFileVersion(file) };
      if (!dryRun) recordStatus(result);
      return result;
    }
    if (installedVersion !== undefined) log('the installed tray patch differs from the current labels; rebuilding it');

    const syntax = validateSyntax(patchedText);
    if (!syntax.checked) log('syntax validation unavailable on this runtime; skipped');
    const patched = Buffer.from(patchedText, 'utf8');
    const nextHash = sha256(patched);
    const baseBytes = Buffer.from(baseText, 'utf8');

    const result = {
      state: installedVersion === undefined ? 'patched' : 'updated',
      mode: 'file',
      mainPath: file,
      entrySize: patched.length,
      dshVersion: readFileVersion(file),
      restartRequired: true,
      dataDirectory: dataDirectory(),
    };
    if (dryRun) return result;

    writeJson(backupFile(), {
      version: PATCH_VERSION,
      mode: 'file',
      target: file,
      entrySize: baseBytes.length,
      entrySha256: sha256(baseBytes),
      patchedSize: patched.length,
      patchedSha256: nextHash,
      dshVersion: result.dshVersion,
      createdAt: createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    if (installedVersion === undefined) {
      fs.writeFileSync(backupEntryFile(), baseBytes);
      log(`backed up the original ${ENTRY} (${baseBytes.length} bytes)`);
    }

    writeShellText(file, patchedText);
    const check = readShellText(file);
    if (sha256(check.buffer) !== nextHash) {
      writeShellText(file, baseBytes.toString('utf8'));
      throw new Error('post-write verification failed; the original file was restored');
    }
    recordStatus(result);
    return result;
  } catch (error) {
    const result = {
      state: 'error',
      reason: error instanceof Error ? error.message : String(error),
      mode: 'file',
      mainPath: file,
    };
    if (!dryRun) recordStatus(result);
    return result;
  }
}

/** Patch the shell archive in place: keep the entry offset, shrink the entry, rewrite its header. */
function applyShellAsar(target, dryRun, log) {
  let asar;
  try {
    asar = openAsar(target);
    const entry = entryOf(asar.header);
    const original = readEntryBuffer(asar, entry);
    const originalHash = sha256(original);
    if (entry.integrity.hash !== originalHash) {
      throw new Error(`archive entry ${ENTRY} does not match its recorded integrity hash`);
    }
    const version = readArchiveVersion(asar);
    const text = original.toString('utf8');
    if (Buffer.from(text, 'utf8').compare(original) !== 0) throw new Error(`${ENTRY} is not valid UTF-8`);

    const marker = MARKER.exec(text);
    let baseText = text;
    let installedVersion;
    let createdAt;
    if (marker !== null) {
      installedVersion = Number(marker[1]);
      const backup = readBackupFor(originalHash);
      if (backup === undefined) {
        const stale = installedVersion < PATCH_VERSION;
        const result = {
          state: stale ? 'patched-stale' : 'already-patched',
          reason: stale
            ? `shell carries patch v${installedVersion} but no matching backup to rebuild it`
            : 'the installed shell already carries this tray patch',
          asarPath: target,
          entrySize: entry.size,
          dshVersion: version,
        };
        if (!dryRun) recordStatus(result);
        return result;
      }
      baseText = backup.original.toString('utf8');
      createdAt = backup.meta.createdAt;
      log(installedVersion < PATCH_VERSION
        ? `upgrading tray patch v${installedVersion} to v${PATCH_VERSION}`
        : 'comparing the installed tray patch with the current label table');
    }

    const transformed = buildPatchedBundle(baseText, entry.size, log);
    if (transformed.action === 'native') {
      const result = { state: 'native', asarPath: target, entrySize: entry.size, dshVersion: version };
      if (!dryRun) recordStatus(result);
      return result;
    }
    if (transformed.action === 'unsupported') {
      const result = {
        state: 'unsupported',
        reason: 'desktop shell tray code changed; patch anchors no longer match',
        asarPath: target,
        dshVersion: version,
      };
      if (!dryRun) recordStatus(result);
      return result;
    }
    if (transformed.action !== 'patched') {
      const result = { state: transformed.action, asarPath: target, dshVersion: version };
      if (!dryRun) recordStatus(result);
      return result;
    }

    const patchedText = transformed.text;
    if (installedVersion !== undefined && patchedText === text) {
      const result = { state: 'already-patched', asarPath: target, entrySize: entry.size, dshVersion: version };
      if (!dryRun) recordStatus(result);
      return result;
    }
    if (installedVersion !== undefined) log('the installed tray patch differs from the current labels; rebuilding it');

    const patched = Buffer.from(patchedText, 'utf8');
    if (patched.length > entry.size) throw new Error('patched entry is larger than the archive entry');

    const syntax = validateSyntax(patchedText);
    if (!syntax.checked) log('syntax validation unavailable on this runtime; skipped');
    const nextHash = sha256(patched);
    const headerText = rewriteHeader(asar.headerText, entry, patched.length, nextHash, nextHash);

    const baseBytes = Buffer.from(baseText, 'utf8');
    const result = {
      state: installedVersion === undefined ? 'patched' : 'updated',
      asarPath: target,
      entrySize: patched.length,
      dshVersion: version,
      restartRequired: true,
      dataDirectory: dataDirectory(),
    };
    if (dryRun) return result;

    writeJson(backupFile(), {
      version: PATCH_VERSION,
      asarPath: target,
      entrySize: baseBytes.length,
      entrySha256: sha256(baseBytes),
      patchedSize: patched.length,
      patchedSha256: nextHash,
      dshVersion: version,
      createdAt: createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    if (installedVersion === undefined) {
      fs.writeFileSync(backupEntryFile(), baseBytes);
      log(`backed up the original ${ENTRY} (${baseBytes.length} bytes)`);
    }

    fs.writeSync(asar.fd, patched, 0, patched.length, asar.dataStart + Number(entry.offset));
    fs.writeSync(asar.fd, Buffer.from(headerText, 'utf8'), 0, Buffer.byteLength(headerText), asar.headerStart);
    fs.fsyncSync(asar.fd);

    const check = openAsar(target);
    try {
      const checkEntry = entryOf(check.header);
      const stored = readEntryBuffer(check, checkEntry);
      if (stored.length !== patched.length || sha256(stored) !== nextHash) {
        throw new Error('post-write verification failed');
      }
    } finally {
      closeAsar(check);
    }
    recordStatus(result);
    return result;
  } catch (error) {
    const result = {
      state: 'error',
      reason: error instanceof Error ? error.message : String(error),
      asarPath: target,
    };
    if (!dryRun) recordStatus(result);
    return result;
  } finally {
    if (asar !== undefined) closeAsar(asar);
  }
}

/**
 * Put the shipped shell back, whichever layout it uses. Safe to call when nothing is patched.
 * Called when the plugin unloads, so disabling it returns the stock tray menu on the next start.
 */
export function restorePatch(options = {}) {
  const { log = () => {} } = options;
  const target = resolveTarget(options);
  if (target === undefined) return { state: 'unavailable' };
  const meta = readJson(backupFile());
  if (meta === undefined || !fs.existsSync(backupEntryFile())) {
    return { state: 'no-backup', reason: 'no patcher backup found' };
  }
  const original = fs.readFileSync(backupEntryFile());
  if (sha256(original) !== meta.entrySha256) return { state: 'error', reason: 'backup file is corrupt' };
  return target.mode === 'file'
    ? restoreShellFile(target.path, meta, original, log)
    : restoreShellAsar(target.path, meta, original, log);
}

function restoreShellFile(file, meta, original, log) {
  try {
    const { buffer, text } = readShellText(file);
    if (!MARKER.test(text)) return { state: 'not-patched', mode: 'file', mainPath: file };
    if (sha256(buffer) !== meta.patchedSha256) {
      return {
        state: 'stale-backup',
        reason: 'the installed shell is not the patched build this backup belongs to; refusing to restore',
        mode: 'file',
        mainPath: file,
      };
    }
    writeShellText(file, original.toString('utf8'));
    if (sha256(readShellText(file).buffer) !== meta.entrySha256) {
      throw new Error('post-restore verification failed');
    }
    log(`restored the original ${ENTRY} (${original.length} bytes)`);
    const result = { state: 'restored', mode: 'file', mainPath: file, restartRequired: true };
    recordStatus(result);
    return result;
  } catch (error) {
    const result = {
      state: 'error',
      reason: error instanceof Error ? error.message : String(error),
      mode: 'file',
      mainPath: file,
    };
    recordStatus(result);
    return result;
  }
}

function restoreShellAsar(target, backup, original, log) {
  let asar;
  try {
    asar = openAsar(target);
    const entry = entryOf(asar.header);
    const current = readEntryBuffer(asar, entry);
    if (!MARKER.test(current.toString('utf8'))) {
      return { state: 'not-patched', asarPath: target };
    }
    if (sha256(current) !== backup.patchedSha256) {
      return {
        state: 'stale-backup',
        reason: 'the installed shell is not the patched build this backup belongs to; refusing to restore',
        asarPath: target,
      };
    }
    const originalHash = sha256(original);
    const headerText = rewriteHeader(asar.headerText, entry, original.length, originalHash, originalHash);
    fs.writeSync(asar.fd, original, 0, original.length, asar.dataStart + Number(entry.offset));
    fs.writeSync(asar.fd, Buffer.from(headerText, 'utf8'), 0, Buffer.byteLength(headerText), asar.headerStart);
    fs.fsyncSync(asar.fd);
    log(`restored the original ${ENTRY} (${original.length} bytes)`);

    const result = { state: 'restored', asarPath: target, restartRequired: true };
    recordStatus(result);
    return result;
  } catch (error) {
    return { state: 'error', reason: error instanceof Error ? error.message : String(error), asarPath: target };
  } finally {
    if (asar !== undefined) closeAsar(asar);
  }
}
