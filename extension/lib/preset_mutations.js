// All preset-library writers share one queue; failed writes never block the next edit.
let tail = Promise.resolve();
export function serializePresetMutation(fn) {
  const next = tail.then(fn);
  tail = next.catch(() => {});
  return next;
}
