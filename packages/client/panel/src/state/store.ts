// A draw asked for while one is running is not nested (Preact doesn't support a render inside a render): it runs once more when the first is done.
// MAX_ROUNDS stops a part that keeps asking, so a loop shows as a stale panel, not a frozen page.
// The DOM is current as soon as `update()` returns, which callers that read it right after a step change rely on.
const MAX_ROUNDS = 10;

export function createView(draw: () => void) {
  let drawing = false;
  let again = false;
  /** Draws now, or once the draw that is running is done. */
  function update(): void {
    if (drawing) {
      again = true;
      return;
    }
    drawing = true;
    try {
      let rounds = 0;
      do {
        again = false;
        draw();
      } while (again && ++rounds < MAX_ROUNDS);
    } finally {
      drawing = false;
      again = false;
    }
  }
  return { update };
}
