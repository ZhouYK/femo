/**
 * @jest-environment node
 */
import type { ReactElement } from 'react';
import { Writable } from 'stream';

// 服务端设置了全局的 window，需要在加载 femo 之前。这时不会隔离，但是先后到达的请求不能串用数据
(global as any).window = global;

/* eslint-disable @typescript-eslint/no-var-requires */
const React = require('react');
const { renderToPipeableStream } = require('react-dom/server');
const { SuspenseProvider, useModel } = require('../../src');
/* eslint-enable @typescript-eslint/no-var-requires */

// React 17 的服务端渲染不支持 Suspense
const testStreaming = renderToPipeableStream ? test : test.skip;

const wait = (time: number) => new Promise((resolve) => { setTimeout(resolve, time); });

const stream = (element: ReactElement) => new Promise<string>((resolve) => {
  let html = '';
  const writable = new Writable({
    write: (chunk, _encoding, next) => {
      html += chunk;
      next();
    },
    final: (next) => {
      resolve(html.replace(/<(script|template)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ''));
      next();
    },
  });
  const result = renderToPipeableStream(element, { onAllReady: () => result.pipe(writable) });
});

afterAll(() => { delete (global as any).window; });

[true, false].forEach((provider) => {
  testStreaming(`服务端存在全局的 window，${provider ? '有' : '没有'} SuspenseProvider 时，先后到达的请求使用自己的数据`, async () => {
    const User = ({ name }: { name: string }) => (
      <p>{useModel('', () => wait(10).then(() => name), [], { suspense: { key: `user-${provider}` } })[0]}</p>
    );
    const page = (name: string) => {
      const content = <React.Suspense fallback="加载中"><User name={name} /></React.Suspense>;
      return stream(provider ? <SuspenseProvider>{content}</SuspenseProvider> : content);
    };
    expect(await page('甲')).toBe('甲');
    expect(await page('乙')).toBe('乙');
  });
});
