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
    // 挂载之后依赖变化，不会再挂起，继续显示原来的数据
    expect(container.textContent).not.toContain('加载中');
    expect(container.textContent).toContain('拉取数据:0');
    unmount();
  })
})
