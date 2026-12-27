/**
 * Tray label for the restart entry, one string per shipped Desktop dictionary.
 *
 * The shipped tray entries name the product ("Open DeepSeek Harness" / "Quit DeepSeek Harness"),
 * so this entry does too, and it follows each dictionary's own word order (Japanese and German put
 * the product first, the other six put the verb first).
 *
 * Keys are the dictionary keys the shell itself uses, which are the primary part of the resolved
 * desktop locale id: `zh-CN` is looked up as `zh`, `pt-BR` as `pt`. The label is resolved at menu
 * build time, so the tray follows a language change without a restart. A locale the shell adds
 * later falls back to `en`.
 *
 * ## Change the wording
 *
 * 1. Edit the string for your language below.
 * 2. Apply it to the installed archive (the plugin also does this on the next Host start, but the
 *    menu is built from the archive at startup, so the CLI gets you there in one run instead of two):
 *
 *    node tools/tray-restart.mjs apply      (run from the plugin root)
 *
 * 3. Restart DSH Desktop once (tray → 退出 → reopen). `status` reports `labelsCurrent: false`
 *    while the installed archive still carries older wording.
 *
 * Editing this table never breaks the patch: the generated menu entry only carries the strings, so
 * a changed label is a content change the patcher rebuilds from its own backup.
 */
export const RESTART_LABELS = Object.freeze({
  en: 'Restart DeepSeek Harness',
  zh: '重启 DeepSeek Harness',
  ja: 'DeepSeek Harness を再起動',
  es: 'Reiniciar DeepSeek Harness',
  fr: 'Redémarrer DeepSeek Harness',
  de: 'DeepSeek Harness neu starten',
  ru: 'Перезапустить DeepSeek Harness',
  pt: 'Reiniciar DeepSeek Harness',
});
