/**
 * Local Institution-Controlled AI Engines (Zero External API Leakage of Student PII)
 * - Explainable Lead Scoring (weighted behavioural rules, no sensitive personal attributes)
 * - Local TF-IDF + Cosine Retrieval-Augmented Generation (RAG) over verified handbook documents
 * - Structured Conversation & Handover Summarisation (extractive + templated synthesis)
 * - Statistical Anomaly Detection (z-score / frequency thresholds paired with deterministic policy rules)
 */

export interface LeadScoreInput {
  stage: string;
  interactionCount: number;
  incomingCount: number;
  hasCounsellingCompleted: boolean;
  hasCounsellingScheduled: boolean;
  hasApplicationStarted: boolean;
  daysSinceLastInteraction: number;
  unansweredIncoming: number;
  explicitProgrammeInterest: boolean;
}

export interface LeadScoreResult {
  temperature: 'Hot' | 'Warm' | 'Cold';
  engagementScore: number;
  reasons: string[];
  recommendedAction: string;
  modelLabel: string;
}

export function computeExplainableLeadScore(input: LeadScoreInput): LeadScoreResult {
  let score = 20;
  const reasons: string[] = [];

  if (input.explicitProgrammeInterest) {
    score += 12;
    reasons.push('Explicit programme interest recorded during enquiry (+12)');
  }

  if (input.hasApplicationStarted) {
    score += 24;
    reasons.push('Application journey already initiated (+24)');
  } else if (input.hasCounsellingCompleted) {
    score += 18;
    reasons.push('Completed academic counselling session (+18)');
  } else if (input.hasCounsellingScheduled) {
    score += 12;
    reasons.push('Counselling session scheduled (+12)');
  }

  const stageBoostMap: Record<string, number> = {
    'Enrolled': 25,
    'Fee Payment Pending': 22,
    'Offer / Admission Decision': 20,
    'Application Under Review': 16,
    'Application Submitted': 15,
    'Documents Pending': 10,
    'Qualified': 9,
    'Contacted': 4,
    'Lost / Deferred / Nurture': -20,
  };
  const stageBoost = stageBoostMap[input.stage] ?? 0;
  if (stageBoost > 0) {
    score += stageBoost;
    reasons.push(`Current pipeline progression: ${input.stage} (+${stageBoost})`);
  } else if (stageBoost < 0) {
    score += stageBoost;
    reasons.push(`Lead currently marked ${input.stage} (${stageBoost})`);
  }

  if (input.incomingCount >= 2) {
    const pts = Math.min(14, input.incomingCount * 4);
    score += pts;
    reasons.push(`Two-way engagement: ${input.incomingCount} incoming student interactions (+${pts})`);
  } else if (input.incomingCount === 1) {
    score += 5;
    reasons.push('Single incoming student enquiry captured (+5)');
  }

  if (input.daysSinceLastInteraction <= 2) {
    score += 12;
    reasons.push('Recent interaction within the last 48 hours (+12)');
  } else if (input.daysSinceLastInteraction <= 7) {
    score += 6;
    reasons.push('Active interaction within the past 7 days (+6)');
  } else if (input.daysSinceLastInteraction > 14) {
    score -= 12;
    reasons.push(`No interaction recorded for ${input.daysSinceLastInteraction} days (-12)`);
  }

  if (input.unansweredIncoming > 0) {
    score += 6;
    reasons.push(`${input.unansweredIncoming} unanswered student query awaiting counsellor response (+6 urgency)`);
  }

  const bounded = Math.max(5, Math.min(99, Math.round(score)));
  let temperature: 'Hot' | 'Warm' | 'Cold' = 'Cold';
  if (input.stage === 'Lost / Deferred / Nurture') {
    temperature = 'Cold';
  } else if (bounded >= 68) {
    temperature = 'Hot';
  } else if (bounded >= 42) {
    temperature = 'Warm';
  }

  let recommendedAction = 'Schedule an introductory call and confirm programme preferences.';
  if (input.unansweredIncoming > 0) {
    recommendedAction = 'Reply to the unanswered student query today to preserve response SLA.';
  } else if (input.stage === 'Fee Payment Pending') {
    recommendedAction = 'Confirm scholarship adjustment and share fee payment portal deadline.';
  } else if (input.stage === 'Documents Pending') {
    recommendedAction = 'Send checklist reminder for pending academic marksheets and ID proof.';
  } else if (input.stage === 'Counselling Completed') {
    recommendedAction = 'Share application portal instructions and fee breakup summary.';
  } else if (temperature === 'Hot') {
    recommendedAction = 'Prioritise same-day counsellor follow-up and lock next admission milestone.';
  } else if (temperature === 'Warm') {
    recommendedAction = 'Offer a 15-minute video counselling slot and send verified brochure.';
  } else if (input.daysSinceLastInteraction > 14) {
    recommendedAction = 'Send a low-pressure check-in email or move to nurture cadence.';
  }

  return {
    temperature,
    engagementScore: bounded,
    reasons: reasons.slice(0, 5),
    recommendedAction,
    modelLabel: 'Local Explainable Scorer (Behavioural Rules, Zero PII External Transfer)',
  };
}

const STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'for', 'to', 'of', 'in', 'with',
  'what', 'how', 'can', 'i', 'my', 'do', 'does', 'are', 'about', 'me', 'tell', 'please', 'any',
  'will', 'be', 'by', 'from', 'it', 'that', 'this', 'have', 'has', 'we', 'our', 'you', 'your',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9₹%.\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

export interface RagDocInput {
  docCode: string;
  title: string;
  category: string;
  content: string;
}

export interface RagAnswerResult {
  answer: string;
  confidence: number;
  sources: Array<{ docCode: string; title: string; category: string; snippet: string }>;
  resolved: boolean;
  escalated: boolean;
}

export function runLocalRagQuery(question: string, docs: RagDocInput[]): RagAnswerResult {
  const qTokens = tokenize(question);
  if (qTokens.length === 0 || docs.length === 0) {
    return {
      answer: 'I could not locate a matching verified policy in the institutional knowledge base. Please rephrase your question or escalate to an admissions counsellor.',
      confidence: 0.15,
      sources: [],
      resolved: false,
      escalated: true,
    };
  }

  // Build chunk corpus (split documents by paragraph/sentence groups)
  const chunks: Array<{ doc: RagDocInput; text: string; tokens: string[] }> = [];
  for (const doc of docs) {
    const paragraphs = doc.content
      .split(/\n{2,}|\n/)
      .map((p) => p.trim())
      .filter((p) => p.length > 20);
    if (paragraphs.length === 0) {
      chunks.push({ doc, text: doc.content, tokens: tokenize(`${doc.title} ${doc.category} ${doc.content}`) });
    } else {
      for (const p of paragraphs) {
        chunks.push({
          doc,
          text: p,
          tokens: tokenize(`${doc.title} ${doc.category} ${p}`),
        });
      }
    }
  }

  // Compute IDF across chunks
  const df = new Map<string, number>();
  for (const ch of chunks) {
    const seen = new Set(ch.tokens);
    for (const t of seen) df.set(t, (df.get(t) || 0) + 1);
  }
  const N = chunks.length;

  // Score each chunk with TF-IDF cosine + phrase bonus
  const qLower = question.toLowerCase();
  const scored = chunks.map((ch) => {
    const tf = new Map<string, number>();
    for (const t of ch.tokens) tf.set(t, (tf.get(t) || 0) + 1);

    let dot = 0;
    let qNorm = 0;
    let dNorm = 0;
    const matchedTerms = new Set<string>();

    const qTf = new Map<string, number>();
    for (const t of qTokens) qTf.set(t, (qTf.get(t) || 0) + 1);

    for (const [term, qCount] of qTf.entries()) {
      const idf = Math.log((N + 1) / ((df.get(term) || 0) + 1)) + 1;
      const qw = qCount * idf;
      qNorm += qw * qw;
      const dCount = tf.get(term) || 0;
      if (dCount > 0) {
        matchedTerms.add(term);
        dot += qw * (dCount * idf);
      }
    }
    for (const [term, dCount] of tf.entries()) {
      const idf = Math.log((N + 1) / ((df.get(term) || 0) + 1)) + 1;
      const dw = dCount * idf;
      dNorm += dw * dw;
    }

    const cosine = qNorm > 0 && dNorm > 0 ? dot / (Math.sqrt(qNorm) * Math.sqrt(dNorm)) : 0;
    const titleHit = tokenize(ch.doc.title).some((t) => qTokens.includes(t)) ? 0.14 : 0;
    const catHit = tokenize(ch.doc.category).some((t) => qTokens.includes(t)) ? 0.12 : 0;
    const exactMatchBonus = qLower.length > 5 && ch.text.toLowerCase().includes(qLower.slice(0, 12)) ? 0.1 : 0;
    const coverageBonus = matchedTerms.size / Math.max(1, qTokens.length) * 0.25;
    const rawScore = cosine + titleHit + catHit + exactMatchBonus + coverageBonus;
    return { ch, score: Math.min(0.98, rawScore), matchedCount: matchedTerms.size };
  });

  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter((s) => s.score >= 0.22 && s.matchedCount >= 1).slice(0, 3);

  if (top.length === 0) {
    return {
      answer:
        'Verified institutional documents do not contain a confident answer for that query. To avoid unsupported claims, this query has been flagged for human counsellor handover.',
      confidence: Number((scored[0]?.score || 0.12).toFixed(2)),
      sources: [],
      resolved: false,
      escalated: true,
    };
  }

  const bestScore = top[0].score;
  const confidence = Number(Math.min(0.96, Math.max(0.35, bestScore + 0.14)).toFixed(2));
  const uniqueSources: Array<{ docCode: string; title: string; category: string; snippet: string }> = [];
  const seenDocs = new Set<string>();
  for (const item of top) {
    if (!seenDocs.has(item.ch.doc.docCode)) {
      seenDocs.add(item.ch.doc.docCode);
      uniqueSources.push({
        docCode: item.ch.doc.docCode,
        title: item.ch.doc.title,
        category: item.ch.doc.category,
        snippet: item.ch.text.slice(0, 220),
      });
    }
  }

  const answerLines = top.map((t) => t.ch.text).slice(0, 2);
  const resolved = confidence >= 0.45;
  const answer = resolved
    ? `${answerLines.join(' ')} (Retrieved from verified institutional document${uniqueSources.length > 1 ? 's' : ''}: ${uniqueSources.map((s) => s.title).join(', ')}.)`
    : `Here is the closest verified reference I found, though confidence is moderate: ${answerLines[0]} I recommend confirming specific details with an admissions counsellor.`;

  return {
    answer,
    confidence,
    sources: uniqueSources,
    resolved,
    escalated: !resolved,
  };
}

