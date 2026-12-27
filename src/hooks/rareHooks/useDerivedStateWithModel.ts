import { useCallback, useEffect, useRef, useState } from 'react';
import { defaultReducer } from '../../core/glue';
import runtimeVar from '../../core/runtimeVar';
import subscribe from '../../core/subscribe';
import { Callback, FemoModel } from '../../../index';
import {isArray, isModel} from '../../tools';
import useCommitEffect from '../internalHooks/useCommitEffect';
import useReattach from '../internalHooks/useReattach';

const useDerivedStateWithModel = <S = any>( model: FemoModel<S>, callback: (state: S) => S, deps: any[], callWhenInitial = true, keepSilent = false): [S] => {
  const modelRef = useRef<FemoModel<S>>();
  // 已经订阅的 model 和依赖
  const boundModelRef = useRef<FemoModel<S>>();
  const boundDepsRef = useRef<any[]>();

  const noticeChangeRef = useRef<S>(model());

  const unsubCallbackRef = useRef<() => void>();
  const detachedRef = useRef(false);
  // 最近一次计算时（或者 cleanup 时）model 和依赖的值，用于订阅时判断期间是否有变更
  const seenStateRef = useRef<S>(noticeChangeRef.current);
  const seenDepStatesRef = useRef(new Map<FemoModel<any>, any>());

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

  if (modelRef.current !== model) {
    modelRef.current = model;
    seenStateRef.current = model();
  }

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

  const recordSeen = (ds: any[]) => {
    const models: FemoModel<any>[] = isArray(ds) ? ds.filter((d) => isModel(d)) : [];
    seenStateRef.current = (modelRef.current as FemoModel<S>)();
    seenDepStatesRef.current = new Map(models.map((d) => [d, d()]));
  };

  const callWhenChange = (ds: any[], silent = true) => {
    updateState(callback((modelRef.current as FemoModel<S>)()), silent);
    recordSeen(ds);
  };

  const [cachedDeps] = useState<{
    current: any[],
  }>(() => {
    if (callWhenInitial) {
      callWhenChange(deps);
    } else {
      recordSeen(deps);
    }
    return {
      current: deps,
    };
  });

  if (deps.length !== cachedDeps.current.length) {
    cachedDeps.current = deps;
    callWhenChange(deps);
  } else {
    for (let i = 0; i < deps.length; i += 1) {
      if (!Object.is(deps[i], cachedDeps.current[i])) {
        cachedDeps.current = deps;
        callWhenChange(deps);
        break;
      }
    }
  }

  const [depUnsubs] = useState<(() => void)[]>(() => []);
  const unbindDeps = () => {
    depUnsubs.splice(0).forEach((unsub) => unsub());
  };

  const bind = () => {
    const currentModel = modelRef.current as FemoModel<S>;
    const currentDeps = cachedDeps.current;
    const seenState = seenStateRef.current;
    const seenDepStates = seenDepStatesRef.current;
    const modelChanged = boundModelRef.current !== currentModel;
    const depsChanged = boundDepsRef.current !== currentDeps;

    if (modelChanged) {
      unsubCallbackRef.current?.();
      unsubCallbackRef.current = subscribe([currentModel], subscribeCallback, false, true);
      boundModelRef.current = currentModel;
    }
    if (depsChanged) {
      unbindDeps();
      seenDepStates.forEach((_state, d) => {
        depUnsubs.push(d.onChange(() => {
          callWhenChange(currentDeps, false);
        }));
      });
      boundDepsRef.current = currentDeps;
    }

    // 补上订阅之前的变更
    if (modelChanged && !Object.is(currentModel(), seenState)) {
      subscribeCallback(currentModel());
    }
    // 依赖在期间有变更，则重新计算
    if (depsChanged && Array.from(seenDepStates).some(([d, state]) => !Object.is(d(), state))) {
      callWhenChange(currentDeps, false);
    }
  };

  useReattach(detachedRef, () => {
    recordSeen(cachedDeps.current);
    unsubCallbackRef.current?.();
    unbindDeps();
    boundModelRef.current = undefined;
    boundDepsRef.current = undefined;
  }, bind);

  // 需要在下面更新 model 的 effect 之前执行，先补上期间的变更，避免用旧的值覆盖 model
  useCommitEffect(() => {
    if (!detachedRef.current) bind();
  });

  // 通知其他监听了 model 的地方
  // 因为很可能有副作用，所以放 useEffect
  useEffect(() => {
    if (keepSilentRef.current) return;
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
  }, [noticeChangeRef.current]);

  return [keepSilentRef.current ? model() : noticeChangeRef.current]
}

export default useDerivedStateWithModel;
