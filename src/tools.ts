import { FemoModel, HandleFunc } from '../index';
import {promiseTouchedByModel, gluerUniqueFlagKey, gluerUniqueFlagValue} from './core/constants';
import runtimeVar from './core/runtimeVar';

export const getType = (arg: any) => Object.prototype.toString.call(arg);
export const isPlainObject = (target: any) => getType(target) === '[object Object]';
export const isPromise = (target: any) => getType(target) === '[object Promise]';
export const isAsync = (target: any) => {
  const type = getType(target);
  return type === '[object AsyncFunction]' || type === '[object Promise]'
};
export const isArray = (target: any) => getType(target) === '[object Array]';

export const tagPromise = (p: Promise<any>) => {
  Object.defineProperty(p, promiseTouchedByModel, {
    value: true,
    writable: false,
    configurable: false,
    enumerable: false,
  });
};

export const isTagged = (p: Promise<any>) => {
  // @ts-ignore
  return p[promiseTouchedByModel];
}

export const isModel = (model: any) => {
  if (!model) return false;
  return model[gluerUniqueFlagKey] === gluerUniqueFlagValue;
}

// useModel 等 hook 返回的 model 是包装过的，原型是传入的 model。只有传入的 model 会通知监听者
export const getOriginModel = <T>(model: FemoModel<T>): FemoModel<T> => {
  const origin = Object.getPrototypeOf(model);
  return isModel(origin) ? getOriginModel(origin) : model;
}

export const composeReducer = <S, D, >(...args: HandleFunc<S, D, any>[]) => {
  if (args.length === 0) {
    throw new Error('composeReducer needs at least 1 param, but got 0');
  }
  return args.reduce((pre, cur, currentIndex) => {
    if (!currentIndex) {
      return pre;
    }
    return (state: S, data: D) => {
      const beforeState = pre(state, data);
      if (isAsync(beforeState)) {
        const { runtimeFromDerived} = runtimeVar;
        return beforeState.then((s: S) => {
          runtimeVar.runtimeFromDerived = runtimeFromDerived;
          return cur(s, data);
        })
      }
      return cur(beforeState, data);
    }
  }, args[0]);
}

/**
 * 脚标越小，数据越老；大脚标元素覆盖小脚标元素，即新数据合并到老数据
 * @param arr
 */
export const mergeCurToPre = <T extends Record<string, any>>(arr: T[]) => {
  return (arr || []).reduce((pre, cur) => {
    if (isPlainObject(pre) && isPlainObject(cur) && !Object.is(pre, cur)) {
      return {
        ...pre,
        ...cur
      }
    }
    return cur;
  }, {});

}

export const isDevelopment = () => {
  return process.env.NODE_ENV === 'development';
}

export const depsDifferent = (source: any[] = [], target: any[] = []) => {
  if ((source ?? []).length !== (target ?? []).length) return true;
  const l = source?.length ?? 0;
  for (let i = 0; i < l; i += 1) {
    if (!Object.is(source[i], target[i])) {
      return true;
    }
  }
  return false;
}
