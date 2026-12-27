import { MutableRefObject, useEffect, useRef, useState } from 'react';
import { isServer, track, Uncommitted, untrack } from '../../core/reclaim';
import { nextOrder } from '../../core/subscribe';
import useCommitEffect from './useCommitEffect';

// false：已订阅；cleanup：effect 的 cleanup 之后；uncommitted：一直没有提交，订阅已经被回收（或者在服务端，没有订阅）
export type Detached = false | 'cleanup' | 'uncommitted';

export const useDetachedRef = () => useRef<Detached>(isServer ? 'uncommitted' : false);

// 恢复订阅时使用的顺序。没有 window 的环境首次渲染时不会订阅，所以在渲染时就要占用序号
export const useOrderRef = () => {
  const [order] = useState(nextOrder);
  return useRef(order);
};

/**
 * 渲染时订阅的组件，需要先登记，一直没有提交则回收。
 * 必须在订阅之前调用：渲染可能会在订阅之后中断（Suspense、抛错），走不到后面的代码
 * @param detachedRef 由 useDetachedRef 创建
 * @param detach 解除订阅。首次渲染时就会保存，只能通过 ref 读取数据，不能依赖后面才声明的变量
 */
export const useReclaim = (detachedRef: MutableRefObject<Detached>, detach: () => void) => {
  const committedRef = useRef(false);
  const uncommittedRef = useRef<Uncommitted>();
  if (!committedRef.current && !detachedRef.current) {
    if (uncommittedRef.current) {
      uncommittedRef.current.time = Date.now();
    } else {
      uncommittedRef.current = {
        time: Date.now(),
        reclaim: () => {
          detachedRef.current = 'uncommitted';
          detach();
        },
      };
      track(uncommittedRef.current);
    }
  }
  // useEffect 可能会延后执行，在那之前就需要取消登记
  useCommitEffect(() => {
    committedRef.current = true;
    if (uncommittedRef.current) untrack(uncommittedRef.current);
  }, []);
};

/**
 * React 可能会在组件没有真正卸载时执行 effect 的 cleanup，之后再重新执行 effect（比如 StrictMode、Activity、Fast Refresh）。
 * 在 cleanup 中解除的订阅（或者一直没有提交而被回收的），需要在 effect 重新执行时恢复。
 * @param detachedRef 由 useDetachedRef 创建。不为 false 时，渲染中不应该再新增订阅，否则组件如果直接被销毁，订阅会无法清理
 * @param onDetach 解除订阅时执行
 * @param onReattach 需要恢复订阅时执行，参数是恢复之前的状态
 */
const useReattach = (detachedRef: MutableRefObject<Detached>, onDetach: () => void, onReattach: (from: Detached) => void) => {
  const handlersRef = useRef({ onDetach, onReattach });
  handlersRef.current = { onDetach, onReattach };

  const reattach = () => {
    const from = detachedRef.current;
    if (!from) return;
    detachedRef.current = false;
    handlersRef.current.onReattach(from);
  };

  // 提交后立即恢复。useEffect 可能会延后执行，这之间的更新不能及时显示
  useCommitEffect(reattach, []);

  useEffect(() => {
    // Fast Refresh 时，cleanup 在上面的 effect 之后执行，需要在这里恢复
    reattach();
    // 只能放在 useEffect 的 cleanup 中：Suspense 重新挂起时会执行 useLayoutEffect 的 cleanup，但组件仍然需要响应更新
    return () => {
      detachedRef.current = 'cleanup';
      handlersRef.current.onDetach();
    };
  }, []);
}

export default useReattach;
