import { FemoModel, ListenType, RacePromise } from '../../index';
import { promiseDeprecated, underModelCallbackContext } from './constants';
import {ErrorFlag} from './genRaceQueue';

export type RacePromiseContext = typeof underModelCallbackContext | string;

export interface RuntimeUpdateOrigin {
  // 只有 useModel 的 service 引起的更新才有。useModel 的 onChange、onUpdate 只响应自己的 service，所以跟随更新传递，不需要订阅 model
  model: FemoModel<any>; // 需要更新的 model
  onChange: (state: any) => void;
  onUpdate: (state: any) => void;
}

export interface RuntimeVar {
  runtimePromiseDeprecatedFlag: ErrorFlag;
  runtimeDepsModelCollectedMap: Map<FemoModel<any>, number>;
  runtimeRacePromiseContext: RacePromiseContext;
  runtimeUpdateOrigin: RuntimeUpdateOrigin | null;
  runtimeUpdateOriginId: number | null;
  runtimeBeginOriginId: number | null;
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
  runtimeListenType: 0,
  runtimeRacePromisesCollectedSet: null,
  runtimeNoPreTreat: false,
  runtimeFromDerived: false,
}

export default runtimeVar;
