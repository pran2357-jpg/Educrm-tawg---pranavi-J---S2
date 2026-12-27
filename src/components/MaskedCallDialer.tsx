import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Disc,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneOff,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

export interface ActiveMaskedCall {
  id: number;
  callCode: string;
  leadId: number;
  leadCode: string;
  studentName: string;
  collegeCallerId: string;
  destinationMasked: string;
  providerMode: string;
  status: 'Ringing' | 'Connected';
  startedAt: string;
}

interface PostCallReport {
  callCode: string;
  durationSec: number;
  recordingRef: string | null;
  recordingStatus: string;
  summary: string;
  tone: string;
  satisfactionLevel: 'High' | 'Medium' | 'Low' | 'Unknown';
  satisfactionScore: number;
  keyPoints: string[];
  nextAction: string;
  transcript: string;
  engineLabel: string;
  loggedTo: string[];
}

interface MaskedCallDialerProps {
  call: ActiveMaskedCall;
  onStatusChange: (status: 'Connected') => void;
  onClose: () => void;
  onEnded: (msg: string) => void;
  onError: (msg: string) => void;
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const CALL_OUTCOMES = [
  'Interested — Requested Fee Schedule',
  'Scheduled Counselling Session',
  'Asked to Call Back Later',
  'Parent Consultation Needed',
  'No Longer Interested',
  'Not Reachable / Voicemail',
];

export default function MaskedCallDialer({
  call,
  onStatusChange,
  onClose,
  onEnded,
  onError,
}: MaskedCallDialerProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const [muted, setMuted] = useState(false);
  const [phase, setPhase] = useState<'active' | 'wrapup' | 'summary'>('active');
  const [outcome, setOutcome] = useState(CALL_OUTCOMES[0]);
  const [notes, setNotes] = useState('');
  const [endStatus, setEndStatus] = useState<'Completed' | 'No Answer' | 'Busy' | 'Cancelled'>('Completed');
  const [saving, setSaving] = useState(false);
  const [report, setReport] = useState<PostCallReport | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);
  const autoConnectRef = useRef<number | null>(null);

  // Automatically simulate student picking up after 2.2 seconds in Simulated Masked Bridge mode
  useEffect(() => {
    if (call.status !== 'Ringing') return;
    autoConnectRef.current = window.setTimeout(async () => {
      try {
        await apiRequest(`/api/calls/${call.id}/state`, {
          method: 'PATCH',
          body: { status: 'Connected' },
        });
        onStatusChange('Connected');
      } catch {
        // leave ringing if cancelled
      }
    }, 2200);
    return () => {
      if (autoConnectRef.current) window.clearTimeout(autoConnectRef.current);
    };
  }, [call.id, call.status]);

