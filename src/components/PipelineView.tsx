import { useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { PIPELINE_STAGES, type AuthUser, type LeadRecord, type PipelineStage } from '../types';
import ChannelBadge from './ChannelBadge';

interface PipelineViewProps {
  user: AuthUser;
  onOpenProfile: (leadId: number) => void;
  refreshTick: number;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export default function PipelineView({ user, onOpenProfile, refreshTick, onNotify }: PipelineViewProps) {
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [tempFilter, setTempFilter] = useState('All');
  const [dragLeadId, setDragLeadId] = useState<number | null>(null);
  const [hoverStage, setHoverStage] = useState<string | null>(null);
  const [openSearchStages, setOpenSearchStages] = useState<Record<string, boolean>>({});
  const [stageQueries, setStageQueries] = useState<Record<string, string>>({});

  const load = () => {
    apiRequest<{ leads: LeadRecord[] }>('/api/leads')
      .then((res) => setLeads(res.leads))
      .catch((e: any) => onNotify(e.message, 'error'));
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const moveStage = async (leadId: number, targetStage: PipelineStage) => {
    if (user.roleCode === 'SECURITY_ADMIN') {
      onNotify('Security Administrators cannot modify admissions pipeline stages.', 'error');
      return;
    }
    const prev = leads;
    setLeads((curr) => curr.map((l) => (l.id === leadId ? { ...l, stage: targetStage } : l)));
    try {
      await apiRequest(`/api/leads/${leadId}/stage`, {
        method: 'PATCH',
        body: { stage: targetStage, reason: 'Moved on Kanban pipeline board' },
      });
      onNotify(`Lead moved to "${targetStage}". Stage history and audit log recorded.`);
    } catch (e: any) {
      setLeads(prev);
      onNotify(e.message || 'Stage update failed.', 'error');
    }
  };

  const toggleStageSearch = (stage: string) => {
    setOpenSearchStages((prev) => {
      const nextOpen = !prev[stage];
      if (!nextOpen) {
        setStageQueries((q) => ({ ...q, [stage]: '' }));
      }
      return { ...prev, [stage]: nextOpen };
    });
  };

  const clearStageSearch = (stage: string) => {
    setStageQueries((prev) => ({ ...prev, [stage]: '' }));
  };

  const clearAllSearches = () => {
    setStageQueries({});
    setOpenSearchStages({});
  };

  const hasAnySearch = Object.values(stageQueries).some((v) => v.trim().length > 0);
  const filtered = tempFilter === 'All' ? leads : leads.filter((l) => l.temperature === tempFilter);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Admissions Pipeline</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Drag and drop student cards across all 14 stages, or click the magnifying glass inside any column to filter it.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {hasAnySearch && (
            <button
              type="button"
              onClick={clearAllSearches}
              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg cursor-pointer whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" /> Clear Column Searches
            </button>
          )}
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl shrink-0">
            {['All', 'Hot', 'Warm', 'Cold'].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTempFilter(t)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer ${
                  tempFilter === t ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Horizontal scrollable 14-stage Kanban */}
      <div className="flex gap-4 overflow-x-auto pb-4 items-start">
        {PIPELINE_STAGES.map((stage) => {
          const stageLeads = filtered.filter((l) => l.stage === stage);
          const rawQuery = stageQueries[stage] || '';
          const q = rawQuery.trim().toLowerCase();
          const cards = q
            ? stageLeads.filter(
                (l) =>
                  l.studentName.toLowerCase().includes(q) ||
                  l.leadCode.toLowerCase().includes(q) ||
                  l.programmeName.toLowerCase().includes(q) ||
                  l.programmeCode.toLowerCase().includes(q) ||
                  l.city.toLowerCase().includes(q) ||
                  l.source.toLowerCase().includes(q) ||
                  (l.assignedCounsellorName || '').toLowerCase().includes(q)
              )
            : stageLeads;
          const isOver = hoverStage === stage;
          const searchOpen = Boolean(openSearchStages[stage] || q);

          return (
            <div
              key={stage}
              onDragOver={(e) => {
                e.preventDefault();
                setHoverStage(stage);
              }}
              onDragLeave={() => setHoverStage(null)}
              onDrop={() => {
                if (dragLeadId !== null) moveStage(dragLeadId, stage);
                setDragLeadId(null);
                setHoverStage(null);
              }}
              className={`w-[276px] shrink-0 rounded-2xl border p-3 transition-colors ${
                isOver ? 'bg-indigo-50/70 border-indigo-400' : 'bg-slate-100/75 border-slate-200/80'
              }`}
            >
              <div className="pb-2.5 mb-2 border-b border-slate-200/70 space-y-2">
                <div className="flex items-center justify-between gap-2 px-1">
                  <h2 className="font-display text-xs font-semibold text-slate-800 truncate" title={stage}>
                    {stage}
                  </h2>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => toggleStageSearch(stage)}
                      title={`Search inside ${stage}`}
                      aria-label={`Search inside ${stage}`}
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        searchOpen
                          ? 'bg-indigo-100 text-indigo-700'
                          : 'text-slate-400 hover:text-indigo-700 hover:bg-slate-200/70'
                      }`}
                    >
                      <Search className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-xs font-mono font-medium text-slate-500 tabular-nums">
                      {q ? `${cards.length}/${stageLeads.length}` : stageLeads.length}
                    </span>
                  </div>
                </div>

                {searchOpen && (
                  <div className="relative px-0.5">
                    <Search className="w-3 h-3 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      autoFocus={!q}
                      value={rawQuery}
                      onChange={(e) => setStageQueries((prev) => ({ ...prev, [stage]: e.target.value }))}
                      placeholder={`Search ${stage}...`}
                      aria-label={`Filter leads in ${stage}`}
                      className="w-full pl-7 pr-6 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-400 text-slate-800 placeholder:text-slate-400"
                    />
                    <button
                      type="button"
                      onClick={() => (rawQuery ? clearStageSearch(stage) : toggleStageSearch(stage))}
                      aria-label={rawQuery ? `Clear search in ${stage}` : `Close search in ${stage}`}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-2.5 max-h-[62vh] overflow-y-auto pr-0.5">
                {cards.length === 0 ? (
                  <div className="text-[11px] text-slate-400 text-center py-6 space-y-1.5">
                    <div>{q ? 'No matching leads in this stage' : 'Drop lead here'}</div>
                    {q && (
                      <button
                        type="button"
                        onClick={() => clearStageSearch(stage)}
                        className="text-indigo-600 hover:underline font-medium cursor-pointer"
                      >
                        Clear search
                      </button>
                    )}
                  </div>
                ) : (
                  cards.map((l) => (
                    <div
                      key={l.id}
                      draggable={user.roleCode !== 'SECURITY_ADMIN'}
                      onDragStart={() => setDragLeadId(l.id)}
                      onDragEnd={() => {
                        setDragLeadId(null);
                        setHoverStage(null);
                      }}
                      className="bg-white border border-slate-200 rounded-xl p-3 space-y-2 hover:border-indigo-300 transition-colors cursor-grab active:cursor-grabbing"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenProfile(l.id)}
                          className="text-left font-medium text-sm text-slate-900 hover:text-indigo-700 leading-snug cursor-pointer"
                        >
                          {l.studentName}
                        </button>
                        <span className={`text-[11px] font-mono font-semibold shrink-0 tabular-nums ${
                          l.temperature === 'Hot' ? 'text-rose-700' : l.temperature === 'Warm' ? 'text-amber-700' : 'text-blue-700'
                        }`}>
                          {l.engagementScore}
                        </span>
                      </div>
                      <div className="text-xs text-slate-500 truncate">{l.programmeName}</div>
                      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span className="font-mono">{l.leadCode}</span>
                        <span aria-hidden="true">·</span>
                        <ChannelBadge channel={l.source} labelOverride={l.source} className="text-[11px]" />
                        <span aria-hidden="true">·</span>
                        <span>{l.temperature}</span>
                      </div>
                      {user.roleCode !== 'SECURITY_ADMIN' && (
                        <select
                          aria-label={`Change stage for ${l.studentName}`}
                          value={l.stage}
                          onChange={(e) => moveStage(l.id, e.target.value as PipelineStage)}
                          className="w-full text-[11px] border border-slate-200 rounded-md px-2 py-1 bg-slate-50 text-slate-700"
                        >
                          {PIPELINE_STAGES.map((st) => <option key={st} value={st}>{st}</option>)}
                        </select>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
