/**
 * 服务端只渲染、不会挂载，渲染时的订阅没有机会解除。所以先登记，超时仍没有挂载的就解除。
 * 有的环境没有 window 但是会挂载组件（比如 Ink、react-test-renderer），挂载后取消登记。
 * 不在渲染结束时立即解除：异步更新完成后还需要执行 onChange、onUpdate，渲染中断（Suspense、抛错）时也没有机会解除
 */
export const isServer = typeof window === 'undefined';
export const serverReleaseConfig = { timeout: 10000 };

export interface Pending {
  time: number;
  unsubs: Set<() => void>;
}

export const pendingSet = new Set<Pending>();
let timer: ReturnType<typeof setTimeout> | null = null;

const schedule = (delay: number) => {
  timer = setTimeout(() => {
    timer = null;
    const now = Date.now();
    let next = Infinity;
    Array.from(pendingSet).forEach((item) => {
      const rest = item.time + serverReleaseConfig.timeout - now;
      if (rest > 0) {
        next = Math.min(next, rest);
        return;
      }
      pendingSet.delete(item);
      item.unsubs.forEach((unsub) => unsub());
    });
    if (pendingSet.size) schedule(next);
  }, delay);
  // 不阻止进程退出
  (timer as any).unref?.();
};

export const track = (item: Pending) => {
  pendingSet.add(item);
  if (timer === null) schedule(serverReleaseConfig.timeout);
};
