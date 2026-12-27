import * as React from 'react';
import { FemoModel, RacePromise } from '../../index';
import {
  glue, isRaceError, useDerivedState, useDerivedStateWithModel, useException, useLocalService, useModel,
} from '../../src';
import { modelToCallbacksMap } from '../../src/core/unsubscribe';
import { act, render } from '../utils/react';

const { StrictMode } = React;
const Activity = (React as any).Activity as React.FC<{ mode: 'visible' | 'hidden' }>;

const later = <T, >(value: T, time = 5) => new Promise<T>((resolve) => {
  setTimeout(() => resolve(value), time);
});

const waitFor = async (predicate: () => boolean) => {
  const deadline = Date.now() + 1000;
  while (!predicate() && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await later(undefined);
  }
  expect(predicate()).toBe(true);
};

// 18+ 的开发包会在 StrictMode 下重复执行 effect
describe('StrictMode', () => {
  test('onChange and onUpdate are called once after the first request', async () => {
    const onChange = jest.fn();
    const onUpdate = jest.fn();
    // 使用外部的 model：17/18 的 StrictMode 会渲染两次，组件内部的 model 在被丢弃的渲染里也会触发回调（femo#75）
    const model = glue(0);
    const App = () => <>{useModel(model, () => later(1), [], { onChange, onUpdate })[0]}</>;
    const { container } = render(<StrictMode><App /></StrictMode>);
    await waitFor(() => container.textContent === '1');
    expect(onChange.mock.calls).toEqual([[1, 0]]);
    expect(onUpdate.mock.calls).toEqual([[1, 0]]);
  });

  test('a new update cancels the race promise created in onChange', async () => {
    const model = glue(0);
    const other = glue(0);
    const promises: RacePromise[] = [];
    let update: (count: number) => void = () => undefined;
    const App = () => {
      const [count, updateCount] = React.useState(1);
      update = updateCount;
      const [state] = useModel(model, () => later(count, count === 1 ? 5 : 400), [count], {
        onChange: (s) => {
          const p = other.race(later(s * 10, 200)) as any as RacePromise;
          p.catch(() => undefined);
          promises.push(p);
        },
      });
      return <>{state}</>;
    };
    render(<StrictMode><App /></StrictMode>);
    await waitFor(() => promises.length === 1);
    const first = promises[0].then(() => 'done', (e) => isRaceError(e) ? 'canceled' : 'error');
    // 重新请求时就应该取消上一次在 onChange 里产生的更新，而不是等到这次请求完成后
    act(() => { update(2); });
    expect(await first).toBe('canceled');
    await waitFor(() => other() === 20);
  });

  test('status from control', () => {
    const control = glue({ loading: true, successful: false, data: undefined as any });
    const App = () => {
      const [state, , { loading }] = useModel('init', () => 'service', [], { control });
      return <>{`${state}:${loading}`}</>;
    };
    const { container } = render(<StrictMode><App /></StrictMode>);
    expect(container.textContent).toBe('init:true');
    act(() => { control({ loading: false, successful: true, data: 'data' }); });
    expect(container.textContent).toBe('data:false');
  });

  test('useLocalService', async () => {
    let run: () => any = () => undefined;
    const App = () => {
      const [state, , { service }] = useModel(0, () => later(1), [], { autoLoad: false });
      const [localService, { loading, successful }] = useLocalService(service);
      run = localService as any;
      return <>{`${state}:${loading}:${successful}`}</>;
    };
    const { container } = render(<StrictMode><App /></StrictMode>);
    act(() => { run(); });
    expect(container.textContent).toBe('0:true:false');
    await waitFor(() => container.textContent === '1:false:true');
  });

  test('useException', () => {
    let tryThrow: () => void = () => undefined;
    const App = () => {
      tryThrow = useException(() => false).tryThrow;
      return null;
    };
    const { unmount } = render(<StrictMode><App /></StrictMode>);
    expect(tryThrow).not.toThrow();
    unmount();
    expect(tryThrow).toThrow();
  });

  test('useDerivedStateWithModel updates with dependent model', () => {
    const model = glue(0);
    const dep = glue(1);
    const App = () => <>{useDerivedStateWithModel(model, () => dep() * 10, [dep])[0]}</>;
    const { container } = render(<StrictMode><App /></StrictMode>);
    act(() => { dep(2); });
    expect(container.textContent).toBe('20');
    expect(model()).toBe(20);
  });
});

