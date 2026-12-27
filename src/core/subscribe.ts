import { Callback, FemoModel, UnsubCallback } from '../../index';
import {gluerUniqueFlagKey, gluerUniqueFlagValue} from './constants';
import runtimeVar from './runtimeVar';
import unsubscribe, { modelToCallbacksMap, callbackToModelsMap } from './unsubscribe';
import {isArray} from '../tools';

export const callbackCount = {
  num: 0,
};

// 恢复订阅时使用原来的顺序：effect 是子组件先执行，直接订阅会让子组件先收到通知
let restoringOrder: number | null = null;
const orderMap = new WeakMap<Callback, number>();
export const withOrder = (order: number, fn: () => void) => {
  const outer = restoringOrder;
  restoringOrder = order;
  try {
    fn();
  } finally {
    restoringOrder = outer;
  }
};

// 占用一个序号，表示组件在渲染时的先后（父组件先于子组件）
export const nextOrder = () => {
  const order = callbackCount.num;
  callbackCount.num += 1;
  return order;
};

const maxOrderMap = new WeakMap<Set<Callback>, number>();
const unsortedSet = new WeakSet<Set<Callback>>();

// 恢复大量订阅时，逐个插入到原来的位置会很慢。这里只做标记，下次通知之前再统一排序
const addCallback = (set: Set<Callback>, callback: Callback) => {
  const order = orderMap.get(callback) as number;
  const maxOrder = maxOrderMap.get(set) ?? -1;
  if (order < maxOrder) {
    unsortedSet.add(set);
  } else {
    maxOrderMap.set(set, order);
  }
  set.add(callback);
};

export const sortCallbacks = (set?: Set<Callback>) => {
  if (!set || !unsortedSet.has(set)) return;
  unsortedSet.delete(set);
  const callbacks = Array.from(set).sort((a, b) => (orderMap.get(a) as number) - (orderMap.get(b) as number));
  set.clear();
  callbacks.forEach((callback) => set.add(callback));
};

/**
 *
 * @param deps 监听的model数组
 * @param cb 监听回调
 * @param callWhenSub 是否在注册监听时执行一次监听回调
 * @param noCallbackWrapper false：进行包装；true：不进行包装
 */
const subscribe = (deps: FemoModel<any>[], cb: Callback, callWhenSub = true, noCallbackWrapper?: boolean): UnsubCallback => {
  if (!isArray(deps)) {
    throw new Error(`Error: the first param must be array！${ deps }`);
  }

  let callback = cb;
  if (!noCallbackWrapper) {
    // 每一个callback传进来都会被包装，所以可以保证每次订阅的callback都是唯一的
    callback = (...args: any[]) => {
      return cb(...args);
    }
  }

  if (typeof callback !== 'function') {
    throw new Error(`Error: the second param muse be function! ${ callback }`);
  }

  const copyDeps = deps;
  const initialDepsValue: any[] = [];
  for (let i = 0; i < copyDeps.length; i += 1) {
    const dep = copyDeps[i];
    if (typeof dep !== 'function') {
      console.trace();
      throw new Error(`Error: dependency ${dep}, is not function.`);
    }
    // @ts-ignore
    if (dep[gluerUniqueFlagKey] !== gluerUniqueFlagValue) {
      console.error(`Warning: dependency ${dep}, is not defined by gluer. Please check it!`)
    }
    initialDepsValue.push((dep as (...args: any[]) => any)());
  };

  const setDeps = copyDeps.length !== 0;
  // 如果传入依赖为空数组，则不建立依赖。只会执行在初始化的时候执行一次回调。
  if (setDeps) {
    callback.__id = nextOrder();
    orderMap.set(callback, restoringOrder ?? callback.__id);
    callback.__bind_type = runtimeVar.runtimeBindType;
    callback.__listen_type = runtimeVar.runtimeListenType;
    // 依赖与函数的映射
    const l = copyDeps.length;
    for (let i = 0; i < l; i += 1) {
      const dep = copyDeps[i];
      const set = modelToCallbacksMap.get(dep) ?? new Set<Callback>();
      addCallback(set, callback);
      modelToCallbacksMap.set(dep, set);
    }
    // 每次绑定都重新设置callback对应的依赖数组
    // 所以如果有两次或两次以上同一callback的设置，对应的model会以最后一次设置的model数组为准
    // 但是由于 subscribe 内部对每一个传入的callback进行了一次包装，所以这里的callback永远不会重复。
    callbackToModelsMap.set(callback, new Set<FemoModel<any>>(copyDeps));
  }

  // 映射建立完毕之后，初始化时，执行一次回调，注入初始值
  // 为什么是映射建立完之后再执行？因为需要引起更新，否则第一次初始化的时候无论如何都不会引起更新，这样行为就不一致
  if (callWhenSub) {
    callback(...initialDepsValue);
  }

  const unsubCallback: UnsubCallback = () => {
    // 不等于0才去解除依赖
    if (setDeps) {
      unsubscribe(copyDeps, callback);
    }
  };

  unsubCallback.__id = callback.__id;

  return unsubCallback;
};

export default subscribe;