export interface SummaryInput {
  studentName: string;
  programmeName: string;
  stage: string;
  temperature: string;
  city: string;
  qualification: string;
  nextFollowUpAt: string | null;
  interactions: Array<{
    channel: string;
    direction: string;
    summary: string;
    createdAt: string;
  }>;
  sessions: Array<{
    mode: string;
    status: string;
    outcome: string | null;
    notes: string | null;
    scheduledAt: string;
  }>;
  notes: Array<{ content: string; createdAt: string }>;
  pendingTasks: Array<{ title: string; category: string; dueAt: string }>;
}

export function buildStructuredSummary(input: SummaryInput) {
  const incomingMsgs = input.interactions.filter((i) => i.direction === 'Incoming');
  const outgoingMsgs = input.interactions.filter((i) => i.direction === 'Outgoing');

  const concernKeywords = ['fee', 'scholarship', 'hostel', 'placement', 'loan', 'eligibility', 'deadline', 'cutoff', 'campus', 'emi', 'document'];
  const questionsRaised: string[] = [];
  const studentConcerns: string[] = [];
  const informationShared: string[] = [];

  for (const m of incomingMsgs) {
    if (m.summary.includes('?') || /asked|enquir|clarif|query/i.test(m.summary)) {
      questionsRaised.push(`[${m.channel.toUpperCase()}] ${m.summary}`);
    }
    const lower = m.summary.toLowerCase();
    for (const kw of concernKeywords) {
      if (lower.includes(kw) && !studentConcerns.some((c) => c.toLowerCase().includes(kw))) {
        studentConcerns.push(`Mentioned ${kw} in ${m.channel} interaction`);
      }
    }
  }

  for (const m of outgoingMsgs.slice(0, 4)) {
    informationShared.push(`[${m.channel.toUpperCase()}] ${m.summary}`);
  }

  const lastIncoming = incomingMsgs[0];
  const lastOutgoing = outgoingMsgs[0];
  const pendingQueries: string[] = [];
  if (lastIncoming && (!lastOutgoing || new Date(lastIncoming.createdAt) > new Date(lastOutgoing.createdAt))) {
    pendingQueries.push(`Unanswered ${lastIncoming.channel} query: "${lastIncoming.summary}"`);
  }
  for (const task of input.pendingTasks.slice(0, 3)) {
    pendingQueries.push(`Pending task (${task.category}): ${task.title}`);
  }

  const promisesMade: string[] = [];
  for (const n of input.notes) {
    if (/promi|send|share|call back|confirm|follow/i.test(n.content)) {
      promisesMade.push(n.content);
    }
  }
  for (const s of input.sessions.filter((s) => s.status === 'Completed' && s.outcome)) {
    promisesMade.push(`Counselling (${s.mode}): ${s.outcome}`);
  }

  const interests = [
    input.programmeName,
    `${input.qualification} pathway`,
    `Preferred city/region: ${input.city}`,
  ];

  const prevConvoText = input.interactions.length > 0
    ? `${input.interactions.length} recorded interactions (${incomingMsgs.length} incoming, ${outgoingMsgs.length} outgoing) across ${Array.from(new Set(input.interactions.map((i) => i.channel))).join(', ')}. Latest status: ${input.stage} (${input.temperature} lead).`
    : `No prior communication events recorded yet. Lead currently at ${input.stage} stage.`;

  const nextSteps: string[] = [];
  if (pendingQueries.length > 0) {
    nextSteps.push('Address pending student questions before initiating new pitch.');
  }
  if (input.pendingTasks.length > 0) {
    nextSteps.push(`Complete "${input.pendingTasks[0].title}" by ${new Date(input.pendingTasks[0].dueAt).toLocaleDateString('en-IN')}.`);
  }
  if (input.stage === 'Counselling Completed' || input.stage === 'Qualified') {
    nextSteps.push('Walk student through application submission and document upload checklist.');
  } else if (input.stage === 'Documents Pending') {
    nextSteps.push('Verify pending marksheets and confirm scholarship eligibility criteria.');
  } else {
    nextSteps.push('Confirm preferred counselling slot and share verified programme brochure.');
  }

  return {
    studentInterests: interests,
    programmePreference: `${input.programmeName} (${input.stage})`,
    previousConversations: prevConvoText,
    questionsRaised: questionsRaised.length > 0 ? questionsRaised.slice(0, 4) : ['No open questions detected in interaction transcripts.'],
    studentConcerns: studentConcerns.length > 0 ? studentConcerns.slice(0, 4) : ['No specific fee, hostel, or eligibility objections flagged yet.'],
    informationShared: informationShared.length > 0 ? informationShared.slice(0, 4) : ['No outgoing brochures or fee emails logged yet.'],
    pendingQueries: pendingQueries.length > 0 ? pendingQueries.slice(0, 4) : ['No unresolved queries detected.'],
    promisesMade: promisesMade.length > 0 ? promisesMade.slice(0, 3) : ['Verify any verbal commitments during next counsellor call.'],
    nextSteps,
    suggestedFollowUp: input.nextFollowUpAt
      ? `Scheduled for ${new Date(input.nextFollowUpAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`
      : 'Recommend scheduling within 24 hours.',
    modelNote: 'Local extractive synthesis generated inside institution boundary — human review required before action.',
  };
}

