/**
 * @jest-environment node
 */
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import {
  FemoModel, glue, useBatchDerivedModel, useDerivedModel, useDerivedState, useDerivedStateWithModel, useModel, useSubscribe,
} from '../../src';
import { callbackToModelsMap } from '../../src/core/unsubscribe';

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });

describe('SSR', () => {
  test('render the current state', () => {
    const model = glue('hello');
    const App = () => <p>{useModel(model)[0]}</p>;
    expect(renderToString(<App />)).toContain('hello');
  });

  test.each<[string, (model: FemoModel<number>) => any]>([
    ['useModel', (model) => useModel(model)],
    ['useModel with control', (model) => useModel(model, undefined, [], {
      control: glue({ loading: true, successful: false, data: 0 }),
    })],
    ['useDerivedState', (model) => useDerivedState(() => model(), [model])],
    ['useDerivedStateWithModel', (model) => useDerivedStateWithModel(glue(0), () => model(), [model])],
    ['useDerivedModel', (model) => useDerivedModel(0, model(), (source) => source)],
    ['useSubscribe', (model) => useSubscribe([model], () => undefined)],
    ['useBatchDerivedModel', (model) => useBatchDerivedModel(0, { source: model(), callback: (source: number) => source })],
  ])('no subscription left after rendering: %s', (_name, useHook) => {
    const before = callbackToModelsMap.size;
    const App = () => {
      useHook(model);
      return null;
    };
    const model = glue(0);
    for (let i = 0; i < 3; i += 1) renderToString(<App />);
    expect(callbackToModelsMap.size).toBe(before);
  });

  test('status and callbacks', () => {
    const calls: any[] = [];
    const model = glue(1);
    const App = () => {
      const [state] = useModel(0, () => 3, [], {
        onChange: (s) => { calls.push(['change', s]); },
        onUpdate: (s) => { calls.push(['update', s]); },
      });
      const [, , { loading }] = useModel(0, () => wait(1).then(() => 1));
      const [derived] = useDerivedState(() => model() * 10, [model]);
      useSubscribe([model], (s) => { calls.push(['subscribe', s]); });
      return <p>{`${state}:${loading}:${derived}`}</p>;
    };
    expect(renderToString(<App />)).toContain('3:true:10');
    expect(calls).toEqual([['change', 3], ['update', 3], ['subscribe', 1]]);
  });

  test('no subscription left with an async service', async () => {
    const before = callbackToModelsMap.size;
    const App = () => <p>{useModel(0, () => wait(5).then(() => 1))[0]}</p>;
    renderToString(<App />);
    expect(callbackToModelsMap.size).toBe(before);
    await wait(20);
    expect(callbackToModelsMap.size).toBe(before);
  });
});
