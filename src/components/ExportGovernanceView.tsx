import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  EyeOff,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest, formatDateTime, getActiveDeviceCode, getAuthToken } from '../lib/api';
import type { AuthUser } from '../types';

interface ExportRequestRow {
  id: number;
  requestCode: string;
  requestedById: number;
  requestedByRole: string;
  exportScope: string;
  justification: string;
  recordLimit: number;
  includeSensitive: boolean;
  directorStatus: 'Pending' | 'Approved' | 'Rejected';
  directorApprovedAt: string | null;
  directorApprovedByName: string | null;
  dpoStatus: 'Pending' | 'Approved' | 'Rejected';
  dpoApproverLabel: string;
  dpoApprovedAt: string | null;
  status: 'Pending Approval' | 'Ready' | 'Downloaded' | 'Expired' | 'Revoked' | 'Rejected';
  expiresAt: string | null;
  downloadedAt: string | null;
  revokedAt: string | null;
  recordsExported: number;
  createdAt: string;
  requestedByName: string;
}

interface PasskeyStatus {
  exportConfigured: boolean;
  exportSource: string;
  exportEnvOverride: boolean;
  dpoConfigured: boolean;
  dpoSource: string;
  dpoEnvOverride: boolean;
}

interface ExportGovernanceViewProps {
  user: AuthUser;
  refreshTick?: number;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

function formatCountdown(expiresAt: string | null, nowMs: number): string {
  if (!expiresAt) return '—';
  const remaining = new Date(expiresAt).getTime() - nowMs;
  if (remaining <= 0) return 'Expired';
  const totalSec = Math.floor(remaining / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function ExportGovernanceView({ user, refreshTick = 0, onNotify }: ExportGovernanceViewProps) {
  const [requests, setRequests] = useState<ExportRequestRow[]>([]);
  const [passkeyStatus, setPasskeyStatus] = useState<PasskeyStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // New request form (Manager only)
  const [justification, setJustification] = useState('');
  const [recordLimit, setRecordLimit] = useState(50);
  const [includeSensitive, setIncludeSensitive] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // One-time passkey setup form (when unconfigured)
  const [setupExportPasskey, setSetupExportPasskey] = useState('');
  const [setupDpoPasskey, setSetupDpoPasskey] = useState('');
  const [settingKey, setSettingKey] = useState<string | null>(null);

  // Modals for DPO approval & Manager Export Passkey download
  const [dpoModalReq, setDpoModalReq] = useState<ExportRequestRow | null>(null);
  const [dpoPasskeyInput, setDpoPasskeyInput] = useState('');
  const [downloadModalReq, setDownloadModalReq] = useState<ExportRequestRow | null>(null);
  const [exportPasskeyInput, setExportPasskeyInput] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  const isManager = user.roleCode === 'MANAGER';
  const isPrivileged = user.roleCode === 'MANAGER' || user.roleCode === 'SECURITY_ADMIN';
  const canRequest = user.roleCode === 'COUNSELLOR' || user.roleCode === 'TEAM_LEAD' || user.roleCode === 'MANAGER';
  const myScopeLabel =
    user.roleCode === 'COUNSELLOR'
      ? 'Only student leads assigned to you (no approval or download rights).'
      : user.roleCode === 'TEAM_LEAD'
        ? 'Only student leads assigned to your team (no approval or download rights).'
        : 'Institutional cohort (capped at 100 records per request).';

  const load = () => {
    setLoading(true);
    setError(null);
    apiRequest<{ requests: ExportRequestRow[]; passkeyStatus: PasskeyStatus | null }>('/api/exports')
      .then((res) => {
        setRequests(res.requests);
        setPasskeyStatus(res.passkeyStatus);
      })
      .catch((e: any) => setError(e.message || 'Unable to load export requests.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, [refreshTick, user.id]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const handleSetupPasskey = async (keyName: 'EDUCRM_EXPORT_PASSKEY' | 'EDUCRM_DPO_PASSKEY', value: string) => {
    if (value.trim().length < 8) {
      onNotify('Passkey must be at least 8 characters.', 'error');
      return;
    }
    setSettingKey(keyName);
    try {
      await apiRequest('/api/exports/passkeys/setup', {
        method: 'POST',
        body: { keyName, passkey: value.trim() },
      });
      if (keyName === 'EDUCRM_EXPORT_PASSKEY') setSetupExportPasskey('');
      else setSetupDpoPasskey('');
      onNotify(`${keyName} initialized securely with salted scrypt hashing.`);
      load();
    } catch (e: any) {
      onNotify(e.message || 'Failed to configure passkey.', 'error');
    } finally {
      setSettingKey(null);
    }
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await apiRequest<{ requestCode: string; anomalyFlagged?: boolean }>('/api/exports/request', {
        method: 'POST',
        body: {
          justification: justification.trim(),
          recordLimit: Math.min(100, Math.max(1, Number(recordLimit) || 100)),
          includeSensitive,
        },
      });
      setJustification('');
      setRecordLimit(50);
      setIncludeSensitive(false);
      if (res.anomalyFlagged) {
        onNotify(
          `Request ${res.requestCode} submitted, but rapid JIT request activity triggered a Security Alert for the Security Head and Manager.`,
          'error'
        );
      } else {
        onNotify(`JIT export request ${res.requestCode} submitted. Waiting for Admissions Director and blinded DPO approvals.`);
      }
      load();
    } catch (err: any) {
      onNotify(err.message || 'Failed to submit export request.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDirectorApprove = async (req: ExportRequestRow) => {
    setBusyAction(true);
    try {
      const res = await apiRequest<{ status: string }>(`/api/exports/${req.id}/approve-director`, { method: 'POST' });
      onNotify(
        res.status === 'Ready'
          ? `Dual authorisation complete for ${req.requestCode}. 15-minute JIT window is now active.`
          : `Admissions Director approved ${req.requestCode}. Waiting on blinded DPO approval.`
      );
      load();
    } catch (err: any) {
      onNotify(err.message, 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleDpoApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dpoModalReq) return;
    setBusyAction(true);
    try {
      const res = await apiRequest<{ status: string }>(`/api/exports/${dpoModalReq.id}/approve-dpo`, {
        method: 'POST',
        body: { dpoPasskey: dpoPasskeyInput },
      });
      onNotify(
        res.status === 'Ready'
          ? `Blinded DPO approval recorded for ${dpoModalReq.requestCode}. 15-minute JIT export window is active.`
          : `Blinded DPO approval recorded for ${dpoModalReq.requestCode}. Waiting on Admissions Director approval.`
      );
      setDpoModalReq(null);
      setDpoPasskeyInput('');
      load();
    } catch (err: any) {
      onNotify(err.message || 'DPO approval rejected.', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleIssueAndDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!downloadModalReq) return;
    setBusyAction(true);
    try {
      const issued = await apiRequest<{ downloadToken: string; requestCode: string }>(
        `/api/exports/${downloadModalReq.id}/issue-download`,
        {
          method: 'POST',
          body: { exportPasskey: exportPasskeyInput },
        }
      );

      // Stream CSV using Bearer header via fetch() + Blob (never put tokens in query strings)
      const headers: Record<string, string> = {
        'X-Device-Id': getActiveDeviceCode(),
      };
      const tok = getAuthToken();
      if (tok) headers['Authorization'] = `Bearer ${tok}`;

      const res = await fetch(`/api/exports/download/${encodeURIComponent(issued.downloadToken)}`, {
        method: 'GET',
        headers,
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Download failed (${res.status})`);
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `educrm-jit-export-${issued.requestCode}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      onNotify(`Watermarked CSV downloaded for ${issued.requestCode}. Single-use permission immediately revoked.`);
      setDownloadModalReq(null);
      setExportPasskeyInput('');
      load();
    } catch (err: any) {
      onNotify(err.message || 'Download blocked.', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRevoke = async (req: ExportRequestRow) => {
    try {
      await apiRequest(`/api/exports/${req.id}/revoke`, { method: 'POST' });
      onNotify(`Export permission ${req.requestCode} revoked immediately.`);
      load();
    } catch (err: any) {
      onNotify(err.message, 'error');
    }
  };

  const needsSetup = isPrivileged && passkeyStatus && (!passkeyStatus.exportConfigured || !passkeyStatus.dpoConfigured);

  return (
    <div className="space-y-5">
      {/* Policy summary strip */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Just-in-Time (JIT) Bulk Export Governance
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Permanent export privileges do not exist. Direct calls to <span className="font-mono text-slate-700">POST /api/leads/export</span> always return HTTP 403.
            </p>
          </div>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 border border-slate-200 px-3 py-1.5 rounded-lg cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
          <div>
            <div className="text-slate-400 font-medium">Dual Authorisation</div>
            <div className="text-slate-900 font-semibold mt-0.5">Director + Blinded DPO</div>
          </div>
          <div>
            <div className="text-slate-400 font-medium">Access Window</div>
            <div className="text-slate-900 font-semibold tabular-nums mt-0.5">15 min · Single Use</div>
          </div>
          <div>
            <div className="text-slate-400 font-medium">Hard Record Cap</div>
            <div className="text-slate-900 font-semibold tabular-nums mt-0.5">Max 100 records</div>
          </div>
          <div>
            <div className="text-slate-400 font-medium">Traceability</div>
            <div className="text-slate-900 font-semibold mt-0.5">Dynamic CSV Watermark</div>
          </div>
        </div>
      </div>

      {/* One-time passkey setup card when unset */}
      {needsSetup && passkeyStatus && (
        <div className="bg-amber-50/80 border border-amber-200 rounded-2xl p-5 space-y-4">
          <div className="flex items-start gap-2.5 text-xs text-amber-900">
            <KeyRound className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">One-Time Passkey Configuration Required</div>
              <p className="text-amber-800/90 mt-0.5">
                No passkeys are hardcoded in the source code. Set temporary demo passkeys here (stored only as salted scrypt hashes) or define <span className="font-mono">EDUCRM_EXPORT_PASSKEY</span> and <span className="font-mono">EDUCRM_DPO_PASSKEY</span> in Settings → Secrets.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {!passkeyStatus.exportConfigured && (
              <div className="bg-white border border-amber-200 rounded-xl p-4 space-y-2.5">
                <label className="block text-xs font-semibold text-slate-900">
                  Manager Export Passkey <span className="font-mono text-[11px] font-normal text-slate-400">EDUCRM_EXPORT_PASSKEY</span>
                </label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={setupExportPasskey}
                    onChange={(e) => setSetupExportPasskey(e.target.value)}
                    placeholder="Min 8 characters"
                    className="flex-1 text-xs border border-slate-200 rounded-lg px-3 py-2"
                  />
                  <button
                    type="button"
                    disabled={settingKey === 'EDUCRM_EXPORT_PASSKEY'}
                    onClick={() => handleSetupPasskey('EDUCRM_EXPORT_PASSKEY', setupExportPasskey)}
                    className="text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white px-3 py-2 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    Save
                  </button>
                </div>
              </div>
            )}

            {!passkeyStatus.dpoConfigured && (
              <div className="bg-white border border-amber-200 rounded-xl p-4 space-y-2.5">
                <label className="block text-xs font-semibold text-slate-900">
                  Blinded DPO Approval Passkey <span className="font-mono text-[11px] font-normal text-slate-400">EDUCRM_DPO_PASSKEY</span>
                </label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={setupDpoPasskey}
                    onChange={(e) => setSetupDpoPasskey(e.target.value)}
                    placeholder="Min 8 characters"
                    className="flex-1 text-xs border border-slate-200 rounded-lg px-3 py-2"
                  />
                  <button
                    type="button"
                    disabled={settingKey === 'EDUCRM_DPO_PASSKEY'}
                    onClick={() => handleSetupPasskey('EDUCRM_DPO_PASSKEY', setupDpoPasskey)}
                    className="text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white px-3 py-2 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    Save
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Passkey Health Readout (metadata only — privileged roles) */}
      {isPrivileged && passkeyStatus && !needsSetup && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
            <div>
              <div className="font-medium text-slate-900">Manager Export Passkey</div>
              <div className="font-mono text-[11px] text-slate-400">EDUCRM_EXPORT_PASSKEY</div>
            </div>
            <span className="text-emerald-700 font-semibold flex items-center gap-1 whitespace-nowrap">
              <CheckCircle2 className="w-3.5 h-3.5" /> {passkeyStatus.exportSource}
            </span>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
            <div>
              <div className="font-medium text-slate-900">Blinded DPO Passkey</div>
              <div className="font-mono text-[11px] text-slate-400">EDUCRM_DPO_PASSKEY</div>
            </div>
            <span className="text-emerald-700 font-semibold flex items-center gap-1 whitespace-nowrap">
              <CheckCircle2 className="w-3.5 h-3.5" /> {passkeyStatus.dpoSource}
            </span>
          </div>
        </div>
      )}

      {/* New Request Form (Counsellor, Team Lead, and Manager) */}
      {canRequest && (
        <form onSubmit={handleCreateRequest} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-slate-900">Apply for Just-in-Time Export</h3>
            <span className="text-xs text-slate-500 flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-slate-400" /> {myScopeLabel}
            </span>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
            <div className="lg:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Institutional Justification</label>
              <input
                type="text"
                required
                minLength={10}
                value={justification}
                onChange={(e) => setJustification(e.target.value)}
                placeholder="e.g., Quarterly accreditation cohort verification for B.Tech AI intake"
                className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1 tabular-nums">
                Record Limit (max 100): <span className="font-mono text-indigo-700">{recordLimit}</span>
              </label>
              <input
                type="range"
                min={1}
                max={100}
                value={recordLimit}
                onChange={(e) => setRecordLimit(Number(e.target.value))}
                className="w-full accent-indigo-600 mt-2"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                disabled={submitting}
                className="w-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-4 py-2.5 rounded-lg cursor-pointer disabled:opacity-60"
              >
                {submitting ? 'Submitting...' : 'Submit for Dual Approval'}
              </button>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer w-fit">
            <input
              type="checkbox"
              checked={includeSensitive}
              onChange={(e) => setIncludeSensitive(e.target.checked)}
              className="rounded border-slate-300 accent-rose-600"
            />
            <span>
              Include unmasked phone & email fields <span className="text-slate-400">(excluded by default; requires explicit dual approval)</span>
            </span>
          </label>
        </form>
      )}

      {error && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 text-xs text-rose-800 flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {/* Requests Queue */}
      <div className="space-y-3">
        {loading ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-xs text-slate-500">
            Loading JIT export approval queue...
          </div>
        ) : requests.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-xs text-slate-500">
            No export requests yet. Direct bulk exports remain strictly blocked.
          </div>
        ) : (
          requests.map((r) => {
            const countdown = r.status === 'Ready' ? formatCountdown(r.expiresAt, nowMs) : null;
            const isExpiredLocal = countdown === 'Expired';
            return (
              <div key={r.id} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-slate-900">{r.requestCode}</span>
                      <span className="text-slate-300">·</span>
                      <span
                        className={`text-xs font-semibold ${
                          r.status === 'Ready'
                            ? 'text-emerald-700'
                            : r.status === 'Pending Approval'
                              ? 'text-amber-700'
                              : r.status === 'Downloaded'
                                ? 'text-indigo-700'
                                : 'text-slate-500'
                        }`}
                      >
                        {isExpiredLocal ? 'Expired' : r.status}
                      </span>
                      {countdown && !isExpiredLocal && (
                        <span className="inline-flex items-center gap-1 text-xs font-mono font-semibold text-emerald-700 tabular-nums">
                          <Clock className="w-3.5 h-3.5" /> {countdown}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-slate-800 mt-1">{r.justification}</p>
                    <div className="text-[11px] text-slate-500 mt-1 tabular-nums">
                      Requested by <strong className="font-medium text-slate-700">{r.requestedByName}</strong> ({r.requestedByRole.replace('_', ' ')}) · Scope: <strong className="text-slate-700">{r.exportScope}</strong> · Cap: <strong>{r.recordLimit} records</strong> · Sensitive PII:{' '}
                      <strong className={r.includeSensitive ? 'text-rose-700' : 'text-emerald-700'}>
                        {r.includeSensitive ? 'Unmasked (requires dual sign-off)' : 'Excluded (masked only)'}
                      </strong>{' '}
                      · {formatDateTime(r.createdAt)}
                    </div>
                  </div>

                  {((isPrivileged && (r.status === 'Pending Approval' || r.status === 'Ready')) ||
                    (!isPrivileged && r.requestedById === user.id && r.status === 'Pending Approval')) && (
                    <button
                      type="button"
                      onClick={() => handleRevoke(r)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-rose-700 hover:bg-rose-50 border border-slate-200 px-2.5 py-1.5 rounded-lg cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" /> {isPrivileged ? 'Revoke' : 'Cancel Request'}
                    </button>
                  )}
                </div>

                {/* Dual-Authorisation Visual Tracker */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-slate-100">
                  <div className="bg-slate-50 rounded-xl p-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-medium text-slate-500">Approval 1 · Admissions Director</div>
                      <div className={`text-xs font-semibold mt-0.5 flex items-center gap-1.5 ${r.directorStatus === 'Approved' ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {r.directorStatus === 'Approved' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                        {r.directorStatus}
                        {r.directorApprovedByName && <span className="text-slate-500 font-normal">({r.directorApprovedByName})</span>}
                      </div>
                    </div>
                    {isManager && r.status === 'Pending Approval' && r.directorStatus === 'Pending' && (
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={() => handleDirectorApprove(r)}
                        className="text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg cursor-pointer whitespace-nowrap disabled:opacity-50"
                      >
                        Approve Stage 1
                      </button>
                    )}
                  </div>

                  <div className="bg-slate-50 rounded-xl p-3.5 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                        <EyeOff className="w-3 h-3" /> Approval 2 · {r.dpoApproverLabel}
                      </div>
                      <div className={`text-xs font-semibold mt-0.5 flex items-center gap-1.5 ${r.dpoStatus === 'Approved' ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {r.dpoStatus === 'Approved' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                        {r.dpoStatus}
                        <span className="text-slate-400 font-normal">(identity never logged or shown)</span>
                      </div>
                    </div>
                    {isPrivileged && r.status === 'Pending Approval' && r.dpoStatus === 'Pending' && (
                      <button
                        type="button"
                        disabled={busyAction || !passkeyStatus?.dpoConfigured}
                        onClick={() => {
                          setDpoModalReq(r);
                          setDpoPasskeyInput('');
                        }}
                        className="text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg cursor-pointer whitespace-nowrap disabled:opacity-50"
                      >
                        DPO Approve
                      </button>
                    )}
                  </div>
                </div>

                {/* Action Footer for Ready / Downloaded */}
                {r.status === 'Ready' && !isExpiredLocal && (
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-emerald-50/70 border border-emerald-200 rounded-xl px-4 py-3">
                    <div className="text-xs text-emerald-900">
                      Dual approval verified. Single-use watermarked CSV expires in <strong className="font-mono tabular-nums">{countdown}</strong> and auto-revokes immediately after download.
                    </div>
                    {isManager || r.requestedById === user.id ? (
                      <button
                        type="button"
                        disabled={isPrivileged && !passkeyStatus?.exportConfigured}
                        onClick={() => {
                          setDownloadModalReq(r);
                          setExportPasskeyInput('');
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white px-3.5 py-2 rounded-lg cursor-pointer whitespace-nowrap disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" /> Enter Passkey & Download CSV
                      </button>
                    ) : (
                      <span className="text-xs text-emerald-800 font-medium">Awaiting requester or Manager download</span>
                    )}
                  </div>
                )}

                {r.status === 'Downloaded' && (
                  <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                    <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                    Exported {r.recordsExported} watermarked records at {formatDateTime(r.downloadedAt)} · Download token automatically revoked.
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Honest browser deterrent disclosure */}
      <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex items-start gap-2.5 text-xs text-slate-600">
        <AlertTriangle className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          <strong className="text-slate-800">Anti-Exfiltration Note:</strong> Dynamic screen watermarks, print-blocking rules, copy prevention on student tables, and PrintScreen/shortcut alerts are active browser-level deterrents. No web application can physically stop operating-system screenshots or external camera photos; every view and export therefore embeds traceable user, device, and timestamp watermarks alongside append-only audit logs.
        </p>
      </div>

      {/* Blinded DPO Passkey Modal */}
      {dpoModalReq && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <form onSubmit={handleDpoApprove} className="bg-white border border-slate-200 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                <EyeOff className="w-4 h-4 text-slate-700" /> Blinded DPO Approval
              </h3>
              <button type="button" onClick={() => setDpoModalReq(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Approve <span className="font-mono font-semibold">{dpoModalReq.requestCode}</span> ({dpoModalReq.recordLimit} records, sensitive PII:{' '}
              <strong>{dpoModalReq.includeSensitive ? 'YES' : 'NO'}</strong>) using the independent Data Protection Officer passkey. Your personal identity is never stored or displayed.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">DPO Passkey</label>
              <input
                type="password"
                required
                autoFocus
                value={dpoPasskeyInput}
                onChange={(e) => setDpoPasskeyInput(e.target.value)}
                placeholder="Enter EDUCRM_DPO_PASSKEY"
                className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setDpoModalReq(null)} className="px-4 py-2 text-xs text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={busyAction} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-50">
                {busyAction ? 'Verifying...' : 'Confirm Blinded Approval'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manager Export Passkey Download Modal */}
      {downloadModalReq && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <form onSubmit={handleIssueAndDownload} className="bg-white border border-slate-200 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-emerald-700" /> Manager Export Passkey
              </h3>
              <button type="button" onClick={() => setDownloadModalReq(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Enter the Manager Export Passkey to generate a single-use watermarked CSV of up to <strong>{downloadModalReq.recordLimit} records</strong> ({downloadModalReq.exportScope}), stamped with user ID, email, device code, and timestamp. Access is automatically revoked immediately after download.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Export Passkey</label>
              <input
                type="password"
                required
                autoFocus
                value={exportPasskeyInput}
                onChange={(e) => setExportPasskeyInput(e.target.value)}
                placeholder="Enter EDUCRM_EXPORT_PASSKEY"
                className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2"
              />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setDownloadModalReq(null)} className="px-4 py-2 text-xs text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={busyAction} className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer disabled:opacity-50">
                {busyAction ? 'Downloading...' : 'Verify & Download CSV'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
