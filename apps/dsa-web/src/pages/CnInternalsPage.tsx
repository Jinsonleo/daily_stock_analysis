import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Scale } from 'lucide-react';
import { analysisApi } from '../api/analysis';
import { getParsedApiError, type ParsedApiError } from '../api/error';
import {
  ApiErrorAlert,
  AppPage,
  Button,
  Checkbox,
  EmptyState,
  InlineAlert,
  PageHeader,
} from '../components/common';
import MarketInternalsCharts from '../components/cninternals/MarketInternalsCharts';
import { MarketReviewReportView } from '../components/report/MarketReviewReportView';
import { useUiLanguage } from '../contexts/UiLanguageContext';
import type { MarketReviewPayload, ReportLanguage } from '../types/analysis';

type NoticeVariant = 'info' | 'success' | 'warning' | 'danger';

type Notice = {
  variant: NoticeVariant;
  title: string;
  message: string;
} | null;

const POLL_INTERVAL_MS = 2000;
const POLL_MAX_ATTEMPTS = 450;

const resolveReportLanguage = (
  payloadLanguage: MarketReviewPayload['language'],
  fallback: 'zh' | 'en',
): ReportLanguage => (
  payloadLanguage === 'zh' || payloadLanguage === 'en' || payloadLanguage === 'ko'
    ? payloadLanguage
    : fallback
);

const CnInternalsPage: React.FC = () => {
  const { language, t } = useUiLanguage();
  const [notify, setNotify] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPolling, setIsPolling] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [error, setError] = useState<ParsedApiError | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [payload, setPayload] = useState<MarketReviewPayload | null>(null);
  const pollTimer = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const pollGenerationRef = useRef(0);

  const stopPolling = useCallback(() => {
    pollGenerationRef.current += 1;
    if (pollTimer.current !== null) {
      window.clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
    if (mountedRef.current) {
      setIsPolling(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pollGenerationRef.current += 1;
      if (pollTimer.current !== null) {
        window.clearInterval(pollTimer.current);
        pollTimer.current = null;
      }
    };
  }, []);

  const pollTaskStatus = useCallback(
    async (taskId: string) => {
      stopPolling();
      if (!mountedRef.current) {
        return;
      }
      const generation = pollGenerationRef.current;
      const isCurrent = () => mountedRef.current && pollGenerationRef.current === generation;
      let attempts = 0;

      setIsPolling(true);

      const poll = async (): Promise<boolean> => {
        if (!isCurrent()) {
          return false;
        }
        attempts += 1;
        if (attempts > POLL_MAX_ATTEMPTS) {
          stopPolling();
          setNotice({
            variant: 'warning',
            title: t('cnInternals.inProgress'),
            message: t('cnInternals.timeout'),
          });
          return false;
        }

        try {
          const status = await analysisApi.getStatus(taskId);
          if (!isCurrent()) {
            return false;
          }
          if (
            status.status === 'pending'
            || status.status === 'processing'
            || status.status === 'cancel_requested'
          ) {
            const progress = typeof status.progress === 'number'
              ? `${status.progress}%`
              : t('home.progressActive');
            setNotice({
              variant: 'warning',
              title: t('cnInternals.inProgress'),
              message: t('home.taskStatus', { status: status.status, progress }),
            });
            return true;
          }

          if (status.status === 'completed') {
            stopPolling();
            const reportText = typeof status.marketReviewReport === 'string'
              ? status.marketReviewReport.trim()
              : '';
            setReport(reportText || null);
            setPayload(status.marketReviewPayload ?? null);
            setNotice({
              variant: 'success',
              title: t('cnInternals.completed'),
              message: reportText
                ? t('cnInternals.completedWithReport')
                : t('cnInternals.emptyHint'),
            });
            return false;
          }

          if (status.status === 'failed' || status.status === 'cancelled') {
            stopPolling();
            setReport(null);
            setPayload(null);
            setError(
              getParsedApiError({
                response: {
                  status: 500,
                  data: {
                    error: 'cn_internals_failed',
                    message: status.error || t('cnInternals.failed'),
                  },
                },
              }),
            );
            setNotice(null);
            return false;
          }

          stopPolling();
          setReport(null);
          setPayload(null);
          setError(
            getParsedApiError({
              response: {
                status: 500,
                data: {
                  error: 'cn_internals_unknown_status',
                  message: t('cnInternals.unknownStatus', { status: String(status.status) }),
                },
              },
            }),
          );
          setNotice(null);
          return false;
        } catch (err: unknown) {
          if (!isCurrent()) {
            return false;
          }
          if (attempts >= POLL_MAX_ATTEMPTS) {
            stopPolling();
            setError(getParsedApiError(err));
            setNotice(null);
            return false;
          }
          return true;
        }
      };

      if (await poll() && isCurrent()) {
        pollTimer.current = window.setInterval(() => {
          void poll().then((shouldContinue) => {
            if (!shouldContinue && pollGenerationRef.current === generation) {
              stopPolling();
            }
          });
        }, POLL_INTERVAL_MS);
      }
    },
    [stopPolling, t],
  );

  const handleTrigger = useCallback(async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      const result = await analysisApi.triggerMarketReview({
        sendNotification: notify,
        reviewMode: 'cn_internals',
      });
      if (!mountedRef.current) {
        return;
      }
      stopPolling();
      setReport(null);
      setPayload(null);
      setNotice({
        variant: 'success',
        title: t('cnInternals.submitted'),
        message: result.message,
      });
      if (result.taskId) {
        await pollTaskStatus(result.taskId);
      }
    } catch (err: unknown) {
      if (!mountedRef.current) {
        return;
      }
      setError(getParsedApiError(err));
      setNotice(null);
    } finally {
      if (mountedRef.current) {
        setIsSubmitting(false);
      }
    }
  }, [notify, pollTaskStatus, stopPolling, t]);

  const isRunning = isSubmitting || isPolling;

  return (
    <AppPage>
      <div className="space-y-5">
        <PageHeader
          eyebrow={t('cnInternals.eyebrow')}
          title={t('layout.route.cnInternals.title')}
          description={t('cnInternals.methodology')}
          actions={(
            <div className="flex flex-wrap items-center gap-3">
              <Checkbox
                checked={notify}
                onChange={(e) => setNotify(e.target.checked)}
                label={t('cnInternals.sendNotify')}
              />
              <Button
                variant="primary"
                onClick={() => void handleTrigger()}
                isLoading={isRunning}
                loadingText={t('cnInternals.inProgress')}
              >
                {t('cnInternals.trigger')}
              </Button>
            </div>
          )}
        />

        {notice ? (
          <InlineAlert
            variant={notice.variant}
            title={notice.title}
            message={notice.message}
          />
        ) : null}

        {error ? <ApiErrorAlert error={error} /> : null}

        <MarketInternalsCharts />

        {report ? (
          <MarketReviewReportView
            content={report}
            payload={payload}
            reportLanguage={resolveReportLanguage(payload?.language, language)}
          />
        ) : (
          <EmptyState
            icon={<Scale className="h-8 w-8" />}
            title={t('layout.route.cnInternals.title')}
            description={`${t('cnInternals.emptyHint')} · ${t('cnInternals.dataNote')}`}
          />
        )}
      </div>
    </AppPage>
  );
};

export default CnInternalsPage;
