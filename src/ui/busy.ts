/**
 * Show a "working" overlay while running a slow (synchronous) solve. Waits for the overlay
 * to be painted before starting, since the solve blocks the main thread.
 */
export async function runBusy<T>(message: string, fn: () => T | Promise<T>): Promise<T> {
  const el = document.getElementById('busy')!;
  el.querySelector('.busy-text')!.textContent = message;
  el.hidden = false;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  try {
    return await fn();
  } finally {
    el.hidden = true;
  }
}
