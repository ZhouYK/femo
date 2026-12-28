import { useEffect, useState } from 'react';
import { LoadingStatus } from '../../../index';
import { genRaceTracker, RaceTracker } from '../../core/raceFollow';

/**
 * 需要在 useReattach 之后调用：重新挂载时，要先恢复组件，再更新状态
 */
export const useRaceTracker = (local: boolean): RaceTracker => useState(() => genRaceTracker(local))[0];

export const useRaceTrackerEffect = (tracker: RaceTracker, updateStatus: (status: LoadingStatus) => void) => {
  tracker.updateStatus = updateStatus;
  useEffect(() => {
    tracker.attach();
    return tracker.detach;
  }, []);
};
