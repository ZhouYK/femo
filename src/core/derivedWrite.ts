import { Callback, FemoModel } from '../../index';
import { getOriginModel, isAsync } from '../tools';

/**
 * 派生 hook 写回 model 的是计算结果，已经执行过 reducer。
 * 用写回时传入的 mutedCallback 来识别：每个派生 hook 有自己的 callback，不会影响回调中的其他 race。
 * 值表示是否保留 model 正在进行的请求
 */
const derivedCallbacks = new WeakMap<Callback, boolean>();

export const markDerivedWrite = (callback: Callback, keepRace: boolean) => {
  derivedCallbacks.set(callback, keepRace);
};

export const isDerivedWrite = (data: any, callback?: Callback) => (
  callback !== undefined && derivedCallbacks.has(callback) && !isAsync(data)
);

export const isRaceKept = (data: any, callback?: Callback) => (
  isDerivedWrite(data, callback) && derivedCallbacks.get(callback as Callback) === true
);

// 获取 model 最近一次还没有结束的请求
export const latestRaceGetters = new WeakMap<FemoModel<any>, () => Promise<any> | undefined>();
const getLatestRace = (model: FemoModel<any>) => latestRaceGetters.get(getOriginModel(model))?.();

// useModel 等 hook 在渲染时自动发出的请求。只记录到这次渲染提交，之后就和其他请求一样
const autoLoads = new WeakSet<Promise<any>>();
export const markAutoLoad = (model: FemoModel<any>) => {
  const race = getLatestRace(model);
  if (race) autoLoads.add(race);
  return race;
};
export const unmarkAutoLoad = (race: Promise<any>) => { autoLoads.delete(race); };
export const isAutoLoading = (model: FemoModel<any>) => {
  const race = getLatestRace(model);
  return race !== undefined && autoLoads.has(race);
};
