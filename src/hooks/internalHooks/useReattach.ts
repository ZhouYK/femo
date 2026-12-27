import { MutableRefObject, useEffect, useRef } from 'react';

/**
 * React 可能会在组件没有真正卸载时执行 effect 的 cleanup，之后再重新执行 effect（比如 StrictMode、Activity、Fast Refresh）。
 * 在 cleanup 中解除的订阅，需要在 effect 重新执行时恢复。
 * @param detachedRef 是否处于 cleanup 之后、effect 重新执行之前。由调用方创建，方便在 render 中使用：此时不应该再新增订阅，否则组件如果直接被销毁，订阅会无法清理
 * @param onDetach cleanup 时执行
 * @param onReattach effect 重新执行时执行，首次挂载不会执行
 */
const useReattach = (detachedRef: MutableRefObject<boolean>, onDetach: () => void, onReattach: () => void) => {
  const handlersRef = useRef({ onDetach, onReattach });
  handlersRef.current = { onDetach, onReattach };

  useEffect(() => {
    if (detachedRef.current) {
      detachedRef.current = false;
      handlersRef.current.onReattach();
    }
    return () => {
      detachedRef.current = true;
      handlersRef.current.onDetach();
    };
  }, []);
}

export default useReattach;
