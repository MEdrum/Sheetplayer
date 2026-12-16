/** Only dismiss gestures that both start and end on the backdrop. */
export function dismissOnBackdrop(dialog: HTMLDialogElement, dismiss = () => dialog.close()) {
  let startedOutside = false;
  function outside(event: MouseEvent) {
    const rect = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom);
  }
  function start(event: PointerEvent) {
    startedOutside = outside(event);
  }
  function click(event: MouseEvent) {
    if (startedOutside && outside(event)) dismiss();
    startedOutside = false;
  }
  dialog.addEventListener("pointerdown", start);
  dialog.addEventListener("click", click);
  return { destroy() {
    dialog.removeEventListener("pointerdown", start);
    dialog.removeEventListener("click", click);
  } };
}
