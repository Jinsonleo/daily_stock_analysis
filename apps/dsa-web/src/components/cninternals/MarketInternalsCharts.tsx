import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { getParsedApiError, type ParsedApiError } from '../../api/error';
import { marketInternalsApi, type MarketInternalsRow } from '../../api/marketInternals';
import { useUiLanguage } from '../../contexts/UiLanguageContext';
import { ApiErrorAlert } from '../common';

const REFRESH_MS = 60_000;

const COLORS = {
  breadth: '#f59e0b',
  trinAmount: '#ef4444',
  trinVolume: '#3b82f6',
  amountSpread: '#a855f7',
  volumeSpread: '#14b8a6',
  mcl: '#22c55e',
  grid: 'rgba(148, 163, 184, 0.2)',
  text: '#94a3b8',
};

type DailyPoint = {
  trade_date: string;
  breadthPct: number | null;
  trinAmount: number | null;
  trinVolume: number | null;
  amountSpreadPct: number | null;
  volumeSpreadPct: number | null;
  mcl: number | null;
  signals: string[];
};

const isFiniteNumber = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);

const pct = (v: number | null | undefined): number | null =>
  isFiniteNumber(v) ? Math.round(v * 10000) / 100 : null;

const round3 = (v: number | null | undefined): number | null =>
  isFiniteNumber(v) ? Math.round(v * 1000) / 1000 : null;

const toDailyPoint = (row: MarketInternalsRow): DailyPoint => ({
  trade_date: row.trade_date.slice(5),
  breadthPct: pct(row.breadth_ratio),
  trinAmount: round3(row.trin_amount),
  trinVolume: round3(row.trin_volume),
  amountSpreadPct: pct(row.amount_spread),
  volumeSpreadPct: pct(row.volume_spread),
  mcl: isFiniteNumber(row.mcl) ? row.mcl : null,
  signals: row.signals ?? [],
});

const axisProps = {
  stroke: COLORS.text,
  fontSize: 11,
  tickLine: false,
} as const;

const ChartCard: React.FC<{ title: string; footer?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  footer,
  children,
}) => (
  <div className="rounded-xl border border-border/60 bg-card/60 p-4">
    <h3 className="mb-2 text-sm font-medium text-foreground">{title}</h3>
    <div className="h-56">{children}</div>
    {footer ? <div className="mt-2">{footer}</div> : null}
  </div>
);

