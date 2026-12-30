export function disableBrowserFeatures(): void {

  window.addEventListener("contextmenu", (e) => {
    e.preventDefault();
  });

  window.addEventListener("dragstart", (e) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "IMG" || target.tagName === "A")) {
      e.preventDefault();
    }
  });

  window.addEventListener(
    "keydown",
    (e) => {
      const key = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      const shift = e.shiftKey;

      const isDevTools =
        e.key === "F12" ||
        (ctrl && shift && (key === "i" || key === "j" || key === "c"));
      const isReload = e.key === "F5";
      const isBrowserUtil =
        ctrl && (key === "u" || key === "p" || key === "s" || key === "g" || key === "f");
      const isZoom = ctrl && (key === "+" || key === "=" || key === "-" || key === "0");

      if (isDevTools || isReload || isBrowserUtil || isZoom) {
        e.preventDefault();
      }
    },
    { capture: true }
  );

  window.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    },
    { passive: false }
  );
}
