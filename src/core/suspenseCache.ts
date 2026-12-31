import * as React from 'react';
import type { FemoModel } from '../../index';
import { isServer } from './serverRelease';

// 只记录本轮首次挂起渲染里正在写入的 model，避免唤醒同一 model 的未挂载读取者。
export type CacheReadToken = { active?: { model: FemoModel<any>; id: number; }; };

export type CustomerPromise<T = any> = {
  readToken?: CacheReadToken;
  success?: boolean;
  data?: T;
  error?: any;
  expiring?: boolean;
  // 请求结束的时间，用于识别刚结束但还没有在重试渲染中被使用的请求
  settledAt?: number;
  // 首次渲染使用过这份数据的 model，以及使用后 model 的值
  used?: { model: any; state: any; transformed?: boolean; };
  // 因为 model 被其他更新改变而重新发起的请求
  reloads?: number;
} & Promise<T>;

export interface SuspenseCache {
  // shared：所有组件共用；scoped：只属于一次服务端渲染；missing：服务端渲染时没有使用 SuspenseProvider，不会写入
  type: 'shared' | 'scoped' | 'missing';
  // 首次渲染使用后，是否保留到组件挂载。服务端不会挂载组件，不能保留，否则之后的请求会使用它
  retain: boolean;
  promises: Map<string, CustomerPromise>;
  deps: Map<string, any[] | undefined>;
}

const createCache = (type: SuspenseCache['type']): SuspenseCache => ({ type, retain: type === 'shared', promises: new Map(), deps: new Map() });
const sharedCache = createCache('shared');
const missingCache = createCache('missing');
const sharedCacheInServer: SuspenseCache = { ...sharedCache, retain: false };

// React Server Components 中没有 createContext，但是可以引入 femo 读取 model，所以不能在加载时报错
const SuspenseCacheContext = React.createContext ? React.createContext<SuspenseCache | null>(null) : null;

// React 17 没有 useSyncExternalStore，它的服务端渲染也不支持 Suspense。
// 这里用 toString 是为了避免打包工具在 React 17 下提示找不到这个导出
const useSyncExternalStore = (React as any)['useSyncExternalStore'.toString()];
const subscribeNothing = () => () => undefined;

/**
 * 没有 window 不一定是在服务端渲染（比如 Ink），而服务端渲染时一定会调用 getServerSnapshot。
 * 判断条件在运行期间不会变化，所以 hook 的数量是固定的
 */
// 服务端设置了全局的 window 时，不会当成服务端渲染。但是没有 document 就不会是在 hydrate，可以用同样的方法判断
const noDocument = typeof document === 'undefined';
const useServerRendering: () => boolean = (isServer || noDocument) && useSyncExternalStore
  ? () => useSyncExternalStore(subscribeNothing, () => false, () => true)
  : () => false;

export const useSuspenseCache = (): SuspenseCache => {
  const scopedCache = React.useContext(SuspenseCacheContext as React.Context<SuspenseCache | null>);
  if (!useServerRendering()) return sharedCache;
  if (!isServer) return sharedCacheInServer;
  return scopedCache || missingCache;
};

/**
 * 在服务端为每次渲染提供单独的缓存，避免不同的请求串用数据。浏览器中仍然使用共用的缓存：
 * 首次渲染被挂起时，外层组件的状态也可能被丢弃，缓存放在状态中会导致重复请求
 */
const SuspenseProvider: React.FC<{ children?: React.ReactNode; }> = (props) => {
  // eslint-disable-next-line react/prop-types
  const { children } = props;
  const Context = SuspenseCacheContext as React.Context<SuspenseCache | null>;
  const [cache] = React.useState(() => createCache('scoped'));
  // 不使用 JSX：类型声明会引用到这个文件，没有配置 jsx 的 TypeScript 项目会报错
  return React.createElement(Context.Provider, { value: cache }, children);
};

export default SuspenseProvider;
