import {useCallback, useRef, useState} from 'react';
import { FemoModel, LocalService, RacePromise, Service, ServiceOptions, ServiceStatus, UnsubCallback } from '../../index';
import glue from '../core/glue';
import runtimeVar from '../core/runtimeVar';
import subscribe from '../core/subscribe';
import { modelToRacePromisesMap } from '../core/unsubscribe';
import { isModel } from '../tools';
import useCloneModel from './internalHooks/useCloneModel';
import useReattach from './internalHooks/useReattach';
import useServerRelease from './internalHooks/useServerRelease';
import useService, { CacheReader } from './internalHooks/useService';
import {defaultServiceOptions} from '../core/constants';

let idAtom = 0;

/**
 * 将外部model注入到组件内部的自定义钩子函数，model生命周期不跟随组件，是共享数据
 * @param model 数据节点函数
 * @param service (可选) 更新model的服务
 * @param deps (可选) 每次deps中的元素变更就会去获取更新一次model
 * @param options 详见 ServiceOptions 每次函数运行都是取的最新的options的值
 */
const useModel = <S = any, D = any>(initState: FemoModel<S> | S | (() => S), service?: Service<S, D> ,deps?: any[], options?: ServiceOptions<S>): [S, FemoModel<S>, ServiceStatus<S, D>] => {
  const finalOptions = {
    ...defaultServiceOptions,
    ...options,
  };
  let [model] = useState<FemoModel<S>>(() => {
    if (isModel(initState)) return initState as FemoModel<S>;
    if (typeof initState === 'function') {
      // @ts-ignore
      return glue(null, (initState as () => S)());
    }
    return glue(initState);
  });
  // 需要将外部传入的模型更新到model
  if (isModel(initState) && !Object.is(model, initState)) {
    model = initState as FemoModel<S>;
  }

  const [reader] = useState<CacheReader>(() => {
    const b = idAtom;
    idAtom += 1
    return {
      id: b,
      mounted: false,
    };
  });

  const optionsRef = useRef(finalOptions);
  optionsRef.current = finalOptions;

  const [, updateState] = useState<any>(null);
  const modelRef = useRef<typeof model | undefined>(undefined);
  const subscribeCallback = useCallback((_modelData: S) => {
    // 再次读取同一份请求时，不唤醒先前挂起的同一 model 的订阅。
    const active = reader.token?.active;
    if (!reader.mounted && active && active.id !== reader.id && active.model === modelRef.current) return;
    // 这里的回调并不会每次变更都执行，因为做了优化
    // 每次异步更新不同的数据成功时，都不会执行这里
    // 因为每次异步更新成功后，都有Loading状态更新来rerender组件
    // 不需要使用updateState来触发更新，所以在useCloneModel中做了静默处理
    // 所以options中的onChange不应该放在这里

    // 修复bug：不应该用modelData来触发组件更新，因为有可能走到这个回调里面的modelData前后两次一样，因为中间model.silent更新了数据。
    updateState({});
  }, []);

  const offChangeRef = useRef<UnsubCallback | undefined>(undefined);
  const offUpdateRef = useRef<UnsubCallback | undefined>(undefined);
  const unsubRef = useRef<UnsubCallback | undefined>(undefined);
  const callbackIdsRef = useRef<number[]>([]);

  const detachedRef = useRef(false);
  // cleanup 时的数据，用于 effect 重新执行时恢复
  const detachedDataRef = useRef<{ model: FemoModel<S>; state: S; racePromises?: Set<RacePromise>; promises: RacePromise[]; } | undefined>(undefined);

  const sta = model();
  const cachedOnChangeState = useRef(sta);
  const cachedOnUpdateState = useRef(sta);

  const onChangeCallback = useCallback((state: S) => {
    if (optionsRef.current.onChange) {
      const { current } = cachedOnChangeState;
      cachedOnChangeState.current = state;
      optionsRef.current.onChange(state, current);
    }
  }, []);

  const onUpdateCallback = useCallback((state: S) => {
    if (optionsRef.current.onUpdate) {
      const { current } = cachedOnUpdateState;
      cachedOnUpdateState.current = state;
      optionsRef.current.onUpdate(state, current);
    }
  }, []);

  const release = useServerRelease();
  const modelBind = () => {
    offChangeRef.current?.();
    offUpdateRef.current?.();
    unsubRef.current?.();
    // 每次解绑，都清空
    callbackIdsRef.current.splice(0);
    // 只针对 useModel 的 onChange 和 onUpdate
    runtimeVar.runtimeBindType = 1;
    offChangeRef.current = model.onChange(onChangeCallback);
    offUpdateRef.current = model.onUpdate(onUpdateCallback);
    // 每次绑定，都填满
    callbackIdsRef.current.push(offChangeRef.current?.__id as number, offUpdateRef.current?.__id as number);
    runtimeVar.runtimeBindType = 0;
    // subscribe 不包含进来
    unsubRef.current = subscribe([model], subscribeCallback, false, true);
    release(offChangeRef.current);
    release(offUpdateRef.current);
    release(unsubRef.current);
  }
  // model 引用变了，先解绑，再绑定
  // 需要在 useService 和 useCloneModel 之前用，因为可能会设置 model 的值
  if (!Object.is(modelRef.current, model)) {
    modelRef.current = model;
    // cleanup 之后不新增订阅，等 effect 重新执行时再绑定
    if (!detachedRef.current) {
      modelBind();
    }
  }


  const [clonedModel, status] = useCloneModel(model, subscribeCallback, finalOptions);

// 服务或模型更新可能在本次渲染期间抛出，嵌套渲染必须恢复上一层上下文。
  const { runtimeUpdateOrigin, runtimeUpdateOriginId } = runtimeVar;
  runtimeVar.runtimeUpdateOrigin = {
    updateType: 1,
    // 这里需要传引用：异步更新完成前可能重新绑定过，要用最新的 id 才能匹配到回调
    callbackIds: callbackIdsRef.current,
  };
  runtimeVar.runtimeUpdateOriginId = reader.id;
  // 服务或模型更新可能在本次渲染期间抛出，嵌套渲染必须恢复上一层上下文。
  let localService: LocalService<S, D>;
  try {
    [localService] = useService<S, D>(model, clonedModel, reader, service, deps, finalOptions);
  } finally {
    runtimeVar.runtimeUpdateOrigin = runtimeUpdateOrigin;
    runtimeVar.runtimeUpdateOriginId = runtimeUpdateOriginId;
  }

  // 放在 useCloneModel 之后，这样能看到它恢复时对 model 的更新
  useReattach(detachedRef, () => {
    const racePromises = modelToRacePromisesMap.get(model);
    detachedDataRef.current = {
      model,
      state: model(),
      racePromises,
      promises: Array.from(racePromises ?? []),
    };
    unsubRef.current?.();
    offChangeRef.current?.();
    offUpdateRef.current?.();
  }, () => {
    const { model: detachedModel, state, racePromises, promises } = detachedDataRef.current as NonNullable<typeof detachedDataRef.current>;
    detachedDataRef.current = undefined;
    modelBind();
    // 最后一个订阅解除时，会清空 model 收集的 race promise。这里需要恢复，否则后面的更新无法取消它们
    if (racePromises && Object.is(detachedModel, model)) {
      if (!modelToRacePromisesMap.has(model)) {
        modelToRacePromisesMap.set(model, racePromises);
      }
      const current = modelToRacePromisesMap.get(model);
      promises.forEach((p) => current?.add(p));
    }
    // 补上解除订阅期间的变更
    if (!Object.is(detachedModel, model) || !Object.is(model(), state)) {
      updateState({});
    }
  });

  return [model(), clonedModel, {
    ...status,
    service: localService,
  }];
};

export default useModel;
