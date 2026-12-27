import { useState } from 'react';
import { BookOpen, MessageSquare, Send, ShieldCheck, ThumbsDown, ThumbsUp, MinusCircle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { RagMessageResult } from '../types';

const SUGGESTED_QUESTIONS = [
  'What is the annual fee for B.Tech AI & Data Science?',
  'Do you offer merit scholarships for 92% in 12th boards?',
  'What are the hostel fees and room options?',
  'What is the eligibility for MBA admissions?',
  'What are the average placement packages from 2025?',
];

export default function RagAssistantWidget({ compact = false }: { compact?: boolean }) {
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<Array<RagMessageResult & { feedbackSent?: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [negDraftId, setNegDraftId] = useState<number | null>(null);
  const [negReason, setNegReason] = useState('Needs more specific detail');

  const ask = async (qText?: string) => {
    const query = (qText ?? question).trim();
    if (query.length < 3) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<RagMessageResult>('/api/rag/query', {
        method: 'POST',
        body: { question: query, sessionKey: 'web-assistant', consentCaptured: consent },
      });
      setMessages((prev) => [...prev, res]);
      setQuestion('');
    } catch (e: any) {
      setError(e.message || 'Unable to query knowledge base.');
    } finally {
      setLoading(false);
    }
  };

  const submitFeedback = async (convId: number, rating: 'Helpful' | 'Somewhat helpful' | 'Not helpful', reason?: string) => {
    try {
      await apiRequest('/api/rag/feedback', {
        method: 'POST',
        body: { conversationId: convId, rating, reason },
      });
      setMessages((prev) => prev.map((m) => (m.id === convId ? { ...m, feedbackSent: rating } : m)));
      setNegDraftId(null);
    } catch {
      // Quietly ignore
    }
  };

  return (
    <div className={`bg-white border border-slate-200 rounded-2xl flex flex-col ${compact ? 'h-[520px]' : 'h-[560px]'}`}>
      <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-indigo-600 shrink-0" />
            <h3 className="font-display text-sm font-semibold text-slate-900 truncate">
              Website Admission Assistant
            </h3>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Local RAG retrieval over verified institutional documents · Zero external PII sharing
          </p>
        </div>
        <span className="text-[11px] font-medium text-emerald-700 whitespace-nowrap shrink-0 flex items-center gap-1">
          <ShieldCheck className="w-3.5 h-3.5" />
          Verified Corpus
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {messages.length === 0 ? (
          <div className="space-y-4 py-4">
            <div className="text-center max-w-md mx-auto">
              <p className="text-sm font-medium text-slate-800">
                Ask anything about programmes, fees, scholarships, hostel, placements, or deadlines.
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Unsupported questions are flagged for human counsellor handover rather than guessed.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2 pt-2">
              {SUGGESTED_QUESTIONS.map((sq) => (
                <button
                  key={sq}
                  type="button"
                  onClick={() => ask(sq)}
                  className="text-left text-xs text-slate-700 bg-slate-50 hover:bg-indigo-50 hover:text-indigo-700 border border-slate-200 hover:border-indigo-200 rounded-lg px-3 py-2 transition-colors cursor-pointer"
                >
                  {sq}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className="space-y-2.5">
              <div className="flex justify-end">
                <div className="bg-indigo-600 text-white text-sm rounded-2xl rounded-tr-sm px-4 py-2.5 max-w-[82%]">
                  {m.question}
                </div>
              </div>
              <div className="flex justify-start">
                <div className="bg-slate-50 border border-slate-200 rounded-2xl rounded-tl-sm px-4 py-3 max-w-[90%] space-y-2.5">
                  <p className="text-sm text-slate-800 leading-relaxed">{m.answer}</p>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
                    <span>Confidence: {Math.round(m.confidence * 100)}%</span>
                    <span aria-hidden="true">·</span>
                    <span className={m.resolved ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                      {m.resolved ? 'Resolved from verified doc' : 'Escalated to counsellor handover'}
                    </span>
                  </div>
                  {m.sources.length > 0 && (
                    <div className="pt-2 border-t border-slate-200/80 space-y-1.5">
                      <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
                        <BookOpen className="w-3 h-3" /> Supporting institutional sources
                      </div>
                      {m.sources.map((src) => (
                        <div key={src.docCode} className="text-xs text-slate-600">
                          <span className="font-mono text-[11px] text-indigo-700">{src.docCode}</span>
                          {' · '}
                          <span className="font-medium text-slate-800">{src.title}</span>
                          {' — '}
                          <span className="text-slate-500">{src.category}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center gap-2 text-xs">
                    {m.feedbackSent ? (
                      <span className="text-slate-500">Feedback saved: {m.feedbackSent}</span>
                    ) : (
                      <>
                        <span className="text-slate-500">Was this helpful?</span>
                        <button
                          type="button"
                          onClick={() => submitFeedback(m.id, 'Helpful')}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-emerald-700 px-2 py-1 rounded hover:bg-emerald-50 cursor-pointer"
                        >
                          <ThumbsUp className="w-3.5 h-3.5" /> Helpful
                        </button>
                        <button
                          type="button"
                          onClick={() => setNegDraftId(m.id)}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-amber-700 px-2 py-1 rounded hover:bg-amber-50 cursor-pointer"
                        >
                          <MinusCircle className="w-3.5 h-3.5" /> Somewhat
                        </button>
                        <button
                          type="button"
                          onClick={() => setNegDraftId(m.id)}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-rose-700 px-2 py-1 rounded hover:bg-rose-50 cursor-pointer"
                        >
                          <ThumbsDown className="w-3.5 h-3.5" /> Not helpful
                        </button>
                      </>
                    )}
                  </div>

                  {negDraftId === m.id && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <select
                        value={negReason}
                        onChange={(e) => setNegReason(e.target.value)}
                        className="text-xs border border-slate-300 rounded-md px-2 py-1 bg-white text-slate-700"
                      >
                        <option>Needs more specific detail</option>
                        <option>Outdated or incomplete info</option>
                        <option>Wanted live counsellor answer</option>
                        <option>Did not understand question</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => submitFeedback(m.id, 'Not helpful', negReason)}
                        className="text-xs font-medium bg-slate-900 text-white px-2.5 py-1 rounded-md cursor-pointer"
                      >
                        Submit reason
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
        {loading && <p className="text-xs text-slate-500">Searching verified institutional handbook...</p>}
        {error && <p className="text-xs text-rose-600">{error}</p>}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
        className="p-4 border-t border-slate-100 space-y-2.5"
      >
        <label className="flex items-center gap-2 text-xs text-slate-500 cursor-pointer">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
            className="rounded border-slate-300 text-indigo-600"
          />
          Optional: I consent to counsellor handover if my question needs personal follow-up.
        </label>
        <div className="flex gap-2">
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about fees, scholarships, eligibility, hostel..."
            className="flex-1 text-sm border border-slate-200 rounded-xl px-3.5 py-2.5 focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
          />
          <button
            type="submit"
            disabled={loading || question.trim().length < 3}
            className="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-sm font-medium px-4 py-2.5 rounded-xl transition-colors cursor-pointer shrink-0"
          >
            <Send className="w-4 h-4" /> Ask
          </button>
        </div>
      </form>
    </div>
  );
}
