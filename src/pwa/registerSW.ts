/**
 * Registers the service worker that makes the app installable and usable offline.
 *
 * Production builds only: in dev there is no sw.js and a cache would fight with HMR.
 * There is deliberately no `controllerchange` → reload: a new version must never
 * restart a page that may be playing audio next to a sleeping baby. Updates are
 * picked up on the next launch.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

  const register = (): void => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {
      // Not fatal: the app works without it (insecure context, private mode, blocked storage…).
    });
  };

  if (document.readyState === 'complete') {
    register();
  } else {
    window.addEventListener('load', register, { once: true });
  }
}
