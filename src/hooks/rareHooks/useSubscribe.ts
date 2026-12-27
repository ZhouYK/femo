import {useEffect, useState} from 'react';
import {Callback, FemoModel} from '../../../index';
import subscribe from '../../core/subscribe';
import useServerRelease from '../internalHooks/useServerRelease';

const useSubscribe = (models: FemoModel<any>[], callback: Callback, callWhenSub?: boolean) => {
  const release = useServerRelease();
  const [unsub] = useState(() => {
    const fn = subscribe(models, (...args: any[]) => {
      callback(...args);
    }, callWhenSub);
    release(fn);
    return fn;
  });

  useEffect(() => unsub, []);

}

export default useSubscribe;
