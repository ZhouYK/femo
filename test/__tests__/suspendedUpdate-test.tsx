import * as React from 'react';
import { glue, useDerivedState, useDerivedStateWithModel, useModel } from '../../src';
import { act, reactMajor, render } from '../utils/react';

const { Suspense } = React;
const MAX_RENDERS = 100;

const later = <T, >(value: T, time: number) => new Promise<T>((resolve) => {
  setTimeout(() => resolve(value), time);
});

// 轮询直到内容符合预期，避免机器负载高时固定的等待时间不够
const expectText = async (container: HTMLElement, text: string) => {
  const deadline = Date.now() + 1000;
  while (container.textContent !== text && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await later(undefined, 10);
  }
  expect(container.textContent).toBe(text);
};

// 渲染次数过多时停下来，避免用例卡死
const createCounter = () => {
  const counter = { renders: 0, overflow: false };
  const useCounter = () => {
    counter.renders += 1;
    if (counter.renders > MAX_RENDERS) {
      counter.overflow = true;
      throw new Error('too many renders');
    }
  };
  return { counter, useCounter };
};

// React 17 中，act 之外的更新会立即同步渲染
describe('update a model while the component is suspended (femo#103)', () => {
  let key = 0;
  const createLoader = () => {
    key += 1;
    const susKey = `suspended-update-${key}`;
    return () => useModel(0, () => later(5, 60), [], { suspense: { key: susKey } })[0];
  };

  test('shared model with its own service', async () => {
    const model = glue(0);
    const service = jest.fn(() => later(5, 60));
    const onChange = jest.fn();
    const { counter, useCounter } = createCounter();
    const App = () => {
      useCounter();
      return <>{useModel(model, service, [], { suspense: { key: 'suspended-update' }, onChange })[0]}</>;
    };
    const { container } = render(<Suspense fallback="loading"><App /></Suspense>);
    for (let i = 1; i <= 10; i += 1) model(i);
    expect(counter.overflow).toBe(false);
    expect(container.textContent).toBe('loading');

    await expectText(container, '5');
    expect(counter.overflow).toBe(false);
    expect(service).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(5, expect.anything());

    act(() => { model(6); });
    expect(container.textContent).toBe('6');
  });

  test.each([
    ['useModel', (model: any) => useModel<number>(model)[0]],
    ['useDerivedState', (model: any) => useDerivedState(() => model() * 2, [model])[0] / 2],
    ['useDerivedStateWithModel', (model: any) => {
      const [derived] = React.useState(() => glue(0));
      return useDerivedStateWithModel(derived, () => model(), [model])[0];
    }],
    ['multiple hooks', (model: any) => {
      const [first] = useModel<number>(model);
      const [second] = useModel<number>(model);
      const [derived] = useDerivedState(() => model(), [model]);
      return (first + second + derived) / 3;
    }],
  ])('%s before a suspended hook', async (_name, useValue) => {
    const model = glue(0);
    const useLoader = createLoader();
    const { counter, useCounter } = createCounter();
    const App = () => {
      useCounter();
      const value = useValue(model);
      return <>{`${value}:${useLoader()}`}</>;
    };
    const { container } = render(<Suspense fallback="loading"><App /></Suspense>);
    for (let i = 1; i <= 10; i += 1) model(i);
    expect(counter.overflow).toBe(false);

    await expectText(container, '10:5');
    expect(counter.overflow).toBe(false);
    act(() => { model(11); });
    expect(container.textContent).toBe('11:5');
  });

  test('parent and the suspended child use the same model', async () => {
    const model = glue(0);
    const useLoader = createLoader();
    const { counter, useCounter } = createCounter();
    const Child = () => {
      useCounter();
      const [first] = useModel<number>(model);
      const [second] = useModel<number>(model);
      return <>{`${first}:${second}:${useLoader()}`}</>;
    };
    const Parent = () => {
      const [state] = useModel(model);
      return <>{`${state}-`}<Suspense fallback="loading"><Child /></Suspense></>;
    };
    const { container } = render(<Parent />);
    for (let i = 1; i <= 10; i += 1) model(i);
    expect(counter.overflow).toBe(false);

    await expectText(container, '10-10:10:5');
    expect(counter.overflow).toBe(false);
  });

  test('control', async () => {
    const control = glue<any>({ loading: true, successful: false });
    const useLoader = createLoader();
    const { counter, useCounter } = createCounter();
    const App = () => {
      useCounter();
      const [data, , { loading }] = useModel<any>(0, undefined, [], { control });
      return <>{`${data}:${loading}:${useLoader()}`}</>;
    };
    const { container } = render(<Suspense fallback="loading"><App /></Suspense>);
    for (let i = 1; i <= 10; i += 1) control({ loading: i % 2 === 0, successful: i % 2 === 1, data: i });
    expect(counter.overflow).toBe(false);
    control({ loading: false, successful: true, data: 11 });

    await expectText(container, '11:false:5');
    expect(counter.overflow).toBe(false);
  });

  // 没有请求可以等待，只能靠 model 的更新来恢复。React 18 会丢弃对未挂载组件的更新，不会恢复
  (reactMajor === 18 ? test.skip : test)('resume by updating the model', async () => {
    const models = [glue(0), glue(0)];
    const never = new Promise(() => undefined);
    const { counter, useCounter } = createCounter();
    const Item = ({ index }: { index: number }) => {
      useCounter();
      const [state] = useModel(models[index]);
      const [first] = useModel(models[0]);
      if (state < 3) throw never;
      return <>{`[${state},${first}]`}</>;
    };
    const { container } = render(
      <>
        <Suspense fallback="a"><Item index={0} /></Suspense>
        <Suspense fallback="b"><Item index={1} /></Suspense>
      </>
    );
    for (let i = 1; i <= 3; i += 1) models[0](i);
    await expectText(container, '[3,3]b');
    for (let i = 1; i <= 3; i += 1) models[1](i);
    await expectText(container, '[3,3][3,3]');
    models[0](4);
    await expectText(container, '[4,4][3,4]');
    expect(counter.overflow).toBe(false);
  });
});

test('callbacks subscribed during a notification are not called until the next update', () => {
  const model = glue(0);
  const added = jest.fn();
  let subscribed = false;
  const off = model.onChange(() => {
    if (subscribed) return;
    subscribed = true;
    model.onChange(added);
  });
  model(1);
  expect(added).not.toHaveBeenCalled();
  model(2);
  expect(added.mock.calls).toEqual([[2]]);
  off();
});

test('callbacks unsubscribed during a notification are not called', () => {
  const model = glue(0);
  const removed = jest.fn();
  let off: () => void;
  model.onChange(() => off());
  off = model.onChange(removed);
  model(1);
  expect(removed).not.toHaveBeenCalled();
});
