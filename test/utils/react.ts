/**
 * 在 React 17/18/19 的开发、生产模式下行为一致的测试工具。
 *
 * 只依赖 react 和 react-dom：@testing-library 的单个版本无法同时支持 17 和 19，且依赖 act，而 18+ 的生产包不提供 act。
 */
import { createElement, ReactElement, useEffect, useLayoutEffect, version } from 'react';
import * as ReactDOM from 'react-dom';

interface WaitOptions {
  timeout?: number;
}

const env = globalThis as any;
const dom = ReactDOM as any;

export const reactMajor = Number(version.split('.')[0]);
export const isProduction = process.env.NODE_ENV === 'production';
export const isDevelopment = process.env.NODE_ENV === 'development';

// React 17 会对 act 之外的更新给出警告，而这里的用例需要验证真实的异步更新，所以忽略这类警告
if (reactMajor < 18) {
  const originalError = console.error;
  beforeAll(() => {
    console.error = (...args: any[]) => {
      if (/not wrapped in act/.test(args[0])) return;
      originalError.call(console, ...args);
    };
  });
  afterAll(() => {
    console.error = originalError;
  });
}

const mounted = new Set<() => void>();

// 用例失败时可能来不及卸载，统一在这里清理，避免影响后面的用例
afterEach(() => {
  mounted.forEach((unmount) => unmount());
});

interface KnownIssue {
  // 在什么环境下存在这个问题
  when: boolean;
  issue: string;
  // 问题对应的断言结果：toBe(expected) 实际得到 received
  expected: any;
  received: any;
}

/**
 * 标记尚未修复的问题。
 * 满足 when 时预期用例因指定的断言而失败：
 * - 用例通过了，说明问题已修复，会报错提醒移除标记
 * - 因为其他原因失败，说明有新的问题，原样抛出错误
 */
export const testKnownIssue = ({ when, issue, expected, received }: KnownIssue, name: string, fn: () => any) => {
  if (!when) {
    test(name, fn);
    return;
  }
  test(`${name} [known issue: ${issue}]`, async () => {
    try {
      await fn();
    } catch (e) {
      const { matcherResult } = e as any;
      if (matcherResult && Object.is(matcherResult.expected, expected) && Object.is(matcherResult.actual, received)) return;
      throw e;
    }
    throw new Error(`${issue} 在当前环境下已修复，请移除 testKnownIssue 标记`);
  });
};

const getAct = (): ((callback: () => any) => any) => {
  // 18+ 的生产包没有 act，用 flushSync 同步地完成渲染和 effect
  if (isProduction && reactMajor >= 18) return (callback) => {
    dom.flushSync(() => { callback(); });
  };
  /* eslint-disable @typescript-eslint/no-var-requires,global-require */
  // 18.3 开始从 react 中导出 act
  const { act: reactAct } = require('react');
  return reactAct || require('react-dom/test-utils').act;
  /* eslint-enable @typescript-eslint/no-var-requires,global-require */
};

const rawAct = getAct();

export const act = (callback: () => any) => {
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  // 只在 act 内部开启。等待异步更新时保持关闭，让 React 按正常的调度去渲染
  env.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    // 忽略返回值，避免 act 把同步的调用当成异步处理
    rawAct(() => { callback(); });
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
};

export const render = (element: ReactElement) => {
  const container = document.createElement('div');
  document.body.appendChild(container);

  let update: (el: ReactElement) => void;
  let destroy: () => void;
  if (reactMajor >= 18) {
    // eslint-disable-next-line @typescript-eslint/no-var-requires,global-require
    const root = require('react-dom/client').createRoot(container);
    update = (el) => root.render(el);
    destroy = () => root.unmount();
  } else {
    update = (el) => { dom.render(el, container); };
    destroy = () => { dom.unmountComponentAtNode(container); };
  }

  act(() => update(element));

  const unmount = () => {
    if (!mounted.delete(unmount)) return;
    act(destroy);
    container.remove();
  };
  mounted.add(unmount);

  return {
    container,
    rerender: (el: ReactElement) => act(() => update(el)),
    unmount,
  };
};

export const renderHook = <R>(callback: () => R) => {
  const result = {} as { current: R };
  const listeners = new Set<() => void>();

  const TestComponent = () => {
    const value = callback();
    // 只记录真正提交了的结果。渲染可能会被 React 丢弃，此时页面并没有更新
    useLayoutEffect(() => {
      result.current = value;
    });
    // 每次渲染提交后通知
    useEffect(() => {
      listeners.forEach((listener) => listener());
    });
    return null;
  };

  const { unmount } = render(createElement(TestComponent));

  // 等待提交，直到满足条件。React 可能会把多次更新合并成一次提交，所以需要等待某个状态时，应该用条件而不是提交次数
  const waitForUpdate = (predicate: () => boolean, { timeout = 1000 }: WaitOptions = {}) => new Promise<void>((resolve, reject) => {
    const listener = () => {
      if (!predicate()) return;
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      clearTimeout(timer);
      listeners.delete(listener);
      resolve();
    };
    const timer = setTimeout(() => {
      listeners.delete(listener);
      reject(new Error(`Timed out waiting for update after ${timeout}ms.`));
    }, timeout);
    listeners.add(listener);
  });

  const waitForNextUpdate = (options?: WaitOptions) => waitForUpdate(() => true, options);

  return { result, unmount, waitForNextUpdate, waitForUpdate };
};
