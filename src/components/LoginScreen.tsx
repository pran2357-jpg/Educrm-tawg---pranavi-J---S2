import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Circle,
  GraduationCap,
  KeyRound,
  Laptop,
  MessageSquare,
  Network,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest, setActiveDeviceCode, setAuthToken } from '../lib/api';
import type { AuthUser, DemoAccountInfo } from '../types';
import RagAssistantWidget from './RagAssistantWidget';

interface LoginScreenProps {
  onLoginSuccess: (user: AuthUser) => void;
}

interface SecurityGateCheck {
  key: 'device' | 'network' | 'account' | 'mfa';
  label: string;
  status: 'pass' | 'fail' | 'pending' | 'skipped' | 'idle';
  detail: string;
}

const DEFAULT_GATES: SecurityGateCheck[] = [
  { key: 'device', label: 'Registered Device', status: 'idle', detail: 'Select a device or role to verify' },
  { key: 'network', label: 'Approved Network', status: 'idle', detail: 'Checking connection...' },
  { key: 'account', label: 'Authorised Account', status: 'idle', detail: 'Checked against institutional directory' },
  { key: 'mfa', label: 'Multi-Factor Auth (MFA)', status: 'idle', detail: '6-digit verification step' },
];

export default function LoginScreen({ onLoginSuccess }: LoginScreenProps) {
  const [accounts, setAccounts] = useState<DemoAccountInfo[]>([]);
  const [selectedEmail, setSelectedEmail] = useState('priya.sharma@sahyadriedu.in');
  const [password, setPassword] = useState('');
  const [deviceCode, setDeviceCode] = useState('DEV-PRIYA-01');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Live security gate status
  const [gates, setGates] = useState<SecurityGateCheck[]>(DEFAULT_GATES);
  const [blockedSummary, setBlockedSummary] = useState<{ title: string; code: string; httpStatus: number } | null>(null);

  // MFA challenge state
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [simulatedCodeHint, setSimulatedCodeHint] = useState<string | null>(null);
  const [mfaSecondsLeft, setMfaSecondsLeft] = useState(300);
  const [showPublicBot, setShowPublicBot] = useState(false);
  const otpRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (!challengeId) return;
    setMfaSecondsLeft(300);
    const focusTimer = setTimeout(() => otpRefs.current[0]?.focus(), 60);
    const countdown = setInterval(() => {
      setMfaSecondsLeft((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => {
      clearTimeout(focusTimer);
      clearInterval(countdown);
    };
  }, [challengeId]);

  useEffect(() => {
    apiRequest<{ accounts: DemoAccountInfo[] }>('/api/auth/demo-accounts')
      .then((res) => {
        setAccounts(res.accounts);
        if (res.accounts.length > 0) {
          setSelectedEmail(res.accounts[0].email);
          setDeviceCode(res.accounts[0].deviceCode);
        }
      })
      .catch(() => {});

    apiRequest<{ networkAllowed: boolean; networkLabel: string }>('/api/auth/network-check')
      .then((net) => {
        setGates((prev) =>
          prev.map((g) =>
            g.key === 'network'
              ? { ...g, status: net.networkAllowed ? 'pass' : 'fail', detail: net.networkLabel }
              : g
          )
        );
      })
      .catch(() => {});
  }, []);

  const runDemoAttempt = async (opts: {
    email: string;
    device: string;
    simulateOutsideNetwork?: boolean;
    attemptLabel?: string;
  }) => {
    setError(null);
    setBlockedSummary(null);
    setLoading(true);
    setSelectedEmail(opts.email);
    setDeviceCode(opts.device);

    try {
      const res = await fetch('/api/auth/demo-signin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-Id': opts.device,
        },
        body: JSON.stringify({
          email: opts.email,
          deviceCode: opts.device,
          simulateOutsideNetwork: opts.simulateOutsideNetwork || false,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (Array.isArray(data.checks)) {
        setGates(data.checks);
      }

      if (!res.ok) {
        setChallengeId(null);
        setError(data.error || 'Sign-in rejected by security policy.');
        setBlockedSummary({
          title: opts.attemptLabel || 'Access Blocked by Security Policy',
          code: data.code || 'ACCESS_DENIED',
          httpStatus: data.httpStatus || res.status,
        });
        return;
      }

      if (data.mfaRequired && data.challengeId) {
        setChallengeId(data.challengeId);
        setSimulatedCodeHint(data.simulatedMfaCode || null);
        setMfaCode('');
      } else if (data.token && data.user) {
        setActiveDeviceCode(opts.device);
        setAuthToken(data.token);
        onLoginSuccess(data.user);
      }
    } catch (e: any) {
      setError(e.message || 'Sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBlockedSummary(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        mfaRequired?: boolean;
        challengeId?: string;
        simulatedMfaCode?: string;
        token?: string;
        user?: AuthUser;
      }>('/api/auth/login', {
        method: 'POST',
        body: { email: selectedEmail, password, deviceCode },
        deviceCodeOverride: deviceCode,
      });
      if (res.mfaRequired && res.challengeId) {
        setGates([
          { key: 'device', label: 'Registered Device', status: 'pass', detail: `${deviceCode} active` },
          { key: 'network', label: 'Approved Network', status: 'pass', detail: 'Verified by server' },
          { key: 'account', label: 'Authorised Account', status: 'pass', detail: selectedEmail },
          { key: 'mfa', label: 'Multi-Factor Auth (MFA)', status: 'pending', detail: 'Enter 6-digit code to finish' },
        ]);
        setChallengeId(res.challengeId);
        setSimulatedCodeHint(res.simulatedMfaCode || null);
        setMfaCode('');
      } else if (res.token && res.user) {
        setActiveDeviceCode(deviceCode);
        setAuthToken(res.token);
        onLoginSuccess(res.user);
      }
    } catch (err: any) {
      setError(err.message || 'Authentication failed.');
      setBlockedSummary({
        title: 'Standard Login Rejected',
        code: err.code || 'AUTH_FAILED',
        httpStatus: err.status || 401,
      });
    } finally {
      setLoading(false);
    }
  };

  const verifyCode = async (codeToTry: string) => {
    if (!challengeId) return;
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/mfa-verify', {
        method: 'POST',
        body: { challengeId, code: codeToTry.trim() },
        deviceCodeOverride: deviceCode,
      });
      setGates((prev) =>
        prev.map((g) => (g.key === 'mfa' ? { ...g, status: 'pass', detail: 'Verified — session issued' } : g))
      );
      setActiveDeviceCode(deviceCode);
      setAuthToken(res.token);
      onLoginSuccess(res.user);
    } catch (err: any) {
      setGates((prev) =>
        prev.map((g) => (g.key === 'mfa' ? { ...g, status: 'fail', detail: 'Wrong code rejected (logged)' } : g))
      );
      setMfaCode('');
      setTimeout(() => otpRefs.current[0]?.focus(), 30);
      setError(err.message || 'Invalid MFA code. Please check the simulated code and try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    await verifyCode(mfaCode);
  };

  const handleOtpDigitChange = (index: number, raw: string) => {
    const digits = raw.replace(/\D/g, '');
    if (!digits) {
      const next = mfaCode.split('');
      next.splice(index, 1);
      setMfaCode(next.join('').slice(0, 6));
      return;
    }
    if (digits.length > 1) {
      const pasted = digits.slice(0, 6);
      setMfaCode(pasted);
      otpRefs.current[Math.min(pasted.length, 5)]?.focus();
      return;
    }
    const chars = mfaCode.split('');
    const targetIdx = index > chars.length ? chars.length : index;
    chars[targetIdx] = digits;
    const updated = chars.join('').slice(0, 6);
    setMfaCode(updated);
    if (targetIdx < 5) otpRefs.current[targetIdx + 1]?.focus();
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !mfaCode[index] && index > 0) {
      otpRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      otpRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      otpRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    e.preventDefault();
    setMfaCode(pasted);
    otpRefs.current[Math.min(pasted.length, 5)]?.focus();
  };

  const formatCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const renderGateIcon = (status: SecurityGateCheck['status']) => {
    if (status === 'pass') return <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />;
    if (status === 'fail') return <XCircle className="w-4 h-4 text-rose-600 shrink-0" />;
    if (status === 'pending') return <KeyRound className="w-4 h-4 text-[#15803d] shrink-0" />;
    return <Circle className="w-4 h-4 text-slate-300 shrink-0" />;
  };

  return (
    <div className="min-h-screen bg-[#f4f8f5] flex items-stretch">
      {/* Left TAWG × EduCRM Brand Column */}
      <div className="hidden lg:flex lg:w-[46%] relative overflow-hidden bg-[#eafbf0] border-r border-emerald-200/70 flex-col justify-between">
        {/* Diagonal Brand Stripes echoing TAWG hero aesthetic */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-16 -right-12 w-24 h-[135%] bg-[#0b213f] -skew-x-[18deg] opacity-[0.07]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-16 right-20 w-16 h-[135%] bg-[#15803d] -skew-x-[18deg] opacity-[0.10]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-16 -left-16 w-20 h-[70%] bg-[#0b213f] -skew-x-[18deg] opacity-[0.06]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-16 left-12 w-12 h-[55%] bg-[#16a34a] -skew-x-[18deg] opacity-[0.10]"
        />

        <div className="relative z-10 flex flex-col justify-between flex-1 p-10 xl:p-12 gap-8">
          {/* Brand Lockup */}
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2.5 bg-white border border-emerald-200/80 rounded-xl px-3.5 py-2 shadow-xs">
              <div className="w-7 h-7 rounded-lg bg-[#15803d] flex items-center justify-center shrink-0">
                <GraduationCap className="w-4 h-4 text-white" />
              </div>
              <span className="font-display text-lg font-extrabold tracking-tight text-[#0b213f]">
                TA<span className="text-[#15803d]">W</span>G
              </span>
              <span className="w-px h-4 bg-slate-200" aria-hidden="true" />
              <span className="font-display text-sm font-bold text-[#0b213f]">EduCRM</span>
            </div>
          </div>

          {/* Copy Block */}
          <div className="space-y-4 max-w-lg">
            <h1 className="font-display text-4xl xl:text-[42px] font-extrabold leading-[1.12] tracking-tight text-[#0b213f] text-balance">
              No missed leads.{' '}
              <span className="text-[#15803d]">No compromised data.</span>{' '}
              Better admissions.
            </h1>
            <p className="text-[15px] font-medium text-[#0b213f]/90 leading-relaxed">
              The privacy-first platform to bring every student enquiry, conversation and follow-up into one secure, institution-controlled platform.
            </p>
            <p className="text-sm text-slate-600 leading-relaxed">
              Never lose a prospective student to scattered communication, forgotten follow-ups or disconnected systems. Give your admissions team the clarity to act faster and your institution the control to protect sensitive student information.
            </p>
          </div>

          {/* Attached TAWG Brand Preview Card */}
          <div className="rounded-2xl overflow-hidden bg-white border border-emerald-200/80 shadow-sm">
            <img
              src="/assets/aistudio/Screenshot_2026-12-27_at_4.34.52_PM_6a940d26.png"
              alt="TAWG online courses and student counselling platform"
              className="w-full h-44 xl:h-52 object-cover object-top"
            />
          </div>
        </div>

        {/* Bottom Navy Strip echoing TAWG ticker bar */}
        <div className="relative z-10 bg-[#0b213f] px-10 xl:px-12 py-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-100/90">
          <span className="font-medium text-white">Local Institution Boundary · Zero external AI PII transfer</span>
          <span className="text-emerald-300 font-mono">Append-Only Audit Engine</span>
        </div>
      </div>

      {/* Right Authentication Column */}
      <div className="flex-1 flex flex-col justify-center px-6 py-8 sm:px-10 lg:px-14">
        <div className="w-full max-w-2xl mx-auto space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 lg:hidden">
              <div className="w-9 h-9 rounded-xl bg-[#15803d] flex items-center justify-center">
                <GraduationCap className="w-5 h-5 text-white" />
              </div>
              <div className="leading-tight">
                <div className="font-display text-base font-extrabold text-[#0b213f]">
                  TA<span className="text-[#15803d]">W</span>G · EduCRM
                </div>
                <div className="text-[11px] text-slate-500">Privacy-first admissions</div>
              </div>
            </div>
            <div className="hidden lg:block">
              <h2 className="font-display text-2xl font-bold text-[#0b213f]">Sign in to EduCRM</h2>
              <p className="text-sm text-slate-500 mt-0.5">Verify all four zero-trust login gates with authorised or blocked demo scenarios.</p>
            </div>
            <button
              type="button"
              onClick={() => setShowPublicBot(true)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#15803d] bg-[#eafbf0] hover:bg-emerald-100 border border-emerald-200 px-3 py-2 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" /> Public Assistant
            </button>
          </div>

          {/* Live 4-Gate Security Verification Strip */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-display font-semibold text-slate-800">Zero-Trust Login Gate Checks</span>
              <span className="text-slate-400">Enforced by server on every sign-in</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              {gates.map((g, idx) => (
                <div
                  key={g.key}
                  className={`rounded-xl border px-3 py-2.5 text-xs space-y-1 transition-colors ${
                    g.status === 'pass'
                      ? 'bg-emerald-50/70 border-emerald-200'
                      : g.status === 'fail'
                        ? 'bg-rose-50 border-rose-200'
                        : g.status === 'pending'
                          ? 'bg-[#eafbf0] border-emerald-300'
                          : 'bg-slate-50/70 border-slate-200/80'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-medium text-slate-900">
                    {renderGateIcon(g.status)}
                    <span className="truncate">{idx + 1}. {g.label.replace('Multi-Factor Auth (MFA)', 'MFA')}</span>
                  </div>
                  <div className={`text-[11px] leading-snug line-clamp-2 ${
                    g.status === 'pass' ? 'text-emerald-800' : g.status === 'fail' ? 'text-rose-800' : 'text-slate-500'
                  }`}>
                    {g.detail}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-2.5 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
              <div className="space-y-0.5">
                {blockedSummary && (
                  <div className="text-xs font-semibold text-rose-900">
                    {blockedSummary.title} · HTTP {blockedSummary.httpStatus} · <span className="font-mono">{blockedSummary.code}</span>
                  </div>
                )}
                <div className="text-xs">{error}</div>
                <div className="text-[11px] text-rose-600">
                  Recorded in Security Centre alerts and append-only audit logs. Sign in as Vikram Deshmukh (Security Admin) to inspect it.
                </div>
              </div>
            </div>
          )}

          {challengeId ? (
            <form onSubmit={handleMfaVerify} className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5 shadow-xs">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#eafbf0] text-[#15803d] flex items-center justify-center">
                  <KeyRound className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-[#0b213f]">Step 4: MFA Verification Required</h3>
                  <p className="text-xs text-slate-500">Device, network, and account passed. Enter the 6-digit code to issue your session token.</p>
                </div>
              </div>

              {simulatedCodeHint && (
                <div className="rounded-xl bg-[#0b213f] text-white p-4 space-y-2 border border-[#0b213f]">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                    <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
                      <Smartphone className="w-3.5 h-3.5" /> Simulated Authenticator Screen (Demo Preview)
                    </span>
                    <span className="font-mono tabular-nums text-amber-300">
                      Expires {formatCountdown(mfaSecondsLeft)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-4 pt-1">
                    <div className="min-w-0">
                      <div className="text-[11px] text-slate-400 truncate">EduCRM · {selectedEmail}</div>
                      <div className="text-[11px] font-mono text-slate-400">{deviceCode}</div>
                    </div>
                    <div className="font-mono text-2xl font-bold tracking-[0.25em] text-white tabular-nums shrink-0 select-all">
                      {simulatedCodeHint.slice(0, 3)} {simulatedCodeHint.slice(3)}
                    </div>
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-medium text-slate-700">Type the 6-digit verification code</label>
                  {mfaCode.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMfaCode('');
                        otpRefs.current[0]?.focus();
                      }}
                      className="text-[11px] text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-6 gap-2 sm:gap-3">
                  {[0, 1, 2, 3, 4, 5].map((idx) => (
                    <input
                      key={idx}
                      ref={(el) => { otpRefs.current[idx] = el; }}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={mfaCode[idx] || ''}
                      onChange={(e) => handleOtpDigitChange(idx, e.target.value)}
                      onKeyDown={(e) => handleOtpKeyDown(idx, e)}
                      onPaste={handleOtpPaste}
                      aria-label={`MFA digit ${idx + 1}`}
                      className="h-12 text-center font-mono text-xl font-semibold border border-slate-300 rounded-xl bg-slate-50/50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-[#15803d] transition-colors"
                    />
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  disabled={loading || mfaCode.length !== 6 || mfaSecondsLeft === 0}
                  className="flex-1 bg-[#15803d] hover:bg-[#166534] disabled:opacity-50 text-white text-sm font-semibold py-2.5 px-4 rounded-xl transition-colors cursor-pointer"
                >
                  {loading ? 'Verifying...' : 'Verify & Open Workspace'}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => verifyCode('000000')}
                  className="px-3.5 py-2.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-xl cursor-pointer whitespace-nowrap"
                >
                  Test Wrong Code
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setChallengeId(null);
                    setMfaCode('');
                    setSimulatedCodeHint(null);
                    setError(null);
                  }}
                  className="px-4 py-2.5 text-sm text-slate-600 hover:text-slate-900 border border-slate-200 rounded-xl cursor-pointer"
                >
                  Back
                </button>
              </div>
            </form>
          ) : (
            <>
              {/* Authorised Demo Workspaces */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-600">Authorised Demo Role Workspaces (Synthetic)</span>
                  <span className="text-[11px] text-slate-400">Passes gates 1–3, then prompts MFA</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {accounts.map((acct) => (
                    <button
                      key={acct.email}
                      type="button"
                      disabled={loading}
                      onClick={() => runDemoAttempt({ email: acct.email, device: acct.deviceCode })}
                      className="text-left bg-white hover:bg-[#eafbf0]/60 border border-slate-200 hover:border-emerald-400 rounded-2xl p-3.5 transition-all flex items-center gap-3 cursor-pointer"
                    >
                      {acct.avatarUrl ? (
                        <img
                          src={acct.avatarUrl}
                          alt={acct.name}
                          referrerPolicy="no-referrer"
                          className="w-11 h-11 rounded-full object-cover shrink-0 border border-slate-200"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-full bg-[#eafbf0] text-[#15803d] font-semibold flex items-center justify-center shrink-0">
                          {acct.name[0]}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="font-display text-sm font-semibold text-[#0b213f] truncate">{acct.name}</div>
                        <div className="text-xs text-[#15803d] font-medium truncate">{acct.roleLabel}</div>
                        <div className="text-[11px] font-mono text-slate-400 truncate mt-0.5">{acct.deviceCode}</div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {/* Unauthorised / Blocked Demo Scenarios */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-700">Try Unauthorised Login Scenarios (Live Backend Blocks)</span>
                  <span className="text-[11px] text-slate-400">Logs alert &amp; audit event</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() =>
                      runDemoAttempt({
                        email: 'external.visitor@unauthorised-mail.in',
                        device: 'DEV-PRIYA-01',
                        attemptLabel: 'Unauthorised External User Blocked',
                      })
                    }
                    className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-2.5 rounded-xl transition-colors cursor-pointer"
                  >
                    <UserX className="w-3.5 h-3.5 shrink-0" /> Unauthorised User
                  </button>
                  <button
                    type="button"
                    disabled={loading || accounts.length === 0}
                    onClick={() =>
                      accounts[0] &&
                      runDemoAttempt({
                        email: accounts[0].email,
                        device: 'DEV-UNKNOWN-X7',
                        attemptLabel: 'Unregistered Device Blocked',
                      })
                    }
                    className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-2.5 rounded-xl transition-colors cursor-pointer"
                  >
                    <Laptop className="w-3.5 h-3.5 shrink-0" /> Unregistered Device
                  </button>
                  <button
                    type="button"
                    disabled={loading || accounts.length === 0}
                    onClick={() =>
                      accounts[0] &&
                      runDemoAttempt({
                        email: accounts[0].email,
                        device: accounts[0].deviceCode,
                        simulateOutsideNetwork: true,
                        attemptLabel: 'Outside Campus Network Blocked',
                      })
                    }
                    className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-2.5 rounded-xl transition-colors cursor-pointer"
                  >
                    <Network className="w-3.5 h-3.5 shrink-0" /> Outside Network IP
                  </button>
                </div>
              </div>

              {/* Manual Credentials Form */}
              <form onSubmit={handlePasswordLogin} className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">Manual Credentials Login</span>
                  <span className="text-[11px] text-slate-400 flex items-center gap-1">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" /> Password hashed with scrypt
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="email"
                    value={selectedEmail}
                    onChange={(e) => setSelectedEmail(e.target.value)}
                    placeholder="Institutional email"
                    className="text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-[#15803d]"
                    required
                  />
                  <select
                    value={deviceCode}
                    onChange={(e) => setDeviceCode(e.target.value)}
                    className="text-xs font-mono border border-slate-200 rounded-lg px-2.5 py-2 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-[#15803d]"
                  >
                    <option value="DEV-PRIYA-01">DEV-PRIYA-01 (Active)</option>
                    <option value="DEV-ROHAN-TL">DEV-ROHAN-TL (Active)</option>
                    <option value="DEV-ANANYA-MG">DEV-ANANYA-MG (Active)</option>
                    <option value="DEV-VIKRAM-SA">DEV-VIKRAM-SA (Active)</option>
                    <option value="DEV-OLD-99">DEV-OLD-99 (Revoked)</option>
                    <option value="DEV-UNKNOWN-X7">DEV-UNKNOWN-X7 (Unregistered)</option>
                  </select>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className="text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-[#15803d]"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full bg-[#0b213f] hover:bg-[#12315c] disabled:opacity-50 text-white text-sm font-semibold py-2.5 rounded-xl transition-colors cursor-pointer"
                >
                  Sign In with Password
                </button>
              </form>
            </>
          )}
        </div>
      </div>

      {/* Public Website Admission Assistant Modal */}
      {showPublicBot && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-2xl relative">
            <button
              type="button"
              onClick={() => setShowPublicBot(false)}
              className="absolute -top-11 right-0 inline-flex items-center gap-1 text-xs font-medium text-white bg-slate-800/80 hover:bg-slate-800 px-3 py-1.5 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" /> Close Assistant
            </button>
            <RagAssistantWidget />
          </div>
        </div>
      )}
    </div>
  );
}
