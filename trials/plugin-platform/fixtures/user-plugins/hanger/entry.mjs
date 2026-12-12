export function registerChat() {
  // Never settles: the chat SDK's hand-off guard times out. Per-SDK status is
  // recorded; the plugin module itself still loaded fine — the platform
  // records status only and does NOT roll the whole record to faulted (§7.5).
  return new Promise(() => {})
}
