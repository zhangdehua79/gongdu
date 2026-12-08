import { useEffect, useState } from 'react';
import { X, ShieldCheck, Copy, Check, Plus, Loader2, Trash2, Brain, RefreshCw } from 'lucide-react';
import { apiFetch } from '../api';

interface MindLogItem {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  bookId: string;
  bookTitle: string;
  scene: string;
  inputPreview: string;
  mind: Record<string, unknown>;
  outputPreview: string;
  durationMs: number;
  createdAt: string;
}

const SCENE_LABELS: Record<string, { label: string; color: string }> = {
  margin_note: { label: '静默眉批', color: 'bg-indigo-50 text-indigo-800 border-indigo-200' },
  chat_reasoner: { label: '前哨推理', color: 'bg-violet-50 text-violet-800 border-violet-200' },
  sleep_consolidation: { label: '睡眠期沉淀', color: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  chapter_review: { label: '整章审阅', color: 'bg-amber-50 text-amber-800 border-amber-200' },
  discussion_save: { label: '精选沉淀', color: 'bg-amber-50 text-amber-800 border-amber-200' },
  profile_evolution: { label: '跨书画像', color: 'bg-stone-100 text-stone-700 border-stone-200' },
};

interface OverviewData {
  globalTodayCostCny: number;
  globalDailyLimitCny: number;
  perUserDailyFreeCny: number;
  users: Array<{
    id: string;
    username: string;
    display_name: string;
    balance_cny: number;
    today_cost_cny: number;
    today_count: number;
    total_cost_cny: number;
  }>;
  codes: Array<{
    code: string;
    amount_cny: number;
    redeemed_by: string;
    redeemed_at: string;
    created_at: string;
  }>;
}

export function AdminModal({ currentUserId, onClose }: { currentUserId?: string; onClose: () => void }) {
  const [adminTab, setAdminTab] = useState<'overview' | 'mind'>('overview');
  const [data, setData] = useState<OverviewData | null>(null);
  const [mindLogs, setMindLogs] = useState<MindLogItem[] | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [amountCny, setAmountCny] = useState(5);
  const [count, setCount] = useState(3);
  const [creating, setCreating] = useState(false);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState('');
  const [error, setError] = useState('');

  async function load() {
    try {
      const res = await apiFetch<OverviewData>('/api/admin/overview');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    }
  }

  async function loadMindLogs() {
    setLoadingLogs(true);
    setError('');
    try {
      const res = await apiFetch<{ logs: MindLogItem[] }>('/api/admin/mind-logs?limit=50');
      setMindLogs(res.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载心智日志失败');
    } finally {
      setLoadingLogs(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (adminTab === 'mind' && mindLogs === null) {
      loadMindLogs();
    }
  }, [adminTab, mindLogs]);

  async function handleGenerate() {
    setCreating(true);
    setError('');
    try {
      await apiFetch('/api/admin/codes', {
        method: 'POST',
        body: JSON.stringify({ amountCny, count }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '生成失败');
    } finally {
      setCreating(false);
    }
  }

  function copyCode(code: string) {
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(''), 1800);
  }

  async function handleSetBalance(userId: string, balanceCny: number) {
    setBusyUserId(userId);
    setError('');
    try {
      await apiFetch(`/api/admin/users/${userId}/balance`, {
        method: 'PATCH',
        body: JSON.stringify({ balanceCny }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '调整余额失败');
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleDeleteUser(userId: string, username: string) {
    if (!window.confirm(`确定删除账号 @${username} 及其所有书籍、划线和对话记录吗？此操作不可撤销。`)) {
      return;
    }
    setBusyUserId(userId);
    setError('');
    try {
      await apiFetch(`/api/admin/users/${userId}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除账号失败');
    } finally {
      setBusyUserId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-stone-900/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-2xl max-h-[90dvh] flex flex-col bg-white text-stone-900 rounded-t-2xl sm:rounded-2xl border border-stone-200 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-stone-100 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-amber-700" />
            <h2 className="text-base font-semibold">站长控制台</h2>
          </div>
          <button onClick={onClose} className="text-stone-400 hover:text-stone-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 pt-3 pb-2 border-b border-stone-100 bg-stone-50/60 shrink-0">
          <div className="grid grid-cols-2 gap-1 bg-stone-200/60 p-1 rounded-xl text-xs font-medium">
            <button
              type="button"
              onClick={() => setAdminTab('overview')}
              className={`py-1.5 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                adminTab === 'overview' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>额度与账号</span>
            </button>
            <button
              type="button"
              onClick={() => setAdminTab('mind')}
              className={`py-1.5 rounded-lg flex items-center justify-center gap-1.5 transition cursor-pointer ${
                adminTab === 'mind' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <Brain className="w-3.5 h-3.5" />
              <span>AI 心智日志</span>
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-3 py-2">{error}</div>
          )}

          {adminTab === 'mind' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-stone-500">
                  仅站长可见：展示最近 50 条 AI 内心戏、前哨推理回捞与睡眠期记忆沉淀轨迹，方便调教提示词。
                </p>
                <button
                  type="button"
                  disabled={loadingLogs}
                  onClick={loadMindLogs}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-stone-200 hover:bg-stone-50 text-stone-700 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
                  刷新
                </button>
              </div>
              {loadingLogs && !mindLogs ? (
                <div className="py-12 flex justify-center text-stone-400">
                  <Loader2 className="w-5 h-5 animate-spin" />
                </div>
              ) : !mindLogs || mindLogs.length === 0 ? (
                <div className="py-12 text-center text-stone-400">暂无心智日志，写几条想法或聊几句后刷新查看</div>
              ) : (
                <div className="space-y-2.5">
                  {mindLogs.map((log) => {
                    const meta = SCENE_LABELS[log.scene] || {
                      label: log.scene,
                      color: 'bg-stone-100 text-stone-700 border-stone-200',
                    };
                    return (
                      <div key={log.id} className="rounded-xl border border-stone-200/90 bg-stone-50/40 p-3 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className={`px-2 py-0.5 rounded-full border text-[11px] font-medium ${meta.color}`}>
                              {meta.label}
                            </span>
                            {log.bookTitle && (
                              <span className="font-medium text-stone-800 truncate max-w-[200px]">
                                《{log.bookTitle}》
                              </span>
                            )}
                            <span className="text-stone-400">@{log.username || log.displayName || 'user'}</span>
                          </div>
                          <div className="flex items-center gap-2 text-[11px] text-stone-400 tabular-nums">
                            {log.durationMs > 0 && <span>{log.durationMs}ms</span>}
                            <span>{log.createdAt.replace('T', ' ').slice(5, 19)}</span>
                          </div>
                        </div>
                        {log.inputPreview && (
                          <div className="text-stone-600">
                            <span className="text-stone-400">触发输入：</span>
                            {log.inputPreview}
                          </div>
                        )}
                        <pre className="bg-white border border-stone-200/80 rounded-lg p-2 text-[11px] text-stone-700 whitespace-pre-wrap break-all font-mono overflow-x-auto">
                          {JSON.stringify(log.mind, null, 2)}
                        </pre>
                        {log.outputPreview && (
                          <div className="text-stone-700">
                            <span className="text-stone-400">最终结果：</span>
                            {log.outputPreview}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : !data ? (
            <div className="py-12 flex justify-center text-stone-400">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
          ) : (
            <>
              {/* Global Budget Summary */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-stone-50 border border-stone-200/80 rounded-xl p-3">
                  <p className="text-stone-400">全站今日消耗</p>
                  <p className="text-lg font-semibold text-stone-900 mt-0.5">
                    ¥{data.globalTodayCostCny.toFixed(2)}
                  </p>
                </div>
                <div className="bg-stone-50 border border-stone-200/80 rounded-xl p-3">
                  <p className="text-stone-400">注册用户总数</p>
                  <p className="text-lg font-semibold text-emerald-700 mt-0.5">{data.users.length} 人</p>
                </div>
              </div>

              {/* Generate Redemption Codes */}
              <div className="bg-amber-50/60 border border-amber-200/80 rounded-xl p-4 space-y-3">
                <p className="font-semibold text-amber-950">批量生成充值码（发给朋友在「设置」兑换）</p>
                <div className="flex flex-wrap items-center gap-2">
                  {[2, 5, 10, 20].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setAmountCny(v)}
                      className={`px-3 py-1.5 rounded-lg border font-medium cursor-pointer ${
                        amountCny === v
                          ? 'bg-stone-900 text-white border-stone-900'
                          : 'bg-white text-stone-700 border-stone-200'
                      }`}
                    >
                      ¥{v}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={0.5}
                    max={200}
                    step={0.5}
                    value={amountCny}
                    onChange={(e) => setAmountCny(Number(e.target.value))}
                    className="w-20 px-2.5 py-1.5 rounded-lg border border-stone-200 bg-white"
                  />
                  <span className="text-stone-500">元 ×</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={count}
                    onChange={(e) => setCount(Number(e.target.value))}
                    className="w-16 px-2.5 py-1.5 rounded-lg border border-stone-200 bg-white"
                  />
                  <span className="text-stone-500">个</span>
                  <button
                    type="button"
                    disabled={creating}
                    onClick={handleGenerate}
                    className="ml-auto px-3.5 py-1.5 bg-amber-700 hover:bg-amber-800 text-white rounded-lg font-medium flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {creating ? '生成中...' : '生成'}
                  </button>
                </div>
              </div>

              {/* Codes List */}
              <div className="space-y-2">
                <h3 className="font-semibold text-stone-800">充值码列表（最近 80 条）</h3>
                <div className="max-h-48 overflow-y-auto border border-stone-200 rounded-xl divide-y divide-stone-100">
                  {data.codes.length === 0 ? (
                    <p className="p-4 text-center text-stone-400">暂无充值码，点击上方生成</p>
                  ) : (
                    data.codes.map((c) => (
                      <div key={c.code} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <code className="font-mono font-semibold text-stone-900">{c.code}</code>
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-medium">
                            ¥{c.amount_cny}
                          </span>
                        </div>
                        {c.redeemed_by ? (
                          <span className="text-stone-400 shrink-0">
                            已被 {c.redeemed_by} 兑换
                          </span>
                        ) : (
                          <button
                            onClick={() => copyCode(c.code)}
                            className="px-2 py-1 rounded bg-stone-100 hover:bg-stone-200 text-stone-700 flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            {copiedCode === c.code ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                复制
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Users List */}
              <div className="space-y-2">
                <h3 className="font-semibold text-stone-800">用户管理与消费概览 ({data.users.length})</h3>
                <div className="border border-stone-200 rounded-xl divide-y divide-stone-100">
                  {data.users.map((u) => {
                    const isSelf = u.id === currentUserId;
                    const isBusy = busyUserId === u.id;
                    const bal = Number(u.balance_cny || 0);
                    return (
                      <div key={u.id} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-medium text-stone-900">{u.display_name}</span>
                          <span className="text-stone-400 ml-1.5">@{u.username}</span>
                          {isSelf && (
                            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px]">
                              当前站长
                            </span>
                          )}
                          <div className="text-[11px] text-stone-500 mt-0.5 tabular-nums">
                            今日 ¥{Number(u.today_cost_cny || 0).toFixed(2)} ({u.today_count}次) · 余额{' '}
                            <strong className={bal > 0.0001 ? 'text-emerald-700' : 'text-stone-400'}>
                              ¥{bal.toFixed(2)}
                            </strong>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSetBalance(u.id, 0)}
                            title="将余额清零（方便测试额度用完提示）"
                            className="px-2 py-1 rounded-md border border-stone-200 hover:bg-stone-100 text-[11px] text-stone-600 cursor-pointer disabled:opacity-40"
                          >
                            归零
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSetBalance(u.id, 1)}
                            title="将余额设为 ¥1.00"
                            className="px-2 py-1 rounded-md border border-stone-200 hover:bg-stone-100 text-[11px] text-stone-700 cursor-pointer disabled:opacity-40"
                          >
                            设¥1
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSetBalance(u.id, Number((bal + 5).toFixed(2)))}
                            title="增加 ¥5.00 余额"
                            className="px-2 py-1 rounded-md border border-amber-200 bg-amber-50 hover:bg-amber-100 text-[11px] text-amber-900 cursor-pointer disabled:opacity-40"
                          >
                            +¥5
                          </button>
                          {!isSelf && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteUser(u.id, u.username)}
                              title={`删除测试账号 @${u.username}`}
                              className="p-1.5 rounded-md text-stone-400 hover:text-red-600 hover:bg-red-50 cursor-pointer disabled:opacity-40"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
