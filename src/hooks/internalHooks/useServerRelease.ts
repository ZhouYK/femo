import { useEffect, useRef } from 'react';
import { isServer, Pending, pendingSet, track } from '../../core/serverRelease';

const noop = () => undefined;

const useRelease = () => {
  const pendingRef = useRef<Pending | undefined>(undefined);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    if (pendingRef.current) pendingSet.delete(pendingRef.current);
  }, []);
  return (unsub: () => void) => {
    if (mountedRef.current) return;
    if (!pendingRef.current) {
      pendingRef.current = { time: Date.now(), unsubs: new Set() };
      track(pendingRef.current);
    }
    pendingRef.current.unsubs.add(unsub);
  };
};

/**
 * 返回的函数用于登记渲染时的订阅，参数是解除订阅的函数。浏览器中什么都不做。
 * isServer 在运行期间不会变化，所以 hook 的数量是固定的
 */
const useServerRelease: () => (unsub: () => void) => void = isServer ? useRelease : () => noop;

export default useServerRelease;
