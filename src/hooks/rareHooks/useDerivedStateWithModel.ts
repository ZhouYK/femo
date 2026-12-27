import { useCallback, useEffect, useRef, useState } from 'react';
import { defaultReducer } from '../../core/glue';
import runtimeVar from '../../core/runtimeVar';
import subscribe, { nextOrder, withOrder } from '../../core/subscribe';
import { currentSeq, getRecord } from '../../core/updateRecord';
import { Callback, FemoModel } from '../../../index';
import {isArray, isModel} from '../../tools';
import useCommitEffect from '../internalHooks/useCommitEffect';
import useReattach, { useDetachedRef, useOrderRef, useReclaim } from '../internalHooks/useReattach';

const useDerivedStateWithModel = <S = any>( model: FemoModel<S>, callback: (state: S) => S, deps: any[], callWhenInitial = true, keepSilent = false): [S] => {
  const modelRef = useRef<FemoModel<S>>();

  const noticeChangeRef = useRef<S>(model());

  const unsubCallbackRef = useRef<() => void>();
  const detachedRef = useDetachedRef();
  // cleanup 时（或者之后最近一次计算时）model 和依赖的值，用于 effect 重新执行时判断是否有变更
  const detachedDataRef = useRef<{ model: FemoModel<S>; state: S; seq: number; depStates: Map<FemoModel<any>, any>; }>();

  const keepSilentRef = useRef(keepSilent);
  keepSilentRef.current = keepSilent;

  const [, refresh] = useState({});
  const subscribeCallback = useCallback<Callback>((s) => {
    noticeChangeRef.current = s;

    // 与其他带有 model 监听的 hook 搭配使用时，那么自身则不刷新
    if (keepSilentRef.current) {
      return;
    }
    refresh({});
  }, []);

  const [map] = useState(() => new Map<FemoModel<any>, () => void>());
  // 当前渲染使用的依赖
  const depsRef = useRef(deps);
  const orderRef = useOrderRef();
  // 恢复订阅时依赖有变更，在下次渲染时计算。渲染是父组件先执行，能读到父组件最新的数据
  const staleRef = useRef(false);
  // 因为数据过期而跳过通知的次数。重新计算后的值可能没有变化，需要靠它来触发通知
  const skippedRef = useRef(0);

  const getDepStates = (ds: any[]) => {
    const models: FemoModel<any>[] = isArray(ds) ? ds.filter((d) => isModel(d)) : [];
    return new Map(models.map((d) => [d, d()]));
  };

  const recordDetachedData = (ds: any[]) => {
    const currentModel = modelRef.current as FemoModel<S>;
    detachedDataRef.current = {
      model: currentModel,
      state: currentModel(),
      seq: currentSeq(),
      depStates: getDepStates(ds),
    };
  };

  const detach = () => {
    recordDetachedData(depsRef.current);
    unsubCallbackRef.current?.();
    map.forEach((unsub) => unsub());
    map.clear();
  };
  useReclaim(detachedRef, detach);

  // 如果需要监听 model 变化
  // cleanup 之后不新增订阅，等 effect 重新执行时再绑定
  if (!detachedRef.current && modelRef.current !== model) {
    unsubCallbackRef.current?.();
    orderRef.current = nextOrder();
    unsubCallbackRef.current = subscribe([model], subscribeCallback, false, true);
  }
  modelRef.current = model;

  const updateState = useCallback((s: S, silent = true) => {
    runtimeVar.runtimeFromDerived = true;
    // 传入 defaultReducer，避免 s 是函数时被当作更新函数执行
    noticeChangeRef.current = modelRef.current?.preTreat(s, defaultReducer) as S;
    if (keepSilentRef.current) {
      runtimeVar.runtimeNoPreTreat = true;
      modelRef.current?.silent(noticeChangeRef.current);
    }
    runtimeVar.runtimeFromDerived = false;
    // silent 是控制 deps 中 model 的变更刷新的
    // 只有 deps 中的 model 才会是 false，这时允许刷新组件
    // 需要放在最后：React 17 可能会在这里同步渲染，要先写入最新的值
    if (!silent) {
      refresh({});
    }
  }, []);

  const callWhenChange = (silent = true, ds = cachedDeps.current) => {
    updateState(callback((modelRef.current as FemoModel<S>)()), silent);
    // cleanup 之后的渲染也可能触发计算，需要更新记录的值，避免 effect 重新执行时重复计算
    if (detachedRef.current) recordDetachedData(ds);
  };

  const analyzeDeps = (ds: any[]) => {
    if (!isArray(ds) || detachedRef.current) return;
    for (let i = 0; i < ds.length; i += 1) {
      const d = ds[i];
      if (isModel(d)) {
        if (map.has(d)) {
          // 解绑
          map.get(d)?.();
        }
        // 绑定
        map.set(d, (d as FemoModel<any>).onChange(() => {
          if (depsRef.current.indexOf(d) === -1) {
            // 已经更换了依赖，但是还没有提交。重新渲染时会用当前的依赖计算
            refresh({});
            return;
          }
          callWhenChange(false);
        }))
      }
    }
  };


  const [cachedDeps] = useState<{
    current: any[],
  }>(() => {
    if (callWhenInitial) {
      callWhenChange(true, deps);
    }
    analyzeDeps(deps);
    return {
      current: deps,
    };
  });

  if (deps.length !== cachedDeps.current.length) {
    cachedDeps.current = deps;
    depsRef.current = deps;
    staleRef.current = false;
    callWhenChange();
    analyzeDeps(deps);
  } else {
    for (let i = 0; i < deps.length; i += 1) {
      if (!Object.is(deps[i], cachedDeps.current[i])) {
        cachedDeps.current = deps;
        depsRef.current = deps;
        staleRef.current = false;
        callWhenChange();
        analyzeDeps(deps);
        break;
      }
    }
  }

  if (staleRef.current) {
    staleRef.current = false;
    callWhenChange();
  }

  // 没有 window 的环境，首次渲染时就没有订阅
  if (detachedRef.current && !detachedDataRef.current) recordDetachedData(deps);

  // 解除不再使用的依赖
  useCommitEffect(() => {
    map.forEach((unsub, d) => {
      if (depsRef.current.indexOf(d) !== -1) return;
      unsub();
      map.delete(d);
    });
  }, [cachedDeps.current]);

  // 需要放在下面更新 model 的 effect 之前，先补上期间的变更，避免用旧的值覆盖 model
  useReattach(detachedRef, detach, () => {
    const { model: detachedModel, state, seq, depStates } = detachedDataRef.current as NonNullable<typeof detachedDataRef.current>;
    detachedDataRef.current = undefined;
    const currentModel = modelRef.current as FemoModel<S>;
    withOrder(orderRef.current, () => {
      unsubCallbackRef.current = subscribe([currentModel], subscribeCallback, false, true);
      analyzeDeps(cachedDeps.current);
    });

    const s = currentModel();
    const { changed } = getRecord(currentModel);
    const modelChanged = Object.is(detachedModel, currentModel) ? changed > seq : !Object.is(s, state);
    if (modelChanged && !Object.is(s, noticeChangeRef.current)) {
      subscribeCallback(s);
    }
    // 依赖在期间有变更，则重新计算。如果 model 在这之后又更新了，以 model 为准
    if (Array.from(map.keys()).some((d) => !Object.is(d(), depStates.get(d)) && getRecord(d).changed > changed)) {
      staleRef.current = true;
      refresh({});
    }
  });

  // 通知其他监听了 model 的地方
  // 因为很可能有副作用，所以放 useEffect
  useEffect(() => {
    if (keepSilentRef.current) return;
    // 数据已经过期，等重新计算后再通知
    if (staleRef.current) {
      skippedRef.current += 1;
      return;
    }
    // noticeChangeRef.current 的变化来源
    // 1. 依赖变更
    // 2. 依赖里面有 dep model，依赖的 dep model 变更
    // 3. model 在其他地方被改变
    // 其中 1、2 这两种情况都会将最新的值赋值给 noticeChangeRef.current，而没有去更新 modelRef.current，因此需要手动调用一次 modelRef.current 去更新
    // 情况 3 是，其他地方更新了 modelRef.current 的值，通知到了这里。在 subscribeCallback 中去更新了 noticeChangeRef.current，组件刷新。
    // 此时 modelRef.current 内部的 state 和 noticeChangeRef.current 应该是一样的，不会引起 onChange
    runtimeVar.runtimeFromDerived = true;
    (modelRef.current as FemoModel<S>).race(noticeChangeRef.current, defaultReducer, subscribeCallback);
    runtimeVar.runtimeFromDerived = false;
  }, [noticeChangeRef.current, skippedRef.current]);

  return [keepSilentRef.current ? modelRef.current() : noticeChangeRef.current]
}

export default useDerivedStateWithModel;
