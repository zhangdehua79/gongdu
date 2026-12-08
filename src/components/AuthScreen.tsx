import { useState } from 'react';
import {
  BookOpen,
  Sparkles,
  ArrowRight,
  ArrowLeft,
  Eye,
  EyeOff,
  Gift,
  KeyRound,
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { apiFetch, setToken } from '../api';
import type { User } from '../types';

interface Props {
  inviteRequired: boolean;
  inviteBonusCny?: number;
  onAuthed: (user: User) => void;
}

type RegisterStep = 'account' | 'ai' | 'weread';

const AI_PRESETS = [
  {
    id: 'deepseek',
    label: 'DeepSeek（推荐）',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
];

export function AuthScreen({ inviteRequired, inviteBonusCny = 1, onAuthed }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [step, setStep] = useState<RegisterStep>('account');

  // Step 1: Account + optional invite code
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [inviteVerified, setInviteVerified] = useState(false);
  const [verifiedBonus, setVerifiedBonus] = useState(inviteBonusCny);

  // Step 2 (only when no valid invite code): Personal AI Key
  const [aiApiKey, setAiApiKey] = useState('');
  const [showAiKey, setShowAiKey] = useState(false);
  const [aiBaseUrl, setAiBaseUrl] = useState('');
  const [aiModel, setAiModel] = useState('');
  const [showAdvancedAi, setShowAdvancedAi] = useState(false);

  // Final Step: WeRead Sync (optional)
  const [wereadApiKey, setWereadApiKey] = useState('');
  const [showWereadKey, setShowWereadKey] = useState(false);
  const [showWereadGuide, setShowWereadGuide] = useState(false);

  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Dynamic step sequence: valid invite code skips the AI Key step completely
  const skipAiStep = inviteVerified || (step === 'account' && inviteRequired && Boolean(inviteCode.trim()));
  const registerSteps: RegisterStep[] = skipAiStep ? ['account', 'weread'] : ['account', 'ai', 'weread'];

  const currentStepIndex = Math.max(0, registerSteps.indexOf(step));
  const totalSteps = registerSteps.length;

  function switchMode(next: 'login' | 'register') {
    setMode(next);
    setError('');
    if (next === 'register') {
      setStep('account');
    }
  }

  function handleBack() {
    setError('');
    if (step === 'weread') {
      setStep(inviteVerified ? 'account' : 'ai');
    } else if (step === 'ai') {
      setStep('account');
    }
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch<{ token: string; user: User }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setToken(res.token);
      onAuthed(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoading(false);
    }
  }

  async function handleAccountNext(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const cleanUser = username.trim();
    const cleanInvite = inviteRequired ? inviteCode.trim() : '';

    if (cleanUser.length < 2) {
      setError('用户名至少需要 2 个字符');
      return;
    }
    if (password.length < 6) {
      setError('密码至少需要 6 位');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; inviteValid: boolean; bonusCny: number }>(
        '/api/auth/register-check',
        {
          method: 'POST',
          body: JSON.stringify({
            username: cleanUser,
            inviteCode: cleanInvite || undefined,
          }),
        }
      );

      if (res.inviteValid) {
        setInviteVerified(true);
        setVerifiedBonus(res.bonusCny || inviteBonusCny);
        // Clear any personal AI key fields — invited users can start reading right away
        setAiApiKey('');
        setAiBaseUrl('');
        setAiModel('');
        setStep('weread');
      } else {
        setInviteVerified(false);
        setStep('ai');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '校验失败，请重试');
    } finally {
      setLoading(false);
    }
  }

  function handleAiNext(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const base = aiBaseUrl.trim();
    if (base && !/^https?:\/\/.+/i.test(base)) {
      setError('接口地址格式不正确，请以 https:// 或 http:// 开头');
      return;
    }
    setStep('weread');
  }

  function handleSkipAi() {
    setError('');
    setAiApiKey('');
    setAiBaseUrl('');
    setAiModel('');
    setStep('weread');
  }

  async function handleFinishRegister(e: React.FormEvent, skipWeread = false) {
    e.preventDefault();
    setError('');
    const cleanWeread = skipWeread ? '' : wereadApiKey.trim();
    if (cleanWeread && !cleanWeread.startsWith('wrk-')) {
      setError('微信读书 API Key 应以 wrk- 开头，请检查是否复制完整，或直接跳过');
      return;
    }

    setLoading(true);
    try {
      const payload = {
        username: username.trim(),
        password,
        displayName: displayName.trim() || username.trim(),
        inviteCode: inviteVerified ? inviteCode.trim() : '',
        wereadApiKey: cleanWeread || undefined,
        aiApiKey: !inviteVerified && aiApiKey.trim() ? aiApiKey.trim() : undefined,
        aiBaseUrl: !inviteVerified && aiApiKey.trim() && aiBaseUrl.trim() ? aiBaseUrl.trim() : undefined,
        aiModel: !inviteVerified && aiApiKey.trim() && aiModel.trim() ? aiModel.trim() : undefined,
      };
      const res = await apiFetch<{ token: string; user: User }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setToken(res.token);
      onAuthed(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : '注册失败，请重试');
    } finally {
      setLoading(false);
    }
  }

  const bonusDisplay = (verifiedBonus || inviteBonusCny || 1).toFixed(2);

  return (
    <div className="h-[100dvh] overflow-y-auto flex items-center justify-center px-4 py-8 bg-gradient-to-b from-[#faf8f5] to-[#f2ede4]">
      <div className="w-full max-w-md bg-white/95 border border-stone-200/80 rounded-2xl shadow-sm p-6 sm:p-8 my-auto">
        {/* Brand Header */}
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-amber-700 text-amber-50 flex items-center justify-center shadow-sm shrink-0">
            <BookOpen className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold text-stone-900 tracking-tight">共读 · 与AI一起读</h1>
            <p className="text-xs text-stone-500">沉浸阅读 · 划词写想法 · AI 整章审阅与共读漫谈</p>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="flex bg-stone-100 rounded-lg p-1 mb-6 text-sm">
          <button
            type="button"
            onClick={() => switchMode('login')}
            className={`flex-1 py-1.5 rounded-md font-medium transition cursor-pointer ${
              mode === 'login' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            登录
          </button>
          <button
            type="button"
            onClick={() => switchMode('register')}
            className={`flex-1 py-1.5 rounded-md font-medium transition cursor-pointer ${
              mode === 'register' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-500 hover:text-stone-800'
            }`}
          >
            免费注册
          </button>
        </div>

        {/* ==================== LOGIN MODE ==================== */}
        {mode === 'login' && (
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">用户名</label>
              <input
                type="text"
                required
                autoFocus
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如：alex"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30 focus:border-amber-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-stone-600 mb-1">密码</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入密码"
                  className="w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30 focus:border-amber-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 transition cursor-pointer"
            >
              {loading ? '正在进入...' : '进入书房'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        )}

        {/* ==================== REGISTER WIZARD ==================== */}
        {mode === 'register' && (
          <div className="space-y-5">
            {/* Step Progress Bar */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-stone-700">
                  第 {currentStepIndex + 1} / {totalSteps} 步
                </span>
                {currentStepIndex > 0 && (
                  <button
                    type="button"
                    onClick={handleBack}
                    disabled={loading}
                    className="inline-flex items-center gap-1 text-stone-500 hover:text-stone-900 transition cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    返回上一步
                  </button>
                )}
              </div>
              <div className="flex gap-1.5">
                {registerSteps.map((s, idx) => (
                  <div
                    key={s}
                    className={`h-1.5 flex-1 rounded-full transition-colors duration-300 ${
                      idx <= currentStepIndex ? 'bg-amber-700' : 'bg-stone-200/80'
                    }`}
                  />
                ))}
              </div>
            </div>

            {/* STEP 1: Account Basics + Optional Invite Code */}
            {step === 'account' && (
              <form onSubmit={handleAccountNext} className="space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-stone-900">创建你的书房账号</h2>
                  <p className="text-xs text-stone-500 mt-0.5">只需用户名和密码，轻松开启共读</p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">用户名</label>
                  <input
                    type="text"
                    required
                    autoFocus
                    autoComplete="username"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      if (error) setError('');
                    }}
                    placeholder="例如：alex（至少 2 个字符）"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30 focus:border-amber-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">密码</label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={6}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="至少 6 位"
                      className="w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30 focus:border-amber-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">
                    昵称 <span className="text-stone-400 font-normal">（可选）</span>
                  </label>
                  <input
                    type="text"
                    autoComplete="nickname"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="怎么称呼你（留空则默认同用户名）"
                    className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30 focus:border-amber-600"
                  />
                </div>

                {inviteRequired && (
                  <div className="rounded-xl border border-amber-200/80 bg-amber-50/40 p-3 space-y-2">
                    <label className="flex items-center gap-1.5 text-xs font-medium text-amber-950">
                      <Gift className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                      <span>
                        朋友邀请码 <span className="text-amber-800/80 font-normal">（选填 · 送 ¥{bonusDisplay} AI 额度）</span>
                      </span>
                    </label>
                    <input
                      type="text"
                      value={inviteCode}
                      onChange={(e) => {
                        setInviteCode(e.target.value);
                        setInviteVerified(false);
                        if (error) setError('');
                      }}
                      placeholder="有邀请码可填此项，免配置直接开聊（没有请留空）"
                      className="w-full px-3 py-2 text-sm rounded-lg border border-amber-200 bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30 focus:border-amber-600"
                    />
                  </div>
                )}

                {error && (
                  <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 rounded-lg bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 transition cursor-pointer"
                >
                  {loading ? '检查中...' : '下一步'}
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            )}

            {/* STEP 2 (Optional): Personal AI API Key — SKIPPED automatically when invite code is valid */}
            {step === 'ai' && (
              <form onSubmit={handleAiNext} className="space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-stone-100 text-stone-700 flex items-center justify-center shrink-0 mt-0.5">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-stone-900">
                      配置自己的 AI Key <span className="text-xs font-normal text-stone-400">（可选）</span>
                    </h2>
                    <p className="text-xs text-stone-500 mt-1 leading-relaxed">
                      普通注册初始余额为 ¥0。填入自己的 DeepSeek / OpenAI Key 即可畅聊；现在也可以先跳过，随时在「设置」里补填。
                    </p>
                  </div>
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap gap-1.5">
                  {AI_PRESETS.map((p) => {
                    const active =
                      (aiBaseUrl.trim() || 'https://api.deepseek.com/v1') === p.baseUrl &&
                      (aiModel.trim() || 'deepseek-chat') === p.model;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setAiBaseUrl(p.baseUrl);
                          setAiModel(p.model);
                        }}
                        className={`px-2.5 py-1 text-xs rounded-lg border transition cursor-pointer ${
                          active
                            ? 'border-amber-600 bg-amber-50 text-amber-900 font-medium'
                            : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-2">
                  <div className="relative">
                    <input
                      type={showAiKey ? 'text' : 'password'}
                      autoFocus
                      autoComplete="off"
                      value={aiApiKey}
                      onChange={(e) => setAiApiKey(e.target.value)}
                      placeholder="粘贴你的 sk-... 密钥（留空可先跳过）"
                      className="w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30 focus:border-amber-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAiKey((v) => !v)}
                      aria-label={showAiKey ? '隐藏密钥' : '显示密钥'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700 cursor-pointer"
                    >
                      {showAiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowAdvancedAi((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-stone-500 hover:text-stone-800 cursor-pointer"
                  >
                    {showAdvancedAi ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    自定义接口地址 / 模型（非 DeepSeek 时展开）
                  </button>

                  {showAdvancedAi && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                      <input
                        type="text"
                        value={aiBaseUrl}
                        onChange={(e) => setAiBaseUrl(e.target.value)}
                        placeholder="Base URL（默认 DeepSeek）"
                        className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200 bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30"
                      />
                      <input
                        type="text"
                        value={aiModel}
                        onChange={(e) => setAiModel(e.target.value)}
                        placeholder="模型名（如 deepseek-chat）"
                        className="w-full px-3 py-2 text-xs rounded-lg border border-stone-200 bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30"
                      />
                    </div>
                  )}
                </div>

                {error && (
                  <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {error}
                  </div>
                )}

                <div className="space-y-2">
                  <button
                    type="submit"
                    className="w-full py-2.5 px-4 rounded-lg bg-stone-900 hover:bg-stone-800 text-white text-sm font-medium flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    {aiApiKey.trim() ? '下一步' : '暂时跳过，先看书'}
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  {aiApiKey.trim() && (
                    <button
                      type="button"
                      onClick={handleSkipAi}
                      className="w-full py-2 text-xs text-stone-500 hover:text-stone-800 transition cursor-pointer"
                    >
                      清空并跳过此步
                    </button>
                  )}
                </div>
              </form>
            )}

            {/* FINAL STEP: WeRead Sync (Optional) */}
            {step === 'weread' && (
              <form onSubmit={(e) => handleFinishRegister(e, false)} className="space-y-4">
                {inviteVerified && (
                  <div className="flex items-center gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200/80 rounded-xl px-3 py-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>
                      邀请码已生效，注册即赠 <strong>¥{bonusDisplay}</strong> AI 额度，无需配置 Key 即可直接开读
                    </span>
                  </div>
                )}

                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-700 flex items-center justify-center shrink-0 mt-0.5">
                    <BookMarked className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-stone-900">
                      同步微信读书划线吗？ <span className="text-xs font-normal text-stone-400">（可选）</span>
                    </h2>
                    <p className="text-xs text-stone-500 mt-1 leading-relaxed">
                      绑定个人密钥后可一键同步你的微信读书划线与想法。不填也能免费看全书书友热门划线，之后随时可在「设置」里绑定。
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="relative">
                    <input
                      type={showWereadKey ? 'text' : 'password'}
                      autoFocus
                      autoComplete="off"
                      value={wereadApiKey}
                      onChange={(e) => {
                        setWereadApiKey(e.target.value);
                        if (error) setError('');
                      }}
                      placeholder="粘贴 wrk- 开头的密钥（没有可直接跳过）"
                      className="w-full pl-3.5 pr-10 py-2.5 text-sm rounded-lg border border-stone-200 bg-stone-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-600/30 focus:border-amber-600 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowWereadKey((v) => !v)}
                      aria-label={showWereadKey ? '隐藏密钥' : '显示密钥'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-700 cursor-pointer"
                    >
                      {showWereadKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowWereadGuide((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs text-stone-500 hover:text-stone-800 cursor-pointer"
                  >
                    {showWereadGuide ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    如何获取微信读书 API Key？
                  </button>

                  {showWereadGuide && (
                    <ol className="list-decimal list-inside space-y-1 text-[11px] text-stone-500 bg-stone-50 border border-stone-200/70 rounded-lg p-3 leading-relaxed">
                      <li>打开手机「微信读书」App → 进入底部「我」</li>
                      <li>点击右上角「设置」→ 找到「微信读书 Skill / API Key」</li>
                      <li>
                        生成并复制以 <code className="text-amber-800 bg-white px-1 rounded border border-stone-200">wrk-</code> 开头的密钥粘贴到上方
                      </li>
                    </ol>
                  )}
                </div>

                {error && (
                  <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {error}
                  </div>
                )}

                <div className="space-y-2">
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full py-2.5 px-4 rounded-lg bg-stone-900 hover:bg-stone-800 disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    {loading
                      ? '正在创建账号...'
                      : wereadApiKey.trim()
                      ? '完成注册，进入书房'
                      : '跳过并进入书房'}
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  {wereadApiKey.trim() && (
                    <button
                      type="button"
                      disabled={loading}
                      onClick={(e) => handleFinishRegister(e, true)}
                      className="w-full py-2 text-xs text-stone-500 hover:text-stone-800 transition cursor-pointer"
                    >
                      暂不绑定，直接进入书房
                    </button>
                  )}
                </div>
              </form>
            )}
          </div>
        )}

        <div className="mt-6 pt-5 border-t border-stone-100 flex items-start gap-2 text-xs text-stone-500 leading-relaxed">
          <Sparkles className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <span>支持上传自己的 EPUB / PDF / TXT / Markdown 电子书，每本书独立维护进度、薄弱点与学习记忆。</span>
        </div>
      </div>
    </div>
  );
}
