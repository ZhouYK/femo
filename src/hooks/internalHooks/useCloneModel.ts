import { useRef, useState } from 'react';
import {
  ErrorFlag,
  Callback,
  FemoModel,
  LoadingStatus,
  RacePromise,
  ServiceControl,
  ServiceOptions, ServiceStatus,
} from '../../../index';
import {
  promiseDeprecated,
  promiseDeprecatedFromClonedModel, promiseDeprecatedFromLocalService,
  resolveCatchError,
} from '../../core/constants';
import { isRaceError, } from '../../core/genRaceQueue';
import { defaultReducer } from '../../core/glue';
import runtimeVar from '../../core/runtimeVar';
import { isAsync, isModel } from '../../tools';
import useReattach from './useReattach';
import useSafeUpdate from './useSafeUpdate';
import useServerRelease from './useServerRelease';

/**
 * 需要区分promise竞争是由谁引起的，由origin model还是cloned model
 * 这里变的差异会导致loading状态的处理会有不同
 * origin model引发的，意味着 cloned model的更新被取代了，则应该设置loading为false
 * cloned model引发的，意味着 cloned model自己取代了自己，则loading状态可以保持延续，不用设置
  */

export const runtimePromiseDeprecatedVarAssignment = <P>(callback: () => Promise<P>, flag: ErrorFlag) => {
  runtimeVar.runtimePromiseDeprecatedFlag = flag;
  try {
    return callback();
  } finally {
    runtimeVar.runtimePromiseDeprecatedFlag = promiseDeprecated;
  }
}

export const isDeprecatedBySelf = (err: any, p: RacePromise, flags: ErrorFlag[]) => {
  const isDeprecatedError = isRaceError(err);
  let deprecatedBySelf = false;
  const l = flags.length;
  for (let i = 0; i < l; i += 1) {
    deprecatedBySelf ||= (flags[i] in p);
  }
  return isDeprecatedError && deprecatedBySelf;
}
/**
 *
 * @param model
 * @param mutedCallback 用于减少一次组件rerender，因为异步获取状态变更时会去更新loading，所以当loading变更时静默掉订阅的回调。clonedModel中所有异步更新都应该加上这个
 * @param options
 */
