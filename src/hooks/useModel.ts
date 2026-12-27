import {useCallback, useRef, useState} from 'react';
import { FemoModel, Service, ServiceOptions, ServiceStatus, UnsubCallback } from '../../index';
import glue from '../core/glue';
import runtimeVar from '../core/runtimeVar';
import subscribe, { callbackCount, withOrder } from '../core/subscribe';
import { isModel } from '../tools';
import useCloneModel from './internalHooks/useCloneModel';
import useCommitEffect from './internalHooks/useCommitEffect';
import useReattach, { useDetachedRef, useReclaim } from './internalHooks/useReattach';
import useService from './internalHooks/useService';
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

  const [idState] = useState(() => {
    const b = idAtom;
    idAtom += 1
    return {
      id: b
    };
  });

  const optionsRef = useRef(finalOptions);
  optionsRef.current = finalOptions;

  const [, updateState] = useState<any>(null);
  const subscribeCallback = useCallback((_modelData: S) => {
    // 这里的回调并不会每次变更都执行，因为做了优化
    // 每次异步更新不同的数据成功时，都不会执行这里
    // 因为每次异步更新成功后，都有Loading状态更新来rerender组件
    // 不需要使用updateState来触发更新，所以在useCloneModel中做了静默处理
    // 所以options中的onChange不应该放在这里

    // 修复bug：不应该用modelData来触发组件更新，因为有可能走到这个回调里面的modelData前后两次一样，因为中间model.silent更新了数据。
    updateState({});
  }, []);

  const modelRef = useRef<typeof model>();
  const offChangeRef = useRef<UnsubCallback>();
  const offUpdateRef = useRef<UnsubCallback>();
  const unsubRef = useRef<UnsubCallback>();
  const callbackIdsRef = useRef<number[]>([]);

  const detachedRef = useDetachedRef();
  // cleanup 时的数据，用于 effect 重新执行时恢复
  const detachedDataRef = useRef<{ model: FemoModel<S>; state: S; }>();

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

  // 更换 model 的渲染可能还没有提交，这时页面仍然需要响应旧的 model，所以提交后再解除
  const [staleUnsubs] = useState<UnsubCallback[]>(() => []);
  const orderRef = useRef(0);

  const detach = () => {
    const currentModel = modelRef.current as typeof model;
    detachedDataRef.current = { model: currentModel, state: currentModel() };
    staleUnsubs.splice(0).forEach((unsub) => unsub());
    unsubRef.current?.();
    // 恢复时使用的是同一个回调，不清空的话，会在提交后被当作旧的订阅再次解除，影响恢复的订阅
    unsubRef.current = undefined;
    offChangeRef.current?.();
    offUpdateRef.current?.();
  };
  useReclaim(detachedRef, detach);

  // 每个 model 使用不同的回调，否则解除旧的订阅时会影响新的
  const boundCallbackRef = useRef<(s: S) => void>(subscribeCallback);
  const modelBind = () => {
    offChangeRef.current?.();
    offUpdateRef.current?.();
    if (unsubRef.current) staleUnsubs.push(unsubRef.current);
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
    unsubRef.current = subscribe([model], boundCallbackRef.current, false, true);
  }
  // model 引用变了，先解绑，再绑定
  // 需要在 useService 和 useCloneModel 之前用，因为可能会设置 model 的值
  if (!Object.is(modelRef.current, model)) {
    modelRef.current = model;
    // cleanup 之后不新增订阅，等 effect 重新执行时再绑定
    if (!detachedRef.current) {
      orderRef.current = callbackCount.num;
      boundCallbackRef.current = (s) => subscribeCallback(s);
      modelBind();
    }
  }


  const [clonedModel, status] = useCloneModel(model, boundCallbackRef.current, finalOptions);

  runtimeVar.runtimeUpdateOrigin = {
    updateType: 1,
    model,
    // 这里需要传引用：异步更新完成前可能重新绑定过，要用最新的 id 才能匹配到回调
    callbackIds: callbackIdsRef.current,
    fallback: {
      isActive: () => detachedRef.current === 'uncommitted' && Object.is(modelRef.current, model),
      onChange: onChangeCallback,
      onUpdate: onUpdateCallback,
    },
  };
  runtimeVar.runtimeUpdateOriginId = idState.id;
  let localService: ServiceStatus<S, D>['service'];
  try {
    [localService] = useService(model, clonedModel, service, deps, finalOptions);
  } finally {
    runtimeVar.runtimeUpdateOrigin = null;
    runtimeVar.runtimeUpdateOriginId = null;
  }

  // 放在 useCloneModel 之后，这样能看到它恢复时对 model 的更新
  useReattach(detachedRef, detach, () => {
    const { model: detachedModel, state } = detachedDataRef.current as NonNullable<typeof detachedDataRef.current>;
    detachedDataRef.current = undefined;
    withOrder(orderRef.current, modelBind);
    // 补上解除订阅期间的变更
    if (!Object.is(detachedModel, model) || !Object.is(model(), state)) {
      updateState({});
    }
  });

  // 解除不再使用的 model
  useCommitEffect(() => {
    staleUnsubs.splice(0).forEach((unsub) => unsub());
  });

  return [model(), clonedModel, {
    ...status,
    service: localService,
  }];
};

export default useModel;
