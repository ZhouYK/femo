import * as React from 'react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isAutoLoading, markDerivedWrite } from '../../core/derivedWrite';
import { defaultReducer } from '../../core/glue';
import runtimeVar from '../../core/runtimeVar';
import { isServer } from '../../core/serverRelease';
import subscribe from '../../core/subscribe';
import { Callback, FemoModel } from '../../../index';
import { depsDifferent, getOriginModel, isArray, isModel } from '../../tools';
import useReattach from '../internalHooks/useReattach';
import useServerRelease from '../internalHooks/useServerRelease';

// 服务端使用 useLayoutEffect 会有警告。服务端可能设置了全局的 window，所以还需要判断 document。
// React Native 也没有 document，但是会挂载组件，需要使用 useLayoutEffect。判断条件在运行期间不会变化
const isReactNative = typeof navigator !== 'undefined' && navigator.product === 'ReactNative';
const useCommitEffect = isServer || (typeof document === 'undefined' && !isReactNative) ? useEffect : useLayoutEffect;
// useEffect 在提交后过一会才执行，不能用来判断有没有提交，所以不提前写入 model
const canWriteEarly = useCommitEffect === useLayoutEffect;

// React 17 没有 useInsertionEffect。用 toString 是为了避免打包工具在 React 17 下提示找不到这个导出
const useInsertionEffect: typeof useLayoutEffect | undefined = (React as any)['useInsertionEffect'.toString()];
// 组件从页面移除时执行。只是被 Suspense 隐藏时，useLayoutEffect 的 cleanup 会执行（React 18、19），useInsertionEffect 的不会
const useRemoveEffect = useInsertionEffect ?? useCommitEffect;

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
  // 页面没有提交时，依赖更新后计算的结果还没有写入 model
  const pendingRef = useRef(false);
  // 最近一次依赖更新的结果，在页面没有提交时已经写入 model
  const writtenRef = useRef(false);
  // 最近一次渲染还没有提交
  const renderedRef = useRef(false);
  renderedRef.current = true;
  // 依赖更新后还没有提交
  const waitingRef = useRef(false);
  // 最近一次依赖更新时的 model、它的数据，以及计算的结果。需要记录 model，因为不同 model 的数据可能相等。
  // 结果需要单独记录：之后更换传入的 model 又换回来时，noticeChangeRef 可能已经是其他 model 的数据
  const lastRef = useRef<{ model: FemoModel<S>; state: S; result: S } | undefined>(undefined);
  // 被 Suspense 隐藏，重新显示之前不会提交
  const hiddenRef = useRef(false);
  // 没有提交过的组件也不能写入：React 17 丢弃首次渲染的结果后（比如 StrictMode、挂起、报错），渲染时建立的监听还在，
  // 使用的是当时的 callback 和依赖
  const removedRef = useRef(true);
  // 最近一次提交时页面显示的数据
  const committedRef = useRef<S>(noticeChangeRef.current);
  // 最近一次提交时的 model
  const committedModelRef = useRef(model);
  // 页面没有提交时，数据和页面显示的不同（期间 model 被更新过），恢复后需要写入 model
  const changedRef = useRef(false);

  const [, refresh] = useState({});
  const subscribeCallback = useCallback<Callback>((s) => {
    noticeChangeRef.current = s;
    // model 已经是最新的
    pendingRef.current = false;

    // 与其他带有 model 监听的 hook 搭配使用时，那么自身则不刷新
    if (keepSilentRef.current) {
      return;
    }
    refresh({});
  }, []);

  // keepSilent 时由 useModel 刷新组件，不需要监听
  const subscribeModel = (m: FemoModel<S>) => subscribe([keepSilentRef.current ? m : getOriginModel(m)], subscribeCallback, false, true);

  // 如果需要监听 model 变化
  // cleanup 之后不新增订阅，等 effect 重新执行时再绑定
  if (!detachedRef.current && modelRef.current !== model) {
    unsubCallbackRef.current?.();
    unsubCallbackRef.current = subscribeModel(model);
    release(unsubCallbackRef.current);
  }
  const modelChanged = modelRef.current !== model;
  if (modelChanged) {
    // noticeChangeRef 是之前的 model 的数据，不能用来计算新的 model
    pendingRef.current = false;
    changedRef.current = false;
  }
  modelRef.current = model;

  // 通知 model 的其他监听者，不包括自己
  const writeModel = useCallback(() => {
    const currentModel = modelRef.current as FemoModel<S>;
    // 写回的数据有变化时，之前的请求已经过时，需要取消，否则返回后会覆盖计算的结果。
    // useModel 在同一次渲染中自动发出的请求除外，它就是为新的数据发出的
    markDerivedWrite(
      subscribeCallback,
      isAutoLoading(currentModel) || (!writtenRef.current && Object.is(currentModel(), noticeChangeRef.current)),
    );
    writtenRef.current = false;
    runtimeVar.runtimeFromDerived = true;
    currentModel.race(noticeChangeRef.current, defaultReducer, subscribeCallback);
    runtimeVar.runtimeFromDerived = false;
  }, []);

  // 页面没有提交时，不能等提交后才写入 model，否则期间再次更新会从旧的数据开始计算，丢失这次更新
  const writePending = useCallback(() => {
    // 同时更换了传入的 model 时，结果是之前的 callback 计算的，切换完成前不写进新的 model，因为可能会放弃切换
    if (!pendingRef.current || removedRef.current || modelRef.current !== committedModelRef.current) return;
    pendingRef.current = false;
    writtenRef.current = true;
    // 写入后依赖可能又变回原值，恢复后的结果和页面显示的相同，也需要写入 model
    changedRef.current = true;
    // 不用 race：切换时抛出的可能就是这个 model 的请求，取消后页面会一直挂起
    runtimeVar.runtimeFromDerived = true;
    runtimeVar.runtimeNoPreTreat = true;
    try {
      (modelRef.current as FemoModel<S>)(noticeChangeRef.current, defaultReducer, subscribeCallback);
    } finally {
      runtimeVar.runtimeFromDerived = false;
    }
  }, []);

  // 渲染时不能通知其他监听者，所以放在渲染之后
  const writeAfterRender = () => {
    if (!canWriteEarly || !pendingRef.current) return;
    Promise.resolve().then(() => {
      // 已经提交时，由 effect 写入
      if (!detachedRef.current && waitingRef.current) writePending();
    });
  };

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
      const currentModel = modelRef.current as FemoModel<S>;
      lastRef.current = { model: currentModel, state: currentModel(), result: noticeChangeRef.current };
      refresh({});
    }
  }, []);

  const getDepStates = (ds: any[]) => {
    const models: FemoModel<any>[] = isArray(ds) ? ds.filter((d) => isModel(d)) : [];
    return new Map(models.map((d) => [d, d()]));
  };

  const callWhenChange = (silent = true) => {
    // 结果还没有写入 model 时，从上一次的结果开始计算，避免累积的数据丢失更新
    let prev = pendingRef.current ? noticeChangeRef.current : (modelRef.current as FemoModel<S>)();
    // 上一次依赖更新和切换在同一批，切换失败后，它的结果没有提交，也没有写入 model，也要从它开始计算。
    // 等到依赖再次更新时才处理：没有再次更新时，恢复后会重新计算，提前写入会重复。
    // 期间 model 的数据变了就不处理，以 model 为准。需要比较数据，因为 silent 更新不会通知。
    // callback 可能会抛出，所以执行之前不能修改 ref
    const last = lastRef.current;
    if (!silent && failedRef.current && waitingRef.current && !writtenRef.current
      && last && last.model === modelRef.current && last.model === committedModelRef.current
      && Object.is(last.state, last.model())) {
      prev = last.result;
    }
    const s = callback(prev);
    if (silent || keepSilentRef.current) {
      updateState(s, silent);
    } else if (!canWriteEarly) {
      if (failedRef.current) pendingRef.current = true;
      updateState(s, silent);
    } else {
      renderedRef.current = false;
      waitingRef.current = true;
      writtenRef.current = false;
      if (failedRef.current || hiddenRef.current) pendingRef.current = true;
      updateState(s, silent);
      // 已经渲染但是没有提交，说明这次渲染被放弃了，比如没有使用 createRoot 时，组件自己挂起
      if (renderedRef.current) pendingRef.current = true;
      const notice = noticeChangeRef.current;
      const write = () => {
        // 已经卸载（或者被 Activity 隐藏，重新显示时会执行 effect 来写入），不能写入，model 可能已经被清空
        if (detachedRef.current || !waitingRef.current) return;
        // 期间 model 没有被更新过，也还没有写入
        if (Object.is(noticeChangeRef.current, notice) && !writtenRef.current) pendingRef.current = true;
        writePending();
      };
      Promise.resolve().then(() => {
        // 渲染了但是没有提交，说明被放弃了。
        // React 17 会同步渲染，此时没有提交就是被放弃了。组件可能在执行到这里之前就挂起了，所以不能只看有没有渲染
        if (renderedRef.current || !useInsertionEffect) {
          write();
          return;
        }
        // 被隐藏时可能一直不会渲染，比如前面的组件挂起。
        // React 18 移除已经隐藏的组件时，useInsertionEffect 的 cleanup 不会执行，要等 useEffect 的 cleanup 执行后才知道是否已经移除
        if (hiddenRef.current) setTimeout(write);
      });
    }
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
        const previousBindType = runtimeVar.runtimeBindType;
        runtimeVar.runtimeBindType = 2;
        try {
          map.set(d, (d as FemoModel<any>).onChange(() => {
            // 已经移除、但还没有解除监听。这里的 callback 可能是之前的，不能用来计算，只触发渲染：
            // 如果页面仍然在使用这个依赖（比如 transition 挂起），渲染时会发现依赖不同，重新计算
            if (!cachedDeps.current.includes(d)) {
              refresh({});
              return;
            }
            callWhenChange(false);
          }))
        } finally {
          runtimeVar.runtimeBindType = previousBindType;
        }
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

  // 切换依赖失败后，下一次渲染一定重新计算：可能是重试，也可能是放弃了切换
  if (failedRef.current || depsDifferent(cachedDeps.current, deps)) {
    cachedDeps.current = deps;
    failedRef.current = true;
    const notice = noticeChangeRef.current;
    try {
      callWhenChange();
      failedRef.current = false;
    } finally {
      if (failedRef.current) {
        if (!modelChanged && !Object.is(notice, committedRef.current)) changedRef.current = true;
        // 这次渲染不会提交。React 18、19 可能在依赖更新之后过一会才渲染，所以这里也需要写入
        writeAfterRender();
      }
    }
    analyzeDeps(deps);
  } else if (hiddenRef.current) {
    // 能够渲染，说明没有被移除，不用等 useEffect 的 cleanup
    writeAfterRender();
  }

  // 解除已经移除的依赖的监听。
  // 放在提交后，因为渲染可能被放弃（比如 transition 中挂起），此时页面显示的还是之前的依赖的数据。
  // 用 layout effect，因为切换依赖时，经常会在 useEffect 中清空之前的 model，需要在这之前解除。
  // 每次提交都检查，不传依赖：渲染后 React 可能因为状态没有变化而不提交，之后的渲染会认为依赖没有变化，不再执行
  const committedDeps = cachedDeps.current;
  // 最近一次提交时的依赖
  const committedDepsRef = useRef(committedDeps);
  useCommitEffect(() => {
    renderedRef.current = false;
    waitingRef.current = false;
    committedDepsRef.current = committedDeps;
    committedModelRef.current = model;
    // 之后还有过没有提交的渲染，依赖已经不同。Suspense 重新显示内容时，会再次执行之前的 effect，
    // 此时不能解除，否则之后的渲染会认为依赖没有变化，不再监听
    if (cachedDeps.current !== committedDeps) return;
    Array.from(map.keys()).forEach((d) => {
      if (committedDeps.includes(d)) return;
      map.get(d)?.();
      map.delete(d);
    });
  });

  // Suspense 重新显示内容时会执行（React 18、19）。此时仍然是切换失败的状态，或者已经计算成功但是没有提交，
  // 说明放弃了切换，而子组件使用了 React.memo，没有再次渲染，需要触发渲染来重新计算
  useCommitEffect(() => {
    hiddenRef.current = false;
    if (failedRef.current || cachedDeps.current !== committedDepsRef.current) refresh({});
    return () => { hiddenRef.current = true; };
  }, []);

  useRemoveEffect(() => {
    removedRef.current = false;
    return () => { removedRef.current = true; };
  }, []);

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
    unsubCallbackRef.current = subscribeModel(currentModel);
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
    if (!failedRef.current) changedRef.current = false;
    if (keepSilentRef.current) return;
    // noticeChangeRef.current 的变化来源
    // 1. 依赖变更
    // 2. 依赖里面有 dep model，依赖的 dep model 变更
    // 3. model 在其他地方被改变
    // 其中 1、2 这两种情况都会将最新的值赋值给 noticeChangeRef.current，而没有去更新 modelRef.current，因此需要手动调用一次 modelRef.current 去更新
    // 情况 3 是，其他地方更新了 modelRef.current 的值，通知到了这里。在 subscribeCallback 中去更新了 noticeChangeRef.current，组件刷新。
    // 此时 modelRef.current 内部的 state 和 noticeChangeRef.current 应该是一样的，不会引起 onChange
    writeModel();
  }, [noticeChangeRef.current]);

  // 需要放在上面更新 model 的 effect 之后
  const notice = noticeChangeRef.current;
  useEffect(() => {
    committedRef.current = notice;
    pendingRef.current = false;
    // 还没有恢复。StrictMode、Activity 会重新执行 effect
    if (failedRef.current || !changedRef.current) return;
    changedRef.current = false;
    // 重新计算的结果和上一次提交的相同，上面的 effect 不会执行，而 model 期间被更新过，需要写入，保持和页面一致。
    // 已经一致时不写入，避免取代 model 正在进行的异步更新
    if (keepSilentRef.current || Object.is((modelRef.current as FemoModel<S>)(), noticeChangeRef.current)) return;
    writeModel();
  });

  return [keepSilentRef.current ? modelRef.current() : noticeChangeRef.current]
}

export default useDerivedStateWithModel;