const MarketInternalsCharts: React.FC = () => {
  const { t } = useUiLanguage();
  const [daily, setDaily] = useState<DailyPoint[]>([]);
  const [intraday, setIntraday] = useState<DailyPoint[]>([]);
  const [latest, setLatest] = useState<MarketInternalsRow | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<ParsedApiError | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      try {
        const [dailyRows, intradayRows, latestSnap] = await Promise.all([
          marketInternalsApi.getDaily(120),
          marketInternalsApi.getIntraday(),
          marketInternalsApi.getLatest(),
        ]);
        if (cancelled || requestIdRef.current !== requestId) return;
        setDaily(dailyRows.map(toDailyPoint));
        setIntraday(
          intradayRows.map((row) => ({
            ...toDailyPoint(row),
            trade_date: (row.ts ?? '').slice(11, 16) || row.trade_date.slice(5),
          })),
        );
        setLatest(latestSnap);
        setLoadError(null);
        setLoaded(true);
      } catch (err: unknown) {
        if (cancelled || requestIdRef.current !== requestId) return;
        setLoadError(getParsedApiError(err));
        setLoaded(true);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  if (!loaded) {
    return <div className="py-6 text-center text-sm text-muted-foreground">{t('common.loading')}</div>;
  }

  if (daily.length === 0 && intraday.length === 0) {
    if (loadError) {
      return <ApiErrorAlert error={loadError} />;
    }
    return (
      <div className="rounded-xl border border-dashed border-border/60 p-4 text-center text-sm text-muted-foreground">
        {t('cnInternals.charts.empty')}
      </div>
    );
  }

  const breadthPct = isFiniteNumber(latest?.breadth_ratio) ? (latest.breadth_ratio * 100).toFixed(1) : '--';
  const trinAmount = isFiniteNumber(latest?.trin_amount) ? latest.trin_amount.toFixed(2) : '--';
  const trinVolume = isFiniteNumber(latest?.trin_volume) ? latest.trin_volume.toFixed(2) : '--';
  const amountYi = isFiniteNumber(latest?.total_amount) ? Math.round(latest.total_amount).toString() : '--';

  return (
    <div className="space-y-4">
      {loadError ? <ApiErrorAlert error={loadError} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold text-foreground">{t('cnInternals.charts.title')}</h2>
        {latest ? (
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-md bg-muted px-2 py-1">
              {t('cnInternals.charts.breadth')} {breadthPct}%
            </span>
            <span className="rounded-md bg-muted px-2 py-1">
              {t('cnInternals.charts.trinAmount')} {trinAmount}
            </span>
            <span className="rounded-md bg-muted px-2 py-1">
              {t('cnInternals.charts.trinVolume')} {trinVolume}
            </span>
            <span className="rounded-md bg-muted px-2 py-1">
              {t('cnInternals.charts.totalAmount')} {amountYi}
            </span>
            <span className="rounded-md bg-muted px-2 py-1">
              {t('cnInternals.charts.upDown')} {latest.up_count}/{latest.down_count}
            </span>
            <span className="rounded-md bg-muted px-2 py-1">
              {t('cnInternals.charts.limitUpDown')} {latest.limit_up_count}/{latest.limit_down_count}
            </span>
          </div>
        ) : null}
      </div>

      {latest?.signals?.length ? (
        <div className="flex flex-wrap gap-2">
          {latest.signals.map((signal) => (
            <span
              key={signal}
              className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-600 dark:text-amber-400"
            >
              {signal}
            </span>
          ))}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <ChartCard title={t('cnInternals.charts.intradayTitle')}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={intraday} margin={{ top: 4, right: 8, bottom: 0, left: -12 }}>
              <CartesianGrid stroke={COLORS.grid} vertical={false} />
              <XAxis dataKey="trade_date" {...axisProps} minTickGap={40} />
              <YAxis yAxisId="breadth" domain={[0, 100]} unit="%" {...axisProps} />
              <YAxis yAxisId="trin" orientation="right" domain={[0, 'auto']} {...axisProps} />
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <ReferenceLine yAxisId="trin" y={1} stroke={COLORS.text} strokeDasharray="4 4" />
              <Line yAxisId="breadth" type="monotone" dataKey="breadthPct" name={t('cnInternals.charts.breadth')} stroke={COLORS.breadth} dot={false} strokeWidth={2} isAnimationActive={false} />
              <Line yAxisId="trin" type="monotone" dataKey="trinAmount" name={t('cnInternals.charts.trinAmount')} stroke={COLORS.trinAmount} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="trin" type="monotone" dataKey="trinVolume" name={t('cnInternals.charts.trinVolume')} stroke={COLORS.trinVolume} dot={false} strokeWidth={1.5} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title={t('cnInternals.charts.dailyTitle')}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={daily} margin={{ top: 4, right: 8, bottom: 0, left: -12 }}>
              <CartesianGrid stroke={COLORS.grid} vertical={false} />
              <XAxis dataKey="trade_date" {...axisProps} minTickGap={30} />
              <YAxis yAxisId="breadth" domain={[0, 100]} unit="%" {...axisProps} />
              <YAxis yAxisId="trin" orientation="right" domain={[0, 'auto']} {...axisProps} />
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <ReferenceLine yAxisId="trin" y={1} stroke={COLORS.text} strokeDasharray="4 4" />
              <Line yAxisId="breadth" type="monotone" dataKey="breadthPct" name={t('cnInternals.charts.breadth')} stroke={COLORS.breadth} dot={false} strokeWidth={2} isAnimationActive={false} />
              <Line yAxisId="trin" type="monotone" dataKey="trinAmount" name={t('cnInternals.charts.trinAmount')} stroke={COLORS.trinAmount} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line yAxisId="trin" type="monotone" dataKey="trinVolume" name={t('cnInternals.charts.trinVolume')} stroke={COLORS.trinVolume} dot={false} strokeWidth={1.5} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title={t('cnInternals.charts.spreadTitle')}>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={daily} margin={{ top: 4, right: 8, bottom: 0, left: -12 }}>
              <CartesianGrid stroke={COLORS.grid} vertical={false} />
              <XAxis dataKey="trade_date" {...axisProps} minTickGap={30} />
              <YAxis unit="%" {...axisProps} />
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <ReferenceLine y={0} stroke={COLORS.text} strokeDasharray="4 4" />
              <Line type="monotone" dataKey="amountSpreadPct" name={t('cnInternals.charts.amountSpread')} stroke={COLORS.amountSpread} dot={false} strokeWidth={1.5} isAnimationActive={false} />
              <Line type="monotone" dataKey="volumeSpreadPct" name={t('cnInternals.charts.volumeSpread')} stroke={COLORS.volumeSpread} dot={false} strokeWidth={1.5} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard
          title={t('cnInternals.charts.mclTitle')}
          footer={daily.length < 39 ? (
            <p className="text-xs text-muted-foreground">{t('cnInternals.charts.mclHint')}</p>
          ) : null}
        >
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={daily} margin={{ top: 4, right: 8, bottom: 0, left: -12 }}>
              <CartesianGrid stroke={COLORS.grid} vertical={false} />
              <XAxis dataKey="trade_date" {...axisProps} minTickGap={30} />
              <YAxis {...axisProps} />
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <ReferenceLine y={0} stroke={COLORS.text} strokeDasharray="4 4" />
              <Line type="monotone" dataKey="mcl" name={t('cnInternals.charts.mcl')} stroke={COLORS.mcl} dot={false} strokeWidth={2} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>
    </div>
  );
};

export default MarketInternalsCharts;
