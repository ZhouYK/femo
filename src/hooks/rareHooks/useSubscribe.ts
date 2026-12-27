import { useRef } from 'react';
import { Callback, FemoModel, UnsubCallback } from '../../../index';
import subscribe, { callbackCount, withOrder } from '../../core/subscribe';
import useReattach, { useDetachedRef, useReclaim } from '../internalHooks/useReattach';

const useSubscribe = (models: FemoModel<any>[], callback: Callback, callWhenSub = true) => {
  const detachedRef = useDetachedRef();
  const unsubRef = useRef<UnsubCallback>();
  const orderRef = useRef(0);
  // 解除订阅时的值，用于判断恢复时是否有变更
  const statesRef = useRef<any[]>([]);
  // 和之前一致：始终使用首次渲染时的 models 和 callback
  const argsRef = useRef<[FemoModel<any>[], Callback]>();

  const detach = () => {
    const [ms] = argsRef.current as [FemoModel<any>[], Callback];
    statesRef.current = ms.map((m) => m());
    unsubRef.current?.();
  };
  useReclaim(detachedRef, detach);

  if (!argsRef.current) {
    argsRef.current = [models, callback];
    orderRef.current = callbackCount.num;
    unsubRef.current = subscribe(models, (...args: any[]) => { callback(...args); }, callWhenSub);
    // 服务端只执行一次回调，不保留订阅
    if (detachedRef.current) unsubRef.current();
  }

  useReattach(detachedRef, detach, () => {
    const [ms, cb] = argsRef.current as [FemoModel<any>[], Callback];
    withOrder(orderRef.current, () => {
      unsubRef.current = subscribe(ms, (...args: any[]) => { cb(...args); }, false);
    });
    // 期间的多次变更只通知最后的结果
    const states = ms.map((m) => m());
    if (states.some((s, i) => !Object.is(s, statesRef.current[i]))) cb(...states);
  });
}

export default useSubscribe;
