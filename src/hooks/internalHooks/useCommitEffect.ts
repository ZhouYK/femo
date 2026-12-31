import { useEffect, useLayoutEffect } from 'react';
import { isServer } from '../../core/serverRelease';

// 服务端使用 useLayoutEffect 会有警告。服务端可能设置了全局的 window，所以还需要判断 document。
// React Native 也没有 document，但是会挂载组件，需要使用 useLayoutEffect。判断条件在运行期间不会变化
const isReactNative = typeof navigator !== 'undefined' && navigator.product === 'ReactNative';
const useCommitEffect = isServer || (typeof document === 'undefined' && !isReactNative) ? useEffect : useLayoutEffect;

export default useCommitEffect;
