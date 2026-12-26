/**
 * @jest-environment node
 */
import * as React from 'react';
import { renderToString } from 'react-dom/server';
import { glue, useModel } from '../../src';
import { modelToCallbacksMap } from '../../src/core/unsubscribe';
import { testKnownIssue } from '../utils/react';

describe('SSR', () => {
  test('render the current state', () => {
    const model = glue('hello');
    const App = () => <p>{useModel(model)[0]}</p>;
    expect(renderToString(<App />)).toContain('hello');
  });

  testKnownIssue({ when: true, issue: 'femo#75', expected: false, received: true }, 'no subscription left after rendering', () => {
    const model = glue(0);
    const App = () => <p>{useModel(model)[0]}</p>;
    renderToString(<App />);
    expect(modelToCallbacksMap.has(model)).toBe(false);
  });
});