  // Live call & auto-recording duration timer
  useEffect(() => {
    if (call.status !== 'Connected' || phase !== 'active') return;
    const t = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [call.status, phase]);

  const handleHangUp = (nextEnd: 'Completed' | 'No Answer' | 'Busy' | 'Cancelled' = 'Completed') => {
    if (autoConnectRef.current) window.clearTimeout(autoConnectRef.current);
    setEndStatus(call.status === 'Ringing' && nextEnd === 'Completed' ? 'Cancelled' : nextEnd);
    setPhase('wrapup');
  };

  const handleSaveWrapup = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ postCallReport?: PostCallReport }>(`/api/calls/${call.id}/state`, {
        method: 'PATCH',
        body: {
          status: endStatus,
          durationSec: endStatus === 'Completed' ? elapsedSec : 0,
          outcome: endStatus === 'Completed' ? outcome : endStatus,
          notes: notes.trim(),
        },
      });
      if (res.postCallReport) {
        setReport(res.postCallReport);
        setPhase('summary');
        onEnded(
          `Call ${call.callCode} recorded & summarised (${res.postCallReport.tone}, ${res.postCallReport.satisfactionLevel} satisfaction). Logged to ${res.postCallReport.loggedTo.join(', ')}.`
        );
      } else {
        onEnded(`Masked call ${call.callCode} logged (${endStatus}).`);
        onClose();
      }
    } catch (err: any) {
      onError(err.message || 'Failed to save call log.');
    } finally {
      setSaving(false);
    }
  };

  const satBarColor =
    report?.satisfactionLevel === 'High'
      ? 'bg-emerald-400'
      : report?.satisfactionLevel === 'Low'
        ? 'bg-rose-400'
        : 'bg-amber-400';

  const satTextColor =
    report?.satisfactionLevel === 'High'
      ? 'text-emerald-300'
      : report?.satisfactionLevel === 'Low'
        ? 'text-rose-300'
        : 'text-amber-300';

  return (
    <div className="fixed bottom-5 left-5 z-50 w-[370px] max-w-[calc(100vw-2.5rem)] max-h-[85vh] overflow-y-auto bg-slate-900 text-white border border-slate-700 rounded-2xl shadow-2xl">
      {/* Header */}
      <div className="px-4 py-3 bg-slate-800/90 border-b border-slate-700 flex items-center justify-between gap-2 sticky top-0 z-10">
        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>{call.providerMode}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] text-slate-400">{call.callCode}</span>
          {phase === 'summary' && (
            <button
              type="button"
              onClick={onClose}
              className="text-slate-400 hover:text-white cursor-pointer"
              aria-label="Close summary"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Double-masked Caller Identity Strip */}
      <div className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate">{call.studentName}</div>
            <div className="text-[11px] font-mono text-slate-400 mt-0.5">{call.leadCode}</div>
          </div>
          {call.status === 'Connected' && phase === 'active' && (
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-rose-300 bg-rose-500/15 border border-rose-400/30 px-2 py-1 rounded-md shrink-0">
              <Disc className="w-3 h-3 text-rose-400" />
              REC
            </div>
          )}
        </div>

        {phase !== 'summary' && (
          <div className="bg-slate-800/80 border border-slate-700/80 rounded-xl p-3 space-y-1.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Caller ID (Student Sees)</span>
              <span className="font-mono font-semibold text-emerald-300">{call.collegeCallerId}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Dialled (Masked)</span>
              <span className="font-mono text-slate-200">{call.destinationMasked}</span>
            </div>
            <div className="text-[10px] text-slate-400 pt-1 border-t border-slate-700/70">
              Personal counsellor &amp; raw student numbers stay hidden. Connected calls auto-record locally (simulated).
            </div>
          </div>
        )}

        {phase === 'active' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs px-1">
              <span className="flex items-center gap-1.5 text-slate-300">
                {call.status === 'Ringing' ? (
                  <>
                    <PhoneCall className="w-3.5 h-3.5 text-amber-400" /> Ringing college bridge...
                  </>
                ) : (
                  <>
                    <Phone className="w-3.5 h-3.5 text-emerald-400" /> Connected · Auto-recording
                  </>
                )}
              </span>
              <span className="font-mono text-sm font-bold text-white tabular-nums">
                {call.status === 'Connected' ? formatTimer(elapsedSec) : '00:00'}
              </span>
            </div>

            {call.status === 'Connected' && (
              <div className="bg-slate-800/60 border border-slate-700/60 rounded-xl px-3 py-2 flex items-center justify-between gap-3">
                <div className="flex items-end gap-1 h-4" aria-hidden="true">
                  {[45, 80, 55, 100, 65, 90, 50, 75, 40, 85].map((h, i) => (
                    <span
                      key={i}
                      className={`w-1 rounded-sm ${muted ? 'bg-slate-600' : 'bg-emerald-400/80'}`}
                      style={{ height: muted ? '25%' : `${h}%` }}
                    />
                  ))}
                </div>
                <span className="text-[10px] text-slate-400">
                  {muted ? 'Mic muted · Recording paused' : 'Local archive (simulated)'}
                </span>
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 text-xs font-medium py-2.5 rounded-xl border cursor-pointer transition-colors ${
                  muted
                    ? 'bg-amber-500/20 border-amber-400/50 text-amber-200'
                    : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                }`}
              >
                {muted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                {muted ? 'Unmute' : 'Mute'}
              </button>
              <button
                type="button"
                onClick={() => handleHangUp('Completed')}
                className="flex-1 inline-flex items-center justify-center gap-1.5 text-xs font-semibold py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white cursor-pointer"
              >
                <PhoneOff className="w-3.5 h-3.5" /> End Call
              </button>
            </div>

            {call.status === 'Ringing' && (
              <div className="flex gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => handleHangUp('No Answer')}
                  className="flex-1 text-slate-300 hover:text-white bg-slate-800/70 py-1.5 rounded-lg cursor-pointer"
                >
                  Mark No Answer
                </button>
                <button
                  type="button"
                  onClick={() => handleHangUp('Busy')}
                  className="flex-1 text-slate-300 hover:text-white bg-slate-800/70 py-1.5 rounded-lg cursor-pointer"
                >
                  Mark Busy
                </button>
              </div>
            )}
          </div>
        )}

        {phase === 'wrapup' && (
          <form onSubmit={handleSaveWrapup} className="space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-indigo-400" /> Finish &amp; Auto-Summarise
              </span>
              <span className="font-mono text-slate-400 tabular-nums">
                {endStatus} · {formatTimer(elapsedSec)}
              </span>
            </div>

            <p className="text-[11px] text-slate-400 leading-relaxed">
              Saving archives the simulated recording, runs local tone &amp; satisfaction analysis, and logs results to Timeline, AI Insights, Notes, Follow-up Tasks, and Audit Log.
            </p>

            {endStatus === 'Completed' && (
              <select
                value={outcome}
                onChange={(e) => setOutcome(e.target.value)}
                className="w-full text-xs bg-slate-800 border border-slate-700 text-white rounded-lg px-2.5 py-2"
              >
                {CALL_OUTCOMES.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            )}

            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="What did the student discuss? (e.g., fee structure, scholarship, happy to join, parent call needed)..."
              className="w-full text-xs bg-slate-800 border border-slate-700 text-white placeholder:text-slate-500 rounded-lg px-2.5 py-2 resize-none"
            />

            <button
              type="submit"
              disabled={saving}
              className="w-full bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold py-2.5 rounded-xl cursor-pointer disabled:opacity-60"
            >
              {saving ? 'Archiving & Generating Summary...' : 'Save Recording & Generate Summary'}
            </button>
          </form>
        )}

        {phase === 'summary' && report && (
          <div className="space-y-3 text-xs">
            <div className="bg-slate-800/80 border border-slate-700 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Disc className="w-3.5 h-3.5 text-rose-400" /> Recording
                </span>
                <span className="font-mono text-[11px] text-slate-200 truncate">
                  {report.recordingRef ? `${report.recordingRef} (${formatTimer(report.durationSec)})` : report.recordingStatus}
                </span>
              </div>
              <div className="text-[10px] text-slate-400">{report.recordingStatus}</div>
            </div>

            <div className="bg-slate-800/80 border border-slate-700 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[10px] text-slate-400">Detected Tone</div>
                  <div className="font-semibold text-white mt-0.5">{report.tone}</div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] text-slate-400">Satisfaction</div>
                  <div className={`font-semibold tabular-nums mt-0.5 ${satTextColor}`}>
                    {report.satisfactionLevel}
                    {report.satisfactionLevel !== 'Unknown' && ` (${report.satisfactionScore}/100)`}
                  </div>
                </div>
              </div>
              {report.satisfactionLevel !== 'Unknown' && (
                <div className="h-1.5 rounded-full bg-slate-700 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${satBarColor}`}
                    style={{ width: `${report.satisfactionScore}%` }}
                  />
                </div>
              )}
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-indigo-300 flex items-center gap-1">
                <Sparkles className="w-3.5 h-3.5" /> Auto-Generated Call Summary
              </div>
              <p className="text-slate-200 leading-relaxed">{report.summary}</p>
            </div>

            <div className="bg-slate-800/60 border border-slate-700/70 rounded-xl p-2.5 space-y-1">
              <div className="text-[10px] font-semibold text-slate-400">Recommended Next Action</div>
              <p className="text-slate-200">{report.nextAction}</p>
            </div>

            <div>
              <button
                type="button"
                onClick={() => setShowTranscript((v) => !v)}
                className="w-full flex items-center justify-between text-[11px] font-medium text-slate-300 hover:text-white bg-slate-800/70 border border-slate-700/70 rounded-lg px-3 py-2 cursor-pointer"
              >
                <span>Simulated Local Transcript</span>
                {showTranscript ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              {showTranscript && (
                <pre className="mt-1.5 text-[10px] leading-relaxed text-slate-300 bg-slate-950/70 border border-slate-800 rounded-lg p-2.5 whitespace-pre-wrap font-mono">
                  {report.transcript}
                </pre>
              )}
            </div>

            <div className="flex items-start gap-2 text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-400/25 rounded-xl px-3 py-2">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                Logged automatically to: <strong>{report.loggedTo.join(' · ')}</strong>
              </span>
            </div>

            <div className="text-[10px] text-slate-500 text-center">{report.engineLabel}</div>

            <button
              type="button"
              onClick={onClose}
              className="w-full bg-white text-slate-900 hover:bg-slate-100 text-xs font-semibold py-2.5 rounded-xl cursor-pointer"
            >
              Done &amp; Close
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
