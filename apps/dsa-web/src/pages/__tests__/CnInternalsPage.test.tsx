import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import CnInternalsPage from '../CnInternalsPage';
import { analysisApi } from '../../api/analysis';
import { marketInternalsApi, type MarketInternalsRow } from '../../api/marketInternals';
import { UiLanguageProvider } from '../../contexts/UiLanguageContext';
import { UI_LANGUAGE_STORAGE_KEY } from '../../utils/uiLanguage';

vi.mock('recharts', async () => {
  const actual = await vi.importActual<typeof import('recharts')>('recharts');
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <div style={{ width: 400, height: 200 }}>{children}</div>
    ),
  };
});

vi.mock('../../api/analysis', () => ({
  analysisApi: {
    triggerMarketReview: vi.fn(),
    getStatus: vi.fn(),
  },
}));

vi.mock('../../api/marketInternals', () => ({
  marketInternalsApi: {
    getLatest: vi.fn(),
    getDaily: vi.fn(),
    getIntraday: vi.fn(),
    collect: vi.fn(),
  },
}));

const sampleRow: MarketInternalsRow = {
  ts: '2026-12-29T15:00:00',
  trade_date: '2026-12-29',
  up_count: 3000,
  down_count: 2000,
  flat_count: 100,
  limit_up_count: 50,
  limit_down_count: 10,
  total_amount: 12000.5,
  up_amount: 7000,
  down_amount: 5000.5,
  up_volume: 100,
  down_volume: 80,
  breadth_ratio: 0.6,
  up_amount_ratio: 0.58,
  up_volume_ratio: 0.55,
  amount_spread: -0.02,
  volume_spread: -0.05,
  trin_amount: 1.07,
  trin_volume: 1.2,
  advance_decline_diff: 1000,
  mcl: 12.3,
  signals: [],
};

const renderPage = () =>
  render(
    <UiLanguageProvider>
      <CnInternalsPage />
    </UiLanguageProvider>,
  );

describe('CnInternalsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, 'zh');
    vi.mocked(marketInternalsApi.getDaily).mockResolvedValue([]);
    vi.mocked(marketInternalsApi.getIntraday).mockResolvedValue([]);
    vi.mocked(marketInternalsApi.getLatest).mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.removeItem(UI_LANGUAGE_STORAGE_KEY);
  });

  it('uses clean separator in empty state description instead of corrupted ?', async () => {
    renderPage();

    const hint = await screen.findByText(/点击「开始分析」运行一次 A 股市场内部结构复盘/);
    expect(hint.textContent).toContain('·');
    expect(hint.textContent).not.toContain(' ? ');
  });

  it('shows ApiErrorAlert when chart data loading fails instead of empty-history hint', async () => {
    vi.mocked(marketInternalsApi.getDaily).mockRejectedValueOnce(new Error('Network down'));

    renderPage();

    expect(await screen.findByText(/Network down/)).toBeInTheDocument();
    expect(screen.queryByText(/暂无历史数据/)).not.toBeInTheDocument();
  });

  it('renders mclHint outside the fixed h-56 chart container', async () => {
    vi.mocked(marketInternalsApi.getDaily).mockResolvedValue([sampleRow]);
    vi.mocked(marketInternalsApi.getIntraday).mockResolvedValue([sampleRow]);
    vi.mocked(marketInternalsApi.getLatest).mockResolvedValue(sampleRow);

    renderPage();

    const hint = await screen.findByText(/MCL 需积累约 39 个交易日/);
    expect(hint.closest('.h-56')).toBeNull();
  });

  it('stops button loading spinner after polling times out', async () => {
    vi.useFakeTimers();
    vi.mocked(analysisApi.triggerMarketReview).mockResolvedValue({
      status: 'accepted',
      message: '已提交',
      sendNotification: true,
      region: 'cn',
      taskId: 'task-timeout',
    });
    vi.mocked(analysisApi.getStatus).mockResolvedValue({
      taskId: 'task-timeout',
      status: 'processing',
      progress: 50,
    });

    renderPage();
    await act(async () => {
      await Promise.resolve();
    });

    const triggerButton = screen.getByRole('button', { name: '开始分析' });
    await act(async () => {
      fireEvent.click(triggerButton);
    });
    // Flush triggerMarketReview -> initial poll() -> setInterval registration
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByRole('button', { name: '正在分析市场内部结构' })).toBeDisabled();
    expect(analysisApi.getStatus).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 450; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    }

    expect(screen.getByText(/任务仍在后台运行/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始分析' })).not.toBeDisabled();
  });

  it('preserves the previous report when a new trigger fails (e.g. 409)', async () => {
    vi.mocked(analysisApi.triggerMarketReview)
      .mockResolvedValueOnce({
        status: 'accepted',
        message: '已提交',
        sendNotification: true,
        region: 'cn',
        taskId: 'task-1',
      })
      .mockRejectedValueOnce(new Error('大盘复盘正在执行中，请稍后再试'));
    vi.mocked(analysisApi.getStatus).mockResolvedValueOnce({
      taskId: 'task-1',
      status: 'completed',
      progress: 100,
      marketReviewReport: '## 复盘结论\n\n第一份报告内容',
    });

    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: '开始分析' }));
    expect(await screen.findByText('第一份报告内容')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '开始分析' }));
    expect(await screen.findByText(/大盘复盘正在执行中/)).toBeInTheDocument();
    expect(screen.getByText('第一份报告内容')).toBeInTheDocument();
  });

  it('does not start polling after unmount when trigger resolves late', async () => {
    let resolveTrigger!: (value: Awaited<ReturnType<typeof analysisApi.triggerMarketReview>>) => void;
    vi.mocked(analysisApi.triggerMarketReview).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveTrigger = resolve;
      }),
    );

    const { unmount } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '开始分析' }));
    unmount();

    await act(async () => {
      resolveTrigger({
        status: 'accepted',
        message: '已提交',
        sendNotification: true,
        region: 'cn',
        taskId: 'task-late',
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(analysisApi.getStatus).not.toHaveBeenCalled();
    });
  });

  it('reports unknown status using cnInternals.unknownStatus', async () => {
    vi.mocked(analysisApi.triggerMarketReview).mockResolvedValueOnce({
      status: 'accepted',
      message: '已提交',
      sendNotification: true,
      region: 'cn',
      taskId: 'task-unknown',
    });
    vi.mocked(analysisApi.getStatus).mockResolvedValueOnce({
      taskId: 'task-unknown',
      status: 'mystery_state' as 'failed',
    });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: '开始分析' }));

    expect(await screen.findByText(/收到未知任务状态：mystery_state/)).toBeInTheDocument();
  });
});
