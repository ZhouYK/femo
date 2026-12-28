import { useCallback, useRef, useState } from 'react';
import {
  IndividualServiceOptions,
  LoadingStatus,
  LocalService,
} from '../../index';
import {
  LocalServiceWithPure,
  pureServiceKey,
  resolveCatchError
} from '../core/constants';
import { isRaceError, } from '../core/genRaceQueue';
import { useRaceTracker, useRaceTrackerEffect } from './internalHooks/useRaceTracker';
import useReattach from './internalHooks/useReattach';

const defaultOptions: IndividualServiceOptions = {
  bubble: false,
};

const useLocalService = <S, D>(service: LocalService<S, D>, options?: IndividualServiceOptions): [LocalService<S, D>, LoadingStatus] => {
  const detachedRef = useRef(false);
  // cleanup 之后产生的状态，等 effect 重新执行时再更新
  const pendingStatusRef = useRef<LoadingStatus | null>(null);
  const tracker = useRaceTracker(true);
  const serviceRef = useRef<LocalServiceWithPure<S>>(service);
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
    if (detachedRef.current) {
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
    const p = tracker.race(() => resultService(data));
    const { settle, isIgnored } = tracker.track(p);
    syncUpdateStatus({
      loading: true,
      successful: false,
    });
    // catch 和 then 的先后顺序会影响执行顺序
    // 最优先处理错误
    p.catch((err) => {
      if (isIgnored(isRaceError(err))) return resolveCatchError;
      settle();
      syncUpdateStatus({
        loading: false,
        successful: false,
      });
      return resolveCatchError;
    }).then((info) => {
      if (info === resolveCatchError) return;
      settle();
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

  useRaceTrackerEffect(tracker, ({ loading, successful }) => syncUpdateStatus({ loading, successful }));

  return [newService, status];
}

export default useLocalService;
