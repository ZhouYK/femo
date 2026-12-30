import type { FemoModel, Store } from '../../index';
import glue from './glue';

const invalidState = () => new TypeError('createStore 只支持可无损序列化的 JSON 数据');

// JSON.stringify 会丢弃 undefined、把非有限数变成 null、调用 toJSON 等，导致水合时拿到不同的数据。
const checkValue = (value: unknown, ancestors: Set<object>) => {
  if (typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return;
  if (typeof value !== 'object') throw invalidState();
  if (value === null) return;
  if (ancestors.has(value)) throw invalidState();

  const keys = Reflect.ownKeys(value);
  const proto = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    // 普通稠密数组只有按顺序排列的下标和最后的 length。
    if (proto !== Array.prototype || keys.pop() !== 'length' || keys.length !== value.length) throw invalidState();
  } else if (proto !== Object.prototype && proto !== null) {
    throw invalidState();
  }

  ancestors.add(value);
  keys.forEach((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor?.enumerable || !('value' in descriptor)) throw invalidState();
    checkValue(descriptor.value, ancestors);
  });
  ancestors.delete(value);
};

const serialize = (state: object): string => {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) {
    throw new TypeError('createStore 需要一个以 model 名为键的对象');
  }
  checkValue(state, new Set());
  return JSON.stringify(state);
};

const createStore = <S extends object>(initialState: S): Store<S> => {
  // 即使复用同一个初始值对象，不同请求也不共享深层数据。
  const state: S = JSON.parse(serialize(initialState));
  const keys = Object.keys(state) as (keyof S)[];
  const models: { [K in keyof S]: FemoModel<S[K]> } = Object.create(null);
  keys.forEach((key) => {
    models[key] = glue(state[key]);
  });
  return {
    models: Object.freeze(models),
    serialize: () => {
      const snapshot = Object.create(null);
      keys.forEach((key) => { snapshot[key] = models[key](); });
      return serialize(snapshot);
    },
  };
};

export default createStore;
