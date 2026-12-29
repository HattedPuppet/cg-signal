// Presentation preferences are optional. Never use these for saves or pins.
export function preference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function savePreference(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Keep this tab's selection. */ }
}

export function installSourceManager(dialog, trigger, onOpen) {
  function close() {
    if (!dialog.open) return;
    dialog.close();
    document.body.classList.remove("source-manager-open");
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus({ preventScroll: true });
  }

  trigger.addEventListener("click", () => {
    dialog.showModal();
    document.body.classList.add("source-manager-open");
    trigger.setAttribute("aria-expanded", "true");
    onOpen();
  });
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("click", event => {
    if (event.target.closest("[data-close-source-manager]")) close();
  });
  dialog.addEventListener("keydown", event => {
    if (event.key !== "Tab" || event.ctrlKey || event.altKey || event.metaKey) return;
    // Both drawers rebuild their source controls while open.
    const controls = [...dialog.querySelectorAll("button, input, a[href]")]
      .filter(node => node.tabIndex >= 0 && !node.disabled && node.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (event.target !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  });
  return close;
}
