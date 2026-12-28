import { LoadingStatus } from '../../index';

/**
 * 组件发起的请求被其他组件的请求取代后，loading 要保持到取代它的请求结束。
 * 引用方向是 组件 -> 等待组，等待组里只保留已经挂载的组件：
 * 卸载的、服务端渲染的、渲染后被丢弃的组件不会被还在进行的请求引用，挂载（或重新挂载）时再根据等待组的结果更新。
 */
interface WaitingGroup {
  requests: Set<StatusRequest>;
  // 等到的请求已经结束
  result?: { successful: boolean; fromLocal: boolean };
  // 合并到了另一个等待组
  next?: WaitingGroup;
}

interface StatusRequest {
  // 是否来自 useLocalService
  local: boolean;
  // 组件创建的顺序，父组件先于子组件
  order: number;
  // 被取代后，所在的等待组
  group?: WaitingGroup;
  // 组件已经挂载，并且没有发起新的更新
  isActive: () => boolean;
  finish: (status: LoadingStatus) => void;
}

// 分成两组：useLocalService 的 bubble 为 false 时，只有 useLocalService 会等它
type GroupType = 'model' | 'local';
const groupTypes: GroupType[] = ['model', 'local'];

interface RaceNode {
  // 是否由 useLocalService 发起
  local: boolean;
  // 发起这个请求的组件
  owners: Set<StatusRequest>;
  // 正在等这个请求结束的组件
  groups: { [key in GroupType]?: WaitingGroup };
}

export interface RaceTracker {
  updateStatus: (status: LoadingStatus) => void;
  attach: () => void;
  detach: () => void;
  // 组件发起了新的更新，不再关心之前的请求
  cancel: () => void;
  // 执行 race。race 会取代组件自己之前的请求，执行期间不能因此结束 loading
  race: <P>(callback: () => P) => P;
  track: (promise: Promise<any>) => {
    // 请求结束，状态由组件自己更新
    settle: () => void;
    // 请求被取代，并且自己发起了新的更新，或者正在等取代它的请求。这时不用更新状态
    isIgnored: (isRaceError: boolean) => boolean;
  };
}

const nodes = new WeakMap<Promise<any>, RaceNode>();
let orderAtom = 0;

const finishRequest = (request: StatusRequest, { successful, fromLocal }: { successful: boolean; fromLocal: boolean }) => {
  request.finish({
    loading: false,
    // useLocalService 的状态只反映 useLocalService 发起的请求，等到的是 useModel 的请求时，不算成功
    successful: successful && (!request.local || fromLocal),
    // 失败时不带上 error：组件自己的请求没有失败，只是没有数据了
    error: null,
  });
};

const finishGroups = (groups: RaceNode['groups'], successful: boolean, fromLocal: boolean) => {
  const result = { successful, fromLocal };
  const list: StatusRequest[] = [];
  groupTypes.forEach((type) => {
    const group = groups[type];
    if (!group) return;
    group.result = result;
    list.push(...Array.from(group.requests));
    group.requests.clear();
  });
  list.sort((a, b) => a.order - b.order).forEach((request) => {
    try {
      finishRequest(request, result);
    } catch (e) {
      // React 同步渲染时，组件抛出的错误会到这里，不能影响其他组件
      Promise.reject(e);
    }
  });
};

const getNode = (promise: Promise<any>): RaceNode => {
  let node = nodes.get(promise);
  if (!node) {
    const n: RaceNode = { local: false, owners: new Set(), groups: {} };
    node = n;
    nodes.set(promise, n);
    let successful = false;
    // 多等两步，让发起请求的组件先更新状态
    promise.then(() => { successful = true; }, () => undefined)
      .then(() => undefined)
      .then(() => {
        const { groups } = n;
        n.owners.clear();
        n.groups = {};
        finishGroups(groups, successful, n.local);
      });
  }
  return node;
};

const joinGroup = (request: StatusRequest) => {
  let { group } = request;
  while (group?.next) group = group.next;
  if (!group) return;
  request.group = group;
  if (group.result) {
    finishRequest(request, group.result);
  } else {
    group.requests.add(request);
  }
};

const leaveGroup = (request: StatusRequest) => {
  let { group } = request;
  while (group?.next) group = group.next;
  group?.requests.delete(request);
};

/**
 * 请求被组件发起的更新取代时，改为等待新的请求
 * @param promises 被取代的请求
 * @param successor 取代它们的请求，同步更新时为 null
 * @param localOnly 取代它们的更新是否只影响 useLocalService 的状态。这时 useModel 不等待，自己的请求结束时就结束 loading
 */
export const followSuccessor = (promises: Promise<any>[], successor: Promise<any> | null, localOnly: boolean): void => {
  const groups: RaceNode['groups'] = {};
  promises.forEach((promise) => {
    const node = nodes.get(promise);
    if (!node) return;
    groupTypes.forEach((type) => {
      if (localOnly && type === 'model') return;
      const from = node.groups[type];
      if (!from) return;
      node.groups[type] = undefined;
      const to = groups[type];
      if (!to) {
        // 整组一起移交，避免组件很多时逐个移动
        groups[type] = from;
        return;
      }
      from.requests.forEach((request) => to.requests.add(request));
      from.requests.clear();
      from.next = to;
    });
    node.owners.forEach((request) => {
      const type = request.local ? 'local' : 'model';
      if (localOnly && type === 'model') return;
      node.owners.delete(request);
      const group = groups[type] || { requests: new Set() };
      groups[type] = group;
      request.group = group;
      if (request.isActive()) group.requests.add(request);
    });
  });
  if (!groups.model && !groups.local) return;
  if (successor) {
    getNode(successor).groups = groups;
  } else {
    finishGroups(groups, false, false);
  }
};

export const genRaceTracker = (local: boolean): RaceTracker => {
  orderAtom += 1;
  const order = orderAtom;
  let mounted = false;
  // 自己最后发起的、还没有结束的异步更新
  let current: StatusRequest | undefined;

  const tracker: RaceTracker = {
    updateStatus: () => undefined,
    attach: () => {
      mounted = true;
      if (current) joinGroup(current);
    },
    detach: () => {
      mounted = false;
      if (current) leaveGroup(current);
    },
    cancel: () => {
      if (current) leaveGroup(current);
      current = undefined;
    },
    race: (callback) => {
      const prev = current;
      current = undefined;
      try {
        const result = callback();
        if (prev) leaveGroup(prev);
        return result;
      } catch (e) {
        // 没有发起成功，仍然以之前的请求为准
        if (prev && !current) {
          current = prev;
          if (mounted) joinGroup(prev);
        }
        throw e;
      }
    },
    track: (promise) => {
      tracker.cancel();
      const request: StatusRequest = {
        local,
        order,
        isActive: () => mounted && current === request,
        finish: (status) => {
          if (current !== request) return;
          current = undefined;
          tracker.updateStatus(status);
        },
      };
      current = request;
      const node = getNode(promise);
      node.owners.add(request);
      node.local ||= local;
      return {
        settle: () => {
          node.owners.delete(request);
          leaveGroup(request);
          if (current === request) tracker.cancel();
        },
        isIgnored: (isRaceError) => isRaceError && (current !== request || !!request.group),
      };
    },
  };
  return tracker;
};
