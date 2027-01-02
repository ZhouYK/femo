import { useCallback, useEffect, useRef, useState } from 'react';
import { FemoModel, LocalService, RaceFn, Service, ServiceOptions } from '../../../index';
import {
  promiseDeprecatedFromLocalService,
  promiseDeprecatedFromLocalServicePure,
  LocalServiceWithPure,
  pureServiceKey
} from '../../core/constants';
import { getLatestRace, markAutoLoad, unmarkAutoLoad } from '../../core/derivedWrite';
import { isRaceError } from '../../core/genRaceQueue';
import { CustomerPromise, SuspenseCache, useSuspenseCache } from '../../core/suspenseCache';
import { depsDifferent, isAsync, isDevelopment, isModel } from '../../tools';
import { runtimePromiseDeprecatedVarAssignment, StatusHolder } from './useCloneModel';
import useCommitEffect from './useCommitEffect';

const getDifferentIndex = (source: any[] = [], target: any[] = []) => {
  const sl = source.length;
  const tl = target.length;
  const max = Math.max(sl, tl);
  const min = Math.min(sl, tl);
  const res = [];
  let i = 0
  for (; i < min; i += 1) {
    if (!Object.is(source[i], target[i])) {
      res.push(i);
    }
  }
  for (; i < max; i += 1) {
    res.push(i);
  }
  return res;
}

// 服务端渲染时，没有单独的缓存就不能挂起：共用缓存会让不同的请求串用数据
const checkSuspenseCache = (type: SuspenseCache['type'], key: string, result: any) => {
  if (type !== 'missing') return;
  // 请求已经发出，避免失败时出现未处理的异常
  Promise.resolve(result).catch(() => undefined);
  throw new Error(`femo: 服务端渲染时使用 suspense.key（${key}），需要在 Suspense 外层添加 SuspenseProvider，每个请求渲染一个`);
};

// 4.0 移除了 suspenseKey。没有类型检查时，传入后没有任何效果，也不会报错。每个 key 提示一次，方便找到所有使用的地方；
// 最多提示 10 个，避免 key 是动态生成的时候一直提示
const reportedKeys = new Set<string>();
const checkRemovedOptions = (options: any) => {
  const key = options?.suspenseKey;
  if (!key || !isDevelopment() || reportedKeys.has(key) || reportedKeys.size >= 10) return;
  reportedKeys.add(key);
  console.error(`femo: options.suspenseKey（${key}）已经在 4.0 中移除，请改为 options.suspense.key`);
};

export const suspenseExpireConfig = {
  delay: 1000,
  // 需要比 React 重试渲染的时间长，比用户点击重试的时间短
  failureDelay: 100,
  // 还有其他请求没有结束时，最多再等几次 delay
  waitLimit: 4,
  // 延长保留时间的次数上限
  maxExtend: 3,
  // 多个组件加载同一个 model 时，最多重新请求几次
  maxReload: 3,
};
// 还有其他请求没有结束就被清理的 key，以及需要延长保留时间的次数。挂载后，或者没有其他请求时删除。
// 多个请求轮流被清理、重新请求时，逐次延长，避免一直不能同时完成
const earlyRemovals = new Map<string, number>();
// 组件外的 model 最近一次由哪个 key 的首次加载更新
const lastLoads = new WeakMap<FemoModel<any>, { key: string; state: any; }>();

// React 重试渲染时，若两次读取同一失败结果之间又发生了挂起，
// 说明错误边界可能仍在等待兄弟组件。本身就存在的其他请求不影响判断。
let suspensionVersion = 0;
const suspend = (promise: CustomerPromise | undefined, firstLoad: boolean): never => {
  if (firstLoad) suspensionVersion += 1;
  throw promise;
};

const delayRun = (callback: () => void, time: number) => {
  const timer: any = setTimeout(callback, time);
  // 不阻止进程退出
  timer?.unref?.();
};

