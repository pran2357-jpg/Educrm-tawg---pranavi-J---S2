import { useState } from 'react';
import { X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { LEAD_SOURCES, type AuthUser, type LeadRecord, type Programme } from '../types';

export type QuickModalKind = 'add_lead' | 'log_interaction' | 'schedule_task' | 'create_session' | null;

interface QuickModalsProps {
  kind: QuickModalKind;
  onClose: () => void;
  onSuccess: (msg: string) => void;
  user: AuthUser;
  programmes: Programme[];
  counsellors: Array<{ id: number; name: string }>;
  leads: LeadRecord[];
  defaultLeadId?: number | null;
}

export default function QuickModals({
  kind,
  onClose,
  onSuccess,
  user,
  programmes,
  counsellors,
  leads,
  defaultLeadId,
}: QuickModalsProps) {
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // Add lead state
  const [studentName, setStudentName] = useState('');
  const [phone, setPhone] = useState('+91 98220 ');
  const [email, setEmail] = useState('');
  const [programmeId, setProgrammeId] = useState<number>(programmes[0]?.id || 1);
  const [qualification, setQualification] = useState('12th CBSE PCM (88%)');
  const [city, setCity] = useState('Pune');
  const [source, setSource] = useState<string>('Website');
  const [assigneeId, setAssigneeId] = useState<string>(user.roleCode === 'COUNSELLOR' ? String(user.id) : '');
  const [notesSummary, setNotesSummary] = useState('');
  const [consentEmail, setConsentEmail] = useState(true);

  // Shared lead selector for interaction / task / session
  const [selectedLeadId, setSelectedLeadId] = useState<number>(defaultLeadId || leads[0]?.id || 0);

  // Interaction
  const [channel, setChannel] = useState('whatsapp');
  const [direction, setDirection] = useState<'Incoming' | 'Outgoing'>('Incoming');
  const [summary, setSummary] = useState('');
  const [simFail, setSimFail] = useState(false);

  // Task
  const [taskTitle, setTaskTitle] = useState('');
  const [taskCategory, setTaskCategory] = useState('Counselling follow-up');
  const [taskPriority, setTaskPriority] = useState<'High' | 'Medium' | 'Low'>('High');
  const [dueAt, setDueAt] = useState(() => new Date(Date.now() + 86400_000).toISOString().slice(0, 16));

  // Counselling session
  const [sessionMode, setSessionMode] = useState<'Video' | 'In-Person' | 'Phone'>('Video');
  const [sessionAt, setSessionAt] = useState(() => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 16));
  const [sessionNotes, setSessionNotes] = useState('');

  if (!kind) return null;

  const titles: Record<Exclude<QuickModalKind, null>, string> = {
    add_lead: 'Add New Student Lead',
    log_interaction: 'Log Communication Event (Simulated Gateway)',
    schedule_task: 'Schedule Follow-up Task',
    create_session: 'Create Counselling Session',
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErr(null);
    try {
      if (kind === 'add_lead') {
        const res = await apiRequest<{
          leadCode: string;
          possibleDuplicate: string | null;
          welcomeEmail?: { status: string; mode: string; summary: string };
        }>('/api/leads', {
          method: 'POST',
          body: {
            studentName,
            phone,
            email,
            programmeId: Number(programmeId),
            qualification,
            city,
            source,
            assignedCounsellorId: assigneeId ? Number(assigneeId) : null,
            notesSummary,
            consentEmail,
          },
        });
        const emailNote = res.welcomeEmail
          ? res.welcomeEmail.status === 'Sent'
            ? ' Automated welcome email sent via Zoho Flow.'
            : res.welcomeEmail.status === 'Simulated'
              ? ' Welcome email queued (Simulated — connect Zoho Flow webhook to send live).'
              : res.welcomeEmail.status === 'Failed'
                ? ' Zoho Flow email trigger failed — check Communication Hub.'
                : ' Welcome email skipped (no email consent).'
          : '';
        onSuccess(`Lead ${res.leadCode} captured${res.possibleDuplicate ? ` (duplicate alert: ${res.possibleDuplicate})` : ''}.${emailNote}`);
      } else if (kind === 'log_interaction') {
        await apiRequest('/api/communications/ingest', {
          method: 'POST',
          body: {
            leadId: Number(selectedLeadId),
            channel,
            direction,
            summary,
            simulateFailure: simFail,
          },
        });
        onSuccess(`Simulated ${direction.toLowerCase()} ${channel} interaction recorded and AI score recalculated.`);
      } else if (kind === 'schedule_task') {
        await apiRequest('/api/tasks', {
          method: 'POST',
          body: {
            leadId: selectedLeadId ? Number(selectedLeadId) : null,
            title: taskTitle,
            category: taskCategory,
            priority: taskPriority,
            dueAt: new Date(dueAt).toISOString(),
          },
        });
        onSuccess('Follow-up task scheduled.');
      } else if (kind === 'create_session') {
        await apiRequest('/api/sessions', {
          method: 'POST',
          body: {
            leadId: Number(selectedLeadId),
            mode: sessionMode,
            scheduledAt: new Date(sessionAt).toISOString(),
            notes: sessionNotes,
          },
        });
        onSuccess('Counselling session scheduled and timeline updated.');
      }
      onClose();
    } catch (e: any) {
      setErr(e.message || 'Action failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg shadow-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
          <h3 className="font-display text-base font-semibold text-slate-900">{titles[kind]}</h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
          {err && <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">{err}</div>}

          {kind === 'add_lead' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Student Full Name</label>
                  <input value={studentName} onChange={(e) => setStudentName(e.target.value)} required placeholder="e.g. Aanya Deshpande" className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                  <input value={city} onChange={(e) => setCity(e.target.value)} required className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone (Stored Encrypted & Masked)</label>
                  <input value={phone} onChange={(e) => setPhone(e.target.value)} required className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 font-mono" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Email (Synthetic)</label>
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="student@example-edu.in" className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Interested Programme</label>
                  <select value={programmeId} onChange={(e) => setProgrammeId(Number(e.target.value))} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                    {programmes.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Lead Source</label>
                  <select value={source} onChange={(e) => setSource(e.target.value)} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                    {LEAD_SOURCES.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Academic Qualification</label>
                  <input value={qualification} onChange={(e) => setQualification(e.target.value)} required className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
                </div>
                {user.roleCode !== 'COUNSELLOR' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Assign Counsellor</label>
                    <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                      <option value="">Leave Unassigned</option>
                      {counsellors.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea value={notesSummary} onChange={(e) => setNotesSummary(e.target.value)} rows={2} placeholder="Enquiry context, scholarship interest, preferred callback time..." className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <label className="flex items-start gap-2.5 bg-emerald-50/70 border border-emerald-200 rounded-xl px-3.5 py-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={consentEmail}
                  onChange={(e) => setConsentEmail(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="text-xs text-emerald-900 leading-relaxed">
                  <strong>Send automated welcome email via Zoho Flow</strong>
                  <span className="block text-[11px] text-emerald-700">
                    Confirms student email opt-in. Sends only minimal fields (lead ID, name, email, programme, source) — never phone numbers or internal notes.
                  </span>
                </span>
              </label>
            </>
          )}

          {kind !== 'add_lead' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Student Lead</label>
              <select value={selectedLeadId} onChange={(e) => setSelectedLeadId(Number(e.target.value))} required className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                {leads.map((l) => (
                  <option key={l.id} value={l.id}>{l.leadCode} — {l.studentName} ({l.programmeCode})</option>
                ))}
              </select>
            </div>
          )}

          {kind === 'log_interaction' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Channel Adapter</label>
                  <select value={channel} onChange={(e) => setChannel(e.target.value)} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                    <option value="whatsapp">WhatsApp (Simulated)</option>
                    <option value="phone">Phone Call (Simulated)</option>
                    <option value="email">Email (Simulated)</option>
                    <option value="sms">SMS (Simulated)</option>
                    <option value="webchat">Website Chat (Simulated)</option>
                    <option value="video">Video Counselling (Simulated)</option>
                    <option value="walkin">Walk-in Enquiry</option>
                    <option value="website">Website Form</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Direction</label>
                  <select value={direction} onChange={(e) => setDirection(e.target.value as 'Incoming' | 'Outgoing')} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                    <option value="Incoming">Incoming (From Student)</option>
                    <option value="Outgoing">Outgoing (To Student)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Interaction Summary</label>
                <textarea value={summary} onChange={(e) => setSummary(e.target.value)} required rows={3} placeholder="e.g. Student asked about Pune hostel availability and merit scholarship deadline." className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input type="checkbox" checked={simFail} onChange={(e) => setSimFail(e.target.checked)} />
                Simulate failed delivery (to test retry queue in Communication Hub)
              </label>
            </>
          )}

          {kind === 'schedule_task' && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Task Title</label>
                <input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} required placeholder="e.g. Share scholarship breakup and follow up" className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select value={taskCategory} onChange={(e) => setTaskCategory(e.target.value)} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                    <option>First contact</option>
                    <option>Counselling follow-up</option>
                    <option>Fee clarification</option>
                    <option>Document collection</option>
                    <option>Application assistance</option>
                    <option>Admission confirmation</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                  <select value={taskPriority} onChange={(e) => setTaskPriority(e.target.value as 'High' | 'Medium' | 'Low')} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                    <option value="High">High</option>
                    <option value="Medium">Medium</option>
                    <option value="Low">Low</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Due Date & Time</label>
                <input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} required className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
            </>
          )}

          {kind === 'create_session' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Session Mode</label>
                  <select value={sessionMode} onChange={(e) => setSessionMode(e.target.value as 'Video' | 'In-Person' | 'Phone')} className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                    <option value="Video">Video Counselling</option>
                    <option value="In-Person">In-Person Campus Visit</option>
                    <option value="Phone">Phone Counselling</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Date & Time</label>
                  <input type="datetime-local" value={sessionAt} onChange={(e) => setSessionAt(e.target.value)} required className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Preparation Notes</label>
                <textarea value={sessionNotes} onChange={(e) => setSessionNotes(e.target.value)} rows={2} placeholder="Agenda: curriculum overview, fee schedule, hostel questions..." className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              </div>
            </>
          )}

          <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="px-5 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-lg cursor-pointer">
              {submitting ? 'Saving...' : 'Save & Continue'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
