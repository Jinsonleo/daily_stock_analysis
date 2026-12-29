import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../index', () => ({
  default: {
    get: vi.fn().mockResolvedValue({ data: { rows: [], snapshot: null } }),
    post: vi.fn().mockResolvedValue({ data: { snapshot: null } }),
  },
}));

import apiClient from '../index';
import { marketInternalsApi } from '../marketInternals';

describe('marketInternalsApi URL 契约', () => {
  beforeEach(() => vi.clearAllMocks());

  it('所有请求必须带 /api/v1 前缀（否则会被 SPA 兜底返回 HTML）', async () => {
    await marketInternalsApi.getLatest();
    await marketInternalsApi.getDaily();
    await marketInternalsApi.getIntraday();
    await marketInternalsApi.collect();
    const calls = [
      ...vi.mocked(apiClient.get).mock.calls.map((c) => c[0]),
      ...vi.mocked(apiClient.post).mock.calls.map((c) => c[0]),
    ];
    expect(calls.length).toBe(4);
    for (const url of calls) {
      expect(String(url)).toMatch(/^\/api\/v1\//);
    }
  });
});
