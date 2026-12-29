import React, { useState } from 'react';
import { glue, useDerivedState, useDerivedStateWithModel } from '../../src';
import { modelToCallbacksMap } from '../../src/core/unsubscribe';
import { act, reactMajor, render } from '../utils/react';

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });

type Hook = (callback: () => any, deps: any[]) => any;
const hooks: [string, Hook][] = [
  ['useDerivedState', (callback, deps) => useDerivedState(callback, deps)[0]],
  ['useDerivedStateWithModel', (callback, deps) => {
    const [model] = useState(() => glue<any>(''));
    return useDerivedStateWithModel(model, callback, deps)[0];
  }],
];

class Boundary extends React.Component<{ children?: React.ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};

  static getDerivedStateFromError(error: Error) { return { error }; }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <button onClick={() => this.setState({ error: undefined })}>{error.message}</button>;
  }
}

// https://github.com/ZhouYK/femo/issues/124
describe.each(hooks)('切换依赖时 callback 抛错：%s', (_name, useDerived) => {
  let spy: jest.SpyInstance;
  // React 17 会在开发模式下把错误再抛到 window 上
  const prevent = (e: Event) => e.preventDefault();
  beforeEach(() => {
    spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    window.addEventListener('error', prevent);
  });
  afterEach(() => {
    spy.mockRestore();
    window.removeEventListener('error', prevent);
  });

  const createModels = (): Record<string, any> => ({ a: glue({ name: 'a0' }), b: glue(null) });
  const read = (model: any) => {
    const data = model();
    if (!data) throw new Error('没有数据');
    return data.name;
  };

  // 状态放在错误边界外，重试时仍然是切换后的依赖
  const renderUser = (getDeps: (models: Record<string, any>, id: string) => any[]) => {
    const models = createModels();
    let setId: (id: string) => void = () => undefined;
    const User = ({ id }: { id: string }) => <>{useDerived(() => read(models[id]), getDeps(models, id))}</>;
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <Boundary><User id={id} /></Boundary>;
    };
    const { container } = render(<App />);
    return { models, container, setId: (id: string) => act(() => setId(id)) };
  };

  const depsList: [string, (models: Record<string, any>, id: string) => any[]][] = [
    ['更换 model', (models, id) => [models[id]]],
    ['model 不变，更换其他值', (models, id) => [models.a, models.b, id]],
    ['数量变化', (models, id) => (id === 'a' ? [models.a] : [models.a, models.b])],
  ];
  test.each(depsList)('%s时，错误边界能收到错误，重试后显示新的数据并继续更新', (_deps, getDeps) => {
    const { models, container, setId } = renderUser(getDeps);
    expect(container.textContent).toBe('a0');

    setId('b');
    expect(container.textContent).toBe('没有数据');
    expect(modelToCallbacksMap.has(models.a)).toBe(false);

    act(() => { models.b({ name: 'b1' }); });
    act(() => { (container.querySelector('button') as HTMLButtonElement).click(); });
    expect(container.textContent).toBe('b1');
    act(() => { models.b({ name: 'b2' }); });
    expect(container.textContent).toBe('b2');
  });

  test('callback 抛出 promise 时显示加载中，完成后显示新的数据并继续更新', async () => {
    const models = createModels();
    let setId: (id: string) => void = () => undefined;
    let finish: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => { finish = resolve; });
    const User = ({ id }: { id: string }) => (
      <i>{useDerived(() => {
        if (!models[id]()) throw promise;
        return models[id]().name;
      }, [models[id]])}</i>
    );
    const App = () => {
      const [id, set] = useState('a');
      setId = set;
      return <React.Suspense fallback="加载中"><User id={id} /></React.Suspense>;
    };
    const { container } = render(<App />);
    act(() => setId('b'));
    await wait(30);
    expect(container.textContent).toContain('加载中');

    models.b({ name: 'b1' });
    finish();
    await wait(500);
    expect(container.textContent).toBe('b1');
    models.b({ name: 'b2' });
    await wait(30);
    expect(container.textContent).toBe('b2');
  });

  if (reactMajor >= 18) {
    test('React 重试渲染时不再抛错，显示新的数据并继续更新', () => {
      const models: Record<string, any> = { a: glue('a0'), b: glue('b0') };
      let setId: (id: string) => void = () => undefined;
      let failed = false;
      const App = () => {
        const [id, set] = useState('a');
        setId = set;
        return <>{useDerived(() => {
          if (id === 'b' && !failed) {
            failed = true;
            throw new Error('第一次失败');
          }
          return models[id]();
        }, [models[id]])}</>;
      };
      const { container } = render(<Boundary><App /></Boundary>);
      act(() => setId('b'));
      expect(failed).toBe(true);
      expect(container.textContent).toBe('b0');
      act(() => { models.b('b1'); });
      expect(container.textContent).toBe('b1');
    });
  }
});