// Activity 从 React 19.2 开始提供
(Activity ? describe : describe.skip)('Activity', () => {
  const setup = async (App: React.FC) => {
    const app = <App />;
    const { container, rerender } = render(<Activity mode="visible">{app}</Activity>);
    const show = async (visible: boolean) => {
      rerender(<Activity mode={visible ? 'visible' : 'hidden'}>{app}</Activity>);
      await later(undefined, 50);
    };
    await later(undefined, 50);
    return { container, show };
  };

  test('request finished while hidden', async () => {
    const App = () => {
      const [state, , { loading, successful }] = useModel('init', () => later('data', 80), []);
      return <>{`${state}:${loading}:${successful}`}</>;
    };
    const { container, show } = await setup(App);
    expect(container.textContent).toBe('init:true:false');
    await show(false);
    await later(undefined, 100);
    await show(true);
    expect(container.textContent).toBe('data:false:true');
  });

  test('request failed while hidden', async () => {
    const App = () => {
      const [, , { loading, error }] = useModel('init', () => later('', 80).then(() => Promise.reject(new Error('failed'))), []);
      return <>{`${loading}:${error?.message}`}</>;
    };
    const { container, show } = await setup(App);
    await show(false);
    await later(undefined, 100);
    await show(true);
    expect(container.textContent).toBe('false:failed');
  });

  test('request started and failed while hidden', async () => {
    let request: () => void = () => undefined;
    const { container, show } = await setup(() => {
      const [, model, { loading, error }] = useModel('init');
      request = () => { model.race(Promise.reject(new Error('failed'))).catch(() => undefined); };
      return <>{`${loading}:${error?.message}`}</>;
    });
    await show(false);
    request();
    // 等请求失败后再显示
    await later(undefined, 20);
    await show(true);
    expect(container.textContent).toBe('false:failed');
  });

  test('useLocalService finished while hidden', async () => {
    let run: () => any = () => undefined;
    const App = () => {
      const [, , { service }] = useModel(0, () => later(1, 30), [], { autoLoad: false });
      const [localService, { loading, successful }] = useLocalService(service);
      run = localService as any;
      return <>{`${loading}:${successful}`}</>;
    };
    const { container, show } = await setup(App);
    act(() => { run(); });
    await show(false);
    await show(true);
    expect(container.textContent).toBe('false:true');
  });

  test('control changed while hidden', async () => {
    const control = glue({ loading: true, successful: false, data: undefined as any });
    const App = () => {
      const [state, , { loading }] = useModel('init', () => 'service', [], { control });
      return <>{`${state}:${loading}`}</>;
    };
    const { container, show } = await setup(App);
    await show(false);
    control({ loading: false, successful: true, data: 'data' });
    await show(true);
    expect(container.textContent).toBe('data:false');
    act(() => { control({ loading: false, successful: true, data: 'data2' }); });
    act(() => { control({ loading: true, successful: false, data: undefined }); });
    expect(container.textContent).toBe('data2:true');
  });

  test('dependent model changed while hidden', async () => {
    const dep = glue(1);
    const { container, show } = await setup(() => <>{useDerivedState(0, () => dep() * 10, [dep])[0]}</>);
    await show(false);
    dep(2);
    await show(true);
    expect(container.textContent).toBe('20');
    act(() => { dep(3); });
    expect(container.textContent).toBe('30');
  });

  test.each([
    ['useDerivedState', (dep: FemoModel<number>) => useDerivedState(0, (s: number) => s + dep(), [dep])[0]],
    ['useDerivedStateWithModel', (dep: FemoModel<number>, model: FemoModel<number>) => (
      useDerivedStateWithModel(model, (s) => s + dep(), [dep], false)[0]
    )],
  ])('%s calculates once when dependency is replaced while hidden', async (_name, useDerived) => {
    const model = glue(0);
    const deps = [glue(1), glue(10)];
    const App = ({ index }: { index: number }) => <>{useDerived(deps[index], model)}</>;
    const { container, rerender } = render(<Activity mode="visible"><App index={0} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="hidden"><App index={0} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="hidden"><App index={1} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="visible"><App index={1} /></Activity>);
    await later(undefined, 50);
    expect(container.textContent).toBe('10');
    act(() => { deps[1](20); });
    expect(container.textContent).toBe('30');
  });

  test('model and dependencies changed one after another while hidden', async () => {
    const model = glue(1);
    const deps = [glue(1), glue(10)];
    const App = ({ index }: { index: number }) => (
      <>{useDerivedStateWithModel(model, (s) => s * deps[index](), [deps[index]])[0]}</>
    );
    const { container, rerender } = render(<Activity mode="visible"><App index={0} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="hidden"><App index={0} /></Activity>);
    await later(undefined, 50);
    model(5);
    rerender(<Activity mode="hidden"><App index={1} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="visible"><App index={1} /></Activity>);
    await later(undefined, 50);
    expect(container.textContent).toBe('50');
    expect(model()).toBe(50);
  });

  test('onChange is called for requests after being visible again', async () => {
    const onChange = jest.fn();
    let update: (count: number) => void = () => undefined;
    const { container, show } = await setup(() => {
      const [count, updateCount] = React.useState(1);
      update = updateCount;
      return <>{useModel(0, () => later(count), [count], { onChange })[0]}</>;
    });
    expect(onChange).toHaveBeenCalledTimes(1);
    await show(false);
    await show(true);
    act(() => { update(2); });
    await waitFor(() => container.textContent === '2');
    expect(onChange.mock.calls).toEqual([[1, 0], [2, 1]]);
  });

  test('use another model while hidden', async () => {
    const a = glue('a');
    const b = glue('b');
    const App = ({ model }: { model: FemoModel<string> }) => <>{useModel(model)[0]}</>;
    const { container, rerender, unmount } = render(<Activity mode="visible"><App model={a} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="hidden"><App model={a} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="hidden"><App model={b} /></Activity>);
    await later(undefined, 50);
    expect(modelToCallbacksMap.has(a)).toBe(false);
    expect(modelToCallbacksMap.has(b)).toBe(false);
    rerender(<Activity mode="visible"><App model={b} /></Activity>);
    await later(undefined, 50);
    act(() => { b('b2'); });
    expect(container.textContent).toBe('b2');
    unmount();
    expect(modelToCallbacksMap.has(b)).toBe(false);
  });

  test('no subscription left when dependencies change and removed while hidden', async () => {
    const model = glue(0);
    const deps = [glue(1), glue(2)];
    const App = ({ index }: { index: number }) => (
      <>{useDerivedStateWithModel(model, () => deps[index](), [deps[index]])[0]}</>
    );
    const { rerender, unmount } = render(<Activity mode="visible"><App index={0} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="hidden"><App index={0} /></Activity>);
    await later(undefined, 50);
    rerender(<Activity mode="hidden"><App index={1} /></Activity>);
    await later(undefined, 50);
    unmount();
    [model, ...deps].forEach((m) => expect(modelToCallbacksMap.has(m)).toBe(false));
  });
});
