import { BindType, FemoModel, ListenType, RacePromise } from '../../index';
import { promiseDeprecated, underModelCallbackContext } from './constants';
import {ErrorFlag} from './genRaceQueue';

export type RacePromiseContext = typeof underModelCallbackContext | string;

export interface RuntimeUpdateOrigin {
  updateType: 1; // 1 代表通过 useModel 更新（目前只有 useModel 才允许 service 更新）; 其他代表直接通过 model 更新；
  model: FemoModel<any>; // useModel 使用的 model
  // useModel 还没有提交，订阅已经被回收（或者在服务端）时，onChange、onUpdate 跟随更新执行
  fallback: { isActive: () => boolean; onChange: (state: any) => void; onUpdate: (state: any) => void; };
  callbackIds: number[]; // 回调函数的唯一标识（ onUpdate、onChange、subscribe 注册的 callback 的 id）
}

export interface RuntimeVar {
  runtimePromiseDeprecatedFlag: ErrorFlag;
  runtimeDepsModelCollectedMap: Map<FemoModel<any>, number>;
  runtimeRacePromiseContext: RacePromiseContext;
  runtimeUpdateOrigin: RuntimeUpdateOrigin | null;
  runtimeUpdateOriginId: number | null;
  runtimeBeginOriginId: number | null;
  runtimeBindType: BindType;
  runtimeListenType: ListenType;
  runtimeRacePromisesCollectedSet: Set<RacePromise> | null;
  runtimeNoPreTreat: boolean;
  runtimeFromDerived: boolean;
}

const runtimeVar: RuntimeVar = {
  runtimePromiseDeprecatedFlag: promiseDeprecated,
  runtimeDepsModelCollectedMap: new Map(),
  runtimeRacePromiseContext: '',
  runtimeUpdateOrigin: null,
  runtimeUpdateOriginId: null,
  runtimeBeginOriginId: null,
  runtimeBindType: 0,
  runtimeListenType: 0,
  runtimeRacePromisesCollectedSet: null,
  runtimeNoPreTreat: false,
  runtimeFromDerived: false,
}

export default runtimeVar;
