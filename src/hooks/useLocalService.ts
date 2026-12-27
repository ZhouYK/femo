import { useCallback, useRef, useState } from 'react';
import {
  IndividualServiceOptions,
  LoadingStatus,
  LocalService,
  LocalServiceHasStatus,
} from '../../index';
import {
  promiseDeprecatedFromLocalService, promiseDeprecatedFromLocalServicePure,
  pureServiceKey,
  resolveCatchError
} from '../core/constants';
import { isRaceError, } from '../core/genRaceQueue';
import { isDeprecatedBySelf } from './internalHooks/useCloneModel';
import useReattach, { useDetachedRef } from './internalHooks/useReattach';

const defaultOptions: IndividualServiceOptions = {
  bubble: false,
};

const useLocalService = <S, D>(service: LocalService<S, D>, options?: IndividualServiceOptions): [LocalService<S, D>, LoadingStatus] => {
  const detachedRef = useDetachedRef();
  // cleanup 之后产生的状态，等 effect 重新执行时再更新
  const pendingStatusRef = useRef<LoadingStatus | null>(null);
  const serviceRef = useRef<LocalServiceHasStatus<S>>(service);
  serviceRef.current = service;
  const optionsRef = useRef({
    ...defaultOptions,
    ...options,
  });
  optionsRef.current = {
    ...defaultOptions,
    ...options,
  };

  const [status, updateStatus] = useState<LoadingStatus>(() => {
    return {
      loading: false,
      successful: false,
    }
  });

  const syncUpdateStatus = (s: LoadingStatus) => {
    if (detachedRef.current === 'cleanup') {
      pendingStatusRef.current = s;
      return;
    }
    updateStatus((prevState) => ({
      ...prevState,
      ...s,
    }));
  };

  const newService = useCallback<LocalService<S>>((data) => {
    const { bubble } = optionsRef.current;
    const resultService = bubble ? serviceRef.current : serviceRef.current[pureServiceKey] as LocalService<S>;
    const p = resultService(data);
    syncUpdateStatus({
      loading: true,
      successful: false,
    });
    // catch 和 then 的先后顺序会影响执行顺序
    // 最优先处理错误
    p.catch((err) => {
      // 如果不是异步竞争引起的异常，则需要设置loading状态
      // 详细信息请看 useCloneModel
      if (!isRaceError(err) || !isDeprecatedBySelf(err, p, [promiseDeprecatedFromLocalService, promiseDeprecatedFromLocalServicePure])) {
        syncUpdateStatus({
          loading: false,
          successful: false,
        });
      }
      return resolveCatchError;
    }).then((info) => {
      if (info === resolveCatchError) return;
      syncUpdateStatus({
        loading: false,
        successful: true,
      });
    });
    return p;

  }, []);

  useReattach(detachedRef, () => undefined, () => {
    const pendingStatus = pendingStatusRef.current;
    pendingStatusRef.current = null;
    if (pendingStatus) {
      syncUpdateStatus(pendingStatus);
    }
  });

  return [newService, status];
}

export default useLocalService;
