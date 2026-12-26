import React from 'react';
import SuspenseTest from '../components/SuspenseTest';
import { act, render } from '../utils/react';

describe('suspense test', () => {
  test('normal test', async () => {
    const { container, unmount } = render(<SuspenseTest />);
    expect(container.textContent).not.toContain('加载中');
    expect(container.textContent).toContain('拉取数据:0');
    act(() => {
      container.querySelector('button')?.click();
    });
    expect(container.textContent).toContain('加载中');
    unmount();
  })
})
