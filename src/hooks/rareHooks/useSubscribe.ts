import {useEffect, useState} from 'react';
import {Callback, FemoModel} from '../../../index';
import subscribe from '../../core/subscribe';

const useSubscribe = (models: FemoModel<any>[], callback: Callback, callWhenSub?: boolean) => {

  // 和其他 hook 不同，这里仍然在渲染时订阅：需要逐条通知，挂载前的变更如果等挂载后再比较，中间的会丢失
  // 代价是渲染被丢弃时（服务端渲染、Suspense、渲染抛错）会残留订阅
  const [unsub] = useState(() => {
    return subscribe(models, (...args: any[]) => {
      callback(...args);
    }, callWhenSub);
  });

  useEffect(() => unsub, []);

}

export default useSubscribe;
