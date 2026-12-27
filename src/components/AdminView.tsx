import { useEffect, useState } from 'react';
import { BookPlus, Play, Trash2 } from 'lucide-react';
import { apiRequest, formatInr } from '../lib/api';
import type { AuthUser } from '../types';

interface AdminViewProps {
  user: AuthUser;
  onOpenProfile: (leadId: number) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
  onRefreshGlobal: () => void;
}

export default function AdminView({ user, onOpenProfile, onNotify, onRefreshGlobal }: AdminViewProps) {
  const [data, setData] = useState<any>(null);
  const [tab, setTab] = useState<'kb' | 'programmes' | 'users' | 'adapters' | 'demo'>('kb');
  const [runningDemo, setRunningDemo] = useState(false);

  // Add KB doc
  const [docCode, setDocCode] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docCat, setDocCat] = useState('FAQ');
  const [docContent, setDocContent] = useState('');

  const load = () => {
    apiRequest('/api/admin/overview').then(setData).catch(() => {});
  };

  useEffect(() => {
    load();
  }, []);

  const canManage = ['MANAGER', 'SECURITY_ADMIN'].includes(user.roleCode);

  const handleAddKb = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/kb', {
        method: 'POST',
        body: { docCode, title: docTitle, category: docCat, content: docContent },
      });
      setDocCode('');
      setDocTitle('');
      setDocContent('');
      onNotify('Verified knowledge-base document published for local RAG assistant.');
      load();
    } catch (err: any) {
      onNotify(err.message, 'error');
    }
  };

  const handleDeleteKb = async (id: number) => {
    try {
      await apiRequest(`/api/admin/kb/${id}`, { method: 'DELETE' });
      onNotify('Knowledge-base document removed.');
      load();
    } catch (err: any) {
      onNotify(err.message, 'error');
    }
  };

  const runDemoScenario = async () => {
    setRunningDemo(true);
    try {
      const res = await apiRequest<{ leadId: number; leadCode: string; studentName: string }>('/api/demo/trigger-scenario', {
        method: 'POST',
      });
      onRefreshGlobal();
      onNotify(`End-to-end demo scenario complete: ${res.leadCode} (${res.studentName}) created with WhatsApp event, completed counselling, AI summary, and blocked rogue device alert.`);
      if (user.roleCode !== 'COUNSELLOR') {
        onOpenProfile(res.leadId);
      }
    } catch (e: any) {
      onNotify(e.message, 'error');
    } finally {
      setRunningDemo(false);
    }
  };

  if (!data) return <div className="p-8 text-sm text-slate-500">Loading administration settings...</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Administration</h1>
          <p className="text-sm text-slate-500 mt-0.5">Manage users, roles, teams, programmes, verified RAG knowledge base, gateway adapters, and end-to-end demo scenarios.</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-fit">
        {[
          { k: 'kb', l: 'Knowledge Base' },
          { k: 'programmes', l: 'Programmes' },
          { k: 'users', l: 'Users & Roles' },
          { k: 'adapters', l: 'Gateways' },
          { k: 'demo', l: 'Demo Scenario' },
        ].map((t) => (
          <button
            key={t.k}
            type="button"
            onClick={() => setTab(t.k as any)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap ${
              tab === t.k ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.l}
          </button>
        ))}
      </div>

      {tab === 'kb' && (
        <div className="space-y-4">
          {canManage && (
            <form onSubmit={handleAddKb} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <div className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <BookPlus className="w-4 h-4 text-indigo-600" /> Publish Verified Institutional Document (Live RAG Source)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input value={docCode} onChange={(e) => setDocCode(e.target.value)} required placeholder="Code (e.g. KB-EXAM-26)" className="text-sm font-mono border border-slate-200 rounded-lg px-3 py-2" />
                <input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} required placeholder="Document title" className="text-sm border border-slate-200 rounded-lg px-3 py-2" />
                <select value={docCat} onChange={(e) => setDocCat(e.target.value)} className="text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white">
                  <option>Fees</option><option>Scholarships</option><option>Hostel</option><option>Eligibility</option><option>Placements</option><option>Calendar</option><option>FAQ</option>
                </select>
              </div>
              <textarea value={docContent} onChange={(e) => setDocContent(e.target.value)} required rows={3} placeholder="Enter verified institutional policy text (indexed immediately by local TF-IDF RAG assistant)..." className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2" />
              <button type="submit" className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-4 py-2 rounded-lg cursor-pointer">
                Publish to Knowledge Base
              </button>
            </form>
          )}
          <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100">
            {data.kbDocs.map((d: any) => (
              <div key={d.id} className="p-5 flex items-start justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="text-xs text-slate-500">
                    <span className="font-mono font-semibold text-indigo-700">{d.docCode}</span> · {d.category} · Version {d.version}
                  </div>
                  <div className="font-display text-sm font-semibold text-slate-900">{d.title}</div>
                  <p className="text-xs text-slate-600 line-clamp-2">{d.content}</p>
                </div>
                {canManage && (
                  <button type="button" onClick={() => handleDeleteKb(d.id)} className="p-2 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer" title="Delete document">
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'programmes' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="text-left font-medium px-5 py-3">Code</th>
                <th className="text-left font-medium px-4 py-3">Programme</th>
                <th className="text-left font-medium px-4 py-3">Campus</th>
                <th className="text-right font-medium px-4 py-3">Intake</th>
                <th className="text-right font-medium px-5 py-3">Annual Fee</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {data.programmes.map((p: any) => (
                <tr key={p.id}>
                  <td className="px-5 py-3 font-mono font-semibold text-indigo-700">{p.code}</td>
                  <td className="px-4 py-3"><div className="font-medium text-slate-900">{p.name}</div><div className="text-slate-400">{p.eligibility}</div></td>
                  <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{p.campus}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums">{p.intakeSeats}</td>
                  <td className="px-5 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">{formatInr(p.annualFeeInr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'users' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="text-left font-medium px-5 py-3">Name / Title</th>
                <th className="text-left font-medium px-4 py-3">Email</th>
                <th className="text-left font-medium px-4 py-3">Role</th>
                <th className="text-left font-medium px-4 py-3">Team</th>
                <th className="text-right font-medium px-5 py-3">MFA</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {data.users.map((u: any) => (
                <tr key={u.id}>
                  <td className="px-5 py-3"><div className="font-medium text-slate-900">{u.name}</div><div className="text-slate-400">{u.title}</div></td>
                  <td className="px-4 py-3 font-mono text-slate-600">{u.email}</td>
                  <td className="px-4 py-3 font-medium text-indigo-700">{u.roleLabel}</td>
                  <td className="px-4 py-3 text-slate-600">{u.teamName || 'Institution-wide'}</td>
                  <td className="px-5 py-3 text-right text-emerald-700 font-medium">{u.mfaEnabled ? 'Required' : 'Off'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'adapters' && (
        <div className="bg-white border border-slate-200 rounded-2xl divide-y divide-slate-100">
          {data.adapters.map((a: any) => (
            <div key={a.channel} className="px-5 py-3.5 flex items-center justify-between text-sm">
              <div>
                <div className="font-medium text-slate-900">{a.label}</div>
                <div className="text-xs text-slate-500 font-mono">channel: {a.channel} · {a.mode} mode · {a.status}</div>
              </div>
              <div className="font-mono text-xs text-slate-700 tabular-nums">{a.totalEvents} events</div>
            </div>
          ))}
        </div>
      )}

      {tab === 'demo' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <h2 className="font-display text-base font-semibold text-slate-900">End-to-End Hackathon Demonstration Scenario</h2>
          <p className="text-sm text-slate-600 max-w-2xl">
            Click below to run the complete synthetic admissions lifecycle against the live SQLite database: website enquiry capture → lead allocation to Priya Sharma → simulated WhatsApp reply → explainable AI Hot classification → completed video counselling session → structured conversation summary → application started → rogue device access attempt blocked and recorded in the Security Centre.
          </p>
          <button
            type="button"
            disabled={runningDemo}
            onClick={runDemoScenario}
            className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-semibold px-5 py-2.5 rounded-xl cursor-pointer"
          >
            <Play className="w-4 h-4" /> {runningDemo ? 'Running Scenario...' : 'Run End-to-End Demo Scenario'}
          </button>
        </div>
      )}
    </div>
  );
}
