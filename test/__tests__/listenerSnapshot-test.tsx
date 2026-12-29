import React from 'react';
import * as ReactDOM from 'react-dom';
import { glue, subscribe, useDerivedState } from '../../src';
import { act, reactMajor } from '../utils/react';

const legacyTest = reactMajor < 19 ? test : test.skip;

legacyTest.each(['同一组件', '不同组件'])('更新 %s 中的多个派生状态时能结束通知', (placement) => {
  const model = glue(0);
  let calls = 0;
  const derive = () => {
    calls += 1;
    // 旧代码会不停通知重新订阅的回调，用上限让回归测试及时失败。
    if (calls > 50) throw new Error('派生状态回调没有结束');
    return model();
  };

  const Single = () => {
    const [value] = useDerivedState(derive, [model, {}]);
    return <span>{value}</span>;
  };
  const Pair = () => {
    const [first] = useDerivedState(derive, [model, {}]);
    const [second] = useDerivedState(derive, [model, {}]);
    return <><span>{first}</span><span>{second}</span></>;
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const values = () => Array.from(container.querySelectorAll('span'), (span) => span.textContent);

  try {
    act(() => {
      ReactDOM.render(placement === '同一组件' ? <Pair /> : <><Single /><Single /></>, container);
    });
    expect(values()).toEqual(['0', '0']);

    // 在 React 批处理之外更新，触发旧版根节点同步渲染和重新订阅。
    model(1);
    expect(values()).toEqual(['1', '1']);
    model(2);
    expect(values()).toEqual(['2', '2']);
  } finally {
    act(() => { ReactDOM.unmountComponentAtNode(container); });
    container.remove();
  }
});

test('通知中的新订阅读取当前值，随后从下一次更新开始接收通知', () => {
  const model = glue(0);
  const newSubscriber = jest.fn();
  const removedSubscriber = jest.fn();
  let stopNew: (() => void) | undefined;
  const stopFirst = model.onChange(() => {
    stopRemoved();
    if (!stopNew) stopNew = subscribe([model], newSubscriber);
  });
  const stopRemoved = model.onChange(removedSubscriber);

  try {
    model(1);
    expect(removedSubscriber).not.toHaveBeenCalled();
    expect(newSubscriber.mock.calls).toEqual([[1]]);
    model(2);
    expect(newSubscriber.mock.calls).toEqual([[1], [2]]);
  } finally {
    stopFirst();
    stopRemoved();
    stopNew?.();
  }
});

test('值相同的更新也遵守订阅快照和解绑', () => {
  const model = glue(0);
  const newSubscriber = jest.fn();
  const removedSubscriber = jest.fn();
  let stopNew: (() => void) | undefined;
  const stopFirst = model.onUpdate(() => {
    stopRemoved();
    if (!stopNew) stopNew = model.onUpdate(newSubscriber);
  });
  const stopRemoved = model.onUpdate(removedSubscriber);

  try {
    model(0);
    expect(removedSubscriber).not.toHaveBeenCalled();
    expect(newSubscriber).not.toHaveBeenCalled();
    model(0);
    expect(newSubscriber.mock.calls).toEqual([[0]]);
  } finally {
    stopFirst();
    stopRemoved();
    stopNew?.();
  }
});

test('值变更回调可以解绑尚未执行的 onUpdate 回调', () => {
  const model = glue(0);
  const removedSubscriber = jest.fn();
  const stopRemoved = model.onUpdate(removedSubscriber);
  const stopChange = model.onChange(() => { stopRemoved(); });
  const remainingSubscriber = jest.fn();
  const stopRemaining = model.onUpdate(remainingSubscriber);

  try {
    model(1);
    expect(removedSubscriber).not.toHaveBeenCalled();
    expect(remainingSubscriber.mock.calls).toEqual([[1]]);
  } finally {
    stopRemoved();
    stopChange();
    stopRemaining();
  }
});