// 缓存属于还没有提交的渲染时，不能马上删除，否则 React 重试时又要重新请求。
// 但是那次渲染可能会被放弃，所以一段时间后还在就要清理，避免之后一直使用旧的结果。
const expireSuspenseCache = ({ promises, deps }: SuspenseCache, key: string, firstLoad = false) => {
  const promise = promises.get(key) as CustomerPromise;
  if (promise.expiring) return;
  promise.expiring = true;
  let waited = 0;
  let waiting = false;
  const remove = () => {
    if (promises.get(key) !== promise) return;
    promises.delete(key);
    deps.delete(key);
  };
  // 正在进行的请求，以及刚结束、还没有在重试渲染中被使用的请求
  const isPending = (p: CustomerPromise) => (
    p.success === undefined
    || (!p.expiring && p.settledAt !== undefined && Date.now() - p.settledAt < suspenseExpireConfig.failureDelay)
  );
  const hasPending = () => Array.from(promises.values()).some(isPending);
  const removals = Math.min(earlyRemovals.get(key) ?? 0, suspenseExpireConfig.maxExtend);
  const removeEarly = () => {
    if (promises.get(key) !== promise) return;
    if (hasPending()) {
      // 正在等待的请求也是被清理后重新发起的，说明它们在互相等待。只是别处有一个慢的请求时不用延长，否则在错误边界中重试会没有反应
      const alternating = Array.from(promises).some(([k, p]) => isPending(p) && earlyRemovals.has(k));
      earlyRemovals.set(key, alternating ? removals + 1 : removals);
    } else {
      earlyRemovals.delete(key);
    }
    remove();
  };
  const check = () => {
    if (promises.get(key) !== promise) return;
    const pending = hasPending();
    // 还有其他请求没有结束时，React 可能正在等它们一起显示。刚结束时，也要留出重试的时间
    if (pending ? waited < suspenseExpireConfig.waitLimit * (2 ** removals) : waiting) {
      waited += 1;
      waiting = pending;
      delayRun(check, suspenseExpireConfig.delay);
      return;
    }
    removeEarly();
  };
  // 先按独立抛错处理，重试渲染时如果发现还在互相等待，会清除此标记。
  if (firstLoad && promise.success === false) {
    promise.failureExpiry = { suspensionVersion };
  }
  const start = () => {
    // 失败的结果只保留到 React 重试完，之后重新渲染（比如在错误边界中重试）需要重新请求
    if (promise.success === false) {
      // 只由定时器清理。重试渲染本身可能很慢，按时间戳在渲染中清理会导致兄弟组件反复请求。
      const { failureDelay } = suspenseExpireConfig;
      const delay = failureDelay * (4 ** removals);
      if (promise.failureExpiry) {
        delayRun(() => {
          // React 也可能让出主线程后才重试，此时才发现还在互相等待。
          if (!promise.failureExpiry && removals) delayRun(removeEarly, delay - failureDelay);
          else removeEarly();
        }, failureDelay);
      } else {
        delayRun(removeEarly, delay);
      }
    } else {
      delayRun(check, suspenseExpireConfig.delay);
    }
  };
  promise.then(start, start);
};

