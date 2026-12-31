import { isPlainObject } from '../tools';

/**
 * 仅开发模式、merge 策略下使用。race 只保留最后一个，被取代的请求返回的数据会丢失，而且不会报错，所以给出提示。
 * 没有请求正在进行时才判断。满足下面的条件才认为字段丢失，每个 model 只提示一次：
 * - 最后一个请求没有返回这个字段（翻页等情况中，前后请求的字段相同）
 * - 从发出请求到现在，这个字段没有更新过，并且和请求返回的不同
 */
const createMergeHint = () => {
  let hinted = false;
  // 还没有结束的最后一个请求
  let latest: Promise<any> | undefined;
  // 最后一个请求返回的数据
  let written: any;
  // 发出请求时的数据。只记录 race 发出的请求
  const bases = new WeakMap<Promise<any>, any>();
  // 被取代的请求返回的字段
  const dropped = new Map<string, { value: any; base: any }>();

  const check = (state: any) => {
    if (latest || !dropped.size) return;
    // 整个数据已经被替换成其他类型时，之前的字段不再需要
    const lost = isPlainObject(state) ? Array.from(dropped).filter(([key, { value, base }]) => (
      !(isPlainObject(written) && key in written) && Object.is(state[key], base) && !Object.is(state[key], value)
    )).map(([key]) => key) : [];
    dropped.clear();
    if (!lost.length) return;
    hinted = true;
    const more = lost.length > 5 ? ` 等 ${lost.length} 个字段` : '';
    try {
      console.warn(`femo: 请求被取代，它返回的 ${lost.slice(0, 5).join('、')}${more} 没有更新到节点。4.0 开始，merge 策略下 race 也只保留最后一个，请确认是否需要这些数据，修改方法见 4.0.0 更新日志中的迁移说明`);
    } catch (e) {
      // 有的项目会让 console.warn 抛错，不能影响数据的更新
    }
  };

  return {
    // 发出请求
    start: (promise: Promise<any>, state: any) => {
      if (hinted) return;
      bases.set(promise, state);
      latest = promise;
      written = undefined;
    },
    // 用同步数据 race，已经更新
    write: (state: any) => {
      if (hinted) return;
      latest = undefined;
      written = undefined;
      check(state);
    },
    // 请求返回了数据，还没有更新
    resolve: (promise: Promise<any>, data: any, state: any, superseded: boolean) => {
      if (hinted || !bases.has(promise)) return;
      if (latest === promise) latest = undefined;
      if (!superseded) {
        written = data;
        // 整个数据都会被替换
        if (!isPlainObject(data)) dropped.clear();
      } else if (isPlainObject(data)) {
        const base = bases.get(promise);
        Object.keys(data).forEach((key) => { dropped.set(key, { value: data[key], base: base?.[key] }); });
      }
      check(state);
    },
    // 请求失败
    reject: (promise: Promise<any>, state: any) => {
      if (hinted || latest !== promise) return;
      latest = undefined;
      check(state);
    },
  };
};

export default createMergeHint;
