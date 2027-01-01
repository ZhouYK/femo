// 模拟用户的项目，由 scripts/checkTypes.cjs 检查。不要使用 JSX：这里没有配置 jsx
import { FC } from 'react';
import {
  createStore, ErrorFlag, FemoModel, genRaceQueue, genRegister, glue, Inject, InjectProps, LoadingStatus, LocalServiceHasStatus,
  RacePromise, runtimeVar, SuspenseProvider, useBatchDerivedModel, useDerivedModel, useLocalService, useModel,
} from 'femo';

type User = { id: number; name: string };
const getUser = (id: number): Promise<User> => Promise.resolve({ id, name: '' });

export const userModel: FemoModel<User> = glue<User>({ id: 0, name: '' });
export const user: User = userModel();
export const asyncUser: Promise<User> = userModel(getUser(1));
export const raceUser: Promise<User> = userModel.race(getUser(1));

const store = createStore({ user, count: 0 });
export const scopedUser: FemoModel<User> = store.models.user;
export const snapshot: string = store.serialize();
// @ts-expect-error
export const wrongCount: string = store.models.count();
// @ts-expect-error
store.models.unknown();

export const useUser = (id: number) => {
  const [state, model, { loading, service }] = useModel(userModel, () => getUser(id), [id], { suspense: { key: `user-${id}` } });
  const [localService, status] = useLocalService(service);
  const [name] = useDerivedModel('', state, (next) => next.name);
  const [total] = useBatchDerivedModel(0, {
    source: state,
    callback: (next: User, _prev: User, sum: number, previousStatus) => sum + next.id + (previousStatus?.stateChanged ? 1 : 0),
  });
  const withStatus: LocalServiceHasStatus<User> = localService;
  const result: { name: string; total: number; loading: boolean; status: LoadingStatus; user: Promise<User>; model: FemoModel<User> } = {
    name, total, loading, status, user: withStatus(), model,
  };
  return result;
};

const register = genRegister<{ user: FemoModel<User> }>();
register.register('user', userModel);
export const picked: FemoModel<User> = register.pick('user');

const flag: ErrorFlag = 'promiseDeprecated';
const promise: RacePromise = Promise.resolve();
promise[flag] = true;
promise.promiseDeprecatedFromLocalService = true;
genRaceQueue().push(promise, flag);
export const runtimeFlag: ErrorFlag = runtimeVar.runtimePromiseDeprecatedFlag;

const List: FC<InjectProps & { title: string }> = ({ suspenseKeys }) => { suspenseKeys.map((key) => key.length); return null; };
export const InjectedList: FC<{ title: string }> = Inject(List)(1);
export const Provider: typeof SuspenseProvider = SuspenseProvider;

// 类型不能变成 any，否则下面的错误用法不会报错
// @ts-expect-error
export const wrongState: string = userModel();
// @ts-expect-error
userModel.race(getUser(1)).then((next) => next.notExist);
// @ts-expect-error
promise.notExist = true;
// @ts-expect-error
export const wrongFlag: ErrorFlag = 'other';
