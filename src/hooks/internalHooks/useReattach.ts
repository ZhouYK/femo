import { MutableRefObject, useEffect, useRef } from 'react';
import useCommitEffect from './useCommitEffect';

/**
 * React 可能会在组件没有真正卸载时执行 effect 的 cleanup，之后再重新执行 effect（比如 StrictMode、Activity、Fast Refresh）。
 * 在 cleanup 中解除的订阅，需要在 effect 重新执行时恢复。
 * @param detachedRef 是否处于 cleanup 之后、effect 重新执行之前。由调用方创建，此时不应该再新增订阅，否则组件如果直接被销毁，订阅会无法清理
 * @param onDetach cleanup 时执行
 * @param onReattach effect 重新执行时执行，首次挂载不会执行
 */
const useReattach = (detachedRef: MutableRefObject<boolean>, onDetach: () => void, onReattach: () => void) => {
  const onDetachRef = useRef(onDetach);
  onDetachRef.current = onDetach;

  const reattach = () => {
    if (!detachedRef.current) return;
    detachedRef.current = false;
    onReattach();
  };

  // 和首次订阅一样，在绘制前恢复
  useCommitEffect(reattach, []);

  useEffect(() => {
    // Fast Refresh 时，cleanup 在上面的 effect 之后执行，需要在这里恢复
    reattach();
    // 只能放在 useEffect 的 cleanup 中：Suspense 重新挂起时会执行 useLayoutEffect 的 cleanup，但组件仍然需要响应更新
    return () => {
      detachedRef.current = true;
      onDetachRef.current();
    };
  }, []);
}

export default useReattach;
