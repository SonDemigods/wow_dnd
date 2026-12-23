/**
 * @fileoverview useCharacterMounts 坐骑配置 Composable 单元测试
 *
 * 覆盖 P19-011 修复（坐骑购买的 UI 互斥与 pending 态）：
 * 1. 购买成功 / 失败的 toast 反馈
 * 2. 购买在途期间的重复点击只发起一次请求，且 `buyingTier` 呈现 pending 态
 *
 * Mock 策略：createStubPinia 隔离 characterStore（store 侧门禁与扣款另有
 * test/modules/character/store.test.ts 覆盖），useToast mock 注入。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createStubPinia } from '../utils/setup';
import { useCharacterStore } from '@/modules/character';
import { useCharacterMounts } from '@/composables/useCharacterMounts';

const { toastShow } = vi.hoisted(() => ({ toastShow: vi.fn() }));

vi.mock('@/composables/useToast', () => ({
  useToast: () => ({ show: toastShow }),
}));

function setupStore() {
  const pinia = createStubPinia();
  const characterStore = useCharacterStore();
  characterStore.$patch({
    character: {
      level: 10, gold: 1000, name: 'test', classId: 'warrior',
      mountChoices: [null, null, null, null, null],
      mountPurchasedTiers: [],
    } as never,
  });
  return { pinia, characterStore };
}

describe('useCharacterMounts 坐骑配置 Composable', () => {
  beforeEach(() => {
    toastShow.mockClear();
  });

  it('购买成功：提示已购买并释放 pending 态', async () => {
    const { characterStore } = setupStore();
    vi.mocked(characterStore.buyMountTier).mockResolvedValue(true as never);
    const mounts = useCharacterMounts();

    await mounts.buyTier(0);

    expect(characterStore.buyMountTier).toHaveBeenCalledWith(0);
    expect(toastShow.mock.calls.some(c => String(c[0]?.message).includes('已购买'))).toBe(true);
    expect(mounts.buyingTier.value).toBeNull();
  });

  it('购买失败：给出金币/等级要求的警告提示', async () => {
    const { characterStore } = setupStore();
    vi.mocked(characterStore.buyMountTier).mockResolvedValue(false as never);
    const mounts = useCharacterMounts();

    await mounts.buyTier(0);

    expect(toastShow.mock.calls.some(c => String(c[0]?.message).includes('购买失败'))).toBe(true);
    expect(mounts.buyingTier.value).toBeNull();
  });

  it('P19-011：购买在途期间的重复点击只发起一次请求', async () => {
    const { characterStore } = setupStore();
    let release: () => void = () => {};
    vi.mocked(characterStore.buyMountTier).mockImplementation(
      () => new Promise<boolean>(res => { release = () => { res(true); }; })
    );
    const mounts = useCharacterMounts();

    const first = mounts.buyTier(0);
    // 在途窗口内的第二次、第三次点击（含另一档位）均应被互斥拒绝
    const second = mounts.buyTier(0);
    const third = mounts.buyTier(1);
    await Promise.all([second, third]);

    expect(characterStore.buyMountTier).toHaveBeenCalledTimes(1);

    release();
    await first;
    expect(characterStore.buyMountTier).toHaveBeenCalledTimes(1);
    expect(mounts.buyingTier.value).toBeNull();
  });

  it('P19-011：在途期间 buyingTier 暴露档位索引供按钮呈现 pending 态', async () => {
    const { characterStore } = setupStore();
    let release: () => void = () => {};
    vi.mocked(characterStore.buyMountTier).mockImplementation(
      () => new Promise<boolean>(res => { release = () => { res(true); }; })
    );
    const mounts = useCharacterMounts();

    const pending = mounts.buyTier(0);
    expect(mounts.buyingTier.value).toBe(0);

    release();
    await pending;
    expect(mounts.buyingTier.value).toBeNull();
  });
});
