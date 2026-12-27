import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  Lock,
  Mail,
  MessageSquare,
  Phone,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import { apiRequest, formatDateTime, formatInr, formatShortDate } from '../lib/api';
import { PIPELINE_STAGES, type AuthUser, type CounsellorOption } from '../types';
import ChannelBadge from './ChannelBadge';
import WelcomeEmailBadge from './WelcomeEmailBadge';

interface StudentProfileViewProps {
  leadId: number;
  user: AuthUser;
  counsellors: CounsellorOption[];
  onBack: () => void;
  onOpenQuickModal: (kind: 'log_interaction' | 'schedule_task' | 'create_session') => void;
  onStartMaskedCall: (leadId: number) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onRefreshGlobal?: () => void;
  refreshTick: number;
}

const TABS = [
  'Overview',
  'Interactions',
  'Counselling History',
  'Applications',
  'Documents',
  'Tasks',
  'Notes',
  'AI Insights',
  'Audit History',
] as const;

type ProfileTab = (typeof TABS)[number];

export default function StudentProfileView({
  leadId,
  user,
  counsellors,
  onBack,
  onOpenQuickModal,
  onStartMaskedCall,
  onNotify,
  onRefreshGlobal,
  refreshTick,
}: StudentProfileViewProps) {
  const canAssign = ['TEAM_LEAD', 'MANAGER'].includes(user.roleCode);
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<ProfileTab>('Overview');
  const [loading, setLoading] = useState(true);
  const [revealed, setRevealed] = useState<{ phone: string; email: string } | null>(null);
  const [noteInput, setNoteInput] = useState('');
  const [overrideTemp, setOverrideTemp] = useState<'Hot' | 'Warm' | 'Cold'>('Hot');
  const [overrideReason, setOverrideReason] = useState('');
  const [busyAi, setBusyAi] = useState(false);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [toCounsellor, setToCounsellor] = useState<number>(counsellors[0]?.id || 1);
  const [assignReason, setAssignReason] = useState('Initial allocation from unassigned queue');
  const [assignBusy, setAssignBusy] = useState(false);

  const loadProfile = () => {
    setLoading(true);
    apiRequest(`/api/leads/${leadId}`)
      .then((res) => {
        setData(res);
        setOverrideTemp(res.lead.temperature);
      })
      .catch((e: any) => onNotify(e.message || 'Unable to open student profile.', 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    setRevealed(null);
    loadProfile();
  }, [leadId, refreshTick]);

  const handleReveal = async () => {
    if (revealed) {
      setRevealed(null);
      return;
    }
    try {
      const res = await apiRequest<{ phone: string; email: string }>(`/api/leads/${leadId}/reveal-contact`, { method: 'POST' });
      setRevealed(res);
      onNotify('Contact revealed for this record. Action recorded in append-only audit log.');
    } catch (e: any) {
      onNotify(e.message || 'Contact reveal denied by policy.', 'error');
    }
  };

  const handleStageChange = async (newStage: string) => {
    try {
      await apiRequest(`/api/leads/${leadId}/stage`, { method: 'PATCH', body: { stage: newStage, reason: 'Updated from student profile' } });
      onNotify(`Stage updated to "${newStage}".`);
      loadProfile();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteInput.trim()) return;
    try {
      await apiRequest(`/api/leads/${leadId}/notes`, { method: 'POST', body: { content: noteInput } });
      setNoteInput('');
      onNotify('Counselling note saved.');
      loadProfile();
    } catch (err: any) {
      onNotify(err.message, 'error');
    }
  };

  const handleCompleteSession = async (sessionId: number) => {
    try {
      await apiRequest(`/api/sessions/${sessionId}`, {
        method: 'PATCH',
        body: { status: 'Completed', outcome: 'Student confirmed interest and received fee schedule.' },
      });
      onNotify('Session marked completed. Timeline and AI score updated.');
      loadProfile();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const handleDocStatus = async (docId: number, status: string) => {
    try {
      await apiRequest(`/api/leads/${leadId}/documents/${docId}/status`, { method: 'POST', body: { status } });
      onNotify(`Document marked ${status}.`);
      loadProfile();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const handleGenerateSummary = async () => {
    setBusyAi(true);
    try {
      await apiRequest(`/api/ai/summarize/${leadId}`, { method: 'POST' });
      onNotify('Local structured conversation summary generated (Draft — human review required).');
      loadProfile();
    } catch (e: any) {
      onNotify(e.message, 'error');
    } finally {
      setBusyAi(false);
    }
  };

  const handleApproveSummary = async (summaryId: number) => {
    try {
      await apiRequest(`/api/ai/summaries/${summaryId}/review`, { method: 'PATCH', body: { status: 'Approved' } });
      onNotify('AI summary approved.');
      loadProfile();
    } catch (e: any) {
      onNotify(e.message, 'error');
    }
  };

  const handleOverrideScore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overrideReason.trim()) return;
    try {
      await apiRequest(`/api/ai/score/${leadId}/override`, {
        method: 'POST',
        body: { temperature: overrideTemp, reason: overrideReason },
      });
      setOverrideReason('');
      onNotify(`Lead classification overridden to ${overrideTemp} and logged.`);
      loadProfile();
    } catch (err: any) {
      onNotify(err.message, 'error');
    }
  };

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAssignBusy(true);
    try {
      const res = await apiRequest<{ assignedTo: string; wasUnassigned?: boolean; handoverSummaryCreated?: boolean }>(
        `/api/leads/${leadId}/reassign`,
        {
          method: 'POST',
          body: { toCounsellorId: Number(toCounsellor), reason: assignReason },
        }
      );
      onNotify(
        res.wasUnassigned
          ? `Lead assigned to ${res.assignedTo}${res.handoverSummaryCreated ? ' with a starter AI summary.' : '.'}`
          : `Lead reassigned to ${res.assignedTo}. AI handover summary generated.`
      );
      setShowAssignModal(false);
      loadProfile();
      onRefreshGlobal?.();
    } catch (err: any) {
      onNotify(err.message || 'Assignment failed.', 'error');
    } finally {
      setAssignBusy(false);
    }
  };

  const [sendingWelcome, setSendingWelcome] = useState(false);

  const handleSendWelcomeEmail = async () => {
    setSendingWelcome(true);
    try {
      const res = await apiRequest<{ status: string; mode: string; summary: string }>(
        `/api/leads/${leadId}/resend-welcome-email`,
        { method: 'POST' }
      );
      onNotify(res.summary, res.status === 'Failed' ? 'error' : 'info');
      loadProfile();
    } catch (err: any) {
      onNotify(err.message || 'Could not trigger Zoho Flow email.', 'error');
    } finally {
      setSendingWelcome(false);
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading student profile...</div>;
  }
  if (!data) {
    return (
      <div className="space-y-4">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-sm text-indigo-600 cursor-pointer">
          <ArrowLeft className="w-4 h-4" /> Back to Leads
        </button>
        <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-5 text-sm">
          Access denied or student record not found.
        </div>
      </div>
    );
  }

  const { lead, interactions, sessions, applications, documents, tasks, notes, stageHistory, assessments, summaries, auditHistory, zohoFlowLogs = [], canViewAudit } = data;
  const visibleTabs = canViewAudit ? TABS : TABS.filter((t) => t !== 'Audit History');
  const latestAssessment = assessments[0];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-indigo-700 cursor-pointer">
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Leads
          </button>
          <div className="flex flex-wrap items-baseline gap-3">
            <h1 className="font-display text-2xl font-bold text-slate-900">{lead.studentName}</h1>
            <span className="text-xs font-mono text-slate-500">{lead.leadCode} · {lead.studentCode}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <span>{lead.programmeName}</span>
            <span aria-hidden="true">·</span>
            <span className={lead.temperature === 'Hot' ? 'text-rose-700 font-semibold' : lead.temperature === 'Warm' ? 'text-amber-700 font-medium' : 'text-blue-700 font-medium'}>
              {lead.temperature} ({lead.engagementScore}/99)
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Counsellor:{' '}
              {lead.assignedCounsellorName ? (
                <span className="font-medium text-slate-800">{lead.assignedCounsellorName}</span>
              ) : (
                <span className="font-semibold text-amber-700">Unassigned</span>
              )}
            </span>
            {canAssign && (
              <button
                type="button"
                onClick={() => {
                  const fallback =
                    counsellors.find((c) => c.id !== lead.assignedCounsellorId)?.id || counsellors[0]?.id || 1;
                  setToCounsellor(fallback);
                  setAssignReason(
                    lead.assignedCounsellorId === null
                      ? 'Initial allocation from unassigned queue'
                      : 'Workload balancing across admissions desk'
                  );
                  setShowAssignModal(true);
                }}
                className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:text-indigo-900 cursor-pointer underline-offset-2 hover:underline"
              >
                <UserCheck className="w-3.5 h-3.5" />
                {lead.assignedCounsellorId === null ? 'Assign' : 'Reassign'}
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {user.roleCode !== 'SECURITY_ADMIN' && (
            <>
              <select
                value={lead.stage}
                onChange={(e) => handleStageChange(e.target.value)}
                className="text-xs font-medium border border-slate-300 bg-white rounded-lg px-3 py-2 text-slate-800"
              >
                {PIPELINE_STAGES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <button
                type="button"
                onClick={() => onStartMaskedCall(leadId)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white px-3.5 py-2 rounded-lg cursor-pointer"
                title={lead.consentCall ? 'Call student via common college virtual number (numbers masked)' : 'Student declined phone call consent (server will enforce block)'}
              >
                <Phone className="w-3.5 h-3.5" /> Call via College Line
              </button>
              <button
                type="button"
                onClick={() => onOpenQuickModal('log_interaction')}
                className="inline-flex items-center gap-1.5 text-xs font-medium bg-white border border-slate-200 hover:bg-slate-50 px-3 py-2 rounded-lg cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5" /> Log Interaction
              </button>
              <button
                type="button"
                onClick={() => onOpenQuickModal('create_session')}
                className="inline-flex items-center gap-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-lg cursor-pointer"
              >
                <CalendarClock className="w-3.5 h-3.5" /> Schedule Counselling
              </button>
            </>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-slate-200 overflow-x-auto">
        <div className="flex items-center gap-1 min-w-max">
          {visibleTabs.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-3.5 py-2.5 text-xs font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                tab === t
                  ? 'border-indigo-600 text-indigo-700'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Content */}
      {tab === 'Overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900">Student & Admission Details</h2>
              <button
                type="button"
                onClick={handleReveal}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-3 py-1.5 rounded-lg cursor-pointer"
              >
                {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                {revealed ? 'Mask Contact' : 'Reveal Contact (Audited)'}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <div className="text-xs text-slate-500">Phone</div>
                <div className="font-mono text-slate-900 mt-0.5">{revealed ? revealed.phone : lead.phoneMasked}</div>
                <div className="text-[11px] text-emerald-700 mt-0.5">Outbound calls mask both numbers via college line</div>
              </div>
              <div><div className="text-xs text-slate-500">Email</div><div className="font-mono text-slate-900 mt-0.5">{revealed ? revealed.email : lead.emailMasked}</div></div>
              <div><div className="text-xs text-slate-500">Academic Qualification</div><div className="text-slate-900 mt-0.5">{lead.qualification}</div></div>
              <div><div className="text-xs text-slate-500">City & Campus</div><div className="text-slate-900 mt-0.5">{lead.city} · {lead.preferredCampus}</div></div>
              <div><div className="text-xs text-slate-500">Lead Source</div><div className="mt-0.5"><ChannelBadge channel={lead.source} labelOverride={lead.source} /></div></div>
              <div><div className="text-xs text-slate-500">Annual Tuition Fee</div><div className="font-mono text-slate-900 mt-0.5 tabular-nums">{formatInr(lead.annualFeeInr)}</div></div>
              <div><div className="text-xs text-slate-500">Last Interaction</div><div className="text-slate-900 mt-0.5 tabular-nums">{formatDateTime(lead.lastInteractionAt)}</div></div>
              <div><div className="text-xs text-slate-500">Next Follow-up</div><div className="text-slate-900 mt-0.5 tabular-nums">{formatDateTime(lead.nextFollowUpAt)}</div></div>
            </div>
            <div className="pt-4 border-t border-slate-100">
              <div className="text-xs font-medium text-slate-500 mb-2">Consent & Contact Preferences</div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
                <span>WhatsApp: {lead.consentWhatsapp ? 'Opted in' : 'Declined'}</span>
                <span>Email: {lead.consentEmail ? 'Opted in' : 'Declined'}</span>
                <span>SMS: {lead.consentSms ? 'Opted in' : 'Declined'}</span>
                <span>Phone Call: {lead.consentCall ? 'Opted in' : 'Declined'}</span>
              </div>
            </div>
            <div className="pt-4 border-t border-slate-100 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Mail className="w-4 h-4 text-emerald-700" />
                  <span className="text-xs font-semibold text-slate-800">Automated Welcome Email (Zoho Flow)</span>
                </div>
                {user.roleCode !== 'SECURITY_ADMIN' && (
                  <button
                    type="button"
                    disabled={sendingWelcome}
                    onClick={handleSendWelcomeEmail}
                    className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2.5 py-1 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <Mail className="w-3 h-3" />
                    {sendingWelcome
                      ? 'Triggering...'
                      : lead.welcomeEmailStatus
                        ? 'Resend via Zoho Flow'
                        : 'Send via Zoho Flow'}
                  </button>
                )}
              </div>
              <div className="bg-slate-50 border border-slate-200/80 rounded-xl px-3.5 py-2.5 text-xs space-y-1">
                {lead.welcomeEmailStatus ? (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <WelcomeEmailBadge
                        status={lead.welcomeEmailStatus}
                        mode={lead.welcomeEmailMode}
                        note={lead.welcomeEmailNote}
                      />
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        {formatDateTime(lead.welcomeEmailSentAt)}
                      </span>
                    </div>
                    {lead.welcomeEmailNote && (
                      <p className="text-[11px] text-slate-600">{lead.welcomeEmailNote}</p>
                    )}
                  </>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    No automated welcome email recorded yet for this lead. Click &ldquo;Send via Zoho Flow&rdquo; to trigger one now.
                  </p>
                )}
                {zohoFlowLogs.length > 0 && (
                  <div className="pt-2 mt-1.5 border-t border-slate-200/70 space-y-1">
                    {zohoFlowLogs.slice(0, 3).map((zl: any) => (
                      <div key={zl.id} className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                        <span className="truncate">
                          <strong className="text-slate-700">{zl.status}</strong> · {zl.triggerMode}
                          {zl.httpStatus ? ` (HTTP ${zl.httpStatus})` : ''}
                        </span>
                        <span className="tabular-nums shrink-0">{formatShortDate(zl.createdAt)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="pt-4 border-t border-slate-100">
              <h3 className="text-xs font-medium text-slate-500 mb-2">Stage History</h3>
              <div className="space-y-2 text-xs">
                {stageHistory.map((h: any) => (
                  <div key={h.id} className="flex items-center justify-between gap-3 text-slate-700">
                    <span>{h.fromStage ? `${h.fromStage} → ` : ''}<span className="font-medium text-slate-900">{h.toStage}</span> <span className="text-slate-400">({h.reason})</span></span>
                    <span className="text-slate-400 tabular-nums shrink-0">{formatShortDate(h.createdAt)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <h2 className="font-display text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-violet-600" /> AI Lead Snapshot
            </h2>
            {latestAssessment ? (
              <div className="space-y-3">
                <div className="flex items-baseline justify-between">
                  <span className="text-xs text-slate-500">Engagement Score</span>
                  <span className="font-display text-2xl font-bold text-slate-900 tabular-nums">{latestAssessment.engagementScore}/99</span>
                </div>
                <div className="text-xs font-medium text-indigo-700">{latestAssessment.recommendedAction}</div>
                <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                  {latestAssessment.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}
                </ul>
                <p className="text-[11px] text-slate-400 pt-2 border-t border-slate-100">
                  {latestAssessment.modelLabel}
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-500">No assessment recorded yet.</p>
            )}
            <button
              type="button"
              onClick={() => setTab('AI Insights')}
              className="w-full text-xs font-medium text-indigo-700 bg-indigo-50 hover:bg-indigo-100 py-2 rounded-lg cursor-pointer"
            >
              Open AI Insights & Handover Summary
            </button>
          </div>
        </div>
      )}

      {tab === 'Interactions' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-semibold text-slate-900">Unified Omnichannel Timeline</h2>
              <p className="text-xs text-slate-500">Chronological feed across website, WhatsApp, phone, SMS, email, web chat, video, and walk-ins</p>
            </div>
            {user.roleCode !== 'SECURITY_ADMIN' && (
              <button type="button" onClick={() => onOpenQuickModal('log_interaction')} className="text-xs font-medium text-indigo-600 hover:underline cursor-pointer">
                + Log Interaction
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100">
            {interactions.map((ev: any) => (
              <div key={ev.id} className="py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <ChannelBadge channel={ev.channel} />
                    <span aria-hidden="true">·</span>
                    <span className="font-medium text-slate-800">{ev.direction}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-slate-500">Sender: {ev.sender}</span>
                    <span aria-hidden="true">·</span>
                    <span className={ev.deliveryStatus === 'Failed' ? 'text-rose-700 font-semibold' : 'text-slate-500'}>
                      {ev.deliveryStatus}{ev.isSimulated ? ' (Simulated)' : ''}
                    </span>
                  </div>
                  <p className="text-sm text-slate-800">{ev.summary}</p>
                </div>
                <div className="text-xs text-slate-400 tabular-nums shrink-0">{formatDateTime(ev.createdAt)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'Counselling History' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">Counselling Sessions</h2>
            {user.roleCode !== 'SECURITY_ADMIN' && (
              <button type="button" onClick={() => onOpenQuickModal('create_session')} className="text-xs font-medium text-indigo-600 hover:underline cursor-pointer">
                + Schedule Session
              </button>
            )}
          </div>
          {sessions.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">No counselling sessions scheduled yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {sessions.map((s: any) => (
                <div key={s.id} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="text-sm font-medium text-slate-900">{s.mode} Counselling · {s.status}</div>
                    <div className="text-xs text-slate-500">{formatDateTime(s.scheduledAt)} · {s.counsellorName}</div>
                    {s.outcome && <div className="text-xs text-emerald-700 mt-1">Outcome: {s.outcome}</div>}
                    {s.notes && <div className="text-xs text-slate-500">{s.notes}</div>}
                  </div>
                  {s.status === 'Scheduled' && user.roleCode !== 'SECURITY_ADMIN' && (
                    <button
                      type="button"
                      onClick={() => handleCompleteSession(s.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-3 py-1.5 rounded-lg cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Mark Completed
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'Applications' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
          <h2 className="font-display text-sm font-semibold text-slate-900">Admission Applications</h2>
          {applications.length === 0 ? (
            <p className="text-sm text-slate-500">Application not started yet. Move stage to &ldquo;Application Started&rdquo; to auto-create.</p>
          ) : (
            applications.map((a: any) => (
              <div key={a.id} className="border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4 text-sm">
                <div>
                  <div className="font-mono text-xs text-indigo-700">{a.applicationNo}</div>
                  <div className="font-medium text-slate-900 mt-0.5">{a.programmeName}</div>
                  <div className="text-xs text-slate-500 mt-0.5">Status: {a.status} · Fee: {a.feeStatus}</div>
                </div>
                <div className="text-right font-mono tabular-nums">
                  <div className="text-xs text-slate-500">Fee Paid</div>
                  <div className="text-base font-semibold text-slate-900">{formatInr(a.feePaidInr)}</div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === 'Documents' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
          <h2 className="font-display text-sm font-semibold text-slate-900">Verification Documents</h2>
          {documents.length === 0 ? (
            <p className="text-sm text-slate-500">No document checklist generated yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {documents.map((d: any) => (
                <div key={d.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
                  <div className="flex items-center gap-2.5">
                    <FileText className="w-4 h-4 text-slate-400" />
                    <div>
                      <div className="font-medium text-slate-900">{d.docType}</div>
                      <div className="text-xs font-mono text-slate-400">{d.fileName}</div>
                    </div>
                  </div>
                  <select
                    value={d.status}
                    disabled={user.roleCode === 'SECURITY_ADMIN'}
                    onChange={(e) => handleDocStatus(d.id, e.target.value)}
                    className="text-xs border border-slate-200 rounded-lg px-2.5 py-1.5 bg-white"
                  >
                    <option>Pending</option>
                    <option>Submitted</option>
                    <option>Verified</option>
                    <option>Rejected</option>
                  </select>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'Tasks' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">Follow-up Tasks</h2>
            {user.roleCode !== 'SECURITY_ADMIN' && (
              <button type="button" onClick={() => onOpenQuickModal('schedule_task')} className="text-xs font-medium text-indigo-600 hover:underline cursor-pointer">
                + Add Task
              </button>
            )}
          </div>
          {tasks.length === 0 ? <p className="text-sm text-slate-500">No tasks linked to this lead yet.</p> : (
            <div className="divide-y divide-slate-100">
              {tasks.map((t: any) => (
                <div key={t.id} className="py-3 flex items-center justify-between text-xs">
                  <div>
                    <div className="text-sm font-medium text-slate-900">{t.title}</div>
                    <div className="text-slate-500">{t.category} · {t.priority} priority · {t.status}</div>
                  </div>
                  <div className="text-slate-500 tabular-nums">{formatShortDate(t.dueAt)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {tab === 'Notes' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <h2 className="font-display text-sm font-semibold text-slate-900">Counselling Notes</h2>
          {user.roleCode !== 'SECURITY_ADMIN' && (
            <form onSubmit={handleAddNote} className="flex gap-2">
              <input
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="Add an internal counselling note or commitment made..."
                className="flex-1 text-sm border border-slate-200 rounded-lg px-3.5 py-2"
              />
              <button type="submit" className="bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium px-4 py-2 rounded-lg cursor-pointer">
                Save Note
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-100">
            {notes.length === 0 ? <p className="text-sm text-slate-500">No notes added yet.</p> : notes.map((n: any) => (
              <div key={n.id} className="py-3 text-sm">
                <p className="text-slate-800">{n.content}</p>
                <p className="text-xs text-slate-400 mt-1">{n.authorName} · {formatDateTime(n.createdAt)}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'AI Insights' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">Explainable Lead Scoring & Override</h2>
            {latestAssessment && (
              <div className="space-y-2 text-xs text-slate-600">
                <div className="text-sm font-semibold text-slate-900">
                  {latestAssessment.temperature} Lead · Score {latestAssessment.engagementScore}/99
                </div>
                <ul className="list-disc pl-4 space-y-1">
                  {latestAssessment.reasons.map((r: string, i: number) => <li key={i}>{r}</li>)}
                </ul>
              </div>
            )}
            {user.roleCode !== 'SECURITY_ADMIN' && (
              <form onSubmit={handleOverrideScore} className="pt-4 border-t border-slate-100 space-y-3">
                <div className="text-xs font-medium text-slate-700">Human Counsellor Override</div>
                <div className="flex gap-2">
                  <select value={overrideTemp} onChange={(e) => setOverrideTemp(e.target.value as any)} className="text-xs border border-slate-200 rounded-lg px-3 py-2 bg-white">
                    <option value="Hot">Hot</option>
                    <option value="Warm">Warm</option>
                    <option value="Cold">Cold</option>
                  </select>
                  <input value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} required placeholder="Reason for overriding AI score..." className="flex-1 text-xs border border-slate-200 rounded-lg px-3 py-2" />
                </div>
                <button type="submit" className="text-xs font-medium bg-slate-900 text-white px-3.5 py-2 rounded-lg cursor-pointer">
                  Save Override (Audited)
                </button>
              </form>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-slate-900">Conversation & Handover Summaries</h2>
              {user.roleCode !== 'SECURITY_ADMIN' && (
                <button
                  type="button"
                  disabled={busyAi}
                  onClick={handleGenerateSummary}
                  className="text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 px-3 py-1.5 rounded-lg cursor-pointer"
                >
                  {busyAi ? 'Generating...' : 'Generate Summary'}
                </button>
              )}
            </div>
            {summaries.length === 0 ? (
              <p className="text-xs text-slate-500">Click &ldquo;Generate Summary&rdquo; to create a local structured handover summary (no external PII transfer).</p>
            ) : (
              summaries.map((sm: any) => (
                <div key={sm.id} className="border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">{sm.triggerType} Summary · {sm.status}</span>
                    {sm.status !== 'Approved' && user.roleCode !== 'SECURITY_ADMIN' && (
                      <button type="button" onClick={() => handleApproveSummary(sm.id)} className="text-emerald-700 font-medium hover:underline cursor-pointer">
                        Approve Summary
                      </button>
                    )}
                  </div>
                  <p className="text-slate-700">{sm.summary.previousConversations}</p>
                  <div><span className="font-medium text-slate-800">Pending queries:</span> {sm.summary.pendingQueries?.join(' | ')}</div>
                  <div><span className="font-medium text-slate-800">Next steps:</span> {sm.summary.nextSteps?.join(' | ')}</div>
                  <p className="text-[11px] text-slate-400">{sm.summary.modelNote}</p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'Audit History' && canViewAudit && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Lock className="w-4 h-4 text-slate-500" /> Record Audit History (Append-Only)
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {auditHistory.length === 0 ? (
              <div className="p-6 text-slate-500">No audit entries recorded for this lead yet.</div>
            ) : (
              auditHistory.map((al: any) => (
                <div key={al.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono font-semibold text-slate-900">{al.action}</span>
                    {' · '}
                    <span className="text-slate-600">{al.actorName || al.actorRole}</span>
                    {' — '}
                    <span className="text-slate-500">{al.details}</span>
                  </div>
                  <span className="text-slate-400 tabular-nums">{al.outcome} · {formatDateTime(al.createdAt)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {showAssignModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
          <form onSubmit={handleAssignSubmit} className="bg-white border border-slate-200 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-xl">
            <h3 className="font-display text-base font-semibold text-slate-900">
              {lead.assignedCounsellorId === null ? 'Assign Lead' : 'Reassign Lead'} — {lead.leadCode}
            </h3>
            <p className="text-xs text-slate-500">
              {lead.assignedCounsellorId === null
                ? `Allocate ${lead.studentName} to a counsellor. They will be notified and this assignment is recorded in the audit log.`
                : `Reassigning ${lead.studentName} generates an AI handover summary for the incoming counsellor.`}
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Assign To</label>
              <select
                value={toCounsellor}
                onChange={(e) => setToCounsellor(Number(e.target.value))}
                className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white"
              >
                {counsellors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.teamName ? `${c.name} — ${c.teamName.replace(' Desk', '')}` : c.name}
                    {c.id === lead.assignedCounsellorId ? ' (Current)' : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {lead.assignedCounsellorId === null ? 'Assignment Reason' : 'Handover Reason'}
              </label>
              <input
                value={assignReason}
                onChange={(e) => setAssignReason(e.target.value)}
                required
                className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAssignModal(false)}
                className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={assignBusy}
                className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg cursor-pointer"
              >
                {assignBusy
                  ? 'Saving...'
                  : lead.assignedCounsellorId === null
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
