import { useEffect, useState } from 'react';
import { Download, Plus, RefreshCw, Search, ShieldAlert, UserCheck, Users } from 'lucide-react';
import { apiRequest, formatShortDate } from '../lib/api';
import { LEAD_SOURCES, PIPELINE_STAGES, type AuthUser, type CounsellorOption, type LeadRecord, type Programme } from '../types';
import ExportGovernanceView from './ExportGovernanceView';
import ChannelBadge from './ChannelBadge';
import WelcomeEmailBadge from './WelcomeEmailBadge';

interface LeadsViewProps {
  user: AuthUser;
  programmes: Programme[];
  counsellors: CounsellorOption[];
  onOpenProfile: (leadId: number) => void;
  onAddLead: () => void;
  refreshTick: number;
  globalSearch: string;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onRefreshGlobal?: () => void;
  initialFilter?: {
    seq: number;
    counsellorId?: string;
    temperature?: string;
    stage?: string;
    tab?: 'directory' | 'exports';
  };
}

export default function LeadsView({
  user,
  programmes,
  counsellors,
  onOpenProfile,
  onAddLead,
  refreshTick,
  globalSearch,
  onNotify,
  onRefreshGlobal,
  initialFilter,
}: LeadsViewProps) {
  const canAssign = ['TEAM_LEAD', 'MANAGER'].includes(user.roleCode);
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [unassignedTotal, setUnassignedTotal] = useState(0);
  const [viewTab, setViewTab] = useState<'directory' | 'exports'>(initialFilter?.tab || 'directory');
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState(initialFilter ? '' : globalSearch);
  const [stage, setStage] = useState(initialFilter?.stage || 'All');
  const [programmeId, setProgrammeId] = useState('All');
  const [source, setSource] = useState('All');
  const [temperature, setTemperature] = useState(initialFilter?.temperature || 'All');
  const [counsellorId, setCounsellorId] = useState(initialFilter?.counsellorId || 'All');

  // Single assign / reassign modal
  const [reassignLead, setReassignLead] = useState<LeadRecord | null>(null);
  const [toCounsellor, setToCounsellor] = useState<number>(counsellors[0]?.id || 1);
  const [reassignReason, setReassignReason] = useState('Initial allocation from unassigned queue');
  const [assignBusy, setAssignBusy] = useState(false);

  // Bulk assign state
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkMode, setBulkMode] = useState<'single' | 'round_robin'>('single');
  const [bulkTargetIds, setBulkTargetIds] = useState<number[]>([]);
  const [bulkReason, setBulkReason] = useState('Balanced allocation from unassigned queue');
  const [bulkBusy, setBulkBusy] = useState(false);

  // Duplicate check
  const [dups, setDups] = useState<any[] | null>(null);

  useEffect(() => {
    setSearch(globalSearch);
  }, [globalSearch]);

  useEffect(() => {
    if (!initialFilter) return;
    setViewTab(initialFilter.tab || 'directory');
    setStage(initialFilter.stage || 'All');
    setTemperature(initialFilter.temperature || 'All');
    setCounsellorId(initialFilter.counsellorId || 'All');
    setProgrammeId('All');
    setSource('All');
    setSearch('');
  }, [initialFilter?.seq]);

  useEffect(() => {
    if (counsellors.length > 0 && bulkTargetIds.length === 0) {
      setBulkTargetIds([counsellors[0].id]);
    }
  }, [counsellors]);

  const loadLeads = () => {
    setLoading(true);
    const params = new URLSearchParams({
      stage,
      programmeId,
      source,
      temperature,
      counsellorId,
      search,
    });
    apiRequest<{ leads: LeadRecord[]; unassignedTotal?: number }>(`/api/leads?${params.toString()}`)
      .then((res) => {
        setLeads(res.leads);
        setUnassignedTotal(res.unassignedTotal ?? 0);
        setSelectedIds((prev) => prev.filter((id) => res.leads.some((l) => l.id === id)));
      })
      .catch((e: any) => onNotify(e.message || 'Failed to load leads.', 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    const t = setTimeout(loadLeads, 150);
    return () => clearTimeout(t);
  }, [stage, programmeId, source, temperature, counsellorId, search, refreshTick]);

  const handleBulkExportAttempt = async () => {
    try {
      await apiRequest('/api/leads/export', { method: 'POST' });
    } catch (e: any) {
      onNotify(e.message || 'Bulk export blocked and logged.', 'error');
    }
  };

  const handleCheckDuplicates = async () => {
    try {
      const res = await apiRequest<{ duplicates: any[] }>('/api/leads/duplicates');
      setDups(res.duplicates);
      if (res.duplicates.length === 0) onNotify('No duplicate student records detected by name + masked phone check.');
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const openAssignModal = (l: LeadRecord) => {
    setReassignLead(l);
    const fallback = counsellors.find((c) => c.id !== l.assignedCounsellorId)?.id || counsellors[0]?.id || 1;
    setToCounsellor(fallback);
    setReassignReason(
      l.assignedCounsellorId === null
        ? 'Initial allocation from unassigned queue'
        : 'Workload balancing across admissions desk'
    );
  };

  const submitReassign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reassignLead) return;
    setAssignBusy(true);
    try {
      const res = await apiRequest<{ assignedTo: string; wasUnassigned?: boolean; handoverSummaryCreated?: boolean }>(
        `/api/leads/${reassignLead.id}/reassign`,
        {
          method: 'POST',
          body: { toCounsellorId: Number(toCounsellor), reason: reassignReason },
        }
      );
      if (res.wasUnassigned) {
        onNotify(
          `Assigned ${reassignLead.leadCode} to ${res.assignedTo}${res.handoverSummaryCreated ? ' with a starter AI summary.' : '.'}`
        );
      } else {
        onNotify(`Reassigned ${reassignLead.leadCode} to ${res.assignedTo}. Smart AI handover summary generated.`);
      }
      setReassignLead(null);
      loadLeads();
      onRefreshGlobal?.();
    } catch (err: any) {
      onNotify(err.message, 'error');
    } finally {
      setAssignBusy(false);
    }
  };

  const visibleUnassignedIds = leads.filter((l) => l.assignedCounsellorId === null).map((l) => l.id);
  const allUnassignedSelected =
    visibleUnassignedIds.length > 0 && visibleUnassignedIds.every((id) => selectedIds.includes(id));

  const toggleRow = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllUnassigned = () => {
    if (allUnassignedSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(visibleUnassignedIds);
    }
  };

  const toggleBulkTarget = (id: number) => {
    if (bulkMode === 'single') {
      setBulkTargetIds([id]);
      return;
    }
    setBulkTargetIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const submitBulkAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIds.length === 0 || bulkTargetIds.length === 0) {
      onNotify('Select at least one unassigned lead and one counsellor.', 'error');
      return;
    }
    setBulkBusy(true);
    try {
      const res = await apiRequest<{ assignedCount: number; skippedCount: number; distribution: string }>(
        '/api/leads/bulk-assign',
        {
          method: 'POST',
          body: {
            leadIds: selectedIds,
            toCounsellorIds: bulkTargetIds,
            mode: bulkMode,
            reason: bulkReason,
            unassignedOnly: true,
          },
        }
      );
      onNotify(
        `Assigned ${res.assignedCount} unassigned lead${res.assignedCount === 1 ? '' : 's'} (${res.distribution})${res.skippedCount > 0 ? ` · ${res.skippedCount} skipped` : ''}.`
      );
      setSelectedIds([]);
      loadLeads();
      onRefreshGlobal?.();
    } catch (err: any) {
      onNotify(err.message || 'Bulk assignment failed.', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const formatCounsellorLabel = (c: CounsellorOption) =>
    c.teamName ? `${c.name} — ${c.teamName.replace(' Desk', '')}` : c.name;

  const selectedUnassignedCount = leads.filter(
    (l) => selectedIds.includes(l.id) && l.assignedCounsellorId === null
  ).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Leads & Students</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            {user.roleCode === 'COUNSELLOR'
              ? 'Showing only student records assigned to you. Contact numbers are masked by default.'
              : user.roleCode === 'SECURITY_ADMIN'
                ? 'Security Admin view: student identities and contact details are redacted by institutional policy.'
                : 'Showing authorised synthetic records with encrypted storage and masked contact display.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {user.roleCode !== 'SECURITY_ADMIN' && (
            <>
              <button
                type="button"
                onClick={handleCheckDuplicates}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 px-3 py-2 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Users className="w-3.5 h-3.5" /> Duplicate Check
              </button>
              <button
                type="button"
                onClick={() => setViewTab('exports')}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-3 py-2 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" /> Request JIT Export
              </button>
              <button
                type="button"
                onClick={handleBulkExportAttempt}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 px-3 py-2 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <ShieldAlert className="w-3.5 h-3.5" /> Test Bulk Export Block
              </button>
              <button
                type="button"
                onClick={onAddLead}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 px-3.5 py-2 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-4 h-4" /> Add Lead
              </button>
            </>
          )}
        </div>
      </div>

      {/* View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-fit">
          <button
            type="button"
            onClick={() => setViewTab('directory')}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer ${
              viewTab === 'directory' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Student Directory
          </button>
          <button
            type="button"
            onClick={() => setViewTab('exports')}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer ${
              viewTab === 'exports' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            JIT Export Approvals
          </button>
        </div>

        {canAssign && viewTab === 'directory' && (
          <div className="flex items-center gap-2 text-xs">
            {counsellorId === 'unassigned' ? (
              <button
                type="button"
                onClick={() => setCounsellorId('All')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 font-medium cursor-pointer"
              >
                Show All Leads
              </button>
            ) : unassignedTotal > 0 ? (
              <button
                type="button"
                onClick={() => setCounsellorId('unassigned')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 font-medium cursor-pointer tabular-nums"
              >
                <UserCheck className="w-3.5 h-3.5" />
                {unassignedTotal} Unassigned — Review Queue
              </button>
            ) : (
              <span className="text-slate-400">All leads assigned</span>
            )}
          </div>
        )}
      </div>

      {viewTab === 'exports' ? (
        <ExportGovernanceView user={user} refreshTick={refreshTick} onNotify={onNotify} />
      ) : (
        <>
          {/* Filters Toolbar */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, lead ID, programme, city..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30"
              />
            </div>
            <select value={stage} onChange={(e) => setStage(e.target.value)} className="text-xs border border-slate-200 rounded-lg px-3 py-2 bg-white text-slate-700">
              <option value="All">All Stages</option>
              {PIPELINE_STAGES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select value={programmeId} onChange={(e) => setProgrammeId(e.target.value)} className="text-xs border border-slate-200 rounded-lg px-3 py-2 bg-white text-slate-700">
              <option value="All">All Programmes</option>
              {programmes.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
            </select>
            <select value={source} onChange={(e) => setSource(e.target.value)} className="text-xs border border-slate-200 rounded-lg px-3 py-2 bg-white text-slate-700">
              <option value="All">All Sources</option>
              {LEAD_SOURCES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select value={temperature} onChange={(e) => setTemperature(e.target.value)} className="text-xs border border-slate-200 rounded-lg px-3 py-2 bg-white text-slate-700">
              <option value="All">All Temps</option>
              <option value="Hot">Hot</option>
              <option value="Warm">Warm</option>
              <option value="Cold">Cold</option>
            </select>
            {user.roleCode !== 'COUNSELLOR' && (
              <select value={counsellorId} onChange={(e) => setCounsellorId(e.target.value)} className="text-xs border border-slate-200 rounded-lg px-3 py-2 bg-white text-slate-700">
                <option value="All">All Counsellors</option>
                <option value="unassigned">Unassigned Only</option>
                {counsellors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            <button type="button" onClick={loadLeads} className="p-2 text-slate-500 hover:bg-slate-100 rounded-lg cursor-pointer" title="Refresh">
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>

          {canAssign && selectedIds.length > 0 && (
            <form
              onSubmit={submitBulkAssign}
              className="bg-indigo-50/80 border border-indigo-200 rounded-2xl p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-indigo-950">
                  Bulk assign {selectedUnassignedCount} selected unassigned lead{selectedUnassignedCount === 1 ? '' : 's'}
                </div>
                <div className="flex items-center gap-3 text-xs">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700">
                    <input
                      type="radio"
                      name="bulkMode"
                      checked={bulkMode === 'single'}
                      onChange={() => {
                        setBulkMode('single');
                        if (bulkTargetIds.length > 1) setBulkTargetIds([bulkTargetIds[0]]);
                      }}
                    />
                    One counsellor
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700">
                    <input
                      type="radio"
                      name="bulkMode"
                      checked={bulkMode === 'round_robin'}
                      onChange={() => {
                        setBulkMode('round_robin');
                        if (bulkTargetIds.length === 0 && counsellors.length > 0) {
                          setBulkTargetIds(counsellors.filter((c) => c.roleCode !== 'TEAM_LEAD').map((c) => c.id));
                        }
                      }}
                    />
                    Round-robin across selected
                  </label>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
              </div>

              <div className="flex flex-col lg:flex-row lg:items-center gap-3">
                {bulkMode === 'single' ? (
                  <select
                    value={bulkTargetIds[0] ?? counsellors[0]?.id ?? ''}
                    onChange={(e) => setBulkTargetIds([Number(e.target.value)])}
                    className="text-xs border border-indigo-200 bg-white rounded-lg px-3 py-2 text-slate-800 min-w-[240px]"
                  >
                    {counsellors.map((c) => (
                      <option key={c.id} value={c.id}>{formatCounsellorLabel(c)}</option>
                    ))}
                  </select>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {counsellors.map((c) => (
                      <label
                        key={c.id}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer ${
                          bulkTargetIds.includes(c.id)
                            ? 'bg-white border-indigo-400 text-indigo-900 font-medium'
                            : 'bg-white/60 border-slate-200 text-slate-600'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={bulkTargetIds.includes(c.id)}
                          onChange={() => toggleBulkTarget(c.id)}
                        />
                        {c.name}
                      </label>
                    ))}
                  </div>
                )}

                <input
                  type="text"
                  value={bulkReason}
                  onChange={(e) => setBulkReason(e.target.value)}
                  required
                  placeholder="Allocation reason"
                  className="flex-1 min-w-[180px] text-xs border border-indigo-200 bg-white rounded-lg px-3 py-2 text-slate-800"
                />

                <button
                  type="submit"
                  disabled={bulkBusy || bulkTargetIds.length === 0}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  {bulkBusy ? 'Assigning...' : 'Assign Selected'}
                </button>
              </div>
            </form>
          )}

          {dups && dups.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-900 flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4" /> Potential duplicate records detected
                </div>
                {dups.map((d, i) => (
                  <div key={i}>{d.studentName} ({d.phoneMasked}) — {d.count} records: <span className="font-mono">{d.leadCodes}</span></div>
                ))}
              </div>
              <button type="button" onClick={() => setDups(null)} className="text-amber-700 hover:underline cursor-pointer">Dismiss</button>
            </div>
          )}

          {/* Leads Data Grid */}
          <div className="no-copy-zone bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span className="tabular-nums">{loading ? 'Loading records...' : `${leads.length} student lead${leads.length === 1 ? '' : 's'} shown`}</span>
              <span>
                {canAssign && visibleUnassignedIds.length > 0
                  ? `${visibleUnassignedIds.length} unassigned in view — tick rows to bulk assign`
                  : 'Encrypted at rest · Masked · Copy-protected'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    {canAssign && (
                      <th className="w-10 pl-5 pr-2 py-3 text-left">
                        <input
                          type="checkbox"
                          checked={allUnassignedSelected}
                          disabled={visibleUnassignedIds.length === 0}
                          onChange={toggleSelectAllUnassigned}
                          title="Select all unassigned leads in view"
                          aria-label="Select all unassigned leads in view"
                        />
                      </th>
                    )}
                    <th className={`text-left font-medium py-3 ${canAssign ? 'px-3' : 'px-5'}`}>Student / Lead ID</th>
                    <th className="text-left font-medium px-4 py-3">Masked Contact</th>
                    <th className="text-left font-medium px-4 py-3">Programme</th>
                    <th className="text-left font-medium px-4 py-3">Source / City</th>
                    <th className="text-left font-medium px-4 py-3">Stage</th>
                    <th className="text-left font-medium px-4 py-3">AI Temp</th>
                    <th className="text-left font-medium px-4 py-3">Counsellor</th>
                    <th className="text-left font-medium px-4 py-3">Next Follow-up</th>
                    <th className="text-right font-medium px-5 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leads.length === 0 && !loading ? (
                    <tr>
                      <td colSpan={canAssign ? 10 : 9} className="text-center py-12 text-sm text-slate-500">
                        No matching student leads found for the current filters.
                      </td>
                    </tr>
                  ) : (
                    leads.map((l) => {
                      const isUnassigned = l.assignedCounsellorId === null;
                      return (
                        <tr
                          key={l.id}
                          className={`hover:bg-slate-50/75 transition-colors ${selectedIds.includes(l.id) ? 'bg-indigo-50/40' : ''}`}
                        >
                          {canAssign && (
                            <td className="pl-5 pr-2 py-3">
                              <input
                                type="checkbox"
                                checked={selectedIds.includes(l.id)}
                                disabled={!isUnassigned}
                                onChange={() => toggleRow(l.id)}
                                title={isUnassigned ? 'Select for bulk assignment' : 'Already assigned — use row Reassign'}
                                aria-label={`Select ${l.leadCode}`}
                              />
                            </td>
                          )}
                          <td className={`py-3 ${canAssign ? 'px-3' : 'px-5'}`}>
                            <button
                              type="button"
                              onClick={() => onOpenProfile(l.id)}
                              className="text-left hover:text-indigo-700 cursor-pointer"
                            >
                              <div className="font-medium text-slate-900">{l.studentName}</div>
                              <div className="text-[11px] font-mono text-slate-400">{l.leadCode}</div>
                            </button>
                          </td>
                          <td className="px-4 py-3 text-xs font-mono text-slate-500 whitespace-nowrap">
                            <div>{l.phoneMasked}</div>
                            <div className="text-[11px] text-slate-400">{l.emailMasked}</div>
                            {l.welcomeEmailStatus && (
                              <div className="font-sans mt-0.5">
                                <WelcomeEmailBadge
                                  status={l.welcomeEmailStatus}
                                  mode={l.welcomeEmailMode}
                                  note={l.welcomeEmailNote}
                                  compact
                                />
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <div className="text-xs font-medium text-slate-800 max-w-[180px] truncate">{l.programmeName}</div>
                            <div className="text-[11px] text-slate-400">{l.programmeCode} · {l.preferredCampus}</div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                            <ChannelBadge channel={l.source} labelOverride={l.source} />
                            <div className="text-[11px] text-slate-400 mt-0.5">{l.city}</div>
                          </td>
                          <td className="px-4 py-3 text-xs font-medium text-slate-700 whitespace-nowrap">{l.stage}</td>
                          <td className="px-4 py-3 text-xs tabular-nums whitespace-nowrap">
                            <span className={l.temperature === 'Hot' ? 'text-rose-700 font-semibold' : l.temperature === 'Warm' ? 'text-amber-700 font-medium' : 'text-blue-700 font-medium'}>
                              {l.temperature}
                            </span>
                            {' · '}
                            <span className="font-mono text-slate-600">{l.engagementScore}</span>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                            {l.assignedCounsellorName || <span className="text-amber-700 font-semibold">Unassigned</span>}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                            {formatShortDate(l.nextFollowUpAt)}
                          </td>
                          <td className="px-5 py-3 text-right whitespace-nowrap space-x-2">
                            {canAssign && (
                              <button
                                type="button"
                                onClick={() => openAssignModal(l)}
                                className={`text-xs cursor-pointer inline-flex items-center gap-1 ${
                                  isUnassigned
                                    ? 'font-semibold text-amber-800 hover:text-amber-900'
                                    : 'text-slate-600 hover:text-indigo-700'
                                }`}
                              >
                                <UserCheck className="w-3.5 h-3.5" /> {isUnassigned ? 'Assign' : 'Reassign'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onOpenProfile(l.id)}
                              className="text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer"
                            >
                              View
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {/* Assign / Reassign Lead Modal */}
      {reassignLead && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <form onSubmit={submitReassign} className="bg-white border border-slate-200 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-xl">
            <h3 className="font-display text-base font-semibold text-slate-900">
              {reassignLead.assignedCounsellorId === null ? 'Assign Lead' : 'Reassign Lead'} — {reassignLead.leadCode}
            </h3>
            <p className="text-xs text-slate-500">
              {reassignLead.assignedCounsellorId === null ? (
                <>
                  Allocate <span className="font-medium text-slate-800">{reassignLead.studentName}</span> from the unassigned queue to a counsellor. The counsellor will be notified immediately and this assignment is logged.
                </>
              ) : (
                <>
                  Reassigning <span className="font-medium text-slate-800">{reassignLead.studentName}</span> from <span className="font-medium text-slate-800">{reassignLead.assignedCounsellorName}</span> automatically generates a structured AI handover summary for the incoming counsellor.
                </>
              )}
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Assign To</label>
              <select value={toCounsellor} onChange={(e) => setToCounsellor(Number(e.target.value))} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                {counsellors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {formatCounsellorLabel(c)}{c.id === reassignLead.assignedCounsellorId ? ' (Current)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {reassignLead.assignedCounsellorId === null ? 'Assignment Reason' : 'Handover Reason'}
              </label>
              <input value={reassignReason} onChange={(e) => setReassignReason(e.target.value)} required className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setReassignLead(null)} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={assignBusy} className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg cursor-pointer">
                {assignBusy
                  ? 'Saving...'
                  : reassignLead.assignedCounsellorId === null
                    ? 'Assign Lead'
                    : 'Reassign & Generate Handover'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
