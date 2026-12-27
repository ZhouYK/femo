/**
 * 渲染时就订阅了 model，但是渲染可能会被丢弃（Suspense、渲染抛错、并发渲染被打断），React 不会通知。
 * 所以先登记，组件提交后取消登记；超时仍没有提交的，解除它的订阅。
 * 被解除之后又提交了（比如首次就隐藏的 Activity），由 useReattach 恢复。
 */
export interface Uncommitted {
  time: number;
  reclaim: () => void;
}

export const reclaimConfig = { timeout: 10000 };

// 服务端不会提交，所以渲染时不订阅。
// 有的环境没有 window 但是会提交（比如 Ink、react-test-renderer），由 useReattach 在提交后订阅
export const isServer = typeof window === 'undefined';

export const uncommittedSet = new Set<Uncommitted>();
let timer: ReturnType<typeof setTimeout> | null = null;

const schedule = (delay: number) => {
  timer = setTimeout(() => {
    timer = null;
    const now = Date.now();
    let next = Infinity;
    Array.from(uncommittedSet).forEach((item) => {
      const rest = item.time + reclaimConfig.timeout - now;
      if (rest <= 0) {
        uncommittedSet.delete(item);
        item.reclaim();
      } else {
        next = Math.min(next, rest);
      }
    });
    if (uncommittedSet.size) schedule(next);
  }, delay);
};

export const track = (item: Uncommitted) => {
  uncommittedSet.add(item);
  if (timer === null) schedule(reclaimConfig.timeout);
};

export const untrack = (item: Uncommitted) => {
  uncommittedSet.delete(item);
  if (!uncommittedSet.size && timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
};