const useService = <T, D>(model: FemoModel<T>, clonedModel: FemoModel<T>, statusHolder: StatusHolder, service?: Service<T, D>, deps?: any[], options?: ServiceOptions): [LocalService<T, D>] => {
  const { suspense, control, autoLoad, } = options || {};
  const susKey = suspense?.key;
  checkRemovedOptions(options);
  const suspenseCache = useSuspenseCache();
  const { type: cacheType, promises: cache, deps: cacheDeps } = suspenseCache;
  const depsRef = useRef<any[] | undefined>(deps);
  const serviceRef = useRef(service);
  serviceRef.current = service;
  const clonedModelRef = useRef(clonedModel);
  clonedModelRef.current = clonedModel;
  const modelRef = useRef(model);
  modelRef.current = model;

  // 只更新 state，不改变 loading、successful、error 等异步状态
  const localServicePure = useCallback<LocalServiceWithPure<T>>((data) => {
    const state = modelRef.current();
    // 如果没有传入 service 说明不应该由途径去更新 model，这就应该直接返回。为了和 race 的返回保持一致，所以这里就返回了一个 promise。并且由于没有走
    // model 的更新，所以不用担心异步竞争的问题
    if (!serviceRef.current) return Promise.resolve(state);
    const r = serviceRef.current?.(state, data);
    return runtimePromiseDeprecatedVarAssignment(() => modelRef.current.race(r), promiseDeprecatedFromLocalServicePure)
  }, []);

  // 更新 state，且异步更新会改变 loading、successful、error 等异步状态
  const localServiceHasStatus = useCallback<LocalServiceWithPure<T>>((data) => {
    const state = clonedModelRef.current();
    // 同上
    if (!serviceRef.current) return Promise.resolve(state);
    const r = serviceRef.current?.(state, data);
    // r 为非异步数据，不会引起 loading
    return runtimePromiseDeprecatedVarAssignment(() => (clonedModelRef.current.__race__ as RaceFn<T>)(r), promiseDeprecatedFromLocalService);
  }, []);

  // 赋值
  // 这个会在 useLocalService 里面使用
  if (!localServiceHasStatus[pureServiceKey]) {
    localServiceHasStatus[pureServiceKey] = localServicePure;
  }


  // 渲染时自动发出的请求
  const autoLoadRef = useRef<Promise<any> | undefined>(undefined);
  const autoRace = (request: any) => {
    const p = clonedModel.race(request);
    autoLoadRef.current = getLatestRace(model);
    return p;
  };

  const firstRenderFlagRef = useRef(true);
  const mountedRef = useRef(false);
  const [checkingFailure, setCheckingFailure] = useState(false);
  // 首次渲染使用的缓存
  const usedPromiseRef = useRef<CustomerPromise | undefined>(undefined);

  const susPersist = suspense?.persist;
  let depsIsDifferent = false;
  let reloads = 0;
  // 没有开启 persist 时，只有首次渲染会使用缓存。挂载后不能再读取或者删除，它可能属于其他正在加载的组件
  const canUseCache = susPersist || !mountedRef.current;
  const isFirstLoad = suspenseCache.retain && !mountedRef.current;

  // 首次加载时组件会挂起，状态随着被丢弃的渲染丢失了，需要从缓存中恢复。组件自己的请求还在进行时，由它更新状态
  const restoreStatus = (successful: boolean, error: any = null) => {
    if (!isModel(control) && !statusHolder.current.loading) statusHolder.current = { loading: false, successful, error };
  };

  const promise = susKey && canUseCache ? cache.get(susKey) : undefined;
  if (susKey && promise) {
    const dps = cacheDeps.get(susKey);
    depsIsDifferent = depsDifferent(dps, deps);
    if (!depsIsDifferent) {
      if (promise.success) {
        // 如果是组件内的model，或者在发生throw的组件中生成的model，会在初始Suspense完成后完全重新生成（发生Suspense组件的特性：会恢复到throw前状态，再次尝试执行）
        // 所以这里需要将最后的data静默更新到model中去
        const usedByModel = isFirstLoad && promise.used?.model === model;
        if (!usedByModel) {
          clonedModel.silent(promise.data);
          promise.used = { model, state: model() };
          lastLoads.set(model, { key: susKey, state: model() });
        } else if (firstRenderFlagRef.current && !Object.is(promise.used?.state, model())) {
          // 首次渲染可能重试多次。等待期间，组件外的 model 被其他更新改变了（比如重置，或者加载了其他数据），不能确定缓存是否还有效，需要重新请求
          const last = lastLoads.get(model);
          if ((promise.reloads ?? 0) >= suspenseExpireConfig.maxReload && last && last.key !== susKey && Object.is(last.state, model())) {
            // 多个组件加载同一个 model 时会互相改变，重新请求的次数需要有上限，否则会不停地请求
            clonedModel.silent(promise.data);
            promise.used = { model, state: model() };
            lastLoads.set(model, { key: susKey, state: model() });
          } else {
            cache.delete(susKey);
            reloads = (promise.reloads ?? 0) + 1;
          }
        }
        // 使用了缓存的数据，状态也要一致：组件之前可能加载失败过，缓存来自使用同一个 key 的其他组件
        if (!usedByModel || (firstRenderFlagRef.current && !reloads)) restoreStatus(true);
        if (firstRenderFlagRef.current && !reloads) {
          firstRenderFlagRef.current = false;
        }
      } else if (promise.success === false) {
        // 首次读到失败时让当前组件再渲染一次。组件正常返回后，React 会立即执行这次更新，
        // 即使同一 Suspense 中的其他组件还在等待，此时可以延长保留时间。
        // 自身抛错时更新会被丢弃，但重试期间还挂起过其他组件时，仍要按原来的退避延长。
        if (isFirstLoad) {
          const waiting = promise.failureExpiry && promise.failureExpiry.suspensionVersion !== suspensionVersion;
          if (waiting || (checkingFailure && usedPromiseRef.current === promise)) {
            promise.failureExpiry = undefined;
          } else if (!promise.expiring && !checkingFailure) {
            setCheckingFailure(true);
          }
        }
        // service 中对组件外的 model 使用了 race，被其他请求竞争掉了。这时没有数据，不能当作成功输出初始值
        if (cacheType === 'scoped' && isRaceError(promise.error)) {
          throw new Error(`femo: 服务端渲染时，suspense.key（${susKey}）的请求被其他请求竞争掉了。请不要在 service 中对组件外的 model 使用 race`);
        }
        if (firstRenderFlagRef.current) {
          firstRenderFlagRef.current = false;
          if (!mountedRef.current) restoreStatus(false, isRaceError(promise.error) ? null : promise.error);
        }
      } else {
        suspend(promise, isFirstLoad);
      }
    }
  }

  // control：组件第一次挂载时，service的调用会被跳过
  if (firstRenderFlagRef.current && typeof service === 'function' && !isModel(control)) {
    firstRenderFlagRef.current = false;
    // 只有开启了 autoLoad 才会去主动发请求
    if (autoLoad) {
      const result = service(clonedModel(), undefined, []);
      if (isAsync(result)) {
        if (susKey) {
          checkSuspenseCache(cacheType, susKey, result);
          let request: Promise<any> = autoRace(result);
          // 组件会挂起，不会提交，所以现在就标记
          markAutoLoad(autoLoadRef.current);
          if (cacheType === 'scoped') {
            // 组件外的 model 会被多个请求共享。被其他请求竞争掉时，仍然使用自己的数据
            request = request.catch((err) => (isRaceError(err) ? result : Promise.reject(err)));
          }
          const p: CustomerPromise = request.then((data) => {
            p.success = true;
            p.data = data;
            p.settledAt = Date.now();
            lastLoads.set(model, { key: susKey, state: model() });
          }).catch((err) => {
            p.success = false;
            p.error = err;
            p.settledAt = Date.now();
            return Promise.reject(err);
          });
          p.reloads = reloads;
          cache.set(susKey, p);
          cacheDeps.set(susKey, deps);
          suspend(p, isFirstLoad);
        }
        // 这里更新了loading，会跳过当次渲染
        autoRace(result);
      } else if (depsIsDifferent) {
        // 首次渲染出现了suspense状态下依赖变更的情况，这时会跳过上面的throw逻辑，重新执行一遍首次的请求逻辑
        // 当发现这次请求不是异步更新时，为了避免首次数据出现重置的情况（重置是发生suspense组件的特性），需要将上一次的promise throw出去以保证首次渲染时有数据
        if (isFirstLoad && promise?.used) {
          // 上一次的数据已经在被丢弃的渲染中使用过了，现在需要使用新的数据
          cache.delete(susKey as string);
          clonedModel.race(result);
        } else if (promise?.success) {
          clonedModel.silent(promise.data);
        } else if (promise?.success === undefined ) {
          suspend(promise, isFirstLoad);
        }
      } else {
        clonedModel.race(result);
      }
    }
  }


  if (depsDifferent(depsRef.current, deps)) {
    if (susKey && susPersist && cache.has(susKey) && !depsIsDifferent) {
      cache.delete(susKey);
    } else if (typeof service === 'function') {
        // 只有开启了 autoLoad 才会主动发请求
        if (autoLoad) {
          const result = service(clonedModel(), undefined, getDifferentIndex(depsRef.current, deps));
          if (isAsync(result)) {
            if (susPersist && susKey) checkSuspenseCache(cacheType, susKey, result);
            const p = autoRace(result);
            if (susPersist && susKey) {
              markAutoLoad(autoLoadRef.current);
              const tmpP: CustomerPromise = p.then((data) => {
                tmpP.success = true;
                tmpP.data = data;
                tmpP.settledAt = Date.now();
              }).catch((err) => {
                tmpP.success = false;
                tmpP.error = err;
                tmpP.settledAt = Date.now();
                return Promise.reject(err);
              });
              cache.set(susKey, tmpP);
              cacheDeps.set(susKey, deps);
              throw tmpP;
            }
          } else if (depsIsDifferent) {
            // 如果当次是非异步更新且上一次是suspense状态，不管上一个promise有没有更新成功，都将其竞争掉
            cache.delete(susKey as string);
            clonedModel.race(result);
          } else {
            // 现在 race 可作用于非异步数据
            clonedModel.race(result);
          }
        }
      }
    depsRef.current = [...(deps || [])];
  } else if (susKey && canUseCache && cache.has(susKey)) {
    if (depsIsDifferent) {
      // 依赖不同，说明缓存属于另一次还没有提交的渲染（比如 startTransition 中的更新）。直接删除会让它重试时重新请求，不断循环
      expireSuspenseCache(suspenseCache, susKey);
    } else if (isFirstLoad) {
      // 首次渲染不一定会提交：同一个 Suspense 中还有其他组件在等待时，这次渲染会被丢弃，组件的状态也不会保留。等挂载后再删除
      usedPromiseRef.current = cache.get(susKey);
      expireSuspenseCache(suspenseCache, susKey, true);
    } else {
      cache.delete(susKey);
    }
  }

  // 渲染可能不会提交（比如 transition 被放弃、Activity 隐藏），所以提交时才标记。
  // 派生 hook 在 useEffect 中写回 model，所以要在它之前标记，等同一次提交的 effect 都执行完后清除
  useCommitEffect(() => { markAutoLoad(autoLoadRef.current); });
  useEffect(() => {
    const race = autoLoadRef.current;
    autoLoadRef.current = undefined;
    if (race) Promise.resolve().then(() => unmarkAutoLoad(race));
  });

  useEffect(() => {
    mountedRef.current = true;
    earlyRemovals.delete(susKey as string);
    if (usedPromiseRef.current && cache.get(susKey as string) === usedPromiseRef.current) {
      cache.delete(susKey as string);
    }
    usedPromiseRef.current = undefined;
    return () => {
      cache.delete(susKey as string);
      cacheDeps.delete(susKey as string);
    };
  }, []);
  return [localServiceHasStatus as LocalService<T>];
}

export default useService;
