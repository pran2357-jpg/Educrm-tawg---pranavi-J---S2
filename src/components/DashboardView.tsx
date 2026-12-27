import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardList,
  Eye,
  EyeOff,
  Flame,
  GripVertical,
  IndianRupee,
  Laptop,
  Lock,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiRequest, formatInr, formatShortDate, timeAgo } from '../lib/api';
import {
  clearDashboardLayout,
  getDefaultDashboardLayout,
  loadDashboardLayout,
  panelWidthClass,
  reorderArray,
  saveDashboardLayout,
  type DashboardLayoutState,
  type PanelWidth,
} from '../lib/dashboardLayout';
import type { AuthUser, NavigateOptions, NavPage } from '../types';
import ChannelBadge from './ChannelBadge';

const CHART_COLORS = ['#4f46e5', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#e11d48', '#64748b'];

const WIDTH_OPTIONS: Array<{ value: PanelWidth; label: string }> = [
  { value: 'compact', label: '1/3' },
  { value: 'half', label: '1/2' },
  { value: 'wide', label: '2/3' },
  { value: 'full', label: 'Full' },
];

interface DashboardViewProps {
  user: AuthUser;
  onNavigate: (page: NavPage, leadIdOrOpts?: number | NavigateOptions) => void;
  refreshTick: number;
}

interface KpiDef {
  id: string;
  label: string;
  value: string | number;
  subtext?: string;
  accent: 'indigo' | 'blue' | 'green' | 'amber' | 'rose' | 'violet';
  icon: any;
  onClick: () => void;
}

function MetricCard({
  kpi,
  customizing,
  isDragging,
  isDropTarget,
  canMovePrev,
  canMoveNext,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  onMovePrev,
  onMoveNext,
  onHide,
}: {
  kpi: KpiDef;
  customizing: boolean;
  isDragging: boolean;
  isDropTarget: boolean;
  canMovePrev: boolean;
  canMoveNext: boolean;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: () => void;
  onDragEnd: () => void;
  onMovePrev: () => void;
  onMoveNext: () => void;
  onHide: () => void;
}) {
  const Icon = kpi.icon;
  const toneMap = {
    indigo: 'bg-indigo-50 text-indigo-600',
    blue: 'bg-blue-50 text-blue-600',
    green: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
    violet: 'bg-violet-50 text-violet-600',
  };
  const borderHoverMap = {
    indigo: 'hover:border-indigo-300',
    blue: 'hover:border-blue-300',
    green: 'hover:border-emerald-300',
    amber: 'hover:border-amber-300',
    rose: 'hover:border-rose-300',
    violet: 'hover:border-violet-300',
  };

  if (customizing) {
    return (
      <div
        draggable
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onDragEnd={onDragEnd}
        className={`relative bg-white rounded-2xl p-4 sm:p-5 border-2 border-dashed transition-all cursor-grab active:cursor-grabbing select-none ${
          isDropTarget
            ? 'border-indigo-500 bg-indigo-50/50 ring-2 ring-indigo-300/60'
            : isDragging
              ? 'border-indigo-400 opacity-50'
              : 'border-indigo-200 hover:border-indigo-400'
        }`}
      >
        <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-100">
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-700">
            <GripVertical className="w-3.5 h-3.5" /> Drag
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              disabled={!canMovePrev}
              onClick={onMovePrev}
              title="Move earlier"
              aria-label={`Move ${kpi.label} earlier`}
              className="p-1 text-slate-500 hover:text-indigo-700 disabled:opacity-30 rounded cursor-pointer"
            >
              <ArrowLeft className="w-3 h-3" />
            </button>
            <button
              type="button"
              disabled={!canMoveNext}
              onClick={onMoveNext}
              title="Move later"
              aria-label={`Move ${kpi.label} later`}
              className="p-1 text-slate-500 hover:text-indigo-700 disabled:opacity-30 rounded cursor-pointer"
            >
              <ArrowRight className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={onHide}
              title={`Hide ${kpi.label}`}
              aria-label={`Hide ${kpi.label}`}
              className="p-1 text-slate-400 hover:text-rose-700 rounded cursor-pointer"
            >
              <EyeOff className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-500 truncate">{kpi.label}</p>
            <p className="font-display text-2xl font-bold text-slate-900 tabular-nums mt-1">{kpi.value}</p>
          </div>
          <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${toneMap[kpi.accent]}`}>
            <Icon className="w-4.5 h-4.5" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={kpi.onClick}
      className={`group w-full text-left bg-white border border-slate-200/90 ${borderHoverMap[kpi.accent]} hover:shadow-sm rounded-2xl p-4 sm:p-5 flex items-start justify-between gap-3 transition-all cursor-pointer focus:outline-none focus:ring-2 focus:ring-indigo-500/30`}
    >
      <div className="min-w-0">
        <p className="text-xs font-medium text-slate-500 truncate">{kpi.label}</p>
        <p className="font-display text-2xl font-bold text-slate-900 tabular-nums mt-1.5">{kpi.value}</p>
        {kpi.subtext && (
          <p className="text-xs text-slate-500 mt-1 truncate flex items-center gap-1">
            <span className="truncate">{kpi.subtext}</span>
            <ArrowRight className="w-3 h-3 text-slate-400 group-hover:text-indigo-600 group-hover:translate-x-0.5 transition-all shrink-0" />
          </p>
        )}
      </div>
      <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${toneMap[kpi.accent]}`}>
        <Icon className="w-5 h-5" />
      </div>
    </button>
  );
}

export default function DashboardView({ user, onNavigate, refreshTick }: DashboardViewProps) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Customizable layout state (persisted per user + role in localStorage)
  const [layout, setLayout] = useState<DashboardLayoutState>(() =>
    loadDashboardLayout(user.id, user.roleCode)
  );
  const [customizing, setCustomizing] = useState(false);

  // Drag states
  const [dragKpiId, setDragKpiId] = useState<string | null>(null);
  const [hoverKpiId, setHoverKpiId] = useState<string | null>(null);
  const [dragPanelId, setDragPanelId] = useState<string | null>(null);
  const [hoverPanelId, setHoverPanelId] = useState<string | null>(null);

  useEffect(() => {
    setLayout(loadDashboardLayout(user.id, user.roleCode));
    setCustomizing(false);
  }, [user.id, user.roleCode]);

  useEffect(() => {
    setLoading(true);
    setError(null);
    apiRequest('/api/dashboard')
      .then(setData)
      .catch((e: any) => setError(e.message || 'Failed to load dashboard.'))
      .finally(() => setLoading(false));
  }, [user.id, refreshTick]);

  const updateLayout = (updater: (prev: DashboardLayoutState) => DashboardLayoutState) => {
    setLayout((prev) => {
      const next = updater(prev);
      saveDashboardLayout(user.id, user.roleCode, next);
      return next;
    });
  };

  const handleResetLayout = () => {
    clearDashboardLayout(user.id, user.roleCode);
    setLayout(getDefaultDashboardLayout(user.roleCode));
  };

  const moveKpiByIds = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    updateLayout((prev) => {
      const fromIdx = prev.kpiOrder.indexOf(fromId);
      const toIdx = prev.kpiOrder.indexOf(toId);
      return { ...prev, kpiOrder: reorderArray(prev.kpiOrder, fromIdx, toIdx) };
    });
  };

  const nudgeKpi = (id: string, delta: number) => {
    updateLayout((prev) => {
      const visible = prev.kpiOrder.filter((k) => !prev.hiddenKpis.includes(k));
      const pos = visible.indexOf(id);
      const swapId = visible[pos + delta];
      if (!swapId) return prev;
      const fromIdx = prev.kpiOrder.indexOf(id);
      const toIdx = prev.kpiOrder.indexOf(swapId);
      return { ...prev, kpiOrder: reorderArray(prev.kpiOrder, fromIdx, toIdx) };
    });
  };

  const toggleHideKpi = (id: string) => {
    updateLayout((prev) => {
      const isHidden = prev.hiddenKpis.includes(id);
      return {
        ...prev,
        hiddenKpis: isHidden
          ? prev.hiddenKpis.filter((x) => x !== id)
          : [...prev.hiddenKpis, id],
      };
    });
  };

  const movePanelByIds = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    updateLayout((prev) => {
      const fromIdx = prev.panels.findIndex((p) => p.id === fromId);
      const toIdx = prev.panels.findIndex((p) => p.id === toId);
      return { ...prev, panels: reorderArray(prev.panels, fromIdx, toIdx) };
    });
  };

  const nudgePanel = (id: string, delta: number) => {
    updateLayout((prev) => {
      const visible = prev.panels.filter((p) => !p.hidden);
      const pos = visible.findIndex((p) => p.id === id);
      const target = visible[pos + delta];
      if (!target) return prev;
      const fromIdx = prev.panels.findIndex((p) => p.id === id);
      const toIdx = prev.panels.findIndex((p) => p.id === target.id);
      return { ...prev, panels: reorderArray(prev.panels, fromIdx, toIdx) };
    });
  };

  const toggleHidePanel = (id: string) => {
    updateLayout((prev) => ({
      ...prev,
      panels: prev.panels.map((p) => (p.id === id ? { ...p, hidden: !p.hidden } : p)),
    }));
  };

  const setPanelWidth = (id: string, width: PanelWidth) => {
    updateLayout((prev) => ({
      ...prev,
      panels: prev.panels.map((p) => (p.id === id ? { ...p, width } : p)),
    }));
  };

  if (loading && !data) {
    return (
      <div className="space-y-5 animate-pulse">
        <div className="h-32 rounded-2xl bg-slate-200/80" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((k) => (
            <div key={k} className="h-28 rounded-2xl bg-slate-200/70" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl p-6 text-sm">
        {error}
      </div>
    );
  }

  const greetingHour = new Date().getHours();
  const greeting = greetingHour < 12 ? 'Good morning' : greetingHour < 17 ? 'Good afternoon' : 'Good evening';
  const m = data.metrics;

  // Build role-specific KPI definitions
  const kpiDefs: KpiDef[] =
    user.roleCode === 'SECURITY_ADMIN'
      ? [
          { id: 'active_devices', label: 'Registered Active Devices', value: m.activeDevices, subtext: `${m.revokedDevices} revoked`, accent: 'green', icon: Laptop, onClick: () => onNavigate('security', { securityTab: 'devices' }) },
          { id: 'unreg_blocks', label: 'Unregistered Device Blocks', value: m.unregAttempts, subtext: 'Server-enforced HTTP 403', accent: 'rose', icon: ShieldAlert, onClick: () => onNavigate('security', { securityTab: 'devices' }) },
          { id: 'network_violations', label: 'Network Violations', value: m.netViolations, subtext: 'Outside campus CIDR', accent: 'amber', icon: AlertTriangle, onClick: () => onNavigate('security', { securityTab: 'networks' }) },
          { id: 'bulk_export_attempts', label: 'Bulk Export Attempts', value: m.exportAttempts, subtext: 'Blocked automatically', accent: 'violet', icon: Lock, onClick: () => onNavigate('security', { securityTab: 'exports' }) },
          { id: 'failed_auth_bursts', label: 'Failed Auth Bursts', value: m.failedLogins, subtext: 'Rate-limited attempts', accent: 'rose', icon: Lock, onClick: () => onNavigate('security', { securityTab: 'audit' }) },
          { id: 'active_sessions', label: 'Active Sessions', value: m.activeSessions, subtext: 'MFA-verified tokens', accent: 'blue', icon: UserCheck, onClick: () => onNavigate('security', { securityTab: 'sessions' }) },
          { id: 'open_alerts', label: 'Open Security Alerts', value: m.openAlerts, subtext: 'Pending review', accent: 'amber', icon: AlertTriangle, onClick: () => onNavigate('security', { securityTab: 'overview' }) },
          { id: 'pii_policy', label: 'Student PII Policy', value: 'Restricted', subtext: 'Contact reveal denied', accent: 'indigo', icon: Lock, onClick: () => onNavigate('security', { securityTab: 'policies' }) },
        ]
      : user.roleCode === 'COUNSELLOR'
        ? [
            { id: 'assigned_leads', label: 'Assigned Leads', value: m.totalLeads, subtext: 'Scoped to your queue', accent: 'indigo', icon: Users, onClick: () => onNavigate('leads', { leadCounsellor: 'All', leadTemperature: 'All', leadStage: 'All', leadsTab: 'directory' }) },
            { id: 'new_enquiries', label: 'New Enquiries', value: m.newEnquiries, subtext: 'Awaiting first outreach', accent: 'blue', icon: ClipboardList, onClick: () => onNavigate('leads', { leadStage: 'New Enquiry', leadsTab: 'directory' }) },
            { id: 'followups_due', label: 'Follow-ups Due Today', value: m.followUpsDue, subtext: 'Scheduled tasks', accent: 'amber', icon: CalendarClock, onClick: () => onNavigate('tasks', { taskView: 'today' }) },
            { id: 'overdue_followups', label: 'Overdue Follow-ups', value: m.overdueFollowUps, subtext: 'Needs immediate attention', accent: 'rose', icon: AlertTriangle, onClick: () => onNavigate('tasks', { taskView: 'overdue' }) },
            { id: 'hot_leads', label: 'Hot Leads', value: m.hotLeads, subtext: 'High AI engagement score', accent: 'rose', icon: Flame, onClick: () => onNavigate('leads', { leadTemperature: 'Hot', leadsTab: 'directory' }) },
            { id: 'apps_in_progress', label: 'Applications in Progress', value: m.appsInProgress, subtext: 'Active portal forms', accent: 'violet', icon: TrendingUp, onClick: () => onNavigate('pipeline') },
            { id: 'counselling_scheduled', label: 'Counselling Scheduled', value: m.counsellingSessionsToday, subtext: `${m.completedSessions} completed`, accent: 'blue', icon: UserCheck, onClick: () => onNavigate('tasks', { taskView: 'upcoming' }) },
            { id: 'enrolled', label: 'Successful Enrolments', value: m.enrolled, subtext: `${m.conversionRate}% conversion`, accent: 'green', icon: CheckCircle2, onClick: () => onNavigate('leads', { leadStage: 'Enrolled', leadsTab: 'directory' }) },
          ]
        : user.roleCode === 'TEAM_LEAD'
          ? [
              { id: 'team_leads', label: 'Total Team Leads', value: m.totalLeads, subtext: user.teamName || 'Team scope', accent: 'indigo', icon: Users, onClick: () => onNavigate('leads', { leadCounsellor: 'All', leadTemperature: 'All', leadStage: 'All', leadsTab: 'directory' }) },
              { id: 'unassigned_leads', label: 'Unassigned Leads', value: m.unassignedLeads, subtext: 'Ready to allocate', accent: 'amber', icon: ClipboardList, onClick: () => onNavigate('leads', { leadCounsellor: 'unassigned', leadsTab: 'directory' }) },
              { id: 'team_followups_due', label: 'Team Follow-ups Due', value: m.followUpsDue, subtext: `${m.overdueFollowUps} overdue`, accent: 'rose', icon: CalendarClock, onClick: () => onNavigate('tasks', { taskView: 'today' }) },
              { id: 'team_hot_leads', label: 'Team Hot Leads', value: m.hotLeads, subtext: 'High priority cohort', accent: 'rose', icon: Flame, onClick: () => onNavigate('leads', { leadTemperature: 'Hot', leadsTab: 'directory' }) },
              { id: 'counselling_sessions', label: 'Counselling Sessions', value: m.completedSessions, subtext: `${m.counsellingSessionsToday} scheduled`, accent: 'blue', icon: UserCheck, onClick: () => onNavigate('tasks', { taskView: 'all' }) },
              { id: 'app_conversions', label: 'Application Conversions', value: m.totalApplications, subtext: 'Started to enrolled', accent: 'violet', icon: TrendingUp, onClick: () => onNavigate('pipeline') },
              { id: 'enrolments_confirmed', label: 'Enrolments Confirmed', value: m.enrolled, subtext: `${m.conversionRate}% rate`, accent: 'green', icon: CheckCircle2, onClick: () => onNavigate('leads', { leadStage: 'Enrolled', leadsTab: 'directory' }) },
              { id: 'fee_collected', label: 'Fee Collected (INR)', value: formatInr(m.feeCollectedInr), subtext: 'Confirmed admissions', accent: 'green', icon: IndianRupee, onClick: () => onNavigate('reports') },
            ]
          : [
              { id: 'total_enquiries', label: 'Total Enquiries', value: m.totalLeads, subtext: 'Institution-wide scope', accent: 'indigo', icon: Users, onClick: () => onNavigate('leads', { leadCounsellor: 'All', leadTemperature: 'All', leadStage: 'All', leadsTab: 'directory' }) },
              { id: 'active_leads', label: 'Active Leads', value: m.totalLeads - m.enrolled, subtext: `${m.unassignedLeads} unassigned — open queue`, accent: 'blue', icon: ClipboardList, onClick: () => onNavigate('leads', { leadCounsellor: m.unassignedLeads > 0 ? 'unassigned' : 'All', leadsTab: 'directory' }) },
              { id: 'total_applications', label: 'Total Applications', value: m.totalApplications, subtext: `${m.appsInProgress} in progress`, accent: 'violet', icon: TrendingUp, onClick: () => onNavigate('pipeline') },
              { id: 'admissions_confirmed', label: 'Admissions Confirmed', value: m.enrolled, subtext: 'Enrolled cohort', accent: 'green', icon: CheckCircle2, onClick: () => onNavigate('leads', { leadStage: 'Enrolled', leadsTab: 'directory' }) },
              { id: 'conversion_rate', label: 'Overall Conversion Rate', value: `${m.conversionRate}%`, subtext: 'Enquiry to enrolment', accent: 'indigo', icon: TrendingUp, onClick: () => onNavigate('reports') },
              { id: 'fee_collection', label: 'Fee Collection', value: formatInr(m.feeCollectedInr), subtext: 'Synthetic ledger INR', accent: 'green', icon: IndianRupee, onClick: () => onNavigate('reports') },
              { id: 'hot_leads_active', label: 'Hot Leads Active', value: m.hotLeads, subtext: 'AI engagement ≥ 68', accent: 'amber', icon: Flame, onClick: () => onNavigate('leads', { leadTemperature: 'Hot', leadsTab: 'directory' }) },
              { id: 'counselling_completed', label: 'Counselling Completed', value: m.completedSessions, subtext: `${m.overdueFollowUps} overdue tasks`, accent: 'blue', icon: UserCheck, onClick: () => onNavigate('tasks', { taskView: m.overdueFollowUps > 0 ? 'overdue' : 'completed' }) },
            ];

  const kpiMap = new Map(kpiDefs.map((k) => [k.id, k]));
  const visibleKpis = layout.kpiOrder
    .filter((id) => !layout.hiddenKpis.includes(id))
    .map((id) => kpiMap.get(id))
    .filter((k): k is KpiDef => Boolean(k));
  const hiddenKpiItems = layout.hiddenKpis
    .map((id) => kpiMap.get(id))
    .filter((k): k is KpiDef => Boolean(k));

  // Panel renderers keyed by widget id
  const activePipeline = (data.pipeline || []).filter((p: any) => p.count > 0);
  const renderPanelContent = (panelId: string): ReactNode | null => {
    switch (panelId) {
      case 'sec_alerts':
        return (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden h-full">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900">Recent Security Alerts & Incidents</h2>
              <button type="button" onClick={() => onNavigate('security', { securityTab: 'overview' })} className="text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer">
                Manage all
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="text-left font-medium px-5 py-3">Event Type</th>
                    <th className="text-left font-medium px-4 py-3">Severity / Risk</th>
                    <th className="text-left font-medium px-4 py-3">Device / IP</th>
                    <th className="text-left font-medium px-4 py-3">Status</th>
                    <th className="text-right font-medium px-5 py-3">When</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.recentAlerts.map((a: any) => (
                    <tr key={a.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3 font-medium text-slate-900">{a.eventType.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-3 text-xs tabular-nums">
                        <span className={a.severity === 'Critical' || a.severity === 'High' ? 'text-rose-700 font-semibold' : 'text-amber-700 font-medium'}>
                          {a.severity}
                        </span>
                        {' · '}
                        <span className="font-mono text-slate-600">{a.riskScore}/100</span>
                      </td>
                      <td className="px-4 py-3 text-xs font-mono text-slate-600">{a.deviceCode || '—'} · {a.ipAddress}</td>
                      <td className="px-4 py-3 text-xs text-slate-700">{a.status}</td>
                      <td className="px-5 py-3 text-right text-xs text-slate-500 tabular-nums">{timeAgo(a.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );

      case 'sec_severity':
        return (
          <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col h-full">
            <h2 className="font-display text-sm font-semibold text-slate-900 mb-4">Alerts by Severity</h2>
            <div className="flex-1 min-h-[220px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={data.severityBreakdown} dataKey="value" nameKey="name" innerRadius={52} outerRadius={80} paddingAngle={3}>
                    {data.severityBreakdown.map((_: any, i: number) => (
                      <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 text-xs text-slate-600">
              {data.severityBreakdown.map((s: any, i: number) => (
                <div key={s.name} className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} />
                    {s.name}
                  </span>
                  <span className="font-mono tabular-nums font-medium">{s.value}</span>
                </div>
              ))}
            </div>
          </div>
        );

      case 'sec_audit':
        return (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden h-full">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900">Latest Append-Only Audit Log Events</h2>
              <button type="button" onClick={() => onNavigate('security', { securityTab: 'audit' })} className="text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer">
                Full audit log
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {data.recentAudit.map((al: any) => (
                <div key={al.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <span className="font-mono font-semibold text-slate-800">{al.action}</span>
                    {' · '}
                    <span className="text-slate-600">{al.actorName || al.actorRole}</span>
                    {' — '}
                    <span className="text-slate-500">{al.details}</span>
                  </div>
                  <div className="text-slate-500 tabular-nums shrink-0">
                    <span className={al.outcome === 'Denied' ? 'text-rose-700 font-semibold' : 'text-emerald-700 font-medium'}>{al.outcome}</span>
                    {' · '}
                    {timeAgo(al.createdAt)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        );

      case 'pipeline_funnel':
        return (
          <div className="bg-white border border-slate-200 rounded-2xl p-5 h-full">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">
                  {user.roleCode === 'COUNSELLOR' ? 'My Admissions Pipeline' : 'Admissions Conversion Funnel'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">Live count of student records across active pipeline stages</p>
              </div>
              <button type="button" onClick={() => onNavigate('pipeline')} className="text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer">
                Open Kanban
              </button>
            </div>
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={activePipeline} layout="vertical" margin={{ left: 10, right: 20, top: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" horizontal={false} />
                  <XAxis type="number" tick={{ fontSize: 11, fill: '#64748b' }} allowDecimals={false} />
                  <YAxis type="category" dataKey="stage" width={145} tick={{ fontSize: 11, fill: '#334155' }} />
                  <Tooltip contentStyle={{ borderRadius: 12, border: '1px solid #e2e8f0', fontSize: 12 }} />
                  <Bar dataKey="count" fill="#4f46e5" radius={[0, 6, 6, 0]} barSize={14} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        );

      case 'lead_sources':
        return (
          <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col h-full">
            <h2 className="font-display text-sm font-semibold text-slate-900">Lead Source Performance</h2>
            <p className="text-xs text-slate-500 mt-0.5 mb-2">Enquiries by acquisition channel</p>
            <div className="h-[190px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={data.sources.slice(0, 6)} dataKey="value" nameKey="name" innerRadius={48} outerRadius={76} paddingAngle={2}>
                    {data.sources.slice(0, 6).map((_: any, i: number) => (
                      <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="space-y-1.5 mt-2 text-xs">
              {data.sources.slice(0, 6).map((s: any, i: number) => (
                <div key={s.name} className="flex items-center justify-between text-slate-600">
                  <span className="flex items-center gap-2 truncate">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} />
                    {s.name}
                  </span>
                  <span className="font-mono font-medium text-slate-900 tabular-nums">{s.value}</span>
                </div>
              ))}
            </div>
          </div>
        );

      case 'priority_followups':
        return (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden h-full">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900">Today&apos;s Priority Follow-ups</h2>
                <p className="text-xs text-slate-500 mt-0.5">Ordered by lead temperature and follow-up due time</p>
              </div>
              <button type="button" onClick={() => onNavigate('tasks', { taskView: 'today' })} className="text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer">
                All tasks
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="text-left font-medium px-5 py-2.5">Student</th>
                    <th className="text-left font-medium px-4 py-2.5">Programme</th>
                    <th className="text-left font-medium px-4 py-2.5">Temp / Score</th>
                    <th className="text-left font-medium px-4 py-2.5">Follow-up</th>
                    <th className="text-right font-medium px-5 py-2.5">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.priorityFollowUps.map((f: any) => (
                    <tr key={f.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{f.studentName}</div>
                        <div className="text-[11px] font-mono text-slate-400">{f.leadCode} · {f.stage}</div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 max-w-[180px] truncate">{f.programmeName}</td>
                      <td className="px-4 py-3 text-xs tabular-nums">
                        <span className={f.temperature === 'Hot' ? 'text-rose-700 font-semibold' : f.temperature === 'Warm' ? 'text-amber-700 font-medium' : 'text-blue-700'}>
                          {f.temperature}
                        </span>
                        {' · '}
                        <span className="font-mono text-slate-600">{f.engagementScore}</span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500 tabular-nums whitespace-nowrap">{formatShortDate(f.nextFollowUpAt)}</td>
                      <td className="px-5 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => onNavigate('student_profile', f.id)}
                          className="text-xs font-medium text-indigo-600 hover:text-indigo-800 whitespace-nowrap cursor-pointer"
                        >
                          Open Profile
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );

      case 'ai_recommendations':
        return (
          <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col h-full">
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-display text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-violet-600" /> AI Recommendations
              </h2>
              <button type="button" onClick={() => onNavigate('ai_intelligence')} className="text-xs text-indigo-600 hover:text-indigo-800 cursor-pointer">
                Explore AI
              </button>
            </div>
            <div className="divide-y divide-slate-100 flex-1">
              {data.aiRecommendations.map((rec: any) => (
                <button
                  key={rec.leadId}
                  type="button"
                  onClick={() => onNavigate('student_profile', rec.leadId)}
                  className="w-full text-left py-3 first:pt-1 hover:bg-slate-50/70 rounded-lg px-2 -mx-2 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-slate-900 truncate">{rec.studentName}</span>
                    <span className="text-xs font-mono text-rose-700 font-semibold tabular-nums shrink-0">
                      {rec.temperature} · {rec.engagementScore}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 line-clamp-2">
                    {rec.recommendedAction || 'Follow up on recent enquiry and schedule counselling slot.'}
                  </p>
                  {rec.lastDirection === 'Incoming' && (
                    <p className="text-[11px] font-medium text-amber-700 mt-1">Unanswered student query awaiting reply</p>
                  )}
                </button>
              ))}
            </div>
          </div>
        );

      case 'leaderboard':
        if (user.roleCode === 'COUNSELLOR' || !data.leaderboard?.length) return null;
        return (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden h-full">
            <div className="px-5 py-4 border-b border-slate-100">
              <h2 className="font-display text-sm font-semibold text-slate-900">Counsellor Performance Leaderboard</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500">
                  <tr>
                    <th className="text-left font-medium px-5 py-2.5">Counsellor</th>
                    <th className="text-right font-medium px-3 py-2.5">Leads</th>
                    <th className="text-right font-medium px-3 py-2.5">Hot</th>
                    <th className="text-right font-medium px-3 py-2.5">Sessions</th>
                    <th className="text-right font-medium px-5 py-2.5">Enrolled</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.leaderboard.map((row: any) => (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{row.name}</div>
                        <div className="text-[11px] text-slate-500">{row.teamName}</div>
                      </td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">{row.assignedLeads}</td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-rose-700">{row.hotLeads}</td>
                      <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700">{row.sessionsCompleted}</td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums font-semibold text-emerald-700">{row.enrolled}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );

      case 'programme_performance':
        if (user.roleCode === 'COUNSELLOR' || !data.programmes?.length) return null;
        return (
          <div className="bg-white border border-slate-200 rounded-2xl p-5 h-full">
            <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">Programme-wise Performance</h2>
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.programmes.slice(0, 6)} margin={{ left: -12, right: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="code" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} allowDecimals={false} />
                  <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                  <Bar dataKey="enquiries" name="Enquiries" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="applications" name="Applications" fill="#2563eb" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="enrolled" name="Enrolled" fill="#16a34a" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        );

      case 'recent_interactions':
        return (
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden h-full">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900">Recent Student Interactions</h2>
              <button type="button" onClick={() => onNavigate('communication')} className="text-xs font-medium text-indigo-600 hover:text-indigo-800 cursor-pointer">
                Communication Hub
              </button>
            </div>
            <div className="divide-y divide-slate-100">
              {data.recentInteractions.map((ev: any) => (
                <button
                  key={ev.id}
                  type="button"
                  onClick={() => onNavigate('student_profile', ev.leadId)}
                  className="w-full text-left px-5 py-3 hover:bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="text-sm text-slate-900 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span className="font-medium">{ev.studentName}</span>
                      <span className="text-slate-300">·</span>
                      <ChannelBadge channel={ev.channel} className="text-xs" />
                      <span className="text-slate-300">·</span>
                      <span className="text-xs text-slate-500">{ev.direction}{ev.isSimulated ? ' (Simulated)' : ''}</span>
                    </div>
                    <p className="text-xs text-slate-500 truncate mt-0.5">{ev.summary}</p>
                  </div>
                  <span className="text-xs text-slate-400 tabular-nums shrink-0">{timeAgo(ev.createdAt)}</span>
                </button>
              ))}
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  const visiblePanels = layout.panels.filter((p) => !p.hidden && renderPanelContent(p.id) !== null);
  const hiddenPanels = layout.panels.filter((p) => p.hidden);

  const subtitle =
    user.roleCode === 'SECURITY_ADMIN'
      ? 'Institutional Security Control overview · Zero unrestricted access to student contact details enforced.'
      : user.roleCode === 'COUNSELLOR'
        ? "Here's your personal admissions overview for today."
        : user.roleCode === 'TEAM_LEAD'
          ? 'Team admissions workload, conversions, and overdue follow-ups.'
          : 'Institution-wide admissions performance, funnel, and programme insights.';

  const activeAlarms =
    user.roleCode === 'SECURITY_ADMIN'
      ? (data.recentAlerts || []).filter(
          (a: any) => (a.severity === 'Critical' || a.severity === 'High') && a.status === 'Open'
        )
      : [];

  return (
    <div className="space-y-6">
      {/* Primary Gradient Welcome Banner */}
      <div className="rounded-2xl bg-gradient-to-r from-[#1e3a8a] via-[#3730a3] to-[#6d28d9] p-6 sm:p-7 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight">
            {greeting}, {user.name}!
          </h1>
          <p className="text-sm text-indigo-100 mt-1">{subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setCustomizing((v) => !v)}
            className={`inline-flex items-center gap-1.5 text-sm font-medium px-3.5 py-2 rounded-xl border transition-colors whitespace-nowrap cursor-pointer ${
              customizing
                ? 'bg-emerald-500 hover:bg-emerald-600 border-emerald-400 text-white'
                : 'bg-white/15 hover:bg-white/25 border-white/25 text-white'
            }`}
          >
            {customizing ? (
              <>
                <Check className="w-4 h-4" /> Done
              </>
            ) : (
              <>
                <SlidersHorizontal className="w-4 h-4" /> Customize
              </>
            )}
          </button>
          {user.roleCode === 'SECURITY_ADMIN' ? (
            <button
              type="button"
              onClick={() => onNavigate('security')}
              className="inline-flex items-center gap-2 bg-white text-indigo-900 hover:bg-indigo-50 text-sm font-semibold px-4 py-2 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
            >
              Open Security Centre <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onNavigate('leads')}
                className="bg-white/15 hover:bg-white/25 border border-white/25 text-white text-sm font-medium px-4 py-2 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
              >
                View Leads
              </button>
              <button
                type="button"
                onClick={() => onNavigate('pipeline')}
                className="bg-white text-indigo-900 hover:bg-indigo-50 text-sm font-semibold px-4 py-2 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
              >
                Admissions Pipeline
              </button>
            </>
          )}
        </div>
      </div>

      {/* Customize Mode Toolbar */}
      {customizing && (
        <div className="bg-indigo-50/90 border border-indigo-200 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="font-display text-sm font-semibold text-indigo-950 flex items-center gap-1.5">
                <SlidersHorizontal className="w-4 h-4 text-indigo-600" /> Customize Dashboard Layout
              </div>
              <p className="text-xs text-indigo-800/80">
                Drag any KPI card or panel to reorder it, resize panel widths (1/3, 1/2, 2/3, Full), or hide widgets. Changes save automatically for your account.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleResetLayout}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Reset Default
              </button>
              <button
                type="button"
                onClick={() => setCustomizing(false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" /> Done
              </button>
            </div>
          </div>

          {(hiddenKpiItems.length > 0 || hiddenPanels.length > 0) && (
            <div className="pt-2.5 border-t border-indigo-200/70 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-indigo-900 font-medium">Hidden widgets (click to restore):</span>
              {hiddenKpiItems.map((k) => (
                <button
                  key={k.id}
                  type="button"
                  onClick={() => toggleHideKpi(k.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-indigo-200 text-indigo-800 hover:bg-indigo-100 rounded-lg cursor-pointer"
                >
                  <Eye className="w-3 h-3" /> {k.label}
                </button>
              ))}
              {hiddenPanels.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => toggleHidePanel(p.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-indigo-200 text-indigo-800 hover:bg-indigo-100 rounded-lg cursor-pointer"
                >
                  <Eye className="w-3 h-3" /> {p.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Security Admin Active Alarm Banner */}
      {activeAlarms.length > 0 && (
        <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div>
              <div className="text-sm font-bold text-rose-900 tabular-nums">
                Active Security Alarm — {activeAlarms.length} Open High/Critical Incident{activeAlarms.length === 1 ? '' : 's'}
              </div>
              <p className="text-xs text-rose-800 mt-0.5">
                Latest: <span className="font-semibold">{String(activeAlarms[0].eventType).replace(/_/g, ' ')}</span> · Risk <span className="font-mono font-semibold">{activeAlarms[0].riskScore}/100</span> — {activeAlarms[0].details}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('security', { securityTab: 'overview' })}
            className="inline-flex items-center gap-1.5 bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold px-4 py-2 rounded-xl whitespace-nowrap shrink-0 cursor-pointer"
          >
            Inspect Alarm <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Customizable KPI Metric Cards Grid */}
      {visibleKpis.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {visibleKpis.map((kpi, idx) => (
            <MetricCard
              key={kpi.id}
              kpi={kpi}
              customizing={customizing}
              isDragging={dragKpiId === kpi.id}
              isDropTarget={hoverKpiId === kpi.id && dragKpiId !== kpi.id}
              canMovePrev={idx > 0}
              canMoveNext={idx < visibleKpis.length - 1}
              onDragStart={() => setDragKpiId(kpi.id)}
              onDragOver={(e) => {
                if (!dragKpiId) return;
                e.preventDefault();
                setHoverKpiId(kpi.id);
              }}
              onDragLeave={() => setHoverKpiId((curr) => (curr === kpi.id ? null : curr))}
              onDrop={() => {
                if (dragKpiId) moveKpiByIds(dragKpiId, kpi.id);
                setDragKpiId(null);
                setHoverKpiId(null);
              }}
              onDragEnd={() => {
                setDragKpiId(null);
                setHoverKpiId(null);
              }}
              onMovePrev={() => nudgeKpi(kpi.id, -1)}
              onMoveNext={() => nudgeKpi(kpi.id, 1)}
              onHide={() => toggleHideKpi(kpi.id)}
            />
          ))}
        </div>
      ) : customizing ? (
        <div className="bg-white border-2 border-dashed border-slate-200 rounded-2xl p-6 text-center text-xs text-slate-500">
          All KPI cards are hidden. Click any chip in the Customize bar above to restore them.
        </div>
      ) : null}

      {/* Customizable 6-Column Content Panels Grid */}
      {visiblePanels.length > 0 ? (
        <div className="grid grid-cols-1 lg:grid-cols-6 gap-6 items-stretch">
          {visiblePanels.map((panel, idx) => {
            const content = renderPanelContent(panel.id);
            const colSpan = panelWidthClass(panel.width);
            if (!customizing) {
              return (
                <div key={panel.id} className={`${colSpan} min-w-0`}>
                  {content}
                </div>
              );
            }
            const isDragging = dragPanelId === panel.id;
            const isDropTarget = hoverPanelId === panel.id && dragPanelId !== panel.id;
            return (
              <div
                key={panel.id}
                draggable
                onDragStart={() => setDragPanelId(panel.id)}
                onDragOver={(e) => {
                  if (!dragPanelId) return;
                  e.preventDefault();
                  setHoverPanelId(panel.id);
                }}
                onDragLeave={() => setHoverPanelId((curr) => (curr === panel.id ? null : curr))}
                onDrop={() => {
                  if (dragPanelId) movePanelByIds(dragPanelId, panel.id);
                  setDragPanelId(null);
                  setHoverPanelId(null);
                }}
                onDragEnd={() => {
                  setDragPanelId(null);
                  setHoverPanelId(null);
                }}
                className={`${colSpan} min-w-0 rounded-2xl border-2 border-dashed p-2 transition-all ${
                  isDropTarget
                    ? 'border-indigo-500 bg-indigo-50/50 ring-2 ring-indigo-300/60'
                    : isDragging
                      ? 'border-indigo-400 opacity-50'
                      : 'border-indigo-200 bg-white/40 hover:border-indigo-400'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-2 mb-1 cursor-grab active:cursor-grabbing select-none">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-900">
                    <GripVertical className="w-4 h-4 text-indigo-500" />
                    {panel.label}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="flex items-center bg-slate-100 rounded-lg p-0.5 text-[11px]">
                      {WIDTH_OPTIONS.map((w) => (
                        <button
                          key={w.value}
                          type="button"
                          onClick={() => setPanelWidth(panel.id, w.value)}
                          className={`px-1.5 py-0.5 rounded font-medium cursor-pointer ${
                            panel.width === w.value
                              ? 'bg-white text-indigo-700 shadow-xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                        >
                          {w.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => nudgePanel(panel.id, -1)}
                      title="Move up"
                      aria-label={`Move ${panel.label} up`}
                      className="p-1 text-slate-500 hover:text-indigo-700 disabled:opacity-30 rounded cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === visiblePanels.length - 1}
                      onClick={() => nudgePanel(panel.id, 1)}
                      title="Move down"
                      aria-label={`Move ${panel.label} down`}
                      className="p-1 text-slate-500 hover:text-indigo-700 disabled:opacity-30 rounded cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleHidePanel(panel.id)}
                      title={`Hide ${panel.label}`}
                      aria-label={`Hide ${panel.label}`}
                      className="p-1 text-slate-400 hover:text-rose-700 rounded cursor-pointer"
                    >
                      <EyeOff className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="pointer-events-none opacity-90">{content}</div>
              </div>
            );
          })}
        </div>
      ) : customizing ? (
        <div className="bg-white border-2 border-dashed border-slate-200 rounded-2xl p-8 text-center text-xs text-slate-500">
          All dashboard panels are hidden. Click any chip in the Customize bar above to restore them.
        </div>
      ) : null}
    </div>
  );
}
