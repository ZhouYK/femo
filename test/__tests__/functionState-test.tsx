import * as React from 'react';
import { glue, useBatchDerivedModel, useDerivedModel, useDerivedState, useDerivedStateWithModel, useModel } from '../../src';
import { act, render } from '../utils/react';

type Fn = () => number;

const wait = (time = 50) => new Promise<void>((resolve) => { setTimeout(resolve, time); });

// 派生的数据是函数时，应该作为数据保存，而不是被执行
describe('derived state is function', () => {
  test('useDerivedState', () => {
    const dep = glue(1);
    const fns: Record<string, Fn> = {};
    const getFn = (key: string): Fn => {
      fns[key] ??= jest.fn(() => 0);
      return fns[key];
    };
    let result: any;
    const App = ({ id }: { id: string }) => {
      result = useDerivedState<Fn>(() => getFn(`${id}${dep()}`), [id, dep]);
      return null;
    };
    const { rerender } = render(<App id="a" />);
    const check = (key: string) => {
      expect(result[0]).toBe(fns[key]);
      expect(result[1]()).toBe(fns[key]);
    };
    check('a1');
    rerender(<App id="b" />);
    check('b1');
    act(() => { dep(2); });
    check('b2');
    Object.keys(fns).forEach((key) => expect(fns[key]).not.toBeCalled());
  });

  test('useDerivedStateWithModel', async () => {
    const initial: Fn = jest.fn(() => 0);
    const first: Fn = jest.fn(() => 1);
    const second: Fn = jest.fn(() => 2);
    const model = glue<Fn>(null as any, initial);
    const onChange = jest.fn();
    model.onChange(onChange);
    let own: any;
    let peer: any;
    const App = ({ fn }: { fn: Fn }) => {
      [own] = useDerivedStateWithModel<Fn>(model, () => fn, [fn]);
      return null;
    };
    const Peer = () => {
      [peer] = useModel<Fn>(model);
      return null;
    };
    const { rerender } = render(<><App fn={first} /><Peer /></>);
    // 其他组件在 effect 更新 model 之后才刷新，生产模式下不会同步完成
    await wait();
    expect(own).toBe(first);
    expect(peer).toBe(first);
    expect(model()).toBe(first);
    rerender(<><App fn={second} /><Peer /></>);
    await wait();
    expect(own).toBe(second);
    expect(peer).toBe(second);
    expect(model()).toBe(second);
    expect(onChange.mock.calls.map(([state]) => state === first || state === second)).toEqual([true, true]);
    [initial, first, second].forEach((fn) => expect(fn).not.toBeCalled());
  });

  test('useDerivedModel and useBatchDerivedModel', () => {
    const initial: Fn = jest.fn(() => 0);
    const next: Fn = jest.fn(() => 1);
    let result: any[] = [];
    const callback = (nextSource: Fn, prevSource: Fn, state: Fn) => (nextSource === prevSource ? state : nextSource);
    const App = ({ fn }: { fn: Fn }) => {
      const [single] = useDerivedModel<Fn, Fn>(() => initial, fn, callback);
      const [batch] = useBatchDerivedModel<Fn, any>(() => initial, { source: fn, callback });
      result = [single, batch];
      return null;
    };
    const { rerender } = render(<App fn={initial} />);
    expect(result[0]).toBe(initial);
    expect(result[1]).toBe(initial);
    rerender(<App fn={next} />);
    expect(result[0]).toBe(next);
    expect(result[1]).toBe(next);
    [initial, next].forEach((fn) => expect(fn).not.toBeCalled());
  });
});
