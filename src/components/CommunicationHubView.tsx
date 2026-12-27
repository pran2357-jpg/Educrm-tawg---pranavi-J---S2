import { useEffect, useState } from 'react';
import { Phone, Plus, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { apiRequest, formatDateTime } from '../lib/api';
import type { AuthUser, LeadRecord } from '../types';
import ChannelBadge, { ChannelIcon, getChannelMeta } from './ChannelBadge';
import ZohoFlowPanel from './ZohoFlowPanel';

interface CommunicationHubViewProps {
  user: AuthUser;
  onOpenProfile: (leadId: number) => void;
  onLogInteraction: () => void;
  onStartMaskedCall: (leadId: number) => void;
  refreshTick: number;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export default function CommunicationHubView({
  user,
  onOpenProfile,
  onLogInteraction,
  onStartMaskedCall,
  refreshTick,
  onNotify,
}: CommunicationHubViewProps) {
  const [adapters, setAdapters] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [calls, setCalls] = useState<any[]>([]);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [selectedLeadId, setSelectedLeadId] = useState<string>('');
  const [callConfig, setCallConfig] = useState<{ collegeCallerId: string; mode: string; note: string } | null>(null);
  const [channel, setChannel] = useState('All');
  const [search, setSearch] = useState('');

  const load = () => {
    const params = new URLSearchParams({ channel, search });
    apiRequest<{ adapters: any[]; events: any[] }>(`/api/communications?${params.toString()}`)
      .then((res) => {
        setAdapters(res.adapters);
        setEvents(res.events);
      })
      .catch((e: any) => onNotify(e.message, 'error'));
    apiRequest<{ calls: any[] }>('/api/calls')
      .then((res) => setCalls(res.calls))
      .catch(() => {});
  };

  useEffect(() => {
    apiRequest<{ collegeCallerId: string; mode: string; note: string }>('/api/calls/config')
      .then(setCallConfig)
      .catch(() => {});
    if (user.roleCode !== 'SECURITY_ADMIN') {
      apiRequest<{ leads: LeadRecord[] }>('/api/leads')
        .then((res) => {
          setLeads(res.leads);
          if (!selectedLeadId && res.leads[0]) setSelectedLeadId(String(res.leads[0].id));
        })
        .catch(() => {});
    }
  }, [user.id, refreshTick]);

  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [channel, search, refreshTick]);

  const handleRetry = async (id: number) => {
    try {
      await apiRequest(`/api/communications/${id}/retry`, { method: 'POST' });
      onNotify('Retried through simulated channel adapter.');
      load();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Communication Hub</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            One central event-processing gateway across all 8 channels. Adapters operate in clearly labelled simulated mode for this hackathon build.
          </p>
        </div>
        {user.roleCode !== 'SECURITY_ADMIN' && (
          <button
            type="button"
            onClick={onLogInteraction}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 px-3.5 py-2.5 rounded-xl cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" /> Simulate Interaction Event
          </button>
        )}
      </div>

      {/* Masked Institutional Click-to-Call Desk */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 font-display">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              Masked Institutional Call Desk
              {callConfig && (
                <span className="font-mono text-xs font-medium text-emerald-700">{callConfig.collegeCallerId}</span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              {callConfig?.note || 'Double number masking keeps both student and counsellor personal phone numbers hidden.'}
            </p>
          </div>
          {user.roleCode !== 'SECURITY_ADMIN' && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <select
                value={selectedLeadId}
                onChange={(e) => setSelectedLeadId(e.target.value)}
                className="text-xs border border-slate-200 rounded-lg px-3 py-2 bg-white text-slate-800 max-w-[240px]"
              >
                {leads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.studentName} ({l.phoneMasked})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!selectedLeadId}
                onClick={() => onStartMaskedCall(Number(selectedLeadId))}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 px-3.5 py-2 rounded-lg cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <Phone className="w-3.5 h-3.5" /> Call via College Line
              </button>
            </div>
          )}
        </div>

        {calls.length > 0 && (
          <div className="pt-3 border-t border-slate-100">
            <div className="text-[11px] font-semibold text-slate-500 mb-2">Recent Masked Calls &amp; Auto Summaries</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {calls.slice(0, 6).map((c) => (
                <div key={c.id} className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 truncate">{c.studentName}</span>
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums whitespace-nowrap">
                      {Math.floor((c.durationSec || 0) / 60)}m {String((c.durationSec || 0) % 60).padStart(2, '0')}s
                    </span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 truncate">
                    {c.collegeCallerId} → {c.destinationMasked}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className={c.status === 'Completed' ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                      {c.status}
                    </span>
                    <span className="text-slate-400 tabular-nums">{formatDateTime(c.startedAt)}</span>
                  </div>

                  {c.recordingRef && (
                    <div className="text-[11px] font-mono text-slate-600 truncate">
                      Recording: {c.recordingRef} <span className="font-sans text-slate-400">({c.recordingStatus})</span>
                    </div>
                  )}

                  {(c.tone || c.satisfactionLevel) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-200/70 text-[11px]">
                      <span className="text-slate-700">
                        Tone: <strong className="font-semibold text-slate-900">{c.tone || '—'}</strong>
                      </span>
                      <span
                        className={`font-semibold tabular-nums ${
                          c.satisfactionLevel === 'High'
                            ? 'text-emerald-700'
                            : c.satisfactionLevel === 'Low'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                        }`}
                      >
                        {c.satisfactionLevel || 'Unknown'}
                        {c.satisfactionLevel && c.satisfactionLevel !== 'Unknown' && ` (${c.satisfactionScore}/100)`}
                      </span>
                    </div>
                  )}

                  {c.aiSummary && (
                    <details className="pt-1">
                      <summary className="text-[11px] font-medium text-indigo-700 hover:underline cursor-pointer">
                        View AI summary &amp; transcript
                      </summary>
                      <div className="mt-2 space-y-1.5 text-[11px] text-slate-700 bg-white border border-slate-200 rounded-lg p-2.5">
                        <p className="leading-relaxed">{c.aiSummary}</p>
                        {c.nextAction && (
                          <p className="text-slate-600">
                            <strong className="text-slate-800">Next action:</strong> {c.nextAction}
                          </p>
                        )}
                        {c.transcript && (
                          <pre className="text-[10px] font-mono text-slate-500 whitespace-pre-wrap pt-1.5 border-t border-slate-100">
                            {c.transcript}
                          </pre>
                        )}
                      </div>
                    </details>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Zoho Flow Lead-Capture Email Automation */}
      <ZohoFlowPanel
        refreshTick={refreshTick}
        onOpenProfile={onOpenProfile}
        onNotify={onNotify}
      />

      {/* Adapter Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {adapters.map((a) => (
          <button
            key={a.channel}
            type="button"
            onClick={() => setChannel(channel === a.channel ? 'All' : a.channel)}
            className={`text-left rounded-2xl border p-4 transition-colors cursor-pointer ${
              channel === a.channel
                ? 'bg-indigo-50/70 border-indigo-400'
                : 'bg-white border-slate-200 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 font-display text-xs font-semibold text-slate-900 truncate">
                <ChannelIcon channel={a.channel} className="w-4 h-4" />
                <span className="truncate">{a.label}</span>
              </span>
              <span className="font-mono text-xs font-semibold text-indigo-700 tabular-nums">{a.totalEvents}</span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1.5">
              {a.mode} Adapter · {a.status}
            </div>
          </button>
        ))}
      </div>

      {/* Filter & Feed */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[220px] max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search student, lead ID, or message summary..."
              className="w-full pl-9 pr-3 py-1.5 text-sm border border-slate-200 rounded-lg"
            />
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-500 inline-flex items-center gap-1.5">
              Filter:{' '}
              {channel === 'All' ? (
                'All Channels'
              ) : (
                <ChannelBadge channel={channel} labelOverride={getChannelMeta(channel).label} />
              )}
            </span>
            {channel !== 'All' && (
              <button type="button" onClick={() => setChannel('All')} className="text-indigo-600 hover:underline cursor-pointer">Reset</button>
            )}
            <button type="button" onClick={load} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer" title="Refresh">
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {events.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No interaction events match the current filter.
            </div>
          ) : (
            events.map((ev) => (
              <div key={ev.id} className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <ChannelBadge channel={ev.channel} />
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <button
                      type="button"
                      onClick={() => onOpenProfile(ev.leadId)}
                      className="font-semibold text-slate-900 hover:text-indigo-700 cursor-pointer"
                    >
                      {ev.studentName}
                    </button>
                    <span className="font-mono text-slate-400">{ev.leadCode}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-500">{ev.direction}</span>
                    <span aria-hidden="true">·</span>
                    <span className={ev.deliveryStatus === 'Failed' ? 'text-rose-700 font-semibold' : 'text-slate-500'}>
                      {ev.deliveryStatus}{ev.isSimulated ? ' (Simulated)' : ''}
                    </span>
                  </div>
                  <p className="text-sm text-slate-700">{ev.summary}</p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {ev.deliveryStatus === 'Failed' && user.roleCode !== 'SECURITY_ADMIN' && (
                    <button
                      type="button"
                      onClick={() => handleRetry(ev.id)}
                      className="text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 px-2.5 py-1 rounded-lg cursor-pointer"
                    >
                      Retry Delivery
                    </button>
                  )}
                  <span className="text-xs text-slate-400 tabular-nums whitespace-nowrap">{formatDateTime(ev.createdAt)}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
