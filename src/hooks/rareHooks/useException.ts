import {useEffect, useRef} from 'react';
import {ExceptionJudge, ManualException} from '../../../index';
import {manualThrownError} from '../../core/constants';

const useException = (...args: ExceptionJudge[]): ManualException => {
  const unmount = useRef(false);
  const exception = useRef<ManualException>({
    tryThrow: () => null,
  });
  exception.current.tryThrow = () => {
    if (unmount.current || args.some((f) => f())) {
      throw manualThrownError;
    }
  };
  useEffect(() => {
    // effect 可能会重复执行（比如 StrictMode、Activity），需要重置
    unmount.current = false;
    return () => {
      unmount.current = true;
    };
  }, []);
  return exception.current;
}

export default useException;
