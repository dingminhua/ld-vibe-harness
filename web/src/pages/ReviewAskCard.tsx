import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CheckCircle2, Clock, PauseCircle, ShieldCheck, SkipForward, UserCheck } from 'lucide-react';

const API_ROOT = `${import.meta.env?.BASE_URL ?? '/'}api`;

type PendingAskStatus = 'pending_card' | 'awaiting_render' | 'counting' | 'paused' | 'answered' | 'timed_out';
type ReviewDecision = 'review' | 'self-review' | 'skip';

interface PendingAskRecord {
  requestId: string;
  point: string;
  task: string | null;
  conclusionSummary: string;
  question: string;
  options: string[];
  timeoutSeconds: number;
  status: PendingAskStatus;
  decision: ReviewDecision | null;
  createdAt: number;
  expiresAt: number | null;
  serverNow?: number;
  remainingMs?: number;
  pausedAt: number | null;
  answeredAt: number | null;
  timedOutAt: number | null;
}

const DECISION_LABELS: Record<ReviewDecision, string> = {
  review: '代理复核',
  'self-review': '主控自查',
  skip: '直接推进',
};

export default function ReviewAskCard() {
  const location = useLocation();
  const requestId = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return (params.get('requestId') ?? '').trim();
  }, [location.search]);

  const [record, setRecord] = useState<PendingAskRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [perfNow, setPerfNow] = useState(() => performance.now());
  const anchorPerfRef = useRef(performance.now());
  const anchorRemRef = useRef(0);
  const startedRef = useRef(false);

  const applyRecord = useCallback((next: PendingAskRecord) => {
    setRecord(next);
    if (next.status === 'counting') {
      const total = Math.max(1000, next.timeoutSeconds * 1000);
      const rem = typeof next.remainingMs === 'number'
        ? Math.max(0, Math.min(total, next.remainingMs))
        : (typeof next.expiresAt === 'number'
          ? Math.max(0, Math.min(total, next.expiresAt - (next.serverNow ?? Date.now())))
          : total);
      anchorPerfRef.current = performance.now();
      anchorRemRef.current = rem;
      setPerfNow(anchorPerfRef.current);
    }
  }, []);

  const fetchRecord = useCallback(async () => {
    if (!requestId) {
      setError('缺少 requestId 参数');
      setLoading(false);
      return;
    }
    try {
      const res = await fetch(`${API_ROOT}/pending-asks/${encodeURIComponent(requestId)}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data?.ok || !data?.value) {
        setError(data?.error || '未能读取请示卡片状态');
      } else {
        applyRecord(data.value as PendingAskRecord);
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [requestId, applyRecord]);

  useEffect(() => {
    void fetchRecord();
  }, [fetchRecord]);

  useEffect(() => {
    if (!record || startedRef.current) return;
    if (record.status !== 'pending_card' && record.status !== 'awaiting_render') return;
    startedRef.current = true;
    void (async () => {
      try {
        const res = await fetch(`${API_ROOT}/pending-asks/${encodeURIComponent(record.requestId)}/start`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        const data = await res.json();
        if (data?.ok && data?.value) {
          applyRecord(data.value as PendingAskRecord);
        } else {
          startedRef.current = false;
        }
      } catch {
        startedRef.current = false;
      }
    })();
  }, [record, applyRecord]);

  useEffect(() => {
    if (!record) return;
    const active = record.status === 'pending_card'
      || record.status === 'awaiting_render'
      || record.status === 'counting'
      || record.status === 'paused';
    if (!active) return;
    const tick = setInterval(() => {
      setPerfNow(performance.now());
    }, 200);
    const sync = setInterval(() => {
      void fetchRecord();
    }, 1000);
    return () => {
      clearInterval(tick);
      clearInterval(sync);
    };
  }, [record, fetchRecord]);

  const totalMs = record ? Math.max(1000, record.timeoutSeconds * 1000) : 30000;
  const isPreCounting = record?.status === 'pending_card' || record?.status === 'awaiting_render';
  const remainingMs = record?.status === 'counting'
    ? Math.max(0, anchorRemRef.current - Math.max(0, perfNow - anchorPerfRef.current))
    : (isPreCounting ? totalMs : 0);
  const remainingSec = Math.ceil(remainingMs / 1000);
  const progressPct = record?.status === 'counting'
    ? Math.max(0, Math.min(100, (remainingMs / totalMs) * 100))
    : (isPreCounting || record?.status === 'paused' ? 100 : 0);

  useEffect(() => {
    if (!record || record.status !== 'counting' || remainingMs > 0 || busy) return;
    void (async () => {
      try {
        const res = await fetch(`${API_ROOT}/pending-asks/${encodeURIComponent(record.requestId)}/timeout`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        const data = await res.json();
        if (data?.ok && data?.value) {
          applyRecord(data.value as PendingAskRecord);
        }
      } catch {
        // waitPendingAsk 后端也会兜底标记超时
      }
    })();
  }, [record, remainingMs, busy, applyRecord]);

  async function handlePauseCountdown() {
    if (!record || busy || (record.status !== 'counting' && !isPreCounting)) return;
    setBusy(true);
    try {
      const res = await fetch(`${API_ROOT}/pending-asks/${encodeURIComponent(record.requestId)}/pause`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const data = await res.json();
      if (data?.ok && data?.value) {
        applyRecord(data.value as PendingAskRecord);
      } else {
        setError(data?.error || '暂停倒计时失败');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDecide(decision: ReviewDecision) {
    if (!record || busy || record.status === 'answered' || record.status === 'timed_out') return;
    setBusy(true);
    try {
      const res = await fetch(`${API_ROOT}/pending-asks/${encodeURIComponent(record.requestId)}/decide`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      const data = await res.json();
      if (data?.ok && data?.value) {
        applyRecord(data.value as PendingAskRecord);
      } else {
        setError(data?.error || '提交决策失败');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] flex items-center justify-center p-4">
        <div className="text-sm text-[var(--text-muted)]">正在加载 LDVH 收口前把关卡片…</div>
      </div>
    );
  }

  if (error || !record) {
    return (
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] flex items-center justify-center p-4">
        <div className="max-w-lg w-full rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
          {error || '未找到对应的请示卡片'}
        </div>
      </div>
    );
  }

  const interactive = isPreCounting || record.status === 'counting' || record.status === 'paused';

  return (
    <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] p-4 flex items-start justify-center">
      <div className="max-w-xl w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-sm font-semibold">LDVH 收口前把关</span>
          </div>
          {(isPreCounting || record.status === 'counting') && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-300 tabular-nums">
              <Clock className="w-3.5 h-3.5" />
              {isPreCounting ? `准备开始 ${record.timeoutSeconds}s 倒计时…` : `${remainingSec}s 后自动推进`}
            </span>
          )}
          {record.status === 'paused' && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-500/15 px-2.5 py-0.5 text-xs font-medium text-sky-300">
              <PauseCircle className="w-3.5 h-3.5" />
              已取消倒计时，等待你的决策
            </span>
          )}
          {record.status === 'answered' && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" />
              已选择：{record.decision ? DECISION_LABELS[record.decision] : ''}
            </span>
          )}
          {record.status === 'timed_out' && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-zinc-500/20 px-2.5 py-0.5 text-xs font-medium text-zinc-300">
              <SkipForward className="w-3.5 h-3.5" />
              超时未答复，已继续推进
            </span>
          )}
        </div>

        {(isPreCounting || record.status === 'counting' || record.status === 'paused') && (
          <div className="h-1 w-full bg-[var(--bg-muted)]">
            <div
              className={
                record.status === 'paused'
                  ? 'h-full bg-sky-400 transition-all duration-200'
                  : 'h-full bg-amber-400 transition-all duration-200'
              }
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}

        <div className="p-4 space-y-3">
          {record.task && (
            <div className="text-sm font-medium text-[var(--text-primary)]">
              任务：{record.task}
            </div>
          )}
          {record.conclusionSummary && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)]/50 px-3 py-2 text-xs leading-relaxed text-[var(--text-secondary)]">
              {record.conclusionSummary}
            </div>
          )}

          {interactive ? (
            <div className="space-y-2.5 pt-1">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDecide('review')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-medium text-xs px-3 py-2 transition disabled:opacity-50 cursor-pointer"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  代理复核
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDecide('self-review')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium text-xs px-3 py-2 transition disabled:opacity-50 cursor-pointer"
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  主控自查
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDecide('skip')}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] font-medium text-xs px-3 py-2 transition disabled:opacity-50 cursor-pointer"
                >
                  <SkipForward className="w-3.5 h-3.5" />
                  直接推进
                </button>
              </div>

              {(isPreCounting || record.status === 'counting') && (
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handlePauseCountdown()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 text-xs px-3 py-1.5 transition disabled:opacity-50 cursor-pointer"
                  >
                    <PauseCircle className="w-3.5 h-3.5" />
                    取消倒计时，等待我决策
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="text-xs text-[var(--text-muted)] pt-1">
              {record.status === 'answered'
                ? '你的决策已提交，Agent 正在继续执行…'
                : '倒计时已结束，Agent 已按「未取得答复、直接推进」继续收口。'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
