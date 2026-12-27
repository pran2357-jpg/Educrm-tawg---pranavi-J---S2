import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiRequest, formatDateTime } from '../lib/api';
import RagAssistantWidget from './RagAssistantWidget';

interface AiIntelligenceViewProps {
  onOpenProfile: (leadId: number) => void;
  refreshTick: number;
}

const COLORS = ['#dc2626', '#d97706', '#2563eb', '#16a34a'];

export default function AiIntelligenceView({ onOpenProfile, refreshTick }: AiIntelligenceViewProps) {
  const [tab, setTab] = useState<'rag' | 'scoring' | 'summaries' | 'security'>('rag');
  const [data, setData] = useState<any>(null);

  useEffect(() => {
    apiRequest('/api/ai/insights').then(setData).catch(() => {});
  }, [refreshTick]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">AI Intelligence</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Four independent institution-controlled modules. Sensitive student data never leaves the local node.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-xl shrink-0">
          {[
            { k: 'rag', l: 'RAG Assistant' },
            { k: 'scoring', l: 'Lead Scoring' },
            { k: 'summaries', l: 'Summaries' },
            { k: 'security', l: 'Anomaly Monitor' },
          ].map((item) => (
            <button
              key={item.k}
              type="button"
              onClick={() => setTab(item.k as any)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer whitespace-nowrap ${
                tab === item.k ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.l}
            </button>
          ))}
        </div>
      </div>

      {tab === 'rag' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            <RagAssistantWidget />
          </div>
          <div className="space-y-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <h2 className="font-display text-sm font-semibold text-slate-900">Chatbot Analytics</h2>
              {data?.chatbotAnalytics && (
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="bg-slate-50 rounded-xl p-3">
                    <div className="text-slate-500">Conversations</div>
                    <div className="font-display text-xl font-bold text-slate-900 tabular-nums mt-0.5">{data.chatbotAnalytics.totalConversations}</div>
                  </div>
                  <div className="bg-slate-50 rounded-xl p-3">
                    <div className="text-slate-500">Avg Confidence</div>
                    <div className="font-display text-xl font-bold text-indigo-700 tabular-nums mt-0.5">{data.chatbotAnalytics.avgConfidencePct || 0}%</div>
                  </div>
                  <div className="bg-slate-50 rounded-xl p-3">
                    <div className="text-slate-500">Resolved</div>
                    <div className="font-display text-xl font-bold text-emerald-700 tabular-nums mt-0.5">{data.chatbotAnalytics.resolved || 0}</div>
                  </div>
                  <div className="bg-slate-50 rounded-xl p-3">
                    <div className="text-slate-500">Handovers</div>
                    <div className="font-display text-xl font-bold text-amber-700 tabular-nums mt-0.5">{data.chatbotAnalytics.handovers || 0}</div>
                  </div>
                </div>
              )}
              <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs">
                <div className="font-medium text-slate-700">Verified Knowledge Base ({data?.kbDocs?.length || 0} docs)</div>
                {(data?.kbDocs || []).slice(0, 5).map((d: any) => (
                  <div key={d.id} className="text-slate-600 truncate">
                    <span className="font-mono text-indigo-700">{d.docCode}</span> · {d.title}
                  </div>
                ))}
              </div>
            </div>

            {data?.chatbotAnalytics?.recentNegFeedback?.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2">
                <h3 className="font-display text-sm font-semibold text-slate-900">Knowledge Gap Signals</h3>
                {data.chatbotAnalytics.recentNegFeedback.map((f: any, idx: number) => (
                  <div key={idx} className="text-xs text-slate-600 border-b border-slate-100 last:border-0 pb-2 last:pb-0">
                    <div className="font-medium text-slate-800">{f.question}</div>
                    <div className="text-rose-700 mt-0.5">{f.rating}: {f.reason || 'No reason specified'}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'scoring' && data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-2xl p-6">
            <h2 className="font-display text-sm font-semibold text-slate-900 mb-1">Lead Temperature Distribution</h2>
            <p className="text-xs text-slate-500 mb-4">Explainable behavioural scoring using zero sensitive personal attributes</p>
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={data.leadScoringSummary.temperatureBreakdown} dataKey="value" nameKey="name" innerRadius={58} outerRadius={92} paddingAngle={3}>
                    {data.leadScoringSummary.temperatureBreakdown.map((_: any, i: number) => (
                      <Cell key={i} fill={COLORS[i % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3">
            <h2 className="font-display text-sm font-semibold text-slate-900">Scoring Governance & Fairness Rules</h2>
            <ul className="text-sm text-slate-600 space-y-2.5 list-disc pl-5">
              <li>Uses only explicit engagement signals: programme interest, incoming messages, counselling attendance, application progress, and response recency.</li>
              <li>Excludes protected or sensitive personal attributes (caste, religion, gender, income, family background).</li>
              <li>Every student profile displays point-by-point reasons and supports human counsellor override with audit logging.</li>
              <li>Does not trigger automated aggressive marketing sequences.</li>
            </ul>
          </div>
        </div>
      )}

      {tab === 'summaries' && data && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100">
            <h2 className="font-display text-sm font-semibold text-slate-900">Generated Conversation & Handover Summaries</h2>
            <p className="text-xs text-slate-500 mt-0.5">All AI summaries are clearly labelled and require human review before approval.</p>
          </div>
          <div className="divide-y divide-slate-100">
            {data.recentSummaries.length === 0 ? (
              <div className="p-8 text-sm text-slate-500 text-center">No summaries generated yet. Open any student profile → AI Insights or reassign a lead.</div>
            ) : (
              data.recentSummaries.map((sm: any) => (
                <div key={sm.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <button type="button" onClick={() => onOpenProfile(sm.leadId)} className="font-semibold text-sm text-slate-900 hover:text-indigo-700 cursor-pointer">
                      {sm.studentName}
                    </button>
                    <span className="font-mono text-slate-400 ml-2">{sm.leadCode}</span>
                    <div className="text-slate-500 mt-0.5">Trigger: {sm.triggerType} · Status: {sm.status} · By {sm.generatedByName || 'System'}</div>
                  </div>
                  <span className="text-slate-400 tabular-nums">{formatDateTime(sm.createdAt)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'security' && data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-2xl p-6">
            <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">Anomaly Risk Scores</h2>
            <div className="h-[260px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.anomalies.slice(0, 6)} margin={{ left: -12 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="eventType" tick={{ fontSize: 10 }} tickFormatter={(v) => String(v).slice(0, 12)} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar dataKey="riskScore" name="Risk Score" fill="#e11d48" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-3 overflow-y-auto max-h-[340px]">
            <h2 className="font-display text-sm font-semibold text-slate-900">Flagged Events & Policy Pairing</h2>
            {data.anomalies.map((an: any) => (
              <div key={an.id} className="border-b border-slate-100 pb-3 last:border-0 text-xs space-y-1">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold text-slate-900">{an.eventType.replace(/_/g, ' ')}</span>
                  <span className="font-mono font-semibold text-rose-700 tabular-nums">{an.riskScore}/100 ({an.severity})</span>
                </div>
                <p className="text-slate-600">{an.details}</p>
                <p className="text-indigo-700">Recommended: {an.recommendedAction}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
