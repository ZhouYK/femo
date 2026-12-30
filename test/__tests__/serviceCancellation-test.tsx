import * as React from 'react';
import { LocalService, Service } from '../../index';
import { glue, isRaceError, useLocalService, useModel } from '../../src';
import { act, render, renderHook } from '../utils/react';

const defer = () => {
  let resolve!: (value: string) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

const requestsFor = (listen = true) => {
  const requests: (ReturnType<typeof defer> & { signal?: AbortSignal; indexes?: number[]; state: string })[] = [];
  const service: Service<string> = (state, _data, indexes, signal) => {
    const request = defer();
    requests.push({ ...request, signal, indexes, state });
    if (listen) signal?.addEventListener('abort', () => request.reject(new Error('aborted')), { once: true });
    return request.promise;
  };
  return { service, requests };
};

const call = (service: LocalService<string>) => {
  let result!: Promise<string>;
  act(() => { result = service(); });
  // 旧请求可能先于断言结束，立即接收其错误。
  result.catch(() => undefined);
  return result;
};

const manual = { autoLoad: false, abortOnRace: true };

describe('abortOnRace', () => {
  test('自动加载在依赖变化时取消上一次请求，仍传入变化的索引', async () => {
    const { service, requests } = requestsFor();
    const model = glue('init');
    let waitForUpdate!: () => void;
    const Child = ({ id }: { id: string }) => {
      const [data, , status] = useModel(model, service, [id], { abortOnRace: true });
      React.useLayoutEffect(() => {
        if (data === 'two') waitForUpdate();
      }, [data]);
      return <>{status.loading ? 'loading' : data}</>;
    };
    const { container, rerender } = render(<Child id="one" />);
    expect(container.textContent).toBe('loading');
    rerender(<Child id="two" />);
    await Promise.resolve();
    expect(requests.map(({ indexes }) => indexes)).toEqual([[], [0]]);
    expect(requests.map(({ signal }) => signal?.aborted)).toEqual([true, false]);
    expect(container.textContent).toBe('loading');
    const committed = new Promise<void>((resolve) => { waitForUpdate = resolve; });
    requests[1].resolve('two');
    await committed;
    expect(container.textContent).toBe('two');
    expect(model()).toBe('two');
  });

  test('替换请求接续 loading，只有真正的请求失败更新 error', async () => {
    const { service, requests } = requestsFor();
    const { result, waitForUpdate } = renderHook(() => useModel('init', service, [], manual));
    const first = call(result.current[2].service);
    const next = call(result.current[2].service);
    await expect(first.catch(isRaceError)).resolves.toBe(true);
    expect(requests.map(({ signal }) => signal?.aborted)).toEqual([true, false]);
    expect(result.current[2]).toMatchObject({ loading: true, error: null });
    const failure = new Error('network error');
    const ended = waitForUpdate(() => result.current[2].error === failure);
    requests[1].reject(failure);
    await expect(next).rejects.toBe(failure);
    await ended;
    expect(result.current[2]).toMatchObject({ loading: false, successful: false, error: failure });
  });

  test.each([false, true])('useLocalService 在 bubble=%s 时向 service 传递 signal', async (bubble) => {
    const { service, requests } = requestsFor();
    const model = glue('init');
    const { result } = renderHook(() => {
      const [, , status] = useModel(model, service, [], manual);
      return useLocalService(status.service, { bubble });
    });
    const first = call(result.current[0]);
    const next = call(result.current[0]);
    await expect(first.catch(isRaceError)).resolves.toBe(true);
    expect(requests.map(({ signal }) => signal?.aborted)).toEqual([true, false]);
    requests[1].resolve('latest');
    await expect(next).resolves.toBe('latest');
    expect(model()).toBe('latest');
  });

  test('普通写入不取消，直接 race 取代请求时发出取消信号', async () => {
    const { service, requests } = requestsFor(false);
    const model = glue('init');
    const { result } = renderHook(() => useModel(model, service, [], manual));
    const pending = call(result.current[2].service);
    act(() => { model('ordinary'); });
    await Promise.resolve();
    expect(requests[0].signal?.aborted).toBe(false);
    act(() => { void model.race('winner'); });
    await Promise.resolve();
    expect(requests[0].signal?.aborted).toBe(true);
    model.config({ updatePolicy: 'merge' });
    requests[0].resolve('old');
    await expect(pending.catch(isRaceError)).resolves.toBe(true);
    expect(model()).toBe('winner');
  });

  const policies: ('merge' | 'replace')[] = ['merge', 'replace'];
  test.each(policies)('组件卸载时 %s 模式中的请求可以继续执行', async (updatePolicy) => {
    const { service, requests } = requestsFor();
    const model = glue('init');
    model.config({ updatePolicy });
    const { result, unmount } = renderHook(() => useModel(model, service, [], manual));
    const first = call(result.current[2].service);
    const next = updatePolicy === 'merge' ? call(result.current[2].service) : null;
    unmount();
    await Promise.resolve();
    expect(requests.map(({ signal }) => signal?.aborted)).toEqual(next ? [false, false] : [false]);
    requests[0].resolve('first');
    await expect(first).resolves.toBe('first');
    expect(model()).toBe('first');
    if (next) {
      requests[1].resolve('second');
      await expect(next).resolves.toBe('second');
      expect(model()).toBe('second');
    }
  });

  test('同步 service 保留手动调用的参数位置', async () => {
    const syncService = jest.fn(() => 'sync');
    const { result } = renderHook(() => useModel('init', syncService, [], manual));
    await expect(call(result.current[2].service)).resolves.toBe('sync');
    expect(syncService.mock.calls).toEqual([['init', undefined, undefined, expect.any(AbortSignal)]]);
  });

  test('未启用取消时不传 signal，也不取消旧请求', async () => {
    const { service, requests } = requestsFor();
    const { result } = renderHook(() => useModel('init', service, [], { autoLoad: false }));
    const first = call(result.current[2].service);
    const next = call(result.current[2].service);
    await Promise.resolve();
    expect(requests.map(({ signal }) => signal)).toEqual([undefined, undefined]);
    requests[0].resolve('old');
    requests[1].resolve('new');
    await expect(first.catch(isRaceError)).resolves.toBe(true);
    await expect(next).resolves.toBe('new');
  });

  test('浏览器缺少 AbortController 时沿用原来的参数', async () => {
    const controller = globalThis.AbortController;
    try {
      (globalThis as any).AbortController = undefined;
      const service = jest.fn(() => 'sync');
      const { result } = renderHook(() => useModel('init', service, [], manual));
      await expect(call(result.current[2].service)).resolves.toBe('sync');
      expect(service.mock.calls).toEqual([['init', undefined]]);
    } finally {
      globalThis.AbortController = controller;
    }
  });

  test('另一 model 使用请求结果时，不会取得取消权', async () => {
    const { service, requests } = requestsFor();
    const a = glue('init-a');
    const b = glue('init-b');
    const { result } = renderHook(() => useModel(a, service, [], manual));
    const original = call(result.current[2].service);
    const consumer = b.race(original).catch(isRaceError);
    await b.race('winner');
    expect(requests[0].signal?.aborted).toBe(false);
    requests[0].resolve('from-a');
    await expect(original).resolves.toBe('from-a');
    await expect(consumer).resolves.toBe(true);
    expect([a(), b()]).toEqual(['from-a', 'winner']);
  });

  test('同一个尚未完成的 service promise 可以由两次调用共享', async () => {
    const request = defer();
    const signals: (AbortSignal | undefined)[] = [];
    const service: Service<string> = (_state, _data, _indexes, signal) => {
      signals.push(signal);
      signal?.addEventListener('abort', () => request.reject(new Error('aborted')), { once: true });
      return request.promise;
    };
    const { result } = renderHook(() => useModel('init', service, [], manual));
    const first = call(result.current[2].service);
    const latest = call(result.current[2].service);
    await Promise.resolve();
    expect(signals.map((signal) => signal?.aborted)).toEqual([false, false]);
    request.resolve('shared');
    await expect(first.catch(isRaceError)).resolves.toBe(true);
    await expect(latest).resolves.toBe('shared');
  });

  test.each([true, false])('启用取消的调用与默认调用共享同一 promise，先启用取消=%s', async (optInFirst) => {
    const request = defer();
    let signal: AbortSignal | undefined;
    const optedIn: Service<string> = (_state, _data, _indexes, currentSignal) => {
      signal = currentSignal;
      currentSignal?.addEventListener('abort', () => request.reject(new Error('shared request aborted')), { once: true });
      return request.promise;
    };
    const defaultService: Service<string> = () => request.promise;
    const optedModel = glue('opted');
    const defaultModel = glue('default');
    const { result } = renderHook(() => ({
      opted: useModel(optedModel, optedIn, [], manual)[2].service,
      regular: useModel(defaultModel, defaultService, [], { autoLoad: false })[2].service,
    }));
    const first = call(optInFirst ? result.current.opted : result.current.regular);
    const second = call(optInFirst ? result.current.regular : result.current.opted);

    act(() => { void optedModel.race('replacement'); });
    await Promise.resolve();
    expect(signal?.aborted).toBe(false);

    request.resolve('shared');
    const opted = optInFirst ? first : second;
    const regular = optInFirst ? second : first;
    await expect(opted.catch(isRaceError)).resolves.toBe(true);
    await expect(regular).resolves.toBe('shared');
    expect([optedModel(), defaultModel()]).toEqual(['replacement', 'shared']);
  });
});