export interface AnomalyMetrics {
  recentProfileViewsIn10Min: number;
  recentFailedLoginsIn15Min: number;
  exportAttemptsIn1Hour: number;
  isUnusualHour: boolean;
  isUnregisteredDevice: boolean;
  isUnauthorisedNetwork: boolean;
}

export function computeAnomalyRiskScore(m: AnomalyMetrics): {
  riskScore: number;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  reasons: string[];
} {
  let score = 0;
  const reasons: string[] = [];

  if (m.isUnregisteredDevice) {
    score += 48;
    reasons.push('Unregistered or revoked device attempted API access (+48)');
  }
  if (m.isUnauthorisedNetwork) {
    score += 42;
    reasons.push('Request originated outside approved campus CIDR ranges (+42)');
  }
  if (m.exportAttemptsIn1Hour > 0) {
    score += 36;
    reasons.push(`Restricted bulk export attempt detected (${m.exportAttemptsIn1Hour}/hr) (+36)`);
  }
  if (m.recentFailedLoginsIn15Min >= 3) {
    score += Math.min(35, m.recentFailedLoginsIn15Min * 10);
    reasons.push(`Repeated failed logins (${m.recentFailedLoginsIn15Min} in 15 min)`);
  }
  if (m.recentProfileViewsIn10Min >= 15) {
    score += Math.min(35, Math.round((m.recentProfileViewsIn10Min - 10) * 2.5));
    reasons.push(`High-frequency student record viewing spike (${m.recentProfileViewsIn10Min} in 10 min)`);
  }
  if (m.isUnusualHour) {
    score += 14;
    reasons.push('Access outside standard institutional admissions hours (+14)');
  }

  const riskScore = Math.min(100, Math.max(0, score));
  let severity: 'Critical' | 'High' | 'Medium' | 'Low' = 'Low';
  if (riskScore >= 75) severity = 'Critical';
  else if (riskScore >= 50) severity = 'High';
  else if (riskScore >= 25) severity = 'Medium';

  return { riskScore, severity, reasons };
}

