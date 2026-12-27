/**
 * @jest-environment node
 */
import * as React from 'react';
import * as ReactDOMServer from 'react-dom/server';
import { Writable } from 'stream';
import { glue, Inject, SuspenseProvider, useDerivedState, useModel } from '../../src';

const { renderToString } = ReactDOMServer;
// React 17 的服务端渲染不支持 Suspense
const { renderToPipeableStream } = ReactDOMServer as any;
const describeStreaming = renderToPipeableStream ? describe : describe.skip;

const later = <T, >(value: T, time: number) => new Promise<T>((resolve) => { setTimeout(() => resolve(value), time); });

const stream = (element: React.ReactElement, abortAfter?: number) => new Promise<{ text: string; errors: string[]; failed?: boolean; }>((resolve) => {
  const errors: string[] = [];
  let html = '';
  const writable = new Writable({
    write: (chunk, _encoding, next) => {
      html += chunk;
      next();
    },
    final: (next) => {
      const text = html.replace(/<(script|template)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '');
      resolve({ text, errors });
      next();
    },
  });
  const result = renderToPipeableStream(element, {
    onAllReady: () => result.pipe(writable),
    onShellError: () => resolve({ text: '', errors, failed: true }),
    onError: (err: any) => { errors.push(String(err?.message ?? err)); },
  });
  if (abortAfter !== undefined) setTimeout(() => result.abort(), abortAfter);
});

const User = ({ name, time = 10 }: { name: string; time?: number }) => (
  <p>{useModel('', () => later(name, time), [], { suspense: { key: 'user' } })[0]}</p>
);
const Page = (props: { name: string; time?: number }) => (
  <SuspenseProvider><React.Suspense fallback="loading"><User {...props} /></React.Suspense></SuspenseProvider>
);

describeStreaming('suspense.key is isolated between requests', () => {
  test('after renderToString', async () => {
    expect(renderToString(<Page name="a" />)).toContain('loading');
    await later(null, 30);
    expect((await stream(<Page name="b" />)).text).toBe('b');
  });

  test('after an aborted request', async () => {
    expect((await stream(<Page name="a" time={30} />, 5)).text).toBe('loading');
    await later(null, 50);
    expect((await stream(<Page name="b" />)).text).toBe('b');
  });

  test('concurrent requests do not wait for each other', async () => {
    let running = 0;
    let maxRunning = 0;
    const Child = ({ name }: { name: string }) => <p>{useModel('', () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      return later(name, 20).then((data) => {
        running -= 1;
        return data;
      });
    }, [], { suspense: { key: 'concurrent' } })[0]}</p>;
    const names = ['a', 'b', 'c', 'd'];
    const results = await Promise.all(names.map((name) => stream(
      <SuspenseProvider><React.Suspense fallback="loading"><Child name={name} /></React.Suspense></SuspenseProvider>,
    )));
    expect(results.map(({ text }) => text)).toEqual(names);
    expect(maxRunning).toBe(names.length);
  });

  test('model defined outside of the component', async () => {
    const model = glue('');
    const Nested = () => <>{useModel(model)[0]}</>;
    const Child = ({ name, time }: { name: string; time: number }) => (
      <p>{useModel(model, () => later(name, time), [], { suspense: { key: 'outside' } })[0]}<Nested /></p>
    );
    const results = await Promise.all([['a', 30], ['b', 10], ['c', 20]].map(([name, time]) => stream(
      <SuspenseProvider>
        <React.Suspense fallback="loading"><Child name={name as string} time={time as number} /></React.Suspense>
      </SuspenseProvider>,
    )));
    expect(results.map(({ text }) => text)).toEqual(['aa', 'bb', 'cc']);
  });

  test('service races on a model defined outside of the component', async () => {
    const shared = glue('');
    const Child = ({ name }: { name: string }) => (
      <>{useModel('init', () => shared.race(later(name, 20)) as Promise<string>, [], { suspense: { key: 'race' } })[0]}</>
    );
    const results = await Promise.all(['a', 'b', 'c'].map((name) => stream(
      <SuspenseProvider><React.Suspense fallback="loading"><Child name={name} /></React.Suspense></SuspenseProvider>,
    )));
    // 被竞争掉的请求没有数据，不能输出初始值
    expect(results.map(({ text }) => text)).toEqual(['loading', 'loading', 'c']);
    expect(results[0].errors[0]).toContain('race');
    expect(results[2].errors).toEqual([]);
  });

  test('each component requests once', async () => {
    const service = jest.fn((value: string) => later(value, 5));
    const Child = ({ name, level }: { name: string; level: number }) => {
      const [state] = useModel('', () => service(`${name}${level}`), [], { suspense: { key: `level-${level}` } });
      const [derived] = useDerivedState(() => `${state};`, [state]);
      return <>{derived}{level < 3 && <React.Suspense fallback="loading"><Child name={name} level={level + 1} /></React.Suspense>}</>;
    };
    const results = await Promise.all(['a', 'b'].map((name) => stream(
      <SuspenseProvider><React.Suspense fallback="loading"><Child name={name} level={1} /></React.Suspense></SuspenseProvider>,
    )));
    results.forEach(({ text }, index) => {
      ['1;', '2;', '3;'].forEach((level) => { expect(text).toContain(`${['a', 'b'][index]}${level}`); });
    });
    expect(service).toBeCalledTimes(6);
  });

  test('nested providers', async () => {
    const service = jest.fn(() => later('a', 10));
    const Child = () => <>{useModel('', service, [], { suspense: { key: 'same' } })[0]}</>;
    const { text } = await stream(
      <SuspenseProvider><SuspenseProvider>
        <React.Suspense fallback="loading"><Child /></React.Suspense>
      </SuspenseProvider></SuspenseProvider>,
    );
    expect(text).toBe('a');
    expect(service).toBeCalledTimes(1);
  });

  test('rejected service', async () => {
    const Child = () => {
      const [state, , { loading, successful }] = useModel('init', () => later(null, 5).then(() => Promise.reject(new Error('failed'))), [], {
        suspense: { key: 'rejected' },
      });
      return <>{`${state}:${loading}:${successful}`}</>;
    };
    const { text } = await stream(<SuspenseProvider><React.Suspense fallback="loading"><Child /></React.Suspense></SuspenseProvider>);
    expect(text).toBe('init:false:false');
  });
});

