/**
 * 通用小工具。放这里的标准：与业务无关、被 2+ 个模块复用。
 */

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 并发执行原语：N 个 runner 从同步自增游标取项。原为 background 的 processChunk
 * 内联写法，抽出来给作业 pipeline 与轮换引擎共用。
 *
 * compare 与 ++ 之间无 await，天然原子，杜绝并发重复取项的竞态。
 * 单项异常不中断整体，结果按输入序返回，由调用方决定失败归因与日志。
 *
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<Array<{ok: true, value: R}|{ok: false, error: unknown}>>}
 */
export async function mapConcurrent(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;

  const runner = async () => {
    for (;;) {
      const idx = cursor < items.length ? cursor++ : -1;
      if (idx === -1) break;
      try {
        results[idx] = { ok: true, value: await fn(items[idx], idx) };
      } catch (error) {
        results[idx] = { ok: false, error };
      }
    }
  };

  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, runner));
  return results;
}
