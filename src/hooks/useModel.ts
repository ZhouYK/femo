import {useCallback, useRef, useState} from 'react';
import { FemoModel, Service, ServiceOptions, ServiceStatus, UnsubCallback } from '../../index';
import glue from '../core/glue';
import runtimeVar from '../core/runtimeVar';
import subscribe from '../core/subscribe';
import { getModelVersion, isModel } from '../tools';
import useCloneModel from './internalHooks/useCloneModel';
import useCommitEffect from './internalHooks/useCommitEffect';
import useReattach from './internalHooks/useReattach';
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

  // 当前渲染使用的 model
  const modelRef = useRef(model);
  modelRef.current = model;
  // 已经订阅的 model
  const boundModelRef = useRef<typeof model>();
  const unsubRef = useRef<UnsubCallback>();

  const detachedRef = useRef(false);
  // cleanup 时的数据，用于 effect 重新执行时判断是否有变更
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

  const [clonedModel, status] = useCloneModel(model, subscribeCallback, finalOptions);

  // 组件隐藏、卸载，或者已经换了 model，则不再执行回调
  const isActive = () => !detachedRef.current && Object.is(modelRef.current, model);
  runtimeVar.runtimeUpdateOrigin = {
    model,
    onChange: (state: S) => {
      if (isActive()) onChangeCallback(state);
    },
    onUpdate: (state: S) => {
      if (isActive()) onUpdateCallback(state);
    },
  };
  runtimeVar.runtimeUpdateOriginId = idState.id;
  let localService: ServiceStatus<S, D>['service'];
  try {
    [localService] = useService(model, clonedModel, service, deps, finalOptions);
  } finally {
    // service 可能会抛错，Suspense 也会抛出 promise
    runtimeVar.runtimeUpdateOrigin = null;
    runtimeVar.runtimeUpdateOriginId = null;
  }

  const renderedVersion = getModelVersion(model);

  const bind = () => {
    unsubRef.current?.();
    boundModelRef.current = model;
    unsubRef.current = subscribe([model], subscribeCallback, false, true);
  };

  // 放在 useCloneModel 之后，这样能看到它对 model 的更新
  useReattach(detachedRef, () => {
    detachedDataRef.current = { model, state: model() };
    unsubRef.current?.();
    boundModelRef.current = undefined;
  }, () => {
    const { model: detachedModel, state } = detachedDataRef.current as NonNullable<typeof detachedDataRef.current>;
    detachedDataRef.current = undefined;
    bind();
    // 补上解除订阅期间的变更
    if (!Object.is(detachedModel, model) || !Object.is(model(), state)) {
      updateState({});
    }
  });

  // 首次挂载，或者 model 引用变了
  useCommitEffect(() => {
    if (detachedRef.current || Object.is(boundModelRef.current, model)) return;
    bind();
    // 补上渲染之后、订阅之前的变更
    if (getModelVersion(model) !== renderedVersion) {
      updateState({});
    }
  }, [model]);

  return [model(), clonedModel, {
    ...status,
    service: localService,
  }];
};

export default useModel;
