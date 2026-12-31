import { isPlainObject } from '../tools';

/**
 * 仅开发模式、merge 策略下使用。race 只保留最后一个，被取代的请求返回了其他字段时，这些数据会丢失，而且不会报错，所以给出提示。
 * 只比较字段：翻页等情况中，前后请求的字段相同，不会提示。每个 model 只提示一次
 */
const createMergeHint = () => {
  let hinted = false;
  // 最后一个 race 的数据，还没有完成时为 undefined
  let written: any;
  const dropped = new Set<string>();

  const check = () => {
    if (hinted || written === undefined) return;
    const lost = Array.from(dropped).filter((key) => !isPlainObject(written) || !(key in written));
    dropped.clear();
    if (!lost.length) return;
    hinted = true;
    console.warn(`femo: 请求被后面的 race 取代，它返回的 ${lost.join('、')} 没有更新到节点。merge 策略下也只保留最后一个 race，请确认是否需要这些数据，修改方法见 4.0.0 更新日志中的迁移说明`);
  };

  return {
    // 发出新的请求
    start: () => { written = undefined; },
    // 最后一个 race 更新了数据
    write: (data: any) => {
      written = data ?? null;
      check();
    },
    // 被取代的请求返回了数据
    drop: (data: any) => {
      if (!isPlainObject(data)) return;
      Object.keys(data).forEach((key) => dropped.add(key));
      check();
    },
  };
};

export default createMergeHint;
