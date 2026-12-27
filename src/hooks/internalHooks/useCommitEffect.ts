import { useEffect, useLayoutEffect } from 'react';
import { isServer } from '../../core/reclaim';

/**
 * 在组件提交后、浏览器绘制前执行。
 * 服务端不会执行 effect，使用 useEffect 是为了避免 React 17/18 对 useLayoutEffect 的警告
 */
const useCommitEffect = isServer ? useEffect : useLayoutEffect;

export default useCommitEffect;