const useCloneModel = <T = never>(model: FemoModel<T>, mutedCallback: Callback, options?: ServiceOptions<T>): [FemoModel<T>, Omit<ServiceStatus<T>, 'service'>] => {
  const { control } = options || {};
  const release = useServerRelease();
  const detachedRef = useRef(false);
  // cleanup 之后产生的状态，等 effect 重新执行时再更新
  const pendingStatusRef = useRef<LoadingStatus | null>(null);
  const controlRef = useRef(control);
  controlRef.current = control;
  // cleanup 时 control 的值，用于判断之后是否有变更
  const controlStateWhenDetachRef = useRef<ServiceControl | undefined>(undefined);
  const cacheControlRef = useRef<FemoModel<ServiceControl> | undefined>(undefined);
  const cacheControlOnChangeUnsub = useRef<(() => void) | undefined>(undefined);
  const cacheModelRef = useRef<FemoModel<T> | undefined>(undefined);
  const underControl = useRef(false);


  const [status, updateStatus] = useState<LoadingStatus>(() => {
    if (isModel(control)) {
      underControl.current = true;
      const r = (control as FemoModel<ServiceControl>)();
      if (r.successful) {
        model.silent(r.data);
      }
      return {
        loading: r.loading,
        successful: r.successful,
      }
    }
    return {
      loading: false,
      successful: false,
    }
  });

  const safeUpdate = useSafeUpdate();
  // force：状态没有变化时也刷新组件
  const syncUpdateStatus = (s: LoadingStatus, force = false) => {
    if (detachedRef.current) {
      pendingStatusRef.current = s;
      return;
    }
    safeUpdate(() => updateStatus((prevState) => {
      // 如果相等，则不更新
      if (
        !force
        && prevState.loading === s.loading
        && prevState.successful === s.successful
        && Object.is(prevState.error ?? null, s.error ?? null)
      ) return prevState;
      return {
        ...prevState,
        ...s,
      }
    }));
  }

  const syncFromControl = (state: ServiceControl) => {
    if (state.successful) {
      model.silent(state.data);
    }
    syncUpdateStatus({
      loading: state.loading,
      successful: state.successful,
      error: state.error,
    });
  };

  const bindControl = () => {
    cacheControlRef.current = controlRef.current;
    cacheControlOnChangeUnsub.current?.();
    cacheControlOnChangeUnsub.current = (controlRef.current as FemoModel<ServiceControl>).onChange(syncFromControl);
    release(cacheControlOnChangeUnsub.current);
  };

  if (!detachedRef.current && cacheControlRef.current !== control && isModel(control) && underControl.current) {
    bindControl();
  }

  const genClonedModel = () => {

    const statusHandleFn = <P>(p: Promise<P>, async: boolean) => {
      // 一旦调用statusHandleFn，表示已经不受外部控制状态了
      underControl.current = false;
      cacheControlRef.current = undefined;
      // 如果此时有监听，则需要解绑
      if (cacheControlOnChangeUnsub.current) {
        cacheControlOnChangeUnsub.current();
        cacheControlOnChangeUnsub.current = undefined;
      }
      // 如果传入的不是 异步数据，则直接返回
      if (!async) {
        syncUpdateStatus({
          loading: false, // loading 和 successful 更多的是表示 异步的状态
          successful: false, // 如果是同步数据，则将 successful 置为 false；successful 更多的应该表示异步更新才有有意义
          error: null,
        });
        return p;
      }
      syncUpdateStatus({
        loading: true,
        successful: false,
        error: null,
      })

      // catch 和 then 的先后顺序会影响执行顺序
      // 最优先处理错误
      p.catch((err) => {
        // 如果不是异步竞争引起的异常或者不是clonedModel(包含了local service)引起的异步竞争，则需要设置loading状态
        // 这里关键是要确定 loading 和 promise 的对应关系，如果 promise 对应的是这里的 loading，则不用设置状态，因为已经上面👆🏻promise外设置了。
        // 详细信息请看上面的 runtimePromiseDeprecatedVarAssignment 注释
        if (!isRaceError(err) || !isDeprecatedBySelf(err, p, [promiseDeprecatedFromClonedModel, promiseDeprecatedFromLocalService])) {
          syncUpdateStatus({
            loading: false,
            successful: false,
            error: isRaceError(err) ? null : err,
          });
        }
        return resolveCatchError;
      }).then((info) => {
        if (info === resolveCatchError) return;
        // 异步更新静默了订阅的回调，需要在这里刷新组件
        // 多个普通异步更新重叠时，先完成的已经把状态改成了成功，后完成的状态没有变化，但是数据变了
        syncUpdateStatus({
          successful: true,
          loading: false,
          error: null,
        }, true);
      })
      return p;
    };

    // ModelMethod<T>
    // @ts-ignore
    const fn: FemoModel<T> = (...args: never[]) => {
      // @ts-ignore
      const res = model.preTreat(...args);
      if (args.length === 0) return res;
      // 只有异步数据才会传入 mutedCallback
      if (isAsync(res)) {
        // 目前最多三个参数
        // 如果第三个参数手动传了，以手动为准
        // 没传，以传入的 mutedCallback 为准
        return statusHandleFn(model(res, defaultReducer, args[2] || mutedCallback) as Promise<T>, true);
      }
      return model(res);
    };

    const raceWithStatus = (r: any, customMutedCallback?: Callback) => {
      const async = isAsync(r);
      // 只有异步数据才静默订阅的回调，因为 loading 变更会刷新组件
      // 同步数据的 loading 等状态可能没有变化，需要靠订阅的回调来刷新
      const muted = customMutedCallback || (async ? mutedCallback : undefined);
      return statusHandleFn(model.race(r, defaultReducer, muted as Callback), async);
    };

    Object.setPrototypeOf(fn, model);
    fn.race = (...args: any[]) => {
      // @ts-ignore
      const r = model.preTreat(...args);
      return runtimePromiseDeprecatedVarAssignment(() => raceWithStatus(r, args[2]), promiseDeprecatedFromClonedModel);
    };

    // 用于外部包装，便于赋值 runtimePromiseDeprecatedVarAssignment
    // 目前在 useService 中有使用
    fn.__race__ = (...args: any[]) => {
      // @ts-ignore
      const r = model.preTreat(...args);
      return raceWithStatus(r, args[2]);
    }
    return fn;
  };

  // @ts-ignore
  const [clonedModel] = useState<FemoModel<T>>(() => {
    return genClonedModel();
  });

  const cacheClonedModelRef = useRef<FemoModel<T>>(clonedModel);

  if (!Object.is(model, cacheModelRef.current)) {
    cacheModelRef.current = model;
    cacheClonedModelRef.current = genClonedModel();
  }

  useReattach(detachedRef, () => {
    cacheControlOnChangeUnsub.current?.();
    cacheControlOnChangeUnsub.current = undefined;
    controlStateWhenDetachRef.current = cacheControlRef.current?.();
  }, () => {
    const pendingStatus = pendingStatusRef.current;
    pendingStatusRef.current = null;
    if (pendingStatus) {
      syncUpdateStatus(pendingStatus);
    }
    if (underControl.current && isModel(controlRef.current)) {
      bindControl();
      const state = (controlRef.current as FemoModel<ServiceControl>)();
      if (!Object.is(state, controlStateWhenDetachRef.current)) {
        syncFromControl(state);
      }
    }
  });

  return [cacheClonedModelRef.current, {
    ...status,
  }];
}

export default useCloneModel;
