import { useEffect, useState } from 'react';

interface Attempt {
  mounted: boolean;
  discarded: boolean;
  // 在同一次同步渲染中创建的 attempt
  group?: Attempt[];
}

let currentGroup: Attempt[] | undefined;

/**
 * 在订阅的回调中刷新组件时使用，避免被丢弃的渲染反复触发刷新。
 *
 * React 17 中，事件处理函数和生命周期之外的 setState 会立即同步渲染。组件挂起时，重新渲染会从头执行 hook、新增订阅，而旧的订阅还在。
 * 如果每个旧的订阅都去刷新组件，渲染次数会随着更新次数成倍增长。
 * 所以没有挂载的组件触发了同步渲染，并且渲染中从头执行了 hook，说明当前的渲染已经被新的取代，之后不再需要刷新。
 *
 * React 18+ 的 createRoot 不会同步渲染，行为和直接刷新一样
 */
const useSafeUpdate = () => {
  const [{ attempt, safeUpdate }] = useState(() => {
    const current: Attempt = { mounted: false, discarded: false, group: currentGroup };
    currentGroup?.push(current);

    return {
      attempt: current,
      safeUpdate: (update: () => void) => {
        if (current.discarded) return;
        const outerGroup = currentGroup;
        const group: Attempt[] = [];
        currentGroup = group;
        try {
          update();
        } finally {
          currentGroup = outerGroup;
        }
        // 同步渲染前会先执行完已经提交的 effect，所以这里仍然没有挂载，说明渲染没有提交
        if (current.mounted || !group.length) return;
        current.discarded = true;
        // 组件中可能有多个 hook，需要一起失效，否则它们会各自触发一次渲染。
        // 数量变少了，说明 group 中还有其他组件，不能一起失效
        if (current.group && current.group.length <= group.length) {
          current.group.forEach((item) => { item.discarded = !item.mounted; });
        }
      },
    };
  });

  useEffect(() => {
    attempt.mounted = true;
    attempt.group = undefined;
  }, []);

  return safeUpdate;
};

export default useSafeUpdate;
