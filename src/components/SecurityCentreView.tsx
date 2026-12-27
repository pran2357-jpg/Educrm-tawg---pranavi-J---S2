import { useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, KeyRound, Laptop, Lock, Network, ShieldAlert, ShieldCheck } from 'lucide-react';
import { apiRequest, formatDateTime } from '../lib/api';
import type { AuthUser } from '../types';
import ExportGovernanceView from './ExportGovernanceView';

interface SecurityCentreViewProps {
  user: AuthUser;
  refreshTick: number;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  initialTab?: {
    seq: number;
    tab: 'overview' | 'devices' | 'networks' | 'sessions' | 'audit' | 'policies' | 'exports' | 'keys';
  };
}

export default function SecurityCentreView({ user, refreshTick, onNotify, initialTab }: SecurityCentreViewProps) {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<'overview' | 'devices' | 'networks' | 'sessions' | 'audit' | 'policies' | 'exports' | 'keys'>(initialTab?.tab || 'overview');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialTab?.tab) {
      setTab(initialTab.tab);
    }
  }, [initialTab?.seq]);

  // Register device form
  const [devCode, setDevCode] = useState('');
  const [devName, setDevName] = useState('');
  const [devOs, setDevOs] = useState('Windows 11 Enterprise');

  // Add network form
  const [netLabel, setNetLabel] = useState('');
  const [netCidr, setNetCidr] = useState('');
  const [netDesc, setNetDesc] = useState('');

  const load = () => {
    setError(null);
    apiRequest('/api/security/overview')
      .then(setData)
      .catch((e: any) => setError(e.message || 'Access denied.'));
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const simulate = async (scenario: 'unregistered_device' | 'outside_network' | 'unauthorised_record' | 'bulk_export' | 'high_volume_spike') => {
    try {
      const res = await apiRequest<{ message: string }>('/api/security/simulate', {
        method: 'POST',
        body: { scenario },
      });
      onNotify(res.message, 'error');
      load();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const toggleDevice = async (id: number, status: 'ACTIVE' | 'REVOKED') => {
    try {
      await apiRequest(`/api/security/devices/${id}`, { method: 'PATCH', body: { status } });
      onNotify(`Device updated to ${status}. Active sessions terminated if revoked.`);
      load();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const registerDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/security/devices', {
        method: 'POST',
        body: { deviceCode: devCode, deviceName: devName, osInfo: devOs },
      });
      setDevCode('');
      setDevName('');
      onNotify('Corporate device registered successfully.');
      load();
    } catch (err: any) {
      onNotify(err.message, 'error');
    }
  };

  const addNetwork = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/security/networks', {
        method: 'POST',
        body: { label: netLabel, cidrOrIp: netCidr, description: netDesc },
      });
      setNetLabel('');
      setNetCidr('');
      setNetDesc('');
      onNotify('Approved campus network range added.');
      load();
    } catch (err: any) {
      onNotify(err.message, 'error');
    }
  };

  const revokeSession = async (id: number) => {
    try {
      await apiRequest(`/api/security/sessions/${id}/revoke`, { method: 'POST' });
      onNotify('Session revoked immediately.');
      load();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const updateIncident = async (id: number, status: string) => {
    try {
      await apiRequest(`/api/security/events/${id}`, { method: 'PATCH', body: { status } });
      onNotify(`Incident marked ${status}.`);
      load();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const togglePolicy = async (key: string, enabled: boolean) => {
    try {
      await apiRequest(`/api/security/policies/${key}`, { method: 'PATCH', body: { enabled } });
      onNotify(`Policy updated and logged.`);
      load();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  if (error) {
    return (
      <div className="bg-rose-50 border border-rose-200 rounded-2xl p-6 text-sm text-rose-800 space-y-2">
        <div className="font-semibold flex items-center gap-2"><ShieldAlert className="w-4 h-4" /> Access Restricted</div>
        <p>{error}</p>
        <p className="text-xs text-rose-600">Sign in as Security Administrator (Vikram Deshmukh) or Director of Admissions (Dr. Ananya Menon) to inspect the Security Centre.</p>
      </div>
    );
  }

  if (!data) return <div className="p-8 text-sm text-slate-500">Loading Security Control Centre...</div>;

  const isSecAdmin = user.roleCode === 'SECURITY_ADMIN';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Security Control Centre</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Backend-enforced device inventory, campus CIDR network validation, session revocation, security policies, and append-only audit logs.
          </p>
        </div>
      </div>

      {/* Active High/Critical Alarm Banner */}
      {(() => {
        const activeAlarms = (data.events || []).filter(
          (e: any) => (e.severity === 'Critical' || e.severity === 'High') && e.status === 'Open'
        );
        if (activeAlarms.length === 0) return null;
        const latest = activeAlarms[0];
        return (
          <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-bold text-rose-900 tabular-nums">
                  {activeAlarms.length} Open High/Critical Security Alarm{activeAlarms.length === 1 ? '' : 's'}
                </div>
                <p className="text-xs text-rose-800 mt-0.5">
                  Latest: <span className="font-semibold">{String(latest.eventType).replace(/_/g, ' ')}</span> · Risk <span className="font-mono font-semibold">{latest.riskScore}/100</span> — {latest.details}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setTab('overview')}
              className="text-xs font-semibold bg-rose-700 hover:bg-rose-800 text-white px-3.5 py-2 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              Review Incidents
            </button>
          </div>
        );
      })()}

      {/* Live Policy Enforcement Simulator */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900">Live Security Enforcement Test Suite (Simulated)</h2>
            <p className="text-xs text-slate-500">Trigger real backend policy checks that reject unauthorised access and persist alerts + append-only audit events.</p>
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {[
            { k: 'unregistered_device', l: 'Test Unregistered Device', icon: Laptop },
            { k: 'outside_network', l: 'Test Outside Network IP', icon: Network },
            { k: 'unauthorised_record', l: 'Test Cross-Owner Access', icon: Lock },
            { k: 'bulk_export', l: 'Test Bulk PII Export Block', icon: ShieldAlert },
            { k: 'high_volume_spike', l: 'Test 300/5m Spike Alert', icon: Activity },
          ].map((b) => (
            <button
              key={b.k}
              type="button"
              onClick={() => simulate(b.k as any)}
              className="flex items-center justify-center gap-2 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-2.5 rounded-xl transition-colors cursor-pointer"
            >
              <b.icon className="w-3.5 h-3.5 shrink-0" /> {b.l}
            </button>
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-fit">
        {[
          { k: 'overview', l: `Incidents (${data.events.length})` },
          { k: 'devices', l: `Devices (${data.devices.length})` },
          { k: 'networks', l: `Networks (${data.networks.length})` },
          { k: 'sessions', l: `Sessions (${data.sessions.length})` },
          { k: 'audit', l: `Audit Logs (${data.auditLogs.length})` },
          { k: 'policies', l: 'Policies' },
          { k: 'exports', l: 'JIT Exports' },
          { k: 'keys', l: 'Key & Secret Health' },
        ].map((t) => (
          <button
            key={t.k}
            type="button"
            onClick={() => setTab(t.k as any)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer ${
              tab === t.k ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.l}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="text-left font-medium px-5 py-3">Incident</th>
                  <th className="text-left font-medium px-4 py-3">Risk</th>
                  <th className="text-left font-medium px-4 py-3">Device / IP</th>
                  <th className="text-left font-medium px-4 py-3">Details</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                  <th className="text-right font-medium px-5 py-3">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {data.events.map((ev: any) => (
                  <tr key={ev.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3 font-semibold text-slate-900 whitespace-nowrap">{ev.eventType.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-3 tabular-nums whitespace-nowrap">
                      <span className={ev.severity === 'Critical' || ev.severity === 'High' ? 'text-rose-700 font-semibold' : 'text-amber-700 font-medium'}>
                        {ev.severity} · {ev.riskScore}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">{ev.deviceCode || '—'} · {ev.ipAddress}</td>
                    <td className="px-4 py-3 text-slate-600 max-w-xs">{ev.details}</td>
                    <td className="px-4 py-3">
                      <select
                        disabled={!isSecAdmin}
                        value={ev.status}
                        onChange={(e) => updateIncident(ev.id, e.target.value)}
                        className="text-xs border border-slate-200 rounded-md px-2 py-1 bg-white"
                      >
                        <option>Open</option>
                        <option>Investigating</option>
                        <option>Blocked</option>
                        <option>Resolved</option>
                      </select>
                    </td>
                    <td className="px-5 py-3 text-right text-slate-400 tabular-nums whitespace-nowrap">{formatDateTime(ev.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'devices' && (
        <div className="space-y-4">
          {isSecAdmin && (
            <form onSubmit={registerDevice} className="bg-white border border-slate-200 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs text-slate-600 mb-1">Device Code</label>
                <input value={devCode} onChange={(e) => setDevCode(e.target.value)} required placeholder="DEV-DESK-12" className="w-full text-sm font-mono border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Device Name</label>
                <input value={devName} onChange={(e) => setDevName(e.target.value)} required placeholder="ThinkPad L14 — Desk 12" className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">OS Info</label>
                <input value={devOs} onChange={(e) => setDevOs(e.target.value)} required className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <button type="submit" className="bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium py-2 rounded-lg cursor-pointer">
                Register Device
              </button>
            </form>
          )}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="text-left font-medium px-5 py-3">Code</th>
                  <th className="text-left font-medium px-4 py-3">Device / OS</th>
                  <th className="text-left font-medium px-4 py-3">Assigned User</th>
                  <th className="text-left font-medium px-4 py-3">Status</th>
                  <th className="text-right font-medium px-5 py-3">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {data.devices.map((d: any) => (
                  <tr key={d.id}>
                    <td className="px-5 py-3 font-mono font-semibold text-slate-900">{d.deviceCode}</td>
                    <td className="px-4 py-3"><div className="font-medium text-slate-800">{d.deviceName}</div><div className="text-slate-400">{d.osInfo}</div></td>
                    <td className="px-4 py-3 text-slate-600">{d.userName || 'Unassigned'}</td>
                    <td className="px-4 py-3 font-medium">
                      <span className={d.status === 'ACTIVE' ? 'text-emerald-700' : 'text-rose-700'}>{d.status}</span>
                    </td>
                    <td className="px-5 py-3 text-right">
                      {isSecAdmin && d.deviceCode !== user.deviceCode && (
                        <button
                          type="button"
                          onClick={() => toggleDevice(d.id, d.status === 'ACTIVE' ? 'REVOKED' : 'ACTIVE')}
                          className={`text-xs font-medium cursor-pointer ${d.status === 'ACTIVE' ? 'text-rose-700 hover:underline' : 'text-emerald-700 hover:underline'}`}
                        >
                          {d.status === 'ACTIVE' ? 'Revoke' : 'Reactivate'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'networks' && (
        <div className="space-y-4">
          {isSecAdmin && (
            <form onSubmit={addNetwork} className="bg-white border border-slate-200 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs text-slate-600 mb-1">Network Label</label>
                <input value={netLabel} onChange={(e) => setNetLabel(e.target.value)} required placeholder="Mumbai Annex VPN" className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">CIDR / IP</label>
                <input value={netCidr} onChange={(e) => setNetCidr(e.target.value)} required placeholder="10.48.0.0/16" className="w-full text-sm font-mono border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Description</label>
                <input value={netDesc} onChange={(e) => setNetDesc(e.target.value)} required placeholder="Trusted campus VLAN" className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <button type="submit" className="bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium py-2 rounded-lg cursor-pointer">
                Add Approved CIDR
              </button>
            </form>
          )}
          <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100">
            {data.networks.map((n: any) => (
              <div key={n.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-sm">
                <div>
                  <div className="font-medium text-slate-900">{n.label}</div>
                  <div className="text-xs text-slate-500">{n.description}</div>
                </div>
                <div className="font-mono text-xs text-indigo-700">{n.cidrOrIp} · {n.isActive ? 'Active' : 'Disabled'}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'sessions' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="text-left font-medium px-5 py-3">User / Role</th>
                <th className="text-left font-medium px-4 py-3">Device / IP</th>
                <th className="text-left font-medium px-4 py-3">Status</th>
                <th className="text-left font-medium px-4 py-3">Started</th>
                <th className="text-right font-medium px-5 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {data.sessions.map((s: any) => (
                <tr key={s.id}>
                  <td className="px-5 py-3"><div className="font-medium text-slate-900">{s.userName}</div><div className="text-slate-400">{s.roleCode}</div></td>
                  <td className="px-4 py-3 font-mono text-slate-600">{s.deviceCode} · {s.ipAddress}</td>
                  <td className="px-4 py-3 font-medium">
                    <span className={s.isActive ? 'text-emerald-700' : 'text-slate-400'}>{s.isActive ? 'Active' : `Revoked (${s.revokedReason || 'closed'})`}</span>
                  </td>
                  <td className="px-4 py-3 text-slate-500 tabular-nums">{formatDateTime(s.createdAt)}</td>
                  <td className="px-5 py-3 text-right">
                    {isSecAdmin && s.isActive && s.id !== user.sessionId && (
                      <button type="button" onClick={() => revokeSession(s.id)} className="text-rose-700 font-medium hover:underline cursor-pointer">
                        Revoke Session
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 text-xs text-slate-600 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            Append-only enforcement active via SQLite BEFORE UPDATE / BEFORE DELETE triggers.
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {data.auditLogs.map((al: any) => (
              <div key={al.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono font-semibold text-slate-900">{al.action}</span>
                  {' · '}
                  <span className="text-slate-600">{al.actorName || al.actorRole}</span>
                  {' — '}
                  <span className="text-slate-500">{al.details}</span>
                </div>
                <span className="tabular-nums text-slate-400 shrink-0">
                  <span className={al.outcome === 'Denied' ? 'text-rose-700 font-semibold' : 'text-emerald-700 font-medium'}>{al.outcome}</span>
                  {' · '}
                  {formatDateTime(al.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'policies' && (
        <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100">
          {data.policies.map((p: any) => (
            <div key={p.key} className="px-5 py-4 flex items-center justify-between gap-4">
              <div>
                <div className="text-sm font-medium text-slate-900">{p.label}</div>
                <div className="text-xs text-slate-500 mt-0.5">{p.valueText}</div>
              </div>
              <button
                type="button"
                disabled={!isSecAdmin}
                onClick={() => togglePolicy(p.key, !p.enabled)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                  p.enabled ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-600 border border-slate-200'
                }`}
              >
                {p.enabled ? 'Enforced' : 'Disabled'}
              </button>
            </div>
          ))}
        </div>
      )}

      {tab === 'exports' && (
        <ExportGovernanceView user={user} refreshTick={refreshTick} onNotify={onNotify} />
      )}

      {tab === 'keys' && data.secretHealth && (
        <div className="space-y-4">
          <div className="bg-indigo-50/80 border border-indigo-200 rounded-2xl p-4 flex items-start gap-3 text-xs text-indigo-900">
            <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold">Metadata Only — Raw Keys Are Never Displayed</div>
              <p className="text-indigo-800/90">
                Master encryption keys and session signing secrets stay strictly inside server-side runtime environment secrets. Neither Managers nor Security Administrators can view or download raw secret values from this interface.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Field Encryption Key Metadata */}
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900">Field Encryption Key</h3>
                    <div className="font-mono text-[11px] text-slate-500">{data.secretHealth.encryption.name}</div>
                  </div>
                </div>
                <span className={`inline-flex items-center gap-1 text-xs font-semibold shrink-0 ${
                  data.secretHealth.encryption.configured ? 'text-emerald-700' : 'text-amber-700'
                }`}>
                  {data.secretHealth.encryption.configured ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                  {data.secretHealth.encryption.configured ? 'Configured' : data.secretHealth.encryption.invalidFormat ? 'Invalid Format' : 'Temporary Fallback'}
                </span>
              </div>
              <div className="space-y-2 text-xs border-t border-slate-100 pt-3">
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Key Source</span>
                  <span className="font-medium text-slate-800 text-right">{data.secretHealth.encryption.source}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Cipher Algorithm</span>
                  <span className="font-mono text-slate-800">{data.secretHealth.encryption.algorithm}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Protected Columns</span>
                  <span className="font-mono text-slate-800 text-right">{data.secretHealth.encryption.protectedFields.join(', ')}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Existing Contacts Status</span>
                  <span className={`font-medium ${data.secretHealth.contactsDecryptable ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {data.secretHealth.contactsDecryptable ? 'Decryptable with active key' : 'Key mismatch (masked fallback active)'}
                  </span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Expected Format</span>
                  <span className="text-slate-700 text-right">{data.secretHealth.encryption.expectedFormat}</span>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 bg-slate-50 rounded-xl px-3 py-2">
                {data.secretHealth.encryption.rotationAdvice}
              </p>
            </div>

            {/* Session Signing Secret Metadata */}
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                    <Lock className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900">Session Signing Secret</h3>
                    <div className="font-mono text-[11px] text-slate-500">{data.secretHealth.sessionSigning.name}</div>
                  </div>
                </div>
                <span className={`inline-flex items-center gap-1 text-xs font-semibold shrink-0 ${
                  data.secretHealth.sessionSigning.configured ? 'text-emerald-700' : 'text-amber-700'
                }`}>
                  {data.secretHealth.sessionSigning.configured ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertTriangle className="w-3.5 h-3.5" />}
                  {data.secretHealth.sessionSigning.configured ? 'Configured' : data.secretHealth.sessionSigning.invalidFormat ? 'Too Short' : 'Temporary Fallback'}
                </span>
              </div>
              <div className="space-y-2 text-xs border-t border-slate-100 pt-3">
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Secret Source</span>
                  <span className="font-medium text-slate-800 text-right">{data.secretHealth.sessionSigning.source}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Hashing Algorithm</span>
                  <span className="font-mono text-slate-800">{data.secretHealth.sessionSigning.algorithm}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Token Handling</span>
                  <span className="text-slate-700 text-right max-w-[240px]">{data.secretHealth.sessionSigning.tokenHandling}</span>
                </div>
                <div className="flex justify-between gap-4">
                  <span className="text-slate-500">Expected Format</span>
                  <span className="text-slate-700 text-right">{data.secretHealth.sessionSigning.expectedFormat}</span>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 bg-slate-50 rounded-xl px-3 py-2">
                {data.secretHealth.sessionSigning.rotationAdvice}
              </p>
            </div>
          </div>

          {/* Storage & Privacy Boundary Metadata */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
            <div className="space-y-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">Runtime Privacy Boundary</h3>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">Active Database Engine</span>
                <span className="font-mono text-slate-800">{data.secretHealth.privacyBoundary.databaseEngine}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">Audit Log Integrity</span>
                <span className="text-emerald-700 font-medium text-right">{data.secretHealth.privacyBoundary.auditLogIntegrity}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">External AI APIs for Student PII</span>
                <span className="text-emerald-700 font-semibold">Disabled</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-slate-500">Active AI Processing</span>
                <span className="text-slate-700 text-right max-w-[240px]">{data.secretHealth.privacyBoundary.aiMode}</span>
              </div>
              <div className="flex justify-between gap-4 pt-1 border-t border-slate-100">
                <span className="text-slate-500">Status Checked</span>
                <span className="text-slate-400 tabular-nums">{formatDateTime(data.secretHealth.checkedAt)}</span>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="font-display text-sm font-semibold text-slate-900">Recommended Secret Storage</h3>
              <p className="text-slate-500">
                In this hosted sandbox, manage keys in <strong>Settings → Secrets</strong>. For institutional production deployments, store root keys in a dedicated KMS or secret vault:
              </p>
              <ul className="list-disc pl-4 space-y-1 text-slate-700">
                {data.secretHealth.privacyBoundary.productionVaults.map((v: string) => (
                  <li key={v}>{v}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
