const FADE_MS = 480;
const STEP_MS = 60;

function bitmap(owner, width, height) {
  const canvas = owner.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d');
}

// Blend two tiny bitmaps into one visible canvas. Never animate the opacity
// of two screen-sized GPU layers or run a CSS blur over the phone viewport.
export function createMobileAmbient(canvas, appearance, onTransition) {
  const { width, height, ownerDocument } = canvas;
  const output = canvas.getContext('2d');
  const target = bitmap(ownerDocument, width, height);
  if (!output || !target) return null;
  const supportsFilter = 'filter' in target;
  // A very small intermediate image gives a soft gradient on older WebKit.
  const input = supportsFilter ? bitmap(ownerDocument, width, height) : bitmap(ownerDocument, 6, 4);
  const previous = bitmap(ownerDocument, width, height);
  if (!input || !previous) return null;
  let timer;
  let transition;

  function showTarget() {
    output.clearRect(0, 0, width, height);
    output.drawImage(target.canvas, 0, 0);
  }

  function stop() {
    clearTimeout(timer);
    if (transition) {
      onTransition?.({ start: transition.start, end: performance.now() });
      transition = null;
      showTarget();
    }
  }

  function draw(paint, displayWidth, animate) {
    input.clearRect(0, 0, input.canvas.width, input.canvas.height);
    paint(input, input.canvas.width, input.canvas.height);
    target.clearRect(0, 0, width, height);
    if (supportsFilter) {
      target.filter = `blur(${appearance.blur * width / displayWidth}px) ${appearance.color}`;
    }
    target.drawImage(input.canvas, 0, 0, width, height);
    clearTimeout(timer);
    transition = null;
    if (!animate) return showTarget();

    previous.clearRect(0, 0, width, height);
    previous.drawImage(canvas, 0, 0);
    const start = performance.now();
    transition = { start, end: start + FADE_MS };
    onTransition?.(transition);
    function blend() {
      const t = Math.min(1, (performance.now() - start) / FADE_MS);
      if (t >= 1) {
        transition = null;
        return showTarget();
      }
      const mix = t * t * (3 - 2 * t);
      output.save();
      output.clearRect(0, 0, width, height);
      output.globalAlpha = 1 - mix;
      output.drawImage(previous.canvas, 0, 0);
      output.globalCompositeOperation = 'lighter';
      output.globalAlpha = mix;
      output.drawImage(target.canvas, 0, 0);
      output.restore();
      timer = setTimeout(blend, STEP_MS);
    }
    timer = setTimeout(blend, STEP_MS);
  }

  return { draw, stop };
}
