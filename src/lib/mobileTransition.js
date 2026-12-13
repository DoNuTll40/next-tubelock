import { flushSync } from 'react-dom';

// Local state can commit synchronously. Router navigations release the
// snapshot in the destination's layout effect, once its content is visible.
export function mobileTransition(direction, update, commit) {
  if (
    typeof document.startViewTransition !== 'function' ||
    !CSS.supports('selector(:active-view-transition-type(mobile-forward))') ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    update();
    return;
  }

  if (commit?.current) return;
  try {
    const transition = document.startViewTransition({
      types: [direction],
      update: () => {
        if (!commit) return flushSync(update);
        return new Promise((resolve) => {
          // Back can be cancelled, or the destination may redirect.
          const timeout = setTimeout(() => {
            transition.skipTransition();
            finish();
          }, 1800);
          function finish() {
            clearTimeout(timeout);
            if (commit.current === finish) commit.current = null;
            resolve();
          }
          commit.current = finish;
          transition.ready.catch(finish);
          update();
        });
      },
    });
  } catch {
    update();
  }
}