export interface MaskedCallAnalysisInput {
  callCode: string;
  studentName: string;
  programmeName: string;
  collegeCallerId: string;
  status: 'Completed' | 'No Answer' | 'Busy' | 'Failed' | 'Cancelled';
  durationSec: number;
  outcome: string;
  notes: string;
}

export interface MaskedCallAnalysisResult {
  recordingStatus: 'Archived (Simulated)' | 'Not Recorded';
  summary: string;
  tone: string;
  satisfactionLevel: 'High' | 'Medium' | 'Low' | 'Unknown';
  satisfactionScore: number;
  keyPoints: string[];
  nextAction: string;
  transcript: string;
  engineLabel: string;
}

export function analyzeMaskedCall(input: MaskedCallAnalysisInput): MaskedCallAnalysisResult {
  const combined = `${input.outcome} ${input.notes}`.toLowerCase();
  const mins = Math.floor(input.durationSec / 60);
  const secs = input.durationSec % 60;
  const durLabel = `${mins}m ${String(secs).padStart(2, '0')}s`;

  if (input.status !== 'Completed') {
    return {
      recordingStatus: 'Not Recorded',
      summary: `Masked outbound call ${input.callCode} via ${input.collegeCallerId} ended with status "${input.status}". No connected audio was archived.${input.notes ? ` Counsellor note: ${input.notes}` : ''}`,
      tone: 'Unreached / Pending',
      satisfactionLevel: 'Unknown',
      satisfactionScore: 0,
      keyPoints: [`Call status: ${input.status}`],
      nextAction: 'Schedule a retry call during preferred hours or send a consented WhatsApp/SMS follow-up.',
      transcript: `[${input.callCode}] Call did not connect (${input.status}). No transcript generated.`,
      engineLabel: 'Local deterministic call analytics (zero external PII transfer)',
    };
  }

  let score = 68;
  if (input.durationSec >= 120) score += 8;
  if (input.durationSec >= 240) score += 6;

  const positiveHints = ['interested', 'confirm', 'happy', 'excited', 'great', 'ready', 'approved', 'scheduled', 'enrolled', 'yes', 'good', 'satisfied', 'thank', 'eager', 'visit', 'apply', 'fee schedule'];
  const negativeHints = ['not interested', 'no longer', 'declined', 'expensive', 'high fee', 'too costly', 'frustrated', 'angry', 'upset', 'bad', 'cancel', 'withdraw', 'delay', 'unsure', 'complaint', 'issue'];
  const neutralHints = ['parent', 'later', 'call back', 'callback', 'busy', 'think', 'compare', 'hostel', 'scholarship', 'loan', 'placement', 'document'];

  for (const w of positiveHints) if (combined.includes(w)) score += 6;
  for (const w of negativeHints) if (combined.includes(w)) score -= 18;

  score = Math.max(18, Math.min(98, score));

  let satisfactionLevel: 'High' | 'Medium' | 'Low' = 'Medium';
  let tone = 'Neutral / Informational';
  if (score >= 78) {
    satisfactionLevel = 'High';
    tone = combined.includes('scheduled') || combined.includes('ready') || combined.includes('excited')
      ? 'Enthusiastic & Engaged'
      : 'Positive & Receptive';
  } else if (score <= 48) {
    satisfactionLevel = 'Low';
    tone = combined.includes('expensive') || combined.includes('fee')
      ? 'Hesitant / Fee-Sensitive'
      : 'Uninterested / Declining';
  } else if (combined.includes('parent') || combined.includes('think') || combined.includes('compare')) {
    tone = 'Cautious / Seeking Clarity';
  } else if (combined.includes('call back') || combined.includes('later')) {
    tone = 'Polite / Follow-up Pending';
  }

  const keyPoints: string[] = [`Programme discussed: ${input.programmeName}`];
  if (combined.includes('fee') || combined.includes('tuition') || combined.includes('cost')) keyPoints.push('Fee structure & payment plan');
  if (combined.includes('scholarship') || combined.includes('grant') || combined.includes('discount')) keyPoints.push('Scholarship eligibility criteria');
  if (combined.includes('hostel') || combined.includes('campus') || combined.includes('accommodation')) keyPoints.push('Hostel & campus facilities');
  if (combined.includes('placement') || combined.includes('package') || combined.includes('career')) keyPoints.push('Placement outcomes & career support');
  if (combined.includes('parent') || combined.includes('father') || combined.includes('mother') || combined.includes('family')) keyPoints.push('Family / parent consultation');
  if (combined.includes('document') || combined.includes('marksheet') || combined.includes('certificate')) keyPoints.push('Admission document verification');
  if (combined.includes('session') || combined.includes('visit') || combined.includes('schedule')) keyPoints.push('Counselling slot / campus visit');
  if (keyPoints.length === 1 && neutralHints.some((h) => combined.includes(h))) {
    keyPoints.push('Admissions process & next timeline');
  }
  if (input.outcome) keyPoints.push(`Outcome: ${input.outcome}`);

  let nextAction = 'Send verified programme brochure and schedule a check-in within 48 hours.';
  if (combined.includes('fee schedule')) {
    nextAction = 'Share official fee schedule PDF & scholarship slab chart via consented email/WhatsApp.';
  } else if (combined.includes('scheduled counselling') || combined.includes('session')) {
    nextAction = 'Confirm counselling slot reminder and prepare eligibility checklist.';
  } else if (combined.includes('call back')) {
    nextAction = 'Schedule follow-up masked call at the student’s preferred time slot.';
  } else if (combined.includes('parent')) {
    nextAction = 'Arrange a joint parent-student counselling call via the common college line.';
  } else if (combined.includes('no longer interested')) {
    nextAction = 'Close active outreach respectfully and preserve consent preferences.';
  }

  const summary = `Completed ${durLabel} masked call (${input.callCode}) for ${input.programmeName}. Overall tone appeared ${tone.toLowerCase()} with ${satisfactionLevel.toLowerCase()} satisfaction (${score}/100). Outcome recorded as "${input.outcome}".${input.notes ? ` Key note: ${input.notes}` : ''}`;

  const transcript = [
    `[00:00] College Line (${input.collegeCallerId}): Hello ${input.studentName}, this is the Admissions Desk calling regarding ${input.programmeName}.`,
    `[00:18] Student (masked): Thank you for calling. I had a few questions about ${keyPoints.slice(1, 3).join(' and ') || 'admission dates and fee details'}.`,
    `[${durLabel}] Counsellor Summary (simulated transcript): ${input.outcome}${input.notes ? ` — ${input.notes}` : ''}.`,
  ].join('\n');

  return {
    recordingStatus: 'Archived (Simulated)',
    summary,
    tone,
    satisfactionLevel,
    satisfactionScore: score,
    keyPoints: keyPoints.slice(0, 6),
    nextAction,
    transcript,
    engineLabel: 'Local deterministic call analytics (zero external PII transfer)',
  };
}

