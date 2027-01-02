import * as React from 'react';
import { FemoModel } from '../../index';
import {
  glue, GlueConflictPolicy, useLocalService, useModel,
} from '../../src';
import { act, render } from '../utils/react';

const { StrictMode } = React;
const Activity = (React as any).Activity as React.FC<{ mode: 'visible' | 'hidden' }> | undefined;

const wait = (time: number) => new Promise<void>((resolve) => { setTimeout(resolve, time); });
// 等待已经结束的请求更新页面
const flush = () => wait(30);
const ignore = (promise: any) => { Promise.resolve(promise).catch(() => undefined); };

const defer = () => {
  let resolve: (value: any) => void = () => undefined;
  let reject: (error: any) => void = () => undefined;
  const promise = new Promise<any>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

// 数据|loading|successful|error
const format = (data: any, { loading, successful, error }: any) => (
  [JSON.stringify(data), loading && 'loading', successful && 'successful', error && error.message].filter(Boolean).join('|')
);

// https://github.com/ZhouYK/femo/issues/108
describe('request superseded by another component', () => {
  const setup = (model: FemoModel<any> = glue<any>(0)) => {
    // 每个组件提交过的状态
    const commits: Record<string, string[]> = {};
    const api: Record<string, { cloned: FemoModel<any>; service: (payload: any) => any }> = {};
    const record = (id: string, status: string) => {
      commits[id] = commits[id] || [];
      if (commits[id][commits[id].length - 1] !== status) commits[id].push(status);
    };

    const Item = ({ id, source = model, children }: { id: string; source?: FemoModel<any>; children?: (cloned: FemoModel<any>) => any }) => {
      const [data, cloned, status] = useModel<any>(source, (_: any, payload: any) => payload, [], { autoLoad: false });
      api[id] = { cloned, service: status.service as any };
      React.useLayoutEffect(() => { record(id, format(data, status)); });
      return <>{children?.(cloned)}</>;
    };

    // 使用 useLocalService 的组件，只记录 useLocalService 的状态
    const LocalItem = ({ id, bubble }: { id: string; bubble?: boolean }) => {
      const [, cloned, { service }] = useModel<any>(model, (_: any, payload: any) => payload, [], { autoLoad: false });
      const [localService, status] = useLocalService<any, any>(service as any, { bubble });
      api[id] = { cloned, service: localService as any };
      React.useLayoutEffect(() => { record(id, format(undefined, status)); });
      return null;
    };

    return {
      model,
      commits,
      api,
      Item,
      LocalItem,
      last: (...ids: string[]) => ids.map((id) => commits[id][commits[id].length - 1]),
      // 组件 id 发起一次请求
      load: (id: string) => {
        const request = defer();
        act(() => { ignore(api[id].service(request.promise)); });
        return request;
      },
    };
  };

  test('load the same model when mounting', async () => {
    const model = glue<any>(null);
    const requests: Record<string, ReturnType<typeof defer>> = { A: defer(), B: defer() };
    const status: Record<string, string> = {};
    const App = ({ id }: { id: string }) => {
      const [data, , rest] = useModel<any>(model, () => requests[id].promise, []);
      React.useLayoutEffect(() => { status[id] = format(data, rest); });
      return null;
    };
    render(<><App id="A" /><App id="B" /></>);
    requests.A.resolve('a');
    await flush();
    expect(status).toEqual({ A: 'null|loading', B: 'null|loading' });
    requests.B.resolve('b');
    await flush();
    expect(status).toEqual({ A: '"b"|successful', B: '"b"|successful' });
  });

  test.each([['first', true], ['last', false]])('the superseded request completes %s', async (_, first) => {
    const { Item, load, last, commits } = setup();
    render(<><Item id="A" /><Item id="B" /></>);
    const a = load('A');
    const b = load('B');
    if (first) {
      a.resolve('a');
      await flush();
      expect(last('A', 'B')).toEqual(['0|loading', '0|loading']);
    }
    b.resolve('b');
    await flush();
    expect(last('A', 'B')).toEqual(['"b"|successful', '"b"|successful']);
    a.resolve('a');
    await flush();
    expect(last('A', 'B')).toEqual(['"b"|successful', '"b"|successful']);
    expect(commits.B).toEqual(['0', '0|loading', '"b"|successful']);
  });

  test('the successor fails', async () => {
    const { Item, load, last } = setup();
    render(<><Item id="A" /><Item id="B" /></>);
    load('A').resolve('a');
    const b = load('B');
    await flush();
    expect(last('A')).toEqual(['0|loading']);
    b.reject(new Error('failed'));
    await flush();
    // A 自己的请求没有失败，不带 error
    expect(last('A', 'B')).toEqual(['0', '0|failed']);

    load('A').resolve('a');
    await flush();
    expect(last('A', 'B')).toEqual(['"a"|successful', '"a"|failed']);
  });

  test.each([['succeeds', '"b"|successful'], ['fails', '0']])('the successor unmounts, then its request %s', async (result, expected) => {
    const { Item, load, last } = setup();
    const { rerender } = render(<><Item id="A" /><Item key="B" id="B" /></>);
    load('A').resolve('a');
    const b = load('B');
    rerender(<><Item id="A" /></>);
    await flush();
    expect(last('A')).toEqual(['0|loading']);
    if (result === 'succeeds') b.resolve('b');
    else b.reject(new Error('failed'));
    await flush();
    expect(last('A')).toEqual([expected]);
  });

  test('superseded several times', async () => {
    const { Item, load, last } = setup();
    render(<><Item id="A" /><Item id="B" /><Item id="C" /></>);
    load('A').resolve('a');
    load('B').resolve('b');
    const c = load('C');
    await flush();
    expect(last('A', 'B', 'C')).toEqual(Array(3).fill('0|loading'));
    c.resolve('c');
    await flush();
    expect(last('A', 'B', 'C')).toEqual(Array(3).fill('"c"|successful'));
  });

  test('the superseded component loads again', async () => {
    const { Item, load, last } = setup();
    render(<><Item id="A" /><Item id="B" /></>);
    load('A').resolve('a');
    load('B').resolve('b');
    const latest = load('A');
    await flush();
    expect(last('A', 'B')).toEqual(['0|loading', '0|loading']);
    latest.resolve('latest');
    await flush();
    expect(last('A', 'B')).toEqual(['"latest"|successful', '"latest"|successful']);
  });

  test('superseded by a synchronous update', async () => {
    const { Item, load, last, api } = setup();
    render(<><Item id="A" /><Item id="B" /></>);
    const a = load('A');
    act(() => { api.B.cloned.race('sync'); });
    await flush();
    expect(last('A', 'B')).toEqual(['"sync"', '"sync"']);
    a.resolve('a');
    await flush();
    expect(last('A', 'B')).toEqual(['"sync"', '"sync"']);
  });

  // 组件外的更新不影响组件的状态，组件在自己的请求结束时结束 loading
  test('superseded by model.race', async () => {
    const { Item, load, last, model } = setup();
    render(<Item id="A" />);
    const a = load('A');
    const outside = defer();
    ignore(model.race(outside.promise));
    await flush();
    expect(last('A')).toEqual(['0|loading']);
    a.resolve('a');
    await flush();
    expect(last('A')).toEqual(['0']);
    outside.resolve('outside');
    await flush();
    expect(last('A')).toEqual(['"outside"']);
  });

  // 回调里的 model.race 是直接调用的，不属于触发回调的组件
  test('superseded by model.race called in a callback', async () => {
    const other = glue<any>(0);
    const { Item, load, last, model, api } = setup();
    render(<><Item id="A" /><Item id="Other" source={other} /></>);
    const a = load('A');
    const outside = defer();
    const off = other.onChange(() => { ignore(model.race(outside.promise)); });
    act(() => { api.Other.cloned.race(1); });
    a.resolve('a');
    await flush();
    expect(last('A')).toEqual(['0']);
    outside.resolve('outside');
    await flush();
    expect(last('A')).toEqual(['"outside"']);
    off();
  });

  test('keep loading when the update of the successor throws', async () => {
    const { Item, load, last, model, api } = setup();
    render(<Item id="A" />);
    const a = load('A');
    const off = model.onChange(() => { throw new Error('callback'); });
    expect(() => { api.A.cloned.race('sync'); }).toThrow('callback');
    off();
    a.resolve('a');
    await flush();
    expect(last('A')).toEqual(['"sync"']);
  });

  test('merge policy', async () => {
    const { Item, load, last, model } = setup(glue<any>({}));
    model.config({ updatePolicy: GlueConflictPolicy.merge });
    render(<><Item id="A" /><Item id="B" /></>);
    const a = load('A');
    const b = load('B');
    a.resolve({ a: 1 });
    await flush();
    expect(last('A', 'B')).toEqual(['{}|loading', '{}|loading']);
    b.resolve({ b: 1 });
    await flush();
    expect(last('A', 'B')).toEqual(Array(2).fill('{"b":1}|successful'));
  });

  test('change merge policy to replace', async () => {
    const { Item, load, last, model } = setup(glue<any>({}));
    model.config({ updatePolicy: GlueConflictPolicy.merge });
    render(<><Item id="A" /><Item id="B" /><Item id="C" /></>);
    const a = load('A');
    const b = load('B');
    model.config({ updatePolicy: GlueConflictPolicy.replace });
    const c = load('C');
    a.resolve({ a: 1 });
    b.resolve({ b: 1 });
    await flush();
    expect(last('A', 'B')).toEqual(['{}|loading', '{}|loading']);
    c.resolve({ c: 1 });
    await flush();
    expect(last('A', 'B', 'C')).toEqual(Array(3).fill('{"c":1}|successful'));
  });

  test('component which uses a cloned model', async () => {
    const { Item, load, last } = setup();
    render(<><Item id="Parent">{(cloned) => <Item id="Child" source={cloned} />}</Item><Item id="B" /></>);
    load('Child').resolve('child');
    const b = load('B');
    await flush();
    expect(last('Parent', 'Child')).toEqual(['0|loading', '0|loading']);
    b.resolve('b');
    await flush();
    expect(last('Parent', 'Child', 'B')).toEqual(Array(3).fill('"b"|successful'));
  });

  test('StrictMode', async () => {
    const { Item, load, last } = setup();
    render(<StrictMode><Item id="A" /><Item id="B" /></StrictMode>);
    load('A').resolve('a');
    const b = load('B');
    await flush();
    expect(last('A', 'B')).toEqual(['0|loading', '0|loading']);
    b.resolve('b');
    await flush();
    expect(last('A', 'B')).toEqual(['"b"|successful', '"b"|successful']);
  });

  // Activity 从 React 19.2 开始提供
  (Activity ? test : test.skip)('the successor completes while the component is hidden', async () => {
    const Wrapper = Activity as React.FC<{ mode: 'visible' | 'hidden' }>;
    const { Item, load, last } = setup();
    const element = (mode: 'visible' | 'hidden') => <><Wrapper mode={mode}><Item id="A" /></Wrapper><Item id="B" /></>;
    const { rerender } = render(element('visible'));
    load('A').resolve('a');
    const b = load('B');
    rerender(element('hidden'));
    b.resolve('b');
    await flush();
    rerender(element('visible'));
    await flush();
    expect(last('A', 'B')).toEqual(['"b"|successful', '"b"|successful']);
  });

  // 旧的请求结束时，正在进行的请求可能已经又被取代
  test('three components, an earlier request completes first', async () => {
    const { Item, load, last } = setup();
    render(<><Item id="A" /><Item id="B" /><Item id="C" /></>);
    const a = load('A');
    const b = load('B');
    a.resolve('a');
    await flush();
    const c = load('C');
    await flush();
    b.resolve('b');
    await flush();
    expect(last('A', 'B', 'C')).toEqual(['0|loading', '0|loading', '0|loading']);
    c.resolve('c');
    await flush();
    expect(last('A', 'B', 'C')).toEqual(['"c"|successful', '"c"|successful', '"c"|successful']);
  });

  // 在其他 model 的 onChange 中请求。再次更新时，上一轮的请求先失效，再由新的请求取代
  test('superseded by the next round of chained requests', async () => {
    const { Item, load, last } = setup();
    render(<><Item id="A" /><Item id="B" /></>);
    const source = glue(0);
    const requests: Record<string, ReturnType<typeof load>> = {};
    let id = 'A';
    source.onChange(() => { requests[id] = load(id); });
    source.race(1);
    await flush();
    expect(last('A')).toEqual(['0|loading']);
    id = 'B';
    source.race(2);
    await flush();
    requests.A.resolve('a');
    await flush();
    expect(last('A', 'B')).toEqual(['0|loading', '0|loading']);
    requests.B.resolve('b');
    await flush();
    expect(last('A', 'B')).toEqual(['"b"|successful', '"b"|successful']);
  });

  describe('useLocalService', () => {
    test.each([false, true])('superseded by another useLocalService, bubble: %s', async (bubble) => {
      const { LocalItem, load, last } = setup();
      render(<><LocalItem id="A" bubble={bubble} /><LocalItem id="B" bubble={bubble} /></>);
      load('A').resolve('a');
      const b = load('B');
      await flush();
      expect(last('A', 'B')).toEqual(['loading', 'loading']);
      b.resolve('b');
      await flush();
      expect(last('A', 'B')).toEqual(['successful', 'successful']);
    });

    // successful 只反映 useLocalService 发起的请求
    test('superseded by useModel', async () => {
      const { Item, LocalItem, load, last } = setup();
      render(<><LocalItem id="A" /><Item id="B" /></>);
      load('A').resolve('a');
      const b = load('B');
      await flush();
      expect(last('A')).toEqual(['loading']);
      b.resolve('b');
      await flush();
      expect(last('A', 'B')).toEqual(['', '"b"|successful']);
    });

    // bubble 为 false 时，不影响 useModel 的状态，useModel 在自己的请求结束时结束 loading
    test.each([[false, '0', '"b"'], [true, '0|loading', '"b"|successful']])('supersede useModel, bubble: %s', async (bubble, pending, done) => {
      const { Item, LocalItem, load, last } = setup();
      render(<><Item id="A" /><LocalItem id="B" bubble={bubble} /></>);
      const a = load('A');
      const b = load('B');
      a.resolve('a');
      await flush();
      expect(last('A')).toEqual([pending]);
      b.resolve('b');
      await flush();
      expect(last('A', 'B')).toEqual([done, 'successful']);
    });
  });
});
