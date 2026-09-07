/** Bound headers AND body reads. Cancellation alone is not a settlement guarantee. */
export async function withRequestDeadline(work, { signal, timeoutMs, label = '请求' }) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('请求已取消', 'AbortError');
  const controller = new AbortController();
  let timer, onAbort;
  const deadline = new Promise((_, reject) => {
    const fail = reason => { controller.abort(reason); reject(reason); };
    onAbort = () => fail(signal.reason ?? new DOMException('请求已取消', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => fail(new DOMException(
      `${label} 超过 ${Math.round(timeoutMs / 1000)}s 未完成`, 'TimeoutError')), timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve().then(() => {
      if (controller.signal.aborted) throw controller.signal.reason;
      return work(controller.signal);
    }), deadline]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
