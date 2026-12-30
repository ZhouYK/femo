import React from 'react';
import * as ReactDOM from 'react-dom';
import { glue, useDerivedState, useModel } from '../../src';
import { act, reactMajor } from '../utils/react';

const describeLegacy = reactMajor < 19 ? describe : describe.skip;

describeLegacy('ReactDOM.render 的同步监听', () => {
  test.each(['同一组件', '不同组件'])('更新 %s 中的多个派生状态时能结束通知', (placement: string) => {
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

  const listenerCases: ['useLayoutEffect' | 'useEffect', 'onChange' | 'onUpdate'][] = [
    ['useLayoutEffect', 'onChange'],
    ['useLayoutEffect', 'onUpdate'],
    ['useEffect', 'onChange'],
    ['useEffect', 'onUpdate'],
  ];

  test.each(listenerCases)(
    '%s 重新注册的 %s 仍能在本轮收到通知',
    (effect, kind) => {
      const useListenerEffect = React[effect];
      const model = glue(0);
      const listener = jest.fn();
      const View = () => {
        const [value] = useModel(model);
        useListenerEffect(() => model[kind](listener), [value]);
        return <span>{value}</span>;
      };
      const Sibling = () => {
        const [value] = useModel(model);
        return <span>{value}</span>;
      };
      const container = document.createElement('div');
      document.body.appendChild(container);

      try {
        // 旧版根节点中，第二个组件的同步渲染会执行前一个组件待处理的 useEffect。
        act(() => {
          ReactDOM.render(<><View />{effect === 'useEffect' && <Sibling />}</>, container);
        });
        expect(listener).not.toHaveBeenCalled();

        model(1);
        expect(listener.mock.calls).toEqual([[1]]);
        model(2);
        expect(listener.mock.calls).toEqual([[1], [2]]);
      } finally {
        act(() => { ReactDOM.unmountComponentAtNode(container); });
        container.remove();
      }
    },
  );
});
