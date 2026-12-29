import apiClient from './index';

export type MarketInternalsRow = {
  ts?: string;
  trade_date: string;
  up_count: number;
  down_count: number;
  flat_count: number;
  limit_up_count: number;
  limit_down_count: number;
  total_amount: number;
  up_amount: number;
  down_amount: number;
  up_volume: number;
  down_volume: number;
  breadth_ratio: number | null;
  up_amount_ratio: number | null;
  up_volume_ratio: number | null;
  amount_spread: number | null;
  volume_spread: number | null;
  trin_amount: number | null;
  trin_volume: number | null;
  advance_decline_diff?: number | null;
  mcl?: number | null;
  signals: string[];
};

export const marketInternalsApi = {
  async getLatest(): Promise<MarketInternalsRow | null> {
    const response = await apiClient.get<{ snapshot: MarketInternalsRow | null }>(
      '/api/v1/market-internals/latest',
    );
    return response.data.snapshot;
  },

  async getDaily(days = 120): Promise<MarketInternalsRow[]> {
    const response = await apiClient.get<{ rows: MarketInternalsRow[] }>(
      '/api/v1/market-internals/daily',
      { params: { days } },
    );
    return response.data.rows;
  },

  async getIntraday(tradeDate?: string): Promise<MarketInternalsRow[]> {
    const response = await apiClient.get<{ rows: MarketInternalsRow[] }>(
      '/api/v1/market-internals/intraday',
      { params: tradeDate ? { trade_date: tradeDate } : {} },
    );
    return response.data.rows;
  },

  async collect(): Promise<MarketInternalsRow | null> {
    const response = await apiClient.post<{ snapshot: MarketInternalsRow | null }>(
      '/api/v1/market-internals/collect',
    );
    return response.data.snapshot;
  },
};
