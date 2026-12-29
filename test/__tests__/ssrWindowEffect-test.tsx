/**
 * @jest-environment node
 */

// 服务端设置了全局的 window，需要在加载 femo 之前
(global as any).window = global;

/* eslint-disable @typescript-eslint/no-var-requires */
const React = require('react');
const { renderToString } = require('react-dom/server');
const { glue, useDerivedState } = require('../../src');
/* eslint-enable @typescript-eslint/no-var-requires */

afterAll(() => { delete (global as any).window; });

test('服务端存在全局的 window 时，派生状态没有 useLayoutEffect 的警告', () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const model = glue(1);
  const App = () => <p>{useDerivedState(() => model() + 1, [model])[0]}</p>;
  expect(renderToString(<App />)).toContain('>2</p>');
  expect(error).not.toHaveBeenCalled();
  error.mockRestore();
});
