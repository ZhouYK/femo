import { useEffect, useLayoutEffect } from 'react';

/**
 * 在组件提交后、浏览器绘制前执行，用于订阅 model。
 * 不能在渲染时订阅：渲染可能会被丢弃（服务端渲染、Suspense、渲染抛错），此时 React 不会通知组件清理，订阅会一直残留。
 * 渲染之后、订阅之前的变更，需要在订阅时和渲染使用的值做比较，不一致则刷新。
 *
 * 服务端不会执行 effect，使用 useEffect 是为了避免 React 17/18 对 useLayoutEffect 的警告
 */
const useCommitEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export default useCommitEffect;
