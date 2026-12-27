import { FemoModel } from '../../index';

/**
 * 记录 model 更新的先后。订阅被解除期间错过的更新，恢复时需要知道哪个更晚，避免用旧的数据覆盖新的
 */
export interface UpdateRecord {
  changed: number; // 最近一次数据变更的序号，包含 silent
  success: { seq: number; data: any; } | null; // 用作 control 时，最近一次成功的数据
}

export const recordKey = '__update_record';

let seq = 0;
export const nextSeq = () => {
  seq += 1;
  return seq;
};
export const currentSeq = () => seq;

export const genRecord = (): UpdateRecord => ({ changed: 0, success: null });
const emptyRecord = genRecord();

// clonedModel 的原型是原始的 model，也能读取到
export const getRecord = (model: FemoModel<any>): UpdateRecord => (model as any)[recordKey] ?? emptyRecord;