describeStreaming('without SuspenseProvider', () => {
  test('render the fallback and report the error', async () => {
    const element = <React.Suspense fallback="loading"><User name="a" /></React.Suspense>;
    const { text, errors } = await stream(element);
    expect(text).toBe('loading');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('SuspenseProvider');
    expect(renderToString(element)).toContain('loading');
  });

  test('fail without boundary', async () => {
    const { failed, errors } = await stream(<User name="a" />);
    expect(failed).toBe(true);
    expect(errors[0]).toContain('SuspenseProvider');
  });

  test('rejected service does not cause an unhandled rejection', async () => {
    const onUnhandled = jest.fn();
    process.on('unhandledRejection', onUnhandled);
    const Child = () => <>{useModel('', () => Promise.reject(new Error('failed')), [], { suspense: { key: 'unhandled' } })[0]}</>;
    await stream(<React.Suspense fallback="loading"><Child /></React.Suspense>);
    await later(null, 20);
    process.off('unhandledRejection', onUnhandled);
    expect(onUnhandled).not.toBeCalled();
  });

  test('sync service still works', async () => {
    const Child = () => <>{useModel('', () => 'sync', [], { suspense: { key: 'sync' } })[0]}</>;
    const { text, errors } = await stream(<Child />);
    expect(text).toBe('sync');
    expect(errors).toEqual([]);
  });
});

describeStreaming('Inject', () => {
  const Content = ({ suspenseKey, name }: { suspenseKey: string; name: string }) => (
    <>{useModel('', () => later(name, 5), [], { suspense: { key: suspenseKey } })[0]}</>
  );
  const Child = Inject<any>(({ suspenseKeys, name }) => (
    <React.Suspense fallback="loading"><Content suspenseKey={suspenseKeys[0]} name={name} /></React.Suspense>
  ))(1);

  test('works without SuspenseProvider', async () => {
    const results = await Promise.all(['a', 'b'].map((name) => stream(<Child name={name} />)));
    expect(results.map(({ text }) => text)).toEqual(['a', 'b']);
  });

  test('cache does not grow with renderToString', async () => {
    const spy = jest.spyOn(Map.prototype, 'set');
    for (let i = 0; i < 5; i += 1) {
      renderToString(<Child name="a" />);
    }
    const caches = spy.mock.instances.filter((_, index) => String(spy.mock.calls[index][0]).startsWith('femo-suspense-key'));
    spy.mockRestore();
    expect(caches.length).toBeGreaterThan(0);
    caches.forEach((cache) => { expect((cache as unknown as Map<any, any>).size).toBe(1); });
    await later(null, 20);
  });
});
