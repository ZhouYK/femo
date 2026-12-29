import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { defaultReducer } from '../../core/glue';
import runtimeVar from '../../core/runtimeVar';
import { isServer } from '../../core/serverRelease';
import subscribe from '../../core/subscribe';
import { Callback, FemoModel } from '../../../index';
import { depsDifferent, isArray, isModel } from '../../tools';
import useReattach from '../internalHooks/useReattach';
import useServerRelease from '../internalHooks/useServerRelease';

// 服务端使用 useLayoutEffect 会有警告。服务端可能设置了全局的 window，所以还需要判断 document。
// React Native 也没有 document，但是会挂载组件，需要使用 useLayoutEffect。判断条件在运行期间不会变化
const isReactNative = typeof navigator !== 'undefined' && navigator.product === 'ReactNative';
const useCommitEffect = isServer || (typeof document === 'undefined' && !isReactNative) ? useEffect : useLayoutEffect;

const useDerivedStateWithModel = <S = any>( model: FemoModel<S>, callback: (state: S) => S, deps: any[], callWhenInitial = true, keepSilent = false): [S] => {
  const modelRef = useRef<FemoModel<S> | undefined>(undefined);

  const noticeChangeRef = useRef<S>(model());

  const unsubCallbackRef = useRef<(() => void) | undefined>(undefined);
  const release = useServerRelease();
  const detachedRef = useRef(false);
  // cleanup 时（或者之后最近一次计算时）model 和依赖的值，用于 effect 重新执行时判断是否有变更
  const detachedDataRef = useRef<{ state: S; depStates: Map<FemoModel<any>, any>; } | undefined>(undefined);

  const keepSilentRef = useRef(keepSilent);
  keepSilentRef.current = keepSilent;

  // 切换依赖时 callback 抛错（或者抛出 promise），之后还没有成功渲染过
  const failedRef = useRef(false);
  // 切换依赖失败期间，依赖更新后计算的结果还没有写入 model（要等页面提交后才写入）
  const pendingRef = useRef(false);
  // 失败后已经重新计算，提交后需要检查结果是否已经写入 model
  const recoveredRef = useRef(false);
  // 最近一次计算时 callback 抛错，记录的结果不是最新的
  const staleRef = useRef(false);
  // 切换依赖失败前的依赖，以及当时的值，用于判断放弃切换后是否需要重新计算
  const beforeRef = useRef<{ deps: any[]; depStates: Map<FemoModel<any>, any>; } | undefined>(undefined);

  const [, refresh] = useState({});
  const subscribeCallback = useCallback<Callback>((s) => {
    noticeChangeRef.current = s;

    // 与其他带有 model 监听的 hook 搭配使用时，那么自身则不刷新
    if (keepSilentRef.current) {
      return;
    }
    refresh({});
  }, []);

  // 如果需要监听 model 变化
  // cleanup 之后不新增订阅，等 effect 重新执行时再绑定
  if (!detachedRef.current && modelRef.current !== model) {
    unsubCallbackRef.current?.();
    unsubCallbackRef.current = subscribe([model], subscribeCallback, false, true);
    release(unsubCallbackRef.current);
  }
  // noticeChangeRef 是之前的 model 的数据，不能用来计算新的 model
  const modelChanged = modelRef.current !== model;
  if (modelChanged) {
    pendingRef.current = false;
    beforeRef.current = undefined;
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

  const getDepStates = (ds: any[]) => {
    const models: FemoModel<any>[] = isArray(ds) ? ds.filter((d) => isModel(d)) : [];
    return new Map(models.map((d) => [d, d()]));
  };

  const callWhenChange = (silent = true) => {
    staleRef.current = true;
    // 结果还没有写入 model 时，从上一次的结果开始计算，避免累积的数据丢失更新
    const s = callback(pendingRef.current ? noticeChangeRef.current : (modelRef.current as FemoModel<S>)());
    staleRef.current = false;
    if (failedRef.current && !silent && !keepSilentRef.current) pendingRef.current = true;
    updateState(s, silent);
    // cleanup 之后的渲染也可能触发计算，需要更新记录的值，避免 effect 重新执行时重复计算
    if (detachedRef.current) {
      detachedDataRef.current = {
        state: (modelRef.current as FemoModel<S>)(),
        depStates: getDepStates(cachedDeps.current),
      };
    }
  };

  const [map] = useState(() => new Map<FemoModel<any>, () => void>());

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
          // 已经移除、但还没有解除监听。这里的 callback 可能是之前的，不能用来计算，只触发渲染：
          // 如果页面仍然在使用这个依赖（比如 transition 挂起），渲染时会发现依赖不同，重新计算
          if (!cachedDeps.current.includes(d)) {
            refresh({});
            return;
          }
          callWhenChange(false);
        }))
        release(map.get(d) as () => void);
      }
    }
  };


  const [cachedDeps] = useState<{
    current: any[],
  }>(() => {
    if (callWhenInitial) {
      callWhenChange();
    }
    analyzeDeps(deps);
    return {
      current: deps,
    };
  });

  // 切换依赖失败后，下一次渲染一定要处理：可能是重试，也可能是放弃了切换
  if (failedRef.current || depsDifferent(cachedDeps.current, deps)) {
    const retry = failedRef.current;
    const before = beforeRef.current;
    // 放弃了切换（或者 transition 挂起时，旧的页面重新渲染），并且依赖的值没有变化，之前的结果仍然有效。
    // 不重新计算，避免覆盖期间对 model 的更新
    const unchanged = retry && !!before && !depsDifferent(before.deps, deps)
      && Array.from(before.depStates).every(([d, state]) => Object.is(d(), state));
    // 之前的结果可能不是最新的时不记录，放弃切换后会重新计算：callback 抛错；cleanup 之后没有监听依赖
    if (!retry && !modelChanged && !staleRef.current && !detachedRef.current) {
      beforeRef.current = { deps: cachedDeps.current, depStates: getDepStates(cachedDeps.current) };
    }
    cachedDeps.current = deps;
    if (!unchanged) {
      failedRef.current = true;
      callWhenChange();
      // 同时换回了之前的 model 时不检查，保留期间对它的更新
      if (retry && !modelChanged) recoveredRef.current = true;
    }
    failedRef.current = false;
    staleRef.current = false;
    beforeRef.current = undefined;
    analyzeDeps(deps);
  }

  // 解除已经移除的依赖的监听。
  // 放在提交后，因为渲染可能被放弃（比如 transition 中挂起），此时页面显示的还是之前的依赖的数据。
  // 用 layout effect，因为切换依赖时，经常会在 useEffect 中清空之前的 model，需要在这之前解除。
  // 每次提交都检查，不传依赖：渲染后 React 可能因为状态没有变化而不提交，之后的渲染会认为依赖没有变化，不再执行
  const committedDeps = cachedDeps.current;
  useCommitEffect(() => {
    // 之后还有过没有提交的渲染，依赖已经不同。Suspense 重新显示内容时，会再次执行之前的 effect，
    // 此时不能解除，否则之后的渲染会认为依赖没有变化，不再监听
    if (cachedDeps.current !== committedDeps) return;
    Array.from(map.keys()).forEach((d) => {
      if (committedDeps.includes(d)) return;
      map.get(d)?.();
      map.delete(d);
    });
  });

  // 需要放在下面更新 model 的 effect 之前，先补上期间的变更，避免用旧的值覆盖 model
  useReattach(detachedRef, () => {
    detachedDataRef.current = {
      state: (modelRef.current as FemoModel<S>)(),
      depStates: getDepStates(cachedDeps.current),
    };
    unsubCallbackRef.current?.();
    map.forEach((unsub) => unsub());
    map.clear();
  }, () => {
    const { state, depStates } = detachedDataRef.current as NonNullable<typeof detachedDataRef.current>;
    detachedDataRef.current = undefined;
    const currentModel = modelRef.current as FemoModel<S>;
    unsubCallbackRef.current = subscribe([currentModel], subscribeCallback, false, true);
    analyzeDeps(cachedDeps.current);

    const s = currentModel();
    if (!Object.is(s, state)) {
      subscribeCallback(s);
    }
    // 切换依赖失败后，记录的依赖和页面使用的可能不同，上面只恢复了前者的监听。
    // 子组件使用 React.memo 时不会再次渲染，需要触发渲染来重新计算和监听
    if (failedRef.current) {
      refresh({});
      return;
    }
    // 依赖在期间有变更，则重新计算
    if (Array.from(map.keys()).some((d) => !Object.is(d(), depStates.get(d)))) {
      callWhenChange(false);
    }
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

  // 需要放在上面更新 model 的 effect 之后
  useEffect(() => {
    pendingRef.current = false;
    if (!recoveredRef.current) return;
    recoveredRef.current = false;
    // 失败期间 model 可能被更新过，而重新计算的结果和上一次提交的相同，上面的 effect 不会执行，导致 model 和页面不一致。
    // 已经一致时不写入，避免取代 model 正在进行的异步更新
    const currentModel = modelRef.current as FemoModel<S>;
    if (keepSilentRef.current || Object.is(currentModel(), noticeChangeRef.current)) return;
    runtimeVar.runtimeFromDerived = true;
    currentModel.race(noticeChangeRef.current, defaultReducer, subscribeCallback);
    runtimeVar.runtimeFromDerived = false;
  });

  return [keepSilentRef.current ? modelRef.current() : noticeChangeRef.current]
}

export default useDerivedStateWithModel;
