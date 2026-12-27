import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import { openDatabase } from './server/db.ts';
import {
  decryptField,
  encryptField,
  generateSessionToken,
  getSecretHealthMetadata,
  hashPassword,
  hashToken,
  ipMatchesCidr,
  isPrivateOrLoopbackIp,
  makeSafeMfaCode,
  maskEmail,
  maskPhone,
  verifyPassword,
  verifyRateLimit,
} from './server/security.ts';
import {
  analyzeMaskedCall,
  buildStructuredSummary,
  computeAnomalyRiskScore,
  computeExplainableLeadScore,
  runLocalRagQuery,
} from './server/ai.ts';
import {
  dispatchZohoFlowWebhook,
  validateZohoFlowWebhookUrl,
  type ZohoFlowPayload,
} from './server/zohoFlow.ts';
import { PIPELINE_STAGES, type AuthUser } from './src/types.ts';

const db = openDatabase();
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));

// Rate-limit buckets (in memory)
const loginRateBuckets = new Map<string, { count: number; resetAt: number }>();
const passkeyRateBuckets = new Map<string, { count: number; resetAt: number }>();
const profileViewHistory = new Map<number, number[]>(); // userId -> epoch ms timestamps

type GovernanceKeyName = 'EDUCRM_EXPORT_PASSKEY' | 'EDUCRM_DPO_PASSKEY';

function getPasskeyStatus(keyName: GovernanceKeyName): {
  configured: boolean;
  source: 'Environment Secret' | 'Configured in Database (scrypt)' | 'Not Configured';
  envOverride: boolean;
} {
  const envVal = process.env[keyName]?.trim() || '';
  if (envVal.length >= 6) {
    return { configured: true, source: 'Environment Secret', envOverride: true };
  }
  const row = db.prepare('SELECT key_name FROM governance_passkeys WHERE key_name = ?').get(keyName) as { key_name: string } | undefined;
  if (row) {
    return { configured: true, source: 'Configured in Database (scrypt)', envOverride: false };
  }
  return { configured: false, source: 'Not Configured', envOverride: false };
}

function verifyGovernancePasskey(keyName: GovernanceKeyName, candidate: string): boolean {
  const clean = candidate.trim();
  if (!clean) return false;
  const envVal = process.env[keyName]?.trim() || '';
  if (envVal.length >= 6) {
    const a = crypto.createHash('sha256').update(clean).digest();
    const b = crypto.createHash('sha256').update(envVal).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const row = db.prepare('SELECT passkey_hash, passkey_salt FROM governance_passkeys WHERE key_name = ?').get(keyName) as
    | { passkey_hash: string; passkey_salt: string }
    | undefined;
  if (!row) return false;
  return verifyPassword(clean, row.passkey_salt, row.passkey_hash);
}

function csvEscape(val: unknown): string {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function expireStaleExportRequests() {
  const nowIso = new Date().toISOString();
  const stale = db.prepare(`
    SELECT id, institution_id, request_code
    FROM export_requests
    WHERE status = 'Ready' AND expires_at IS NOT NULL AND expires_at <= ?
  `).all(nowIso) as Array<{ id: number; institution_id: number; request_code: string }>;

  for (const row of stale) {
    db.prepare(`
      UPDATE export_requests
      SET status = 'Expired', download_token_hash = NULL, revoked_at = ?
      WHERE id = ? AND status = 'Ready'
    `).run(nowIso, row.id);
    writeAudit({
      institutionId: row.institution_id,
      actorUserId: null,
      actorRole: 'SYSTEM',
      action: 'EXPORT_EXPIRED',
      entityType: 'export_request',
      entityId: row.request_code,
      details: 'Just-in-time 15-minute export permission expired and was automatically revoked.',
      ipAddress: '127.0.0.1',
      deviceCode: 'SYSTEM-POLICY',
      outcome: 'Allowed',
    });
  }
}

function notifySecurityAndManagers(opts: {
  institutionId: number;
  title: string;
  body: string;
  includeManagers?: boolean;
  linkPage?: string;
}) {
  const roles = opts.includeManagers ? `('SECURITY_ADMIN', 'MANAGER')` : `('SECURITY_ADMIN')`;
  const recipients = db
    .prepare(`SELECT id FROM users WHERE role_code IN ${roles} AND is_active = 1`)
    .all() as Array<{ id: number }>;
  const nowIso = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO notifications (institution_id, user_id, title, body, link_page, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  for (const r of recipients) {
    stmt.run(opts.institutionId, r.id, opts.title, opts.body, opts.linkPage || 'security', nowIso);
  }
}

interface AuthedRequest extends Request {
  user?: AuthUser;
  clientIp?: string;
  deviceCode?: string;
}

function getClientIp(req: Request): string {
  const raw = req.socket.remoteAddress || req.ip || '127.0.0.1';
  return raw.replace(/^::ffff:/, '');
}

function getPolicyEnabled(key: string): boolean {
  const row = db.prepare('SELECT enabled FROM security_policies WHERE key = ?').get(key) as { enabled: number } | undefined;
  return row ? row.enabled === 1 : true;
}

function writeAudit(opts: {
  institutionId?: number;
  actorUserId?: number | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  details: string;
  ipAddress: string;
  deviceCode?: string | null;
  outcome: 'Allowed' | 'Denied' | 'Flagged';
}) {
  db.prepare(`
    INSERT INTO audit_logs (institution_id, actor_user_id, actor_role, action, entity_type, entity_id, details, ip_address, device_code, outcome, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    opts.institutionId ?? 1,
    opts.actorUserId ?? null,
    opts.actorRole,
    opts.action,
    opts.entityType,
    opts.entityId ?? null,
    opts.details,
    opts.ipAddress,
    opts.deviceCode ?? null,
    opts.outcome,
    new Date().toISOString()
  );
}

function writeSecurityEvent(opts: {
  institutionId?: number;
  eventType: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  riskScore: number;
  userId?: number | null;
  deviceCode?: string | null;
  ipAddress: string;
  resourceRef?: string | null;
  details: string;
  recommendedAction: string;
  status?: 'Open' | 'Investigating' | 'Resolved' | 'Blocked';
}) {
  db.prepare(`
    INSERT INTO security_events (institution_id, event_type, severity, risk_score, user_id, device_code, ip_address, resource_ref, details, recommended_action, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    opts.institutionId ?? 1,
    opts.eventType,
    opts.severity,
    opts.riskScore,
    opts.userId ?? null,
    opts.deviceCode ?? null,
    opts.ipAddress,
    opts.resourceRef ?? null,
    opts.details,
    opts.recommendedAction,
    opts.status ?? 'Open',
    new Date().toISOString()
  );
}

function checkNetworkAccess(ip: string): { allowed: boolean; label: string } {
  const nets = db.prepare('SELECT label, cidr_or_ip FROM office_networks WHERE is_active = 1').all() as Array<{ label: string; cidr_or_ip: string }>;
  for (const net of nets) {
    if (ipMatchesCidr(ip, net.cidr_or_ip)) {
      return { allowed: true, label: net.label };
    }
  }
  if (isPrivateOrLoopbackIp(ip)) {
    return { allowed: true, label: 'Approved Local / Container Host' };
  }
  return { allowed: false, label: 'External Unapproved Network' };
}

function checkDeviceRegistered(deviceCode: string): { allowed: boolean; reason?: string } {
  if (!deviceCode || deviceCode.trim().length < 3) {
    return { allowed: false, reason: 'Missing registered device identifier header (X-Device-Id).' };
  }
  const dev = db.prepare('SELECT id, status, device_name FROM registered_devices WHERE device_code = ?').get(deviceCode.trim()) as
    | { id: number; status: string; device_name: string }
    | undefined;
  if (!dev) {
    return { allowed: false, reason: `Device ${deviceCode} is not registered in the institutional inventory.` };
  }
  if (dev.status !== 'ACTIVE') {
    return { allowed: false, reason: `Device ${deviceCode} (${dev.device_name}) has been revoked by Security Admin.` };
  }
  db.prepare('UPDATE registered_devices SET last_seen_at = ? WHERE id = ?').run(new Date().toISOString(), dev.id);
  return { allowed: true };
}

// Pending MFA challenges held strictly in server memory (short TTL)
const mfaChallenges = new Map<string, { userId: number; deviceCode: string; code: string; expiresAt: number; ip: string }>();

function loadAuthUser(userId: number, deviceCode: string, networkLabel: string, sessionId: number): AuthUser | null {
  const row = db.prepare(`
    SELECT u.id, u.institution_id, i.name AS inst_name, u.team_id, t.name AS team_name,
           u.role_code, r.label AS role_label, u.name, u.email, u.avatar_url, u.title, u.mfa_enabled
    FROM users u
    JOIN institutions i ON i.id = u.institution_id
    JOIN roles r ON r.code = u.role_code
    LEFT JOIN teams t ON t.id = u.team_id
    WHERE u.id = ? AND u.is_active = 1
  `).get(userId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: Number(row.id),
    institutionId: Number(row.institution_id),
    institutionName: String(row.inst_name),
    teamId: row.team_id ? Number(row.team_id) : null,
    teamName: row.team_name ? String(row.team_name) : null,
    roleCode: row.role_code as AuthUser['roleCode'],
    roleLabel: String(row.role_label),
    name: String(row.name),
    email: String(row.email),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    title: String(row.title),
    mfaEnabled: Number(row.mfa_enabled) === 1,
    deviceCode,
    networkLabel,
    sessionId,
  };
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const ip = getClientIp(req);
  req.clientIp = ip;
  const deviceCode = String(req.headers['x-device-id'] || '').trim();
  req.deviceCode = deviceCode;

  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const tokenHash = hashToken(token);
  const sess = db.prepare(`
    SELECT id, user_id, device_code, is_active, mfa_verified, expires_at
    FROM sessions WHERE token_hash = ?
  `).get(tokenHash) as { id: number; user_id: number; device_code: string; is_active: number; mfa_verified: number; expires_at: string } | undefined;

  if (!sess || sess.is_active !== 1 || new Date(sess.expires_at).getTime() <= Date.now()) {
    res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    return;
  }

  // Enforce registered device verification on every request
  const checkDevCode = deviceCode || sess.device_code;
  if (getPolicyEnabled('enforce_registered_device')) {
    const devCheck = checkDeviceRegistered(checkDevCode);
    if (!devCheck.allowed) {
      const risk = computeAnomalyRiskScore({
        recentProfileViewsIn10Min: 0,
        recentFailedLoginsIn15Min: 0,
        exportAttemptsIn1Hour: 0,
        isUnusualHour: false,
        isUnregisteredDevice: true,
        isUnauthorisedNetwork: false,
      });
      writeSecurityEvent({
        eventType: 'UNREGISTERED_DEVICE',
        severity: risk.severity === 'Low' ? 'High' : risk.severity,
        riskScore: Math.max(85, risk.riskScore),
        userId: sess.user_id,
        deviceCode: checkDevCode || 'MISSING',
        ipAddress: ip,
        resourceRef: req.path,
        details: devCheck.reason || 'Unregistered device blocked.',
        recommendedAction: 'Block endpoint and verify registered hardware certificate with IT Security.',
        status: 'Blocked',
      });
      writeAudit({
        actorUserId: sess.user_id,
        actorRole: 'UNKNOWN',
        action: 'DEVICE_REJECTED',
        entityType: 'device',
        entityId: checkDevCode || 'MISSING',
        details: devCheck.reason || 'Blocked unregistered device.',
        ipAddress: ip,
        deviceCode: checkDevCode,
        outcome: 'Denied',
      });
      res.status(403).json({ error: devCheck.reason, code: 'DEVICE_UNREGISTERED' });
      return;
    }
  }

  const netCheck = checkNetworkAccess(ip);
  if (getPolicyEnabled('enforce_office_network') && !netCheck.allowed) {
    writeSecurityEvent({
      eventType: 'NETWORK_VIOLATION',
      severity: 'High',
      riskScore: 80,
      userId: sess.user_id,
      deviceCode: checkDevCode,
      ipAddress: ip,
      resourceRef: req.path,
      details: `Request from unapproved IP ${ip} rejected by campus CIDR policy.`,
      recommendedAction: 'Route traffic through approved campus VPN gateway.',
      status: 'Blocked',
    });
    res.status(403).json({ error: 'Access denied: outside authorised campus network.', code: 'NETWORK_UNAUTHORISED' });
    return;
  }

  const user = loadAuthUser(sess.user_id, checkDevCode, netCheck.label, sess.id);
  if (!user) {
    res.status(401).json({ error: 'User account inactive or not found.' });
    return;
  }
  req.user = user;
  next();
}

function canAccessLead(user: AuthUser, lead: { assigned_counsellor_id: number | null; team_id: number | null }): boolean {
  if (user.roleCode === 'MANAGER' || user.roleCode === 'SECURITY_ADMIN') return true;
  if (user.roleCode === 'TEAM_LEAD') return lead.team_id === user.teamId || lead.assigned_counsellor_id === user.id || lead.assigned_counsellor_id === null;
  return lead.assigned_counsellor_id === user.id;
}

function buildLeadSelectWhere(user: AuthUser, query: Record<string, unknown>) {
  const clauses: string[] = ['l.institution_id = ?', 'l.archived_at IS NULL'];
  const params: Array<string | number> = [user.institutionId];

  // Record-level access control
  if (user.roleCode === 'COUNSELLOR') {
    clauses.push('l.assigned_counsellor_id = ?');
    params.push(user.id);
  } else if (user.roleCode === 'TEAM_LEAD') {
    clauses.push('(l.team_id = ? OR l.assigned_counsellor_id = ? OR l.assigned_counsellor_id IS NULL)');
    params.push(user.teamId ?? -1, user.id);
  }

  if (query.stage && String(query.stage) !== 'All') {
    clauses.push('l.stage = ?');
    params.push(String(query.stage));
  }
  if (query.programmeId && String(query.programmeId) !== 'All') {
    clauses.push('l.programme_id = ?');
    params.push(Number(query.programmeId));
  }
  if (query.source && String(query.source) !== 'All') {
    clauses.push('l.source = ?');
    params.push(String(query.source));
  }
  if (query.temperature && String(query.temperature) !== 'All') {
    clauses.push('l.temperature = ?');
    params.push(String(query.temperature));
  }
  if (query.counsellorId && String(query.counsellorId) !== 'All') {
    if (String(query.counsellorId) === 'unassigned') {
      clauses.push('l.assigned_counsellor_id IS NULL');
    } else {
      clauses.push('l.assigned_counsellor_id = ?');
      params.push(Number(query.counsellorId));
    }
  }
  if (query.search && String(query.search).trim()) {
    const q = `%${String(query.search).trim()}%`;
    clauses.push('(s.full_name LIKE ? OR l.lead_code LIKE ? OR p.name LIKE ? OR s.city LIKE ? OR s.student_code LIKE ?)');
    params.push(q, q, q, q, q);
  }
  return { whereSql: clauses.join(' AND '), params };
}

function mapLeadRow(row: Record<string, unknown>, roleCode: string) {
  const isSecAdmin = roleCode === 'SECURITY_ADMIN';
  return {
    id: Number(row.id),
    leadCode: String(row.lead_code),
    studentId: Number(row.student_id),
    studentCode: String(row.student_code),
    studentName: isSecAdmin ? `Redacted Record (${String(row.student_code)})` : String(row.full_name),
    phoneMasked: isSecAdmin ? 'REDACTED' : String(row.phone_masked),
    emailMasked: isSecAdmin ? 'REDACTED' : String(row.email_masked),
    qualification: String(row.qualification),
    preferredCampus: String(row.preferred_campus),
    city: String(row.city),
    programmeId: Number(row.programme_id),
    programmeCode: String(row.programme_code),
    programmeName: String(row.programme_name),
    programmeLevel: String(row.programme_level),
    annualFeeInr: Number(row.annual_fee_inr),
    teamId: row.team_id ? Number(row.team_id) : null,
    teamName: row.team_name ? String(row.team_name) : null,
    assignedCounsellorId: row.assigned_counsellor_id ? Number(row.assigned_counsellor_id) : null,
    assignedCounsellorName: row.counsellor_name ? String(row.counsellor_name) : null,
    source: String(row.source),
    stage: String(row.stage),
    temperature: String(row.temperature),
    engagementScore: Number(row.engagement_score),
    enquiryDate: String(row.enquiry_date),
    nextFollowUpAt: row.next_follow_up_at ? String(row.next_follow_up_at) : null,
    lostReason: row.lost_reason ? String(row.lost_reason) : null,
    notesSummary: row.notes_summary ? String(row.notes_summary) : null,
    consentWhatsapp: Number(row.consent_whatsapp) === 1,
    consentEmail: Number(row.consent_email) === 1,
    consentSms: Number(row.consent_sms) === 1,
    consentCall: Number(row.consent_call) === 1,
    lastInteractionAt: row.last_interaction_at ? String(row.last_interaction_at) : null,
    lastChannel: row.last_channel ? String(row.last_channel) : null,
    interactionCount: Number(row.interaction_count || 0),
    applicationStatus: row.application_status ? String(row.application_status) : null,
    welcomeEmailStatus: row.welcome_email_status ? String(row.welcome_email_status) : null,
    welcomeEmailSentAt: row.welcome_email_sent_at ? String(row.welcome_email_sent_at) : null,
    welcomeEmailMode: row.welcome_email_mode ? String(row.welcome_email_mode) : null,
    welcomeEmailNote: row.welcome_email_note ? String(row.welcome_email_note) : null,
    updatedAt: String(row.updated_at),
  };
}

function recalcAndPersistLeadScore(leadId: number) {
  const lead = db.prepare(`
    SELECT l.id, l.stage,
           (SELECT COUNT(*) FROM interaction_events ie WHERE ie.lead_id = l.id) AS total_int,
           (SELECT COUNT(*) FROM interaction_events ie WHERE ie.lead_id = l.id AND ie.direction = 'Incoming') AS inc_int,
           (SELECT MAX(created_at) FROM interaction_events ie WHERE ie.lead_id = l.id) AS last_int,
           (SELECT direction FROM interaction_events ie WHERE ie.lead_id = l.id ORDER BY created_at DESC LIMIT 1) AS last_dir,
           (SELECT COUNT(*) FROM counselling_sessions cs WHERE cs.lead_id = l.id AND cs.status = 'Completed') AS cs_done,
           (SELECT COUNT(*) FROM counselling_sessions cs WHERE cs.lead_id = l.id AND cs.status = 'Scheduled') AS cs_sched,
           (SELECT COUNT(*) FROM admission_applications aa WHERE aa.lead_id = l.id) AS app_cnt
    FROM leads l WHERE l.id = ?
  `).get(leadId) as Record<string, unknown> | undefined;
  if (!lead) return null;

  const lastIntMs = lead.last_int ? new Date(String(lead.last_int)).getTime() : Date.now() - 10 * 86400 * 1000;
  const daysSince = Math.max(0, Math.floor((Date.now() - lastIntMs) / 86400000));
  const res = computeExplainableLeadScore({
    stage: String(lead.stage),
    interactionCount: Number(lead.total_int || 0),
    incomingCount: Number(lead.inc_int || 0),
    hasCounsellingCompleted: Number(lead.cs_done || 0) > 0,
    hasCounsellingScheduled: Number(lead.cs_sched || 0) > 0,
    hasApplicationStarted: Number(lead.app_cnt || 0) > 0,
    daysSinceLastInteraction: daysSince,
    unansweredIncoming: String(lead.last_dir || '') === 'Incoming' ? 1 : 0,
    explicitProgrammeInterest: true,
  });

  db.prepare('UPDATE leads SET temperature = ?, engagement_score = ?, updated_at = ? WHERE id = ?').run(
    res.temperature, res.engagementScore, new Date().toISOString(), leadId
  );
  db.prepare(`
    INSERT INTO ai_lead_assessments (lead_id, temperature, engagement_score, reasons_json, recommended_action, model_label, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(leadId, res.temperature, res.engagementScore, JSON.stringify(res.reasons), res.recommendedAction, res.modelLabel, new Date().toISOString());
  return res;
}

// ==========================================
// PUBLIC & AUTH ROUTES
// ==========================================

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'EduCRM Local Node', timestamp: new Date().toISOString() });
});

app.get('/api/auth/demo-accounts', (_req, res) => {
  const rows = db.prepare(`
    SELECT u.email, u.name, u.role_code, r.label AS role_label, u.title, t.name AS team_name, u.avatar_url,
           (SELECT device_code FROM registered_devices rd WHERE rd.user_id = u.id AND rd.status = 'ACTIVE' LIMIT 1) AS device_code
    FROM users u
    JOIN roles r ON r.code = u.role_code
    LEFT JOIN teams t ON t.id = u.team_id
    WHERE u.email IN (
      'priya.sharma@sahyadriedu.in',
      'rohan.kulkarni@sahyadriedu.in',
      'ananya.menon@sahyadriedu.in',
      'vikram.deshmukh@sahyadriedu.in'
    )
    ORDER BY CASE u.role_code
      WHEN 'COUNSELLOR' THEN 1
      WHEN 'TEAM_LEAD' THEN 2
      WHEN 'MANAGER' THEN 3
      ELSE 4 END
  `).all();
  res.json({
    accounts: rows.map((r) => ({
      email: r.email,
      name: r.name,
      roleCode: r.role_code,
      roleLabel: r.role_label,
      title: r.title,
      teamName: r.team_name,
      avatarUrl: r.avatar_url,
      deviceCode: r.device_code || 'DEV-PRIYA-01',
    })),
    demoNotice: 'Synthetic demo environment only. All student records are fabricated and encrypted locally.',
  });
});

app.post('/api/auth/login', (req, res) => {
  const ip = getClientIp(req);
  const parsed = z.object({
    email: z.string().email(),
    password: z.string().min(1),
    deviceCode: z.string().min(2).max(64).optional(),
  }).safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid email and password.' });
    return;
  }

  const rlKey = `${ip}:${parsed.data.email.toLowerCase()}`;
  if (!verifyRateLimit(loginRateBuckets, rlKey, 15, 5 * 60 * 1000)) {
    writeSecurityEvent({
      eventType: 'FAILED_LOGIN_BURST',
      severity: 'High',
      riskScore: 76,
      deviceCode: parsed.data.deviceCode || null,
      ipAddress: ip,
      resourceRef: '/api/auth/login',
      details: `Rate limit triggered for ${parsed.data.email} after repeated login attempts.`,
      recommendedAction: 'Hold account temporarily and verify user identity.',
      status: 'Blocked',
    });
    res.status(429).json({ error: 'Too many login attempts. Please wait a few minutes.' });
    return;
  }

  const deviceCode = String(parsed.data.deviceCode || req.headers['x-device-id'] || '').trim();
  if (getPolicyEnabled('enforce_registered_device')) {
    const devCheck = checkDeviceRegistered(deviceCode);
    if (!devCheck.allowed) {
      writeSecurityEvent({
        eventType: 'UNREGISTERED_DEVICE',
        severity: 'Critical',
        riskScore: 92,
        deviceCode: deviceCode || 'MISSING',
        ipAddress: ip,
        resourceRef: '/api/auth/login',
        details: `Sign-in rejected: ${devCheck.reason}`,
        recommendedAction: 'Register hardware certificate in Security Centre before allowing login.',
        status: 'Blocked',
      });
      writeAudit({
        actorRole: 'ANONYMOUS',
        action: 'AUTH_DEVICE_REJECTED',
        entityType: 'device',
        entityId: deviceCode || 'MISSING',
        details: devCheck.reason || 'Unregistered device',
        ipAddress: ip,
        deviceCode,
        outcome: 'Denied',
      });
      res.status(403).json({ error: devCheck.reason, code: 'DEVICE_UNREGISTERED' });
      return;
    }
  }

  const userRow = db.prepare(`
    SELECT id, institution_id, role_code, name, email, password_hash, password_salt, mfa_enabled, is_active
    FROM users WHERE LOWER(email) = LOWER(?)
  `).get(parsed.data.email.trim()) as
    | { id: number; institution_id: number; role_code: string; name: string; email: string; password_hash: string; password_salt: string; mfa_enabled: number; is_active: number }
    | undefined;

  if (!userRow || userRow.is_active !== 1 || !verifyPassword(parsed.data.password, userRow.password_salt, userRow.password_hash)) {
    writeAudit({
      actorUserId: userRow?.id ?? null,
      actorRole: userRow?.role_code ?? 'ANONYMOUS',
      action: 'AUTH_LOGIN_FAILED',
      entityType: 'user',
      entityId: parsed.data.email,
      details: 'Invalid credentials submitted during authentication.',
      ipAddress: ip,
      deviceCode,
      outcome: 'Denied',
    });
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const netCheck = checkNetworkAccess(ip);
  if (getPolicyEnabled('enforce_office_network') && !netCheck.allowed) {
    writeSecurityEvent({
      eventType: 'NETWORK_VIOLATION',
      severity: 'High',
      riskScore: 81,
      userId: userRow.id,
      deviceCode,
      ipAddress: ip,
      resourceRef: '/api/auth/login',
      details: `Sign-in rejected outside approved campus network from ${ip}.`,
      recommendedAction: 'Instruct user to connect via institutional VPN.',
      status: 'Blocked',
    });
    res.status(403).json({ error: 'Login blocked: outside approved campus network.', code: 'NETWORK_UNAUTHORISED' });
    return;
  }

  // If MFA enabled, return challenge ID
  if (getPolicyEnabled('enforce_mfa') && userRow.mfa_enabled === 1) {
    const challengeId = generateSessionToken().slice(0, 24);
    const code = makeSafeMfaCode(userRow.email);
    mfaChallenges.set(challengeId, {
      userId: userRow.id,
      deviceCode,
      code,
      expiresAt: Date.now() + 5 * 60 * 1000,
      ip,
    });
    writeAudit({
      institutionId: userRow.institution_id,
      actorUserId: userRow.id,
      actorRole: userRow.role_code,
      action: 'AUTH_MFA_CHALLENGE',
      entityType: 'session',
      entityId: challengeId,
      details: `Primary password verified; MFA code challenge issued for device ${deviceCode}.`,
      ipAddress: ip,
      deviceCode,
      outcome: 'Allowed',
    });
    res.json({
      mfaRequired: true,
      challengeId,
      // Explicitly labelled simulated local authenticator delivery for hackathon demo
      simulatedMfaCode: code,
      mfaNotice: 'Simulated institutional authenticator code shown for offline demo verification.',
    });
    return;
  }

  const rawToken = generateSessionToken();
  const expiresAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString();
  const sessRes = db.prepare(`
    INSERT INTO sessions (token_hash, user_id, device_code, ip_address, mfa_verified, is_active, created_at, expires_at)
    VALUES (?, ?, ?, ?, 1, 1, ?, ?)
  `).run(hashToken(rawToken), userRow.id, deviceCode, ip, new Date().toISOString(), expiresAt);
  const authUser = loadAuthUser(userRow.id, deviceCode, netCheck.label, Number(sessRes.lastInsertRowid));
  res.json({ token: rawToken, user: authUser });
});

app.get('/api/auth/network-check', (req, res) => {
  const ip = getClientIp(req);
  const netCheck = checkNetworkAccess(ip);
  res.json({
    networkAllowed: netCheck.allowed,
    networkLabel: netCheck.label,
    policies: {
      enforceDevice: getPolicyEnabled('enforce_registered_device'),
      enforceNetwork: getPolicyEnabled('enforce_office_network'),
      enforceMfa: getPolicyEnabled('enforce_mfa'),
    },
  });
});

// One-step synthetic demo login that enforces device, network, authorised account, and MFA gates with structured gate status
app.post('/api/auth/demo-signin', (req, res) => {
  const realIp = getClientIp(req);
  const parsed = z.object({
    email: z.string().email(),
    deviceCode: z.string().min(2).max(64),
    simulateOutsideNetwork: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid demo sign-in request.' });
    return;
  }

  // Strictly for demo rejection testing: evaluates a reserved external IP (never bypasses real check)
  const testIp = parsed.data.simulateOutsideNetwork ? '203.0.113.45' : realIp;
  const netCheck = checkNetworkAccess(testIp);
  const devCheck = checkDeviceRegistered(parsed.data.deviceCode);

  const allowedEmails = [
    'priya.sharma@sahyadriedu.in',
    'rohan.kulkarni@sahyadriedu.in',
    'ananya.menon@sahyadriedu.in',
    'vikram.deshmukh@sahyadriedu.in',
  ];
  const emailLower = parsed.data.email.toLowerCase();
  const isAuthorisedDemo = allowedEmails.includes(emailLower);

  // 1. Device gate
  if (getPolicyEnabled('enforce_registered_device') && !devCheck.allowed) {
    writeSecurityEvent({
      eventType: 'UNREGISTERED_DEVICE',
      severity: 'Critical',
      riskScore: 90,
      deviceCode: parsed.data.deviceCode,
      ipAddress: realIp,
      resourceRef: '/api/auth/demo-signin',
      details: devCheck.reason || 'Unregistered device blocked during demo sign-in.',
      recommendedAction: 'Switch to an active registered device.',
      status: 'Blocked',
    });
    writeAudit({
      actorRole: 'ANONYMOUS',
      action: 'AUTH_DEVICE_REJECTED',
      entityType: 'device',
      entityId: parsed.data.deviceCode,
      details: devCheck.reason || 'Unregistered device blocked.',
      ipAddress: realIp,
      deviceCode: parsed.data.deviceCode,
      outcome: 'Denied',
    });
    res.status(403).json({
      error: devCheck.reason,
      code: 'DEVICE_UNREGISTERED',
      httpStatus: 403,
      checks: [
        { key: 'device', label: 'Registered Device', status: 'fail', detail: devCheck.reason || 'Device not registered' },
        { key: 'network', label: 'Approved Network', status: netCheck.allowed ? 'pass' : 'fail', detail: netCheck.label },
        { key: 'account', label: 'Authorised Account', status: 'skipped', detail: 'Stopped before credential check' },
        { key: 'mfa', label: 'Multi-Factor Auth (MFA)', status: 'skipped', detail: 'Not issued' },
      ],
    });
    return;
  }

  // 2. Network gate
  if (getPolicyEnabled('enforce_office_network') && !netCheck.allowed) {
    const netMsg = `Login blocked: IP ${testIp} is outside approved campus network CIDR ranges.`;
    writeSecurityEvent({
      eventType: 'NETWORK_VIOLATION',
      severity: 'High',
      riskScore: 83,
      deviceCode: parsed.data.deviceCode,
      ipAddress: testIp,
      resourceRef: '/api/auth/demo-signin',
      details: parsed.data.simulateOutsideNetwork
        ? `[Demo Test] ${netMsg}`
        : netMsg,
      recommendedAction: 'Connect via approved institutional VPN before signing in.',
      status: 'Blocked',
    });
    writeAudit({
      actorRole: 'ANONYMOUS',
      action: 'AUTH_NETWORK_REJECTED',
      entityType: 'network',
      entityId: testIp,
      details: netMsg,
      ipAddress: testIp,
      deviceCode: parsed.data.deviceCode,
      outcome: 'Denied',
    });
    res.status(403).json({
      error: netMsg,
      code: 'NETWORK_UNAUTHORISED',
      httpStatus: 403,
      checks: [
        { key: 'device', label: 'Registered Device', status: 'pass', detail: `${parsed.data.deviceCode} active` },
        { key: 'network', label: 'Approved Network', status: 'fail', detail: `${testIp} — Outside campus CIDR` },
        { key: 'account', label: 'Authorised Account', status: 'skipped', detail: 'Stopped before credential check' },
        { key: 'mfa', label: 'Multi-Factor Auth (MFA)', status: 'skipped', detail: 'Not issued' },
      ],
    });
    return;
  }

  // 3. Authorised account gate
  const userRow = db.prepare('SELECT id, institution_id, role_code, email, is_active FROM users WHERE LOWER(email) = LOWER(?)').get(parsed.data.email) as
    | { id: number; institution_id: number; role_code: string; email: string; is_active: number }
    | undefined;

  if (!isAuthorisedDemo || !userRow || userRow.is_active !== 1) {
    const accMsg = `Access denied: "${parsed.data.email}" is not an authorised institutional account.`;
    writeSecurityEvent({
      eventType: 'UNAUTHORISED_LOGIN_ATTEMPT',
      severity: 'High',
      riskScore: 81,
      deviceCode: parsed.data.deviceCode,
      ipAddress: realIp,
      resourceRef: '/api/auth/demo-signin',
      details: `Blocked login attempt by unauthorised user "${parsed.data.email}". Alert logged for Security Admin.`,
      recommendedAction: 'Monitor repeated external account attempts and keep device allowlist enforced.',
      status: 'Blocked',
    });
    writeAudit({
      actorRole: 'UNAUTHORISED',
      action: 'AUTH_ACCOUNT_REJECTED',
      entityType: 'user',
      entityId: parsed.data.email,
      details: accMsg,
      ipAddress: realIp,
      deviceCode: parsed.data.deviceCode,
      outcome: 'Denied',
    });
    res.status(403).json({
      error: accMsg,
      code: 'ACCOUNT_UNAUTHORISED',
      httpStatus: 403,
      checks: [
        { key: 'device', label: 'Registered Device', status: 'pass', detail: `${parsed.data.deviceCode} active` },
        { key: 'network', label: 'Approved Network', status: 'pass', detail: netCheck.label },
        { key: 'account', label: 'Authorised Account', status: 'fail', detail: 'Not found in authorised staff directory' },
        { key: 'mfa', label: 'Multi-Factor Auth (MFA)', status: 'skipped', detail: 'Not issued' },
      ],
    });
    return;
  }

  // 4. MFA challenge gate
  const challengeId = generateSessionToken().slice(0, 24);
  const code = makeSafeMfaCode(userRow.email);
  mfaChallenges.set(challengeId, {
    userId: userRow.id,
    deviceCode: parsed.data.deviceCode,
    code,
    expiresAt: Date.now() + 5 * 60 * 1000,
    ip: realIp,
  });
  writeAudit({
    institutionId: userRow.institution_id,
    actorUserId: userRow.id,
    actorRole: userRow.role_code,
    action: 'AUTH_MFA_CHALLENGE',
    entityType: 'session',
    entityId: challengeId,
    details: `Device (${parsed.data.deviceCode}), network (${netCheck.label}), and account passed; MFA code required.`,
    ipAddress: realIp,
    deviceCode: parsed.data.deviceCode,
    outcome: 'Allowed',
  });
  res.json({
    mfaRequired: true,
    challengeId,
    simulatedMfaCode: code,
    mfaNotice: 'Synthetic demo MFA step active — verify code to issue your session token.',
    checks: [
      { key: 'device', label: 'Registered Device', status: 'pass', detail: `${parsed.data.deviceCode} active` },
      { key: 'network', label: 'Approved Network', status: 'pass', detail: netCheck.label },
      { key: 'account', label: 'Authorised Account', status: 'pass', detail: userRow.email },
      { key: 'mfa', label: 'Multi-Factor Auth (MFA)', status: 'pending', detail: 'Enter 6-digit code to finish' },
    ],
  });
});

app.post('/api/auth/mfa-verify', (req, res) => {
  const ip = getClientIp(req);
  const parsed = z.object({
    challengeId: z.string().min(4),
    code: z.string().regex(/^\d{6}$/),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter the 6-digit verification code.' });
    return;
  }
  const challenge = mfaChallenges.get(parsed.data.challengeId);
  if (!challenge || challenge.expiresAt < Date.now()) {
    res.status(401).json({ error: 'MFA challenge expired. Please sign in again.' });
    return;
  }
  if (challenge.code !== parsed.data.code) {
    writeAudit({
      actorUserId: challenge.userId,
      actorRole: 'PENDING_MFA',
      action: 'AUTH_MFA_FAILED',
      entityType: 'session',
      entityId: parsed.data.challengeId,
      details: 'Incorrect 6-digit MFA code entered.',
      ipAddress: ip,
      deviceCode: challenge.deviceCode,
      outcome: 'Denied',
    });
    res.status(401).json({ error: 'Invalid MFA verification code.' });
    return;
  }
  mfaChallenges.delete(parsed.data.challengeId);

  const rawToken = generateSessionToken();
  const expiresAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString();
  const sessRes = db.prepare(`
    INSERT INTO sessions (token_hash, user_id, device_code, ip_address, mfa_verified, is_active, created_at, expires_at)
    VALUES (?, ?, ?, ?, 1, 1, ?, ?)
  `).run(hashToken(rawToken), challenge.userId, challenge.deviceCode, ip, new Date().toISOString(), expiresAt);

  const netCheck = checkNetworkAccess(ip);
  const authUser = loadAuthUser(challenge.userId, challenge.deviceCode, netCheck.label, Number(sessRes.lastInsertRowid));
  if (!authUser) {
    res.status(401).json({ error: 'Unable to load user profile.' });
    return;
  }
  writeAudit({
    institutionId: authUser.institutionId,
    actorUserId: authUser.id,
    actorRole: authUser.roleCode,
    action: 'AUTH_LOGIN_SUCCESS',
    entityType: 'session',
    entityId: String(authUser.sessionId),
    details: `MFA verified on registered device ${challenge.deviceCode} (${netCheck.label}).`,
    ipAddress: ip,
    deviceCode: challenge.deviceCode,
    outcome: 'Allowed',
  });
  res.json({ token: rawToken, user: authUser });
});

app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE sessions SET is_active = 0, revoked_at = ?, revoked_reason = ? WHERE id = ?').run(
    new Date().toISOString(), 'User signed out', req.user!.sessionId
  );
  writeAudit({
    institutionId: req.user!.institutionId,
    actorUserId: req.user!.id,
    actorRole: req.user!.roleCode,
    action: 'AUTH_LOGOUT',
    entityType: 'session',
    entityId: String(req.user!.sessionId),
    details: 'User terminated session cleanly.',
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: req.user!.deviceCode,
    outcome: 'Allowed',
  });
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

// Public Website Admission Assistant (RAG over verified institutional docs — no auth, zero student PII)
app.post('/api/rag/query', (req, res) => {
  const parsed = z.object({
    question: z.string().min(3).max(500),
    sessionKey: z.string().max(80).optional(),
    consentCaptured: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a question (3–500 characters).' });
    return;
  }

  const docs = db.prepare('SELECT doc_code AS docCode, title, category, content FROM knowledge_base_documents').all() as Array<{
    docCode: string; title: string; category: string; content: string;
  }>;
  const ragRes = runLocalRagQuery(parsed.data.question, docs);
  const insertRes = db.prepare(`
    INSERT INTO chatbot_conversations (institution_id, session_key, question, answer, confidence, sources_json, resolved, escalated, consent_captured, created_at)
    VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    parsed.data.sessionKey || 'public-web',
    parsed.data.question.trim(),
    ragRes.answer,
    ragRes.confidence,
    JSON.stringify(ragRes.sources),
    ragRes.resolved ? 1 : 0,
    ragRes.escalated ? 1 : 0,
    parsed.data.consentCaptured ? 1 : 0,
    new Date().toISOString()
  );

  res.json({
    id: Number(insertRes.lastInsertRowid),
    question: parsed.data.question.trim(),
    answer: ragRes.answer,
    confidence: ragRes.confidence,
    sources: ragRes.sources,
    resolved: ragRes.resolved,
    escalated: ragRes.escalated,
    createdAt: new Date().toISOString(),
  });
});

app.post('/api/rag/feedback', (req, res) => {
  const parsed = z.object({
    conversationId: z.number().int().positive(),
    rating: z.enum(['Helpful', 'Somewhat helpful', 'Not helpful']),
    reason: z.string().max(200).optional(),
    comment: z.string().max(400).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid feedback payload.' });
    return;
  }
  const exists = db.prepare('SELECT id FROM chatbot_conversations WHERE id = ?').get(parsed.data.conversationId);
  if (!exists) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }
  db.prepare(`
    INSERT INTO chatbot_feedback (conversation_id, rating, reason, comment, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(parsed.data.conversationId, parsed.data.rating, parsed.data.reason || null, parsed.data.comment || null, new Date().toISOString());
  res.json({ ok: true });
});

// ==========================================
// AUTHENTICATED CRM ROUTES
// ==========================================

app.get('/api/meta', requireAuth, (req: AuthedRequest, res) => {
  const programmes = db.prepare('SELECT id, code, name, level, campus, annual_fee_inr AS annualFeeInr, intake_seats AS intakeSeats, duration_years AS durationYears, eligibility FROM programmes ORDER BY level, name').all();
  const teams = db.prepare('SELECT id, name, campus FROM teams ORDER BY name').all();
  const counsellors = db.prepare(`
    SELECT u.id, u.name, u.team_id AS teamId, t.name AS teamName, u.role_code AS roleCode, u.title
    FROM users u
    LEFT JOIN teams t ON t.id = u.team_id
    WHERE u.role_code IN ('COUNSELLOR', 'TEAM_LEAD') AND u.is_active = 1
    ORDER BY u.name
  `).all();
  res.json({
    programmes,
    teams,
    counsellors,
    stages: PIPELINE_STAGES,
    institution: {
      id: req.user!.institutionId,
      name: req.user!.institutionName,
    },
  });
});

app.get('/api/dashboard', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;

  if (user.roleCode === 'SECURITY_ADMIN') {
    const devStats = db.prepare(`
      SELECT SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS activeDevices,
             SUM(CASE WHEN status = 'REVOKED' THEN 1 ELSE 0 END) AS revokedDevices
      FROM registered_devices
    `).get() as { activeDevices: number; revokedDevices: number };
    const eventCounts = db.prepare(`
      SELECT COUNT(*) AS totalEvents,
             SUM(CASE WHEN event_type = 'UNREGISTERED_DEVICE' THEN 1 ELSE 0 END) AS unregAttempts,
             SUM(CASE WHEN event_type = 'NETWORK_VIOLATION' THEN 1 ELSE 0 END) AS netViolations,
             SUM(CASE WHEN event_type = 'FAILED_LOGIN_BURST' THEN 1 ELSE 0 END) AS failedLogins,
             SUM(CASE WHEN event_type = 'BULK_EXPORT_ATTEMPT' THEN 1 ELSE 0 END) AS exportAttempts,
             SUM(CASE WHEN status IN ('Open','Investigating') THEN 1 ELSE 0 END) AS openAlerts
      FROM security_events
    `).get() as Record<string, number>;
    const activeSessions = (db.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE is_active = 1').get() as { cnt: number }).cnt;
    const recentAlerts = db.prepare(`
      SELECT se.*, u.name AS user_name FROM security_events se
      LEFT JOIN users u ON u.id = se.user_id
      ORDER BY se.created_at DESC LIMIT 8
    `).all();
    const recentAudit = db.prepare(`
      SELECT al.*, u.name AS actor_name FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_user_id
      ORDER BY al.created_at DESC LIMIT 10
    `).all();
    const sevBreakdown = db.prepare(`
      SELECT severity AS name, COUNT(*) AS value FROM security_events GROUP BY severity
    `).all();

    res.json({
      role: 'SECURITY_ADMIN',
      metrics: {
        activeDevices: devStats.activeDevices || 0,
        revokedDevices: devStats.revokedDevices || 0,
        unregAttempts: eventCounts.unregAttempts || 0,
        netViolations: eventCounts.netViolations || 0,
        failedLogins: eventCounts.failedLogins || 0,
        exportAttempts: eventCounts.exportAttempts || 0,
        activeSessions,
        openAlerts: eventCounts.openAlerts || 0,
      },
      severityBreakdown: sevBreakdown,
      recentAlerts: recentAlerts.map((r) => ({
        id: r.id, eventType: r.event_type, severity: r.severity, riskScore: r.risk_score,
        userName: r.user_name, deviceCode: r.device_code, ipAddress: r.ip_address,
        resourceRef: r.resource_ref, details: r.details, recommendedAction: r.recommended_action,
        status: r.status, createdAt: r.created_at,
      })),
      recentAudit: recentAudit.map((r) => ({
        id: r.id, actorName: r.actor_name, actorRole: r.actor_role, action: r.action,
        entityType: r.entity_type, entityId: r.entity_id, details: r.details,
        ipAddress: r.ip_address, deviceCode: r.device_code, outcome: r.outcome, createdAt: r.created_at,
      })),
    });
    return;
  }

  const scopeClause =
    user.roleCode === 'COUNSELLOR'
      ? 'l.assigned_counsellor_id = ?'
      : user.roleCode === 'TEAM_LEAD'
        ? '(l.team_id = ? OR l.assigned_counsellor_id = ? OR l.assigned_counsellor_id IS NULL)'
        : '1=1';
  const scopeParams: number[] =
    user.roleCode === 'COUNSELLOR'
      ? [user.id]
      : user.roleCode === 'TEAM_LEAD'
        ? [user.teamId ?? -1, user.id]
        : [];

  const leadsSummary = db.prepare(`
    SELECT COUNT(*) AS totalLeads,
           SUM(CASE WHEN l.assigned_counsellor_id IS NULL THEN 1 ELSE 0 END) AS unassigned,
           SUM(CASE WHEN l.stage = 'New Enquiry' THEN 1 ELSE 0 END) AS newEnquiries,
           SUM(CASE WHEN l.temperature = 'Hot' AND l.stage NOT IN ('Enrolled','Lost / Deferred / Nurture') THEN 1 ELSE 0 END) AS hotLeads,
           SUM(CASE WHEN l.stage IN ('Application Started','Documents Pending','Application Submitted','Application Under Review','Offer / Admission Decision','Fee Payment Pending') THEN 1 ELSE 0 END) AS appsInProgress,
           SUM(CASE WHEN l.stage = 'Enrolled' THEN 1 ELSE 0 END) AS enrolled,
           SUM(CASE WHEN l.stage = 'Contacted' OR l.stage = 'Qualified' OR l.stage = 'Counselling Completed' THEN 1 ELSE 0 END) AS contactedActive
    FROM leads l
    WHERE l.archived_at IS NULL AND ${scopeClause}
  `).get(...scopeParams) as Record<string, number>;

  const taskScope = user.roleCode === 'COUNSELLOR' ? 'assigned_to = ?' : '1=1';
  const taskParams = user.roleCode === 'COUNSELLOR' ? [user.id] : [];
  const taskStats = db.prepare(`
    SELECT SUM(CASE WHEN status = 'Pending' AND date(due_at) = date('now') THEN 1 ELSE 0 END) AS dueToday,
           SUM(CASE WHEN status = 'Overdue' OR (status = 'Pending' AND due_at < datetime('now')) THEN 1 ELSE 0 END) AS overdue,
           SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) AS completed
    FROM tasks WHERE ${taskScope}
  `).get(...taskParams) as Record<string, number>;

  const sessionScope = user.roleCode === 'COUNSELLOR' ? 'cs.counsellor_id = ?' : '1=1';
  const sessionCount = (db.prepare(`
    SELECT COUNT(*) AS cnt FROM counselling_sessions cs WHERE ${sessionScope} AND cs.status = 'Scheduled'
  `).get(...taskParams) as { cnt: number }).cnt;
  const completedSessions = (db.prepare(`
    SELECT COUNT(*) AS cnt FROM counselling_sessions cs WHERE ${sessionScope} AND cs.status = 'Completed'
  `).get(...taskParams) as { cnt: number }).cnt;

  const feeCollected = (db.prepare(`
    SELECT COALESCE(SUM(aa.fee_paid_inr), 0) AS total
    FROM admission_applications aa
    JOIN leads l ON l.id = aa.lead_id
    WHERE ${scopeClause}
  `).get(...scopeParams) as { total: number }).total;

  // Pipeline stage breakdown
  const stageRows = db.prepare(`
    SELECT l.stage, COUNT(*) AS cnt FROM leads l
    WHERE l.archived_at IS NULL AND ${scopeClause}
    GROUP BY l.stage
  `).all(...scopeParams) as Array<{ stage: string; cnt: number }>;
  const stageMap = new Map(stageRows.map((r) => [r.stage, r.cnt]));
  const pipeline = PIPELINE_STAGES.map((stage) => ({ stage, count: stageMap.get(stage) || 0 }));

  // Lead source breakdown
  const sources = db.prepare(`
    SELECT l.source AS name, COUNT(*) AS value FROM leads l
    WHERE l.archived_at IS NULL AND ${scopeClause}
    GROUP BY l.source ORDER BY value DESC
  `).all(...scopeParams);

  // Programme breakdown
  const programmes = db.prepare(`
    SELECT p.code, p.name, COUNT(*) AS enquiries,
           SUM(CASE WHEN l.stage IN ('Application Started','Documents Pending','Application Submitted','Application Under Review','Offer / Admission Decision','Fee Payment Pending','Enrolled') THEN 1 ELSE 0 END) AS applications,
           SUM(CASE WHEN l.stage = 'Enrolled' THEN 1 ELSE 0 END) AS enrolled
    FROM leads l JOIN programmes p ON p.id = l.programme_id
    WHERE l.archived_at IS NULL AND ${scopeClause}
    GROUP BY p.id ORDER BY enquiries DESC
  `).all(...scopeParams);

  // Priority follow-ups
  const priorityFollowUps = db.prepare(`
    SELECT l.id, l.lead_code AS leadCode, s.full_name AS studentName, p.name AS programmeName,
           l.temperature, l.engagement_score AS engagementScore, l.stage, l.next_follow_up_at AS nextFollowUpAt,
           u.name AS counsellorName
    FROM leads l
    JOIN students s ON s.id = l.student_id
    JOIN programmes p ON p.id = l.programme_id
    LEFT JOIN users u ON u.id = l.assigned_counsellor_id
    WHERE l.archived_at IS NULL AND ${scopeClause}
      AND l.stage NOT IN ('Enrolled','Lost / Deferred / Nurture')
    ORDER BY CASE l.temperature WHEN 'Hot' THEN 1 WHEN 'Warm' THEN 2 ELSE 3 END,
             COALESCE(l.next_follow_up_at, '9999') ASC
    LIMIT 6
  `).all(...scopeParams);

  // Recent interactions
  const recentInteractions = db.prepare(`
    SELECT ie.id, ie.lead_id AS leadId, l.lead_code AS leadCode, s.full_name AS studentName,
           ie.channel, ie.direction, ie.summary, ie.delivery_status AS deliveryStatus, ie.is_simulated AS isSimulated,
           ie.created_at AS createdAt
    FROM interaction_events ie
    JOIN leads l ON l.id = ie.lead_id
    JOIN students s ON s.id = ie.student_id
    WHERE ${scopeClause}
    ORDER BY ie.created_at DESC LIMIT 7
  `).all(...scopeParams);

  // AI Recommendations
  const aiRecs = db.prepare(`
    SELECT l.id AS leadId, l.lead_code AS leadCode, s.full_name AS studentName, p.name AS programmeName,
           l.temperature, l.engagement_score AS engagementScore,
           (SELECT recommended_action FROM ai_lead_assessments a WHERE a.lead_id = l.id ORDER BY a.created_at DESC LIMIT 1) AS recommendedAction,
           (SELECT direction FROM interaction_events ie WHERE ie.lead_id = l.id ORDER BY ie.created_at DESC LIMIT 1) AS lastDirection
    FROM leads l
    JOIN students s ON s.id = l.student_id
    JOIN programmes p ON p.id = l.programme_id
    WHERE l.archived_at IS NULL AND ${scopeClause}
      AND l.stage NOT IN ('Enrolled','Lost / Deferred / Nurture')
    ORDER BY l.engagement_score DESC LIMIT 5
  `).all(...scopeParams);

  // Counsellor leaderboard (for Team Lead & Manager)
  const leaderboard = user.roleCode === 'COUNSELLOR' ? [] : db.prepare(`
    SELECT u.id, u.name, t.name AS teamName,
           COUNT(l.id) AS assignedLeads,
           SUM(CASE WHEN l.temperature = 'Hot' THEN 1 ELSE 0 END) AS hotLeads,
           SUM(CASE WHEN l.stage IN ('Application Started','Documents Pending','Application Submitted','Application Under Review','Offer / Admission Decision','Fee Payment Pending','Enrolled') THEN 1 ELSE 0 END) AS applications,
           SUM(CASE WHEN l.stage = 'Enrolled' THEN 1 ELSE 0 END) AS enrolled,
           (SELECT COUNT(*) FROM counselling_sessions cs WHERE cs.counsellor_id = u.id AND cs.status = 'Completed') AS sessionsCompleted
    FROM users u
    LEFT JOIN teams t ON t.id = u.team_id
    LEFT JOIN leads l ON l.assigned_counsellor_id = u.id AND l.archived_at IS NULL
    WHERE u.role_code = 'COUNSELLOR'
    GROUP BY u.id
    ORDER BY enrolled DESC, applications DESC
  `).all();

  // Overdue tasks list for Team Lead
  const overdueTasks = db.prepare(`
    SELECT t.id, t.title, t.category, t.priority, t.due_at AS dueAt, u.name AS assignedToName, s.full_name AS studentName, t.lead_id AS leadId
    FROM tasks t
    JOIN users u ON u.id = t.assigned_to
    LEFT JOIN students s ON s.id = t.student_id
    WHERE (t.status = 'Overdue' OR (t.status = 'Pending' AND t.due_at < datetime('now')))
      AND ${user.roleCode === 'COUNSELLOR' ? 't.assigned_to = ?' : '1=1'}
    ORDER BY t.due_at ASC LIMIT 6
  `).all(...taskParams);

  const totalLeads = leadsSummary.totalLeads || 0;
  const totalApps = leadsSummary.appsInProgress + leadsSummary.enrolled || 0;
  const convRate = totalLeads > 0 ? Number(((leadsSummary.enrolled / totalLeads) * 100).toFixed(1)) : 0;

  res.json({
    role: user.roleCode,
    metrics: {
      totalLeads,
      unassignedLeads: leadsSummary.unassigned || 0,
      newEnquiries: leadsSummary.newEnquiries || 0,
      followUpsDue: taskStats.dueToday || 0,
      overdueFollowUps: taskStats.overdue || 0,
      hotLeads: leadsSummary.hotLeads || 0,
      appsInProgress: leadsSummary.appsInProgress || 0,
      totalApplications: totalApps,
      counsellingSessionsToday: sessionCount,
      completedSessions,
      enrolled: leadsSummary.enrolled || 0,
      conversionRate: convRate,
      feeCollectedInr: feeCollected,
      contactedActive: leadsSummary.contactedActive || 0,
    },
    pipeline,
    sources,
    programmes,
    priorityFollowUps,
    recentInteractions,
    aiRecommendations: aiRecs,
    leaderboard,
    overdueTasks,
  });
});

// ==========================================
// LEADS & STUDENTS ROUTES
// ==========================================

app.get('/api/leads', requireAuth, (req: AuthedRequest, res) => {
  const { whereSql, params } = buildLeadSelectWhere(req.user!, req.query as Record<string, unknown>);
  const rows = db.prepare(`
    SELECT l.*, s.student_code, s.full_name, s.phone_masked, s.email_masked, s.qualification,
           s.preferred_campus, s.city, s.consent_whatsapp, s.consent_email, s.consent_sms, s.consent_call,
           p.code AS programme_code, p.name AS programme_name, p.level AS programme_level, p.annual_fee_inr,
           t.name AS team_name, u.name AS counsellor_name,
           (SELECT MAX(ie.created_at) FROM interaction_events ie WHERE ie.lead_id = l.id) AS last_interaction_at,
           (SELECT ie.channel FROM interaction_events ie WHERE ie.lead_id = l.id ORDER BY ie.created_at DESC LIMIT 1) AS last_channel,
           (SELECT COUNT(*) FROM interaction_events ie WHERE ie.lead_id = l.id) AS interaction_count,
           (SELECT aa.status FROM admission_applications aa WHERE aa.lead_id = l.id LIMIT 1) AS application_status
    FROM leads l
    JOIN students s ON s.id = l.student_id
    JOIN programmes p ON p.id = l.programme_id
    LEFT JOIN teams t ON t.id = l.team_id
    LEFT JOIN users u ON u.id = l.assigned_counsellor_id
    WHERE ${whereSql}
    ORDER BY l.updated_at DESC
    LIMIT 200
  `).all(...params) as Array<Record<string, unknown>>;

  let unassignedTotal = 0;
  if (req.user!.roleCode !== 'COUNSELLOR') {
    const scopeClause = req.user!.roleCode === 'TEAM_LEAD'
      ? 'institution_id = ? AND archived_at IS NULL AND assigned_counsellor_id IS NULL AND (team_id = ? OR assigned_counsellor_id IS NULL)'
      : 'institution_id = ? AND archived_at IS NULL AND assigned_counsellor_id IS NULL';
    const scopeParams = req.user!.roleCode === 'TEAM_LEAD'
      ? [req.user!.institutionId, req.user!.teamId ?? -1]
      : [req.user!.institutionId];
    const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM leads WHERE ${scopeClause}`).get(...scopeParams) as { cnt: number };
    unassignedTotal = Number(cntRow?.cnt || 0);
  }

  res.json({ leads: rows.map((r) => mapLeadRow(r, req.user!.roleCode)), total: rows.length, unassignedTotal });
});

app.post('/api/leads', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.user!;
  if (user.roleCode === 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Security Administrators cannot create student records.' });
    return;
  }

  const parsed = z.object({
    studentName: z.string().min(2).max(120),
    phone: z.string().min(7).max(20),
    email: z.string().email(),
    programmeId: z.number().int().positive(),
    qualification: z.string().min(2).max(120),
    city: z.string().min(2).max(80),
    source: z.string().min(2).max(40),
    assignedCounsellorId: z.number().int().positive().nullable().optional(),
    notesSummary: z.string().max(500).optional(),
    consentWhatsapp: z.boolean().optional(),
    consentEmail: z.boolean().optional(),
    consentSms: z.boolean().optional(),
    consentCall: z.boolean().optional(),
  }).safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid lead input.', details: parsed.error.flatten() });
    return;
  }

  const prog = db.prepare('SELECT id, code, name, campus FROM programmes WHERE id = ?').get(parsed.data.programmeId) as
    | { id: number; code: string; name: string; campus: string }
    | undefined;
  if (!prog) {
    res.status(404).json({ error: 'Selected programme not found.' });
    return;
  }

  const maskedP = maskPhone(parsed.data.phone);
  const maskedE = maskEmail(parsed.data.email);
  const nowIso = new Date().toISOString();
  const suffix = String(Date.now()).slice(-5);
  const studentCode = `STU-26-${suffix}`;
  const leadCode = `LD-26-${suffix}`;

  // Duplicate check hint by masked phone + name
  const dup = db.prepare('SELECT id, student_code FROM students WHERE phone_masked = ? AND LOWER(full_name) = LOWER(?)').get(maskedP, parsed.data.studentName.trim()) as
    | { id: number; student_code: string }
    | undefined;

  const sRes = db.prepare(`
    INSERT INTO students (institution_id, student_code, full_name, phone_enc, email_enc, phone_masked, email_masked, qualification, preferred_campus, city, consent_whatsapp, consent_email, consent_sms, consent_call, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    user.institutionId, studentCode, parsed.data.studentName.trim(),
    encryptField(parsed.data.phone.trim()), encryptField(parsed.data.email.trim()),
    maskedP, maskedE, parsed.data.qualification.trim(), prog.campus, parsed.data.city.trim(),
    parsed.data.consentWhatsapp !== false ? 1 : 0,
    parsed.data.consentEmail !== false ? 1 : 0,
    parsed.data.consentSms ? 1 : 0,
    parsed.data.consentCall !== false ? 1 : 0,
    nowIso
  );
  const studentId = Number(sRes.lastInsertRowid);

  // Counsellors own leads they create; Team Lead/Manager can pick assignee
  const assigneeId = user.roleCode === 'COUNSELLOR'
    ? user.id
    : (parsed.data.assignedCounsellorId ?? null);

  let teamId = user.teamId;
  let assigneeName = 'Admissions Desk';
  if (assigneeId) {
    const aRow = db.prepare('SELECT name, team_id FROM users WHERE id = ?').get(assigneeId) as { name: string; team_id: number | null } | undefined;
    teamId = aRow?.team_id ?? teamId;
    if (aRow?.name) assigneeName = aRow.name;
  }

  const lRes = db.prepare(`
    INSERT INTO leads (institution_id, student_id, lead_code, programme_id, team_id, assigned_counsellor_id, source, stage, temperature, engagement_score, enquiry_date, next_follow_up_at, notes_summary, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'New Enquiry', 'Warm', 42, ?, ?, ?, ?, ?)
  `).run(
    user.institutionId, studentId, leadCode, prog.id, teamId, assigneeId,
    parsed.data.source, nowIso, new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    parsed.data.notesSummary || `Enquiry captured via ${parsed.data.source} for ${prog.name}.`,
    nowIso, nowIso
  );
  const leadId = Number(lRes.lastInsertRowid);

  db.prepare(`
    INSERT INTO admission_stage_history (lead_id, from_stage, to_stage, changed_by, reason, duration_hours, created_at)
    VALUES (?, NULL, 'New Enquiry', ?, 'Lead captured', 0, ?)
  `).run(leadId, user.id, nowIso);

  const channelNorm = parsed.data.source.toLowerCase().replace(/[^a-z]/g, '') || 'website';
  const ch = ['website', 'whatsapp', 'phone', 'sms', 'email', 'webchat', 'video', 'walkin'].includes(channelNorm) ? channelNorm : 'website';
  db.prepare(`
    INSERT INTO interaction_events (institution_id, student_id, lead_id, event_code, channel, direction, event_type, sender, counsellor_id, summary, delivery_status, is_simulated, idempotency_key, consent_ref, created_at)
    VALUES (?, ?, ?, ?, ?, 'Incoming', 'lead_captured', ?, ?, ?, 'Received', 1, ?, ?, ?)
  `).run(
    user.institutionId, studentId, leadId, `EVT-${leadId}-1`, ch,
    parsed.data.studentName.trim(), assigneeId,
    `New enquiry captured via ${parsed.data.source} for ${prog.name}.`,
    `create-${leadId}-1`, `CONSENT-${studentCode}`, nowIso
  );
  db.prepare('UPDATE communication_adapters SET total_events = total_events + 1, last_event_at = ? WHERE channel = ?').run(nowIso, ch);

  recalcAndPersistLeadScore(leadId);

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'LEAD_CREATED',
    entityType: 'lead',
    entityId: leadCode,
    details: `Created synthetic lead for ${prog.name} via ${parsed.data.source}.`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  // Trigger automated welcome email via Zoho Flow (respects email opt-in consent)
  const welcomeEmail = await triggerZohoFlowForLead({
    institutionId: user.institutionId,
    institutionName: user.institutionName,
    actorUserId: user.id,
    actorRole: user.roleCode,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    leadId,
    studentId,
    leadCode,
    studentCode,
    studentName: parsed.data.studentName.trim(),
    studentEmail: parsed.data.email.trim(),
    emailMasked: maskedE,
    consentEmail: parsed.data.consentEmail !== false,
    programmeName: prog.name,
    programmeCode: prog.code,
    preferredCampus: prog.campus,
    city: parsed.data.city.trim(),
    source: parsed.data.source,
    stage: 'New Enquiry',
    assignedCounsellorName: assigneeName,
    eventType: 'lead.captured',
  });

  res.status(201).json({
    id: leadId,
    leadCode,
    studentCode,
    possibleDuplicate: dup ? dup.student_code : null,
    welcomeEmail,
  });
});

// Explicitly block bulk export of student PII
app.post('/api/leads/export', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  writeSecurityEvent({
    institutionId: user.institutionId,
    eventType: 'BULK_EXPORT_ATTEMPT',
    severity: 'High',
    riskScore: 86,
    userId: user.id,
    deviceCode: user.deviceCode,
    ipAddress: req.clientIp || '127.0.0.1',
    resourceRef: '/api/leads/export',
    details: `${user.name} (${user.roleCode}) attempted a bulk export of student leads. Blocked by policy.`,
    recommendedAction: 'Confirm approved anonymised reporting workflow with department head.',
    status: 'Blocked',
  });
  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'EXPORT_BLOCKED',
    entityType: 'lead_collection',
    entityId: 'all',
    details: 'Unrestricted bulk export of identifiable student data is prohibited.',
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Denied',
  });
  res.status(403).json({
    error: 'Direct bulk export of identifiable student records is strictly blocked. Use the dual-authorised Just-in-Time Export workflow (max 100 records, 15-minute window, blinded DPO approval). This attempt has been logged.',
    code: 'BULK_EXPORT_BLOCKED',
  });
});

// =========================================================================
// Just-in-Time (JIT) Dual-Authorisation Export Governance Routes
// =========================================================================
app.get('/api/exports', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const isPrivileged = user.roleCode === 'MANAGER' || user.roleCode === 'SECURITY_ADMIN';
  expireStaleExportRequests();

  const baseSelect = `
    SELECT er.id, er.request_code AS requestCode, er.requested_by AS requestedById,
           er.justification, er.record_limit AS recordLimit,
           er.include_sensitive AS includeSensitive, er.director_status AS directorStatus,
           er.director_approved_at AS directorApprovedAt, er.dpo_status AS dpoStatus,
           er.dpo_approver_label AS dpoApproverLabel, er.dpo_approved_at AS dpoApprovedAt,
           er.status, er.expires_at AS expiresAt, er.downloaded_at AS downloadedAt,
           er.revoked_at AS revokedAt, er.records_exported AS recordsExported, er.created_at AS createdAt,
           uReq.name AS requestedByName, uReq.role_code AS requestedByRole,
           uDir.name AS directorApprovedByName
    FROM export_requests er
    JOIN users uReq ON uReq.id = er.requested_by
    LEFT JOIN users uDir ON uDir.id = er.director_approved_by
  `;

  const rows = (
    isPrivileged
      ? db.prepare(`${baseSelect} ORDER BY er.created_at DESC LIMIT 50`).all()
      : db.prepare(`${baseSelect} WHERE er.requested_by = ? ORDER BY er.created_at DESC LIMIT 50`).all(user.id)
  ) as Array<Record<string, unknown>>;

  const scopeLabel = (roleCode: unknown) => {
    if (roleCode === 'COUNSELLOR') return 'Assigned Leads Only';
    if (roleCode === 'TEAM_LEAD') return 'Team Leads Only';
    return 'Institutional Cohort';
  };

  let passkeyStatus = null;
  if (isPrivileged) {
    const exportKey = getPasskeyStatus('EDUCRM_EXPORT_PASSKEY');
    const dpoKey = getPasskeyStatus('EDUCRM_DPO_PASSKEY');
    passkeyStatus = {
      exportConfigured: exportKey.configured,
      exportSource: exportKey.source,
      exportEnvOverride: exportKey.envOverride,
      dpoConfigured: dpoKey.configured,
      dpoSource: dpoKey.source,
      dpoEnvOverride: dpoKey.envOverride,
    };
  }

  res.json({
    requests: rows.map((r) => ({
      ...r,
      includeSensitive: Boolean(r.includeSensitive),
      exportScope: scopeLabel(r.requestedByRole),
      // Strictly enforce blinded DPO identity regardless of stored row value
      dpoApproverLabel: 'Data Protection Officer (Identity Hidden)',
    })),
    passkeyStatus,
  });
});

app.post('/api/exports/passkeys/setup', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (!['MANAGER', 'SECURITY_ADMIN'].includes(user.roleCode)) {
    res.status(403).json({ error: 'Only Managers or Security Administrators can configure governance passkeys.' });
    return;
  }
  const parsed = z.object({
    keyName: z.enum(['EDUCRM_EXPORT_PASSKEY', 'EDUCRM_DPO_PASSKEY']),
    passkey: z.string().min(8, 'Passkey must be at least 8 characters.').max(128),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid passkey input.' });
    return;
  }

  const { keyName, passkey } = parsed.data;
  const current = getPasskeyStatus(keyName);
  if (current.envOverride) {
    res.status(409).json({ error: `${keyName} is managed by runtime environment secrets and cannot be overwritten from the UI.` });
    return;
  }
  if (current.configured) {
    res.status(409).json({ error: `${keyName} is already configured. To rotate it, set the environment secret in Settings → Secrets.` });
    return;
  }

  const { hash, salt } = hashPassword(passkey.trim());
  db.prepare(`
    INSERT INTO governance_passkeys (key_name, passkey_hash, passkey_salt, updated_at)
    VALUES (?, ?, ?, ?)
  `).run(keyName, hash, salt, new Date().toISOString());

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: keyName === 'EDUCRM_DPO_PASSKEY' ? null : user.id,
    actorRole: keyName === 'EDUCRM_DPO_PASSKEY' ? 'DPO_BLINDED' : user.roleCode,
    action: 'GOVERNANCE_PASSKEY_SET',
    entityType: 'governance_passkey',
    entityId: keyName,
    details: `${keyName} initialized using salted scrypt hashing (raw passkey never stored).`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  res.status(201).json({ ok: true, keyName, source: 'Configured in Database (scrypt)' });
});

app.post('/api/exports/request', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (!['COUNSELLOR', 'TEAM_LEAD', 'MANAGER'].includes(user.roleCode)) {
    res.status(403).json({ error: 'Security Administrators monitor and revoke exports rather than requesting student PII exports.' });
    return;
  }
  const parsed = z.object({
    justification: z.string().min(10, 'Provide a clear institutional justification (at least 10 characters).').max(500),
    recordLimit: z.number().int().min(1).max(100),
    includeSensitive: z.boolean().default(false),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid export request.' });
    return;
  }

  const nowIso = new Date().toISOString();
  const tenMinAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const recentCountRow = db.prepare(`
    SELECT COUNT(*) AS cnt FROM export_requests
    WHERE requested_by = ? AND created_at >= ?
  `).get(user.id, tenMinAgoIso) as { cnt: number };
  const recentCount = Number(recentCountRow?.cnt || 0);

  // Hard rate-limit & Critical Security Alarm on aggressive JIT request spam (>= 5 in 10 min)
  if (recentCount >= 5) {
    writeSecurityEvent({
      institutionId: user.institutionId,
      eventType: 'AGGRESSIVE_JIT_REQUESTS',
      severity: 'Critical',
      riskScore: 96,
      userId: user.id,
      deviceCode: user.deviceCode,
      ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: '/api/exports/request',
      details: `${user.name} (${user.roleCode}) exceeded JIT export request limit (${recentCount + 1} attempts in 10 min). Further requests blocked.`,
      recommendedAction: 'Investigate account for insider exfiltration attempts and revoke active sessions if suspicious.',
      status: 'Blocked',
    });
    writeAudit({
      institutionId: user.institutionId,
      actorUserId: user.id,
      actorRole: user.roleCode,
      action: 'EXPORT_SPAM_BLOCKED',
      entityType: 'export_request',
      entityId: `USER-${user.id}`,
      details: `Blocked aggressive JIT export request burst (${recentCount} already submitted in 10 minutes).`,
      ipAddress: req.clientIp || '127.0.0.1',
      deviceCode: user.deviceCode,
      outcome: 'Denied',
    });
    notifySecurityAndManagers({
      institutionId: user.institutionId,
      title: 'Critical Alarm: Aggressive JIT Export Spam',
      body: `${user.name} (${user.roleLabel}) attempted ${recentCount + 1} JIT export requests in 10 minutes. Request blocked (HTTP 429).`,
      includeManagers: true,
    });
    res.status(429).json({
      error: 'Too many JIT export requests in a short window. This activity has triggered a Critical Security Alarm and been blocked.',
    });
    return;
  }

  const scopeCode =
    user.roleCode === 'COUNSELLOR' ? 'OWN_ASSIGNED' : user.roleCode === 'TEAM_LEAD' ? 'TEAM_SCOPED' : 'INSTITUTIONAL';
  const requestCode = `EXP-26-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const result = db.prepare(`
    INSERT INTO export_requests (
      institution_id, request_code, requested_by, justification, record_limit, include_sensitive,
      director_status, dpo_status, dpo_approver_label, status, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, 'Pending', 'Pending', 'Data Protection Officer (Identity Hidden)', 'Pending Approval', ?)
  `).run(
    user.institutionId,
    requestCode,
    user.id,
    parsed.data.justification.trim(),
    parsed.data.recordLimit,
    parsed.data.includeSensitive ? 1 : 0,
    nowIso
  );

  // Flag High-severity behaviour alarm on 3rd–5th aggressive JIT click in 10 minutes
  const totalIn10Min = recentCount + 1;
  if (totalIn10Min >= 3) {
    writeSecurityEvent({
      institutionId: user.institutionId,
      eventType: 'AGGRESSIVE_JIT_REQUESTS',
      severity: 'High',
      riskScore: Math.min(92, 72 + totalIn10Min * 4),
      userId: user.id,
      deviceCode: user.deviceCode,
      ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: requestCode,
      details: `Rapid JIT export request burst detected: ${user.name} (${user.roleCode}) submitted ${totalIn10Min} requests in 10 minutes.`,
      recommendedAction: 'Review requester activity before approving any pending export grants.',
      status: 'Open',
    });
    writeAudit({
      institutionId: user.institutionId,
      actorUserId: user.id,
      actorRole: user.roleCode,
      action: 'AGGRESSIVE_JIT_FLAGGED',
      entityType: 'export_request',
      entityId: requestCode,
      details: `Flagged unusual JIT request frequency (${totalIn10Min} requests in 10 minutes).`,
      ipAddress: req.clientIp || '127.0.0.1',
      deviceCode: user.deviceCode,
      outcome: 'Flagged',
    });
    notifySecurityAndManagers({
      institutionId: user.institutionId,
      title: `Security Alert: Rapid JIT Export Requests (${totalIn10Min}/10m)`,
      body: `${user.name} (${user.roleLabel}) raised ${totalIn10Min} JIT export requests within 10 minutes. Review in Security Centre.`,
      includeManagers: true,
    });
  }

  // Flag repeated unmasked sensitive PII requests from non-managers in 30 minutes
  if (parsed.data.includeSensitive && user.roleCode !== 'MANAGER') {
    const thirtyMinAgoIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const sensRow = db.prepare(`
      SELECT COUNT(*) AS cnt FROM export_requests
      WHERE requested_by = ? AND include_sensitive = 1 AND created_at >= ?
    `).get(user.id, thirtyMinAgoIso) as { cnt: number };
    if (Number(sensRow?.cnt || 0) >= 2) {
      writeSecurityEvent({
        institutionId: user.institutionId,
        eventType: 'SENSITIVE_PII_ESCALATION',
        severity: 'High',
        riskScore: 86,
        userId: user.id,
        deviceCode: user.deviceCode,
        ipAddress: req.clientIp || '127.0.0.1',
        resourceRef: requestCode,
        details: `${user.name} (${user.roleCode}) requested unmasked phone/email exports ${sensRow.cnt} times in 30 minutes.`,
        recommendedAction: 'Confirm strict business necessity before approving unmasked contact exports.',
        status: 'Open',
      });
      notifySecurityAndManagers({
        institutionId: user.institutionId,
        title: 'Security Alert: Repeated Unmasked PII Requests',
        body: `${user.name} requested unmasked phone/email exports ${sensRow.cnt} times in 30 minutes (${requestCode}).`,
        includeManagers: true,
      });
    }
  }

  // Notify Admissions Managers when a Counsellor or Team Lead applies for a JIT export
  if (user.roleCode !== 'MANAGER') {
    const managers = db.prepare(`SELECT id FROM users WHERE role_code = 'MANAGER' AND is_active = 1`).all() as Array<{ id: number }>;
    for (const mgr of managers) {
      db.prepare(`
        INSERT INTO notifications (institution_id, user_id, title, body, link_page, is_read, created_at)
        VALUES (?, ?, ?, ?, 'leads', 0, ?)
      `).run(
        user.institutionId,
        mgr.id,
        `JIT Export Request (${requestCode})`,
        `${user.name} (${user.roleLabel}) requested up to ${parsed.data.recordLimit} records (${scopeCode}). Dual approval required.`,
        nowIso
      );
    }
  }

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'EXPORT_REQUESTED',
    entityType: 'export_request',
    entityId: requestCode,
    details: `Requested JIT export (scope=${scopeCode}, max ${parsed.data.recordLimit} records, sensitive=${parsed.data.includeSensitive ? 'YES' : 'NO'}). Dual approval required.`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  res.status(201).json({
    id: Number(result.lastInsertRowid),
    requestCode,
    scope: scopeCode,
    anomalyFlagged: totalIn10Min >= 3,
  });
});

app.post('/api/exports/:id/approve-director', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (user.roleCode !== 'MANAGER') {
    res.status(403).json({ error: 'Only the Admissions Director (Manager role) can complete Stage 1 approval.' });
    return;
  }
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM export_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Export request not found.' });
    return;
  }
  if (row.status !== 'Pending Approval') {
    res.status(400).json({ error: `Request is already ${String(row.status)}.` });
    return;
  }

  const nowIso = new Date().toISOString();
  const bothApproved = row.dpo_status === 'Approved';
  const expiresAt = bothApproved ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
  const nextStatus = bothApproved ? 'Ready' : 'Pending Approval';

  db.prepare(`
    UPDATE export_requests
    SET director_status = 'Approved', director_approved_by = ?, director_approved_at = ?,
        status = ?, expires_at = COALESCE(?, expires_at)
    WHERE id = ?
  `).run(user.id, nowIso, nextStatus, expiresAt, id);

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'EXPORT_DIRECTOR_APPROVED',
    entityType: 'export_request',
    entityId: String(row.request_code),
    details: bothApproved
      ? 'Stage 1 Admissions Director approval granted. Dual authorisation complete — 15-minute JIT window activated.'
      : 'Stage 1 Admissions Director approval granted. Waiting on blinded DPO approval.',
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  res.json({ ok: true, status: nextStatus, expiresAt });
});

app.post('/api/exports/:id/approve-dpo', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (!['MANAGER', 'SECURITY_ADMIN'].includes(user.roleCode)) {
    res.status(403).json({ error: 'Unauthorised role for DPO approval submission.' });
    return;
  }
  if (!verifyRateLimit(passkeyRateBuckets, `dpo:${user.id}`, 8, 5 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many DPO passkey attempts. Please wait 5 minutes.' });
    return;
  }

  const parsed = z.object({ dpoPasskey: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'DPO passkey is required.' });
    return;
  }

  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM export_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Export request not found.' });
    return;
  }
  if (row.status !== 'Pending Approval') {
    res.status(400).json({ error: `Request is already ${String(row.status)}.` });
    return;
  }

  if (!getPasskeyStatus('EDUCRM_DPO_PASSKEY').configured) {
    res.status(400).json({ error: 'DPO passkey is not configured yet. Configure it in the passkey setup panel first.' });
    return;
  }

  if (!verifyGovernancePasskey('EDUCRM_DPO_PASSKEY', parsed.data.dpoPasskey)) {
    const tenMinAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const failRow = db.prepare(`
      SELECT COUNT(*) AS cnt FROM security_events
      WHERE user_id = ? AND event_type = 'EXPORT_DPO_AUTH_FAILED' AND created_at >= ?
    `).get(user.id, tenMinAgoIso) as { cnt: number };
    const isRepeat = Number(failRow?.cnt || 0) >= 1;

    writeSecurityEvent({
      institutionId: user.institutionId,
      eventType: 'EXPORT_DPO_AUTH_FAILED',
      severity: isRepeat ? 'Critical' : 'High',
      riskScore: isRepeat ? 94 : 84,
      userId: user.id,
      deviceCode: user.deviceCode,
      ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: String(row.request_code),
      details: 'Invalid blinded Data Protection Officer passkey submitted during dual-authorisation.',
      recommendedAction: 'Verify authorised DPO credential and monitor for insider misuse.',
      status: 'Blocked',
    });
    writeAudit({
      institutionId: user.institutionId,
      actorUserId: user.id,
      actorRole: user.roleCode,
      action: 'EXPORT_DPO_AUTH_FAILED',
      entityType: 'export_request',
      entityId: String(row.request_code),
      details: 'Rejected invalid blinded DPO passkey.',
      ipAddress: req.clientIp || '127.0.0.1',
      deviceCode: user.deviceCode,
      outcome: 'Denied',
    });
    notifySecurityAndManagers({
      institutionId: user.institutionId,
      title: isRepeat ? 'Critical Alarm: Repeated DPO Passkey Failures' : 'Security Alert: Invalid DPO Passkey Attempt',
      body: `An invalid blinded DPO passkey was entered for ${String(row.request_code)}. Review Security Centre immediately.`,
      includeManagers: false,
    });
    res.status(403).json({ error: 'Invalid DPO passkey. Attempt logged and Security Head alerted.' });
    return;
  }

  const nowIso = new Date().toISOString();
  const bothApproved = row.director_status === 'Approved';
  const expiresAt = bothApproved ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
  const nextStatus = bothApproved ? 'Ready' : 'Pending Approval';

  // Intentionally do NOT store req.user.id or identity for the blinded DPO approval
  db.prepare(`
    UPDATE export_requests
    SET dpo_status = 'Approved', dpo_approver_label = 'Data Protection Officer (Identity Hidden)',
        dpo_approved_at = ?, status = ?, expires_at = COALESCE(?, expires_at)
    WHERE id = ?
  `).run(nowIso, nextStatus, expiresAt, id);

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: null,
    actorRole: 'DPO_BLINDED',
    action: 'EXPORT_DPO_APPROVED',
    entityType: 'export_request',
    entityId: String(row.request_code),
    details: bothApproved
      ? 'Blinded DPO approval granted. Dual authorisation complete — 15-minute JIT window activated.'
      : 'Blinded DPO approval granted. Waiting on Admissions Director approval.',
    ipAddress: 'REDACTED',
    deviceCode: 'DPO-BLINDED',
    outcome: 'Allowed',
  });

  res.json({ ok: true, status: nextStatus, expiresAt, dpoApproverLabel: 'Data Protection Officer (Identity Hidden)' });
});

app.post('/api/exports/:id/issue-download', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (!verifyRateLimit(passkeyRateBuckets, `exp:${user.id}`, 8, 5 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many export passkey attempts. Please wait 5 minutes.' });
    return;
  }
  expireStaleExportRequests();

  const parsed = z.object({ exportPasskey: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Manager Export Passkey is required.' });
    return;
  }

  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM export_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Export request not found.' });
    return;
  }

  const isOwner = Number(row.requested_by) === user.id;
  if (user.roleCode !== 'MANAGER' && !isOwner) {
    writeSecurityEvent({
      institutionId: user.institutionId,
      eventType: 'UNAUTHORISED_RECORD_ACCESS',
      severity: 'High',
      riskScore: 88,
      userId: user.id,
      deviceCode: user.deviceCode,
      ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: String(row.request_code),
      details: `${user.name} (${user.roleCode}) attempted to download another user's approved JIT export ${String(row.request_code)}.`,
      recommendedAction: 'Audit account activity and confirm export token custody.',
      status: 'Blocked',
    });
    notifySecurityAndManagers({
      institutionId: user.institutionId,
      title: 'Security Alert: Cross-User Export Download Blocked',
      body: `${user.name} tried to redeem export request ${String(row.request_code)} owned by another user.`,
      includeManagers: true,
    });
    res.status(403).json({ error: 'You are not authorised to download another user’s export request.' });
    return;
  }

  if (row.director_status !== 'Approved' || row.dpo_status !== 'Approved' || row.status !== 'Ready') {
    res.status(403).json({ error: `Export cannot be issued while status is "${String(row.status)}". Both Admissions Director and DPO approvals are required.` });
    return;
  }
  if (!getPasskeyStatus('EDUCRM_EXPORT_PASSKEY').configured) {
    res.status(400).json({ error: 'Manager Export Passkey is not configured yet. Ask a Manager or Security Admin to configure it first.' });
    return;
  }
  if (!verifyGovernancePasskey('EDUCRM_EXPORT_PASSKEY', parsed.data.exportPasskey)) {
    const tenMinAgoIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const failRow = db.prepare(`
      SELECT COUNT(*) AS cnt FROM security_events
      WHERE user_id = ? AND event_type = 'EXPORT_PASSKEY_FAILED' AND created_at >= ?
    `).get(user.id, tenMinAgoIso) as { cnt: number };
    const isRepeat = Number(failRow?.cnt || 0) >= 1;

    writeSecurityEvent({
      institutionId: user.institutionId,
      eventType: 'EXPORT_PASSKEY_FAILED',
      severity: isRepeat ? 'Critical' : 'High',
      riskScore: isRepeat ? 94 : 81,
      userId: user.id,
      deviceCode: user.deviceCode,
      ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: String(row.request_code),
      details: `${user.name} (${user.roleCode}) entered an invalid Manager Export Passkey for ${String(row.request_code)}.`,
      recommendedAction: 'Confirm authorised manager credential and monitor for brute-force attempts.',
      status: 'Blocked',
    });
    writeAudit({
      institutionId: user.institutionId,
      actorUserId: user.id,
      actorRole: user.roleCode,
      action: 'EXPORT_PASSKEY_FAILED',
      entityType: 'export_request',
      entityId: String(row.request_code),
      details: 'Invalid Manager Export Passkey rejected.',
      ipAddress: req.clientIp || '127.0.0.1',
      deviceCode: user.deviceCode,
      outcome: 'Denied',
    });
    notifySecurityAndManagers({
      institutionId: user.institutionId,
      title: isRepeat ? 'Critical Alarm: Repeated Export Passkey Failures' : 'Security Alert: Invalid Export Passkey Attempt',
      body: `${user.name} (${user.roleLabel}) entered an invalid Manager Export Passkey for ${String(row.request_code)}.`,
      includeManagers: true,
    });
    res.status(403).json({ error: 'Invalid Manager Export Passkey. Attempt logged and Security Head alerted.' });
    return;
  }

  const downloadToken = generateSessionToken();
  const tokenHash = hashToken(downloadToken);
  db.prepare(`
    UPDATE export_requests SET download_token_hash = ? WHERE id = ? AND status = 'Ready'
  `).run(tokenHash, id);

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'EXPORT_TOKEN_ISSUED',
    entityType: 'export_request',
    entityId: String(row.request_code),
    details: `Single-use JIT download token issued (expires ${String(row.expires_at)}).`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  res.json({
    downloadToken,
    requestCode: row.request_code,
    expiresAt: row.expires_at,
    recordLimit: row.record_limit,
    includeSensitive: Boolean(row.include_sensitive),
  });
});

app.get('/api/exports/download/:token', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  expireStaleExportRequests();

  const rawToken = String(req.params.token || '');
  if (rawToken.length < 16) {
    res.status(400).json({ error: 'Invalid download token.' });
    return;
  }
  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();
  const row = db.prepare(`
    SELECT * FROM export_requests
    WHERE download_token_hash = ? AND status = 'Ready' AND expires_at > ?
  `).get(tokenHash, nowIso) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(403).json({ error: 'This export link has expired, been revoked, or already been used.' });
    return;
  }

  const isOwner = Number(row.requested_by) === user.id;
  if (user.roleCode !== 'MANAGER' && !isOwner) {
    res.status(403).json({ error: 'You are not authorised to redeem this export download link.' });
    return;
  }

  const recordLimit = Math.min(100, Math.max(1, Number(row.record_limit) || 100));
  const includeSensitive = Number(row.include_sensitive) === 1;

  // Atomically consume & revoke the single-use token before streaming records
  const claim = db.prepare(`
    UPDATE export_requests
    SET status = 'Downloaded', download_token_hash = NULL, downloaded_at = ?, revoked_at = ?
    WHERE id = ? AND status = 'Ready' AND download_token_hash = ?
  `).run(nowIso, nowIso, Number(row.id), tokenHash);
  if (claim.changes !== 1) {
    res.status(403).json({ error: 'This export link has already been consumed.' });
    return;
  }

  // Enforce the original requester's record-level RBAC scope when exporting CSV rows
  const requester = db.prepare('SELECT id, email, role_code, team_id FROM users WHERE id = ?').get(Number(row.requested_by)) as
    | { id: number; email: string; role_code: string; team_id: number | null }
    | undefined;

  let scopeWhere = 'l.archived_at IS NULL';
  const queryParams: Array<number> = [];
  if (requester?.role_code === 'COUNSELLOR') {
    scopeWhere += ' AND l.assigned_counsellor_id = ?';
    queryParams.push(requester.id);
  } else if (requester?.role_code === 'TEAM_LEAD') {
    scopeWhere += ' AND l.team_id = ?';
    queryParams.push(requester.team_id ?? -1);
  }
  queryParams.push(recordLimit);

  const leads = db.prepare(`
    SELECT l.lead_code AS leadCode, s.full_name AS studentName,
           s.phone_masked AS phoneMasked, s.email_masked AS emailMasked,
           s.phone_enc AS phoneEnc, s.email_enc AS emailEnc,
           p.code AS programmeCode, p.name AS programmeName,
           s.preferred_campus AS campus, s.city, l.source, l.stage,
           l.temperature, l.engagement_score AS engagementScore,
           COALESCE(u.name, 'Unassigned') AS counsellorName,
           l.created_at AS createdAt
    FROM leads l
    JOIN students s ON s.id = l.student_id
    JOIN programmes p ON p.id = l.programme_id
    LEFT JOIN users u ON u.id = l.assigned_counsellor_id
    WHERE ${scopeWhere}
    ORDER BY l.created_at DESC
    LIMIT ?
  `).all(...queryParams) as Array<Record<string, unknown>>;

  db.prepare('UPDATE export_requests SET records_exported = ? WHERE id = ?').run(leads.length, Number(row.id));

  const reqByTrace = requester ? ` | ReqBy=${requester.id}:${requester.email}` : '';
  const watermark = `User=${user.id}:${user.email}${reqByTrace} | Req=${String(row.request_code)} | Device=${user.deviceCode} | ExportedAt=${nowIso}`;
  const header = includeSensitive
    ? ['lead_code', 'student_name', 'phone_unmasked', 'email_unmasked', 'programme_code', 'programme_name', 'campus', 'city', 'source', 'stage', 'temperature', 'engagement_score', 'counsellor', 'created_at', 'watermark_trace']
    : ['lead_code', 'student_name', 'phone_masked', 'email_masked', 'programme_code', 'programme_name', 'campus', 'city', 'source', 'stage', 'temperature', 'engagement_score', 'counsellor', 'created_at', 'watermark_trace'];

  const lines = [header.join(',')];
  for (const l of leads) {
    const phoneVal = includeSensitive ? (decryptField(String(l.phoneEnc)) || String(l.phoneMasked)) : String(l.phoneMasked);
    const emailVal = includeSensitive ? (decryptField(String(l.emailEnc)) || String(l.emailMasked)) : String(l.emailMasked);
    lines.push([
      csvEscape(l.leadCode),
      csvEscape(l.studentName),
      csvEscape(phoneVal),
      csvEscape(emailVal),
      csvEscape(l.programmeCode),
      csvEscape(l.programmeName),
      csvEscape(l.campus),
      csvEscape(l.city),
      csvEscape(l.source),
      csvEscape(l.stage),
      csvEscape(l.temperature),
      csvEscape(l.engagementScore),
      csvEscape(l.counsellorName),
      csvEscape(l.createdAt),
      csvEscape(watermark),
    ].join(','));
  }

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'EXPORT_DOWNLOADED',
    entityType: 'export_request',
    entityId: String(row.request_code),
    details: `Downloaded ${leads.length} watermarked records (sensitive=${includeSensitive ? 'YES' : 'NO'}). Token immediately revoked.`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  // Alert Security Admins for visibility without revealing DPO identity
  const secAdmins = db.prepare(`SELECT id FROM users WHERE role_code = 'SECURITY_ADMIN'`).all() as Array<{ id: number }>;
  for (const adm of secAdmins) {
    db.prepare(`
      INSERT INTO notifications (institution_id, user_id, title, body, link_page, is_read, created_at)
      VALUES (?, ?, ?, ?, 'security', 0, ?)
    `).run(
      user.institutionId,
      adm.id,
      `JIT Export Completed (${String(row.request_code)})`,
      `${user.name} exported ${leads.length} watermarked records (${includeSensitive ? 'unmasked PII' : 'masked contact fields'}). Permission auto-revoked.`,
      nowIso
    );
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="educrm-jit-export-${String(row.request_code)}.csv"`);
  res.setHeader('Cache-Control', 'no-store, private');
  res.send(lines.join('\r\n'));
});

app.post('/api/exports/:id/revoke', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const isPrivileged = user.roleCode === 'MANAGER' || user.roleCode === 'SECURITY_ADMIN';
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM export_requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Export request not found.' });
    return;
  }

  const isOwnPending = Number(row.requested_by) === user.id && row.status === 'Pending Approval';
  if (!isPrivileged && !isOwnPending) {
    res.status(403).json({ error: 'You may only cancel your own pending export request.' });
    return;
  }

  const updated = isPrivileged
    ? db.prepare(`
        UPDATE export_requests
        SET status = 'Revoked', download_token_hash = NULL, revoked_at = ?
        WHERE id = ? AND status IN ('Pending Approval', 'Ready')
      `).run(new Date().toISOString(), id)
    : db.prepare(`
        UPDATE export_requests
        SET status = 'Revoked', download_token_hash = NULL, revoked_at = ?
        WHERE id = ? AND requested_by = ? AND status = 'Pending Approval'
      `).run(new Date().toISOString(), id, user.id);

  if (updated.changes !== 1) {
    res.status(400).json({ error: 'Request can no longer be cancelled or revoked.' });
    return;
  }

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: isPrivileged ? 'EXPORT_REVOKED' : 'EXPORT_REQUEST_CANCELLED',
    entityType: 'export_request',
    entityId: String(row.request_code),
    details: isPrivileged
      ? 'Export permission manually revoked and download token cleared.'
      : 'Requester cancelled their own pending JIT export request.',
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });
  res.json({ ok: true });
});

app.get('/api/leads/duplicates', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleCode === 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Student identity inspection restricted for Security Admin.' });
    return;
  }
  const dups = db.prepare(`
    SELECT s.full_name AS studentName, s.phone_masked AS phoneMasked, COUNT(*) AS count,
           GROUP_CONCAT(l.lead_code, ', ') AS leadCodes, GROUP_CONCAT(l.id, ',') AS leadIds
    FROM students s JOIN leads l ON l.student_id = s.id
    WHERE l.archived_at IS NULL
    GROUP BY LOWER(s.full_name), s.phone_masked
    HAVING COUNT(*) > 1
  `).all();
  res.json({ duplicates: dups });
});

app.get('/api/leads/:id', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const leadId = Number(req.params.id);
  if (!Number.isInteger(leadId) || leadId <= 0) {
    res.status(400).json({ error: 'Invalid lead ID.' });
    return;
  }

  const row = db.prepare(`
    SELECT l.*, s.student_code, s.full_name, s.phone_masked, s.email_masked, s.qualification,
           s.preferred_campus, s.city, s.consent_whatsapp, s.consent_email, s.consent_sms, s.consent_call,
           p.code AS programme_code, p.name AS programme_name, p.level AS programme_level, p.annual_fee_inr,
           t.name AS team_name, u.name AS counsellor_name,
           (SELECT MAX(ie.created_at) FROM interaction_events ie WHERE ie.lead_id = l.id) AS last_interaction_at,
           (SELECT ie.channel FROM interaction_events ie WHERE ie.lead_id = l.id ORDER BY ie.created_at DESC LIMIT 1) AS last_channel,
           (SELECT COUNT(*) FROM interaction_events ie WHERE ie.lead_id = l.id) AS interaction_count,
           (SELECT aa.status FROM admission_applications aa WHERE aa.lead_id = l.id LIMIT 1) AS application_status
    FROM leads l
    JOIN students s ON s.id = l.student_id
    JOIN programmes p ON p.id = l.programme_id
    LEFT JOIN teams t ON t.id = l.team_id
    LEFT JOIN users u ON u.id = l.assigned_counsellor_id
    WHERE l.id = ?
  `).get(leadId) as Record<string, unknown> | undefined;

  if (!row) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }

  if (!canAccessLead(user, {
    assigned_counsellor_id: row.assigned_counsellor_id ? Number(row.assigned_counsellor_id) : null,
    team_id: row.team_id ? Number(row.team_id) : null,
  })) {
    writeSecurityEvent({
      eventType: 'UNAUTHORISED_RECORD_ACCESS',
      severity: 'High',
      riskScore: 74,
      userId: user.id,
      deviceCode: user.deviceCode,
      ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: `/api/leads/${leadId}`,
      details: `${user.name} attempted to access unassigned lead ${String(row.lead_code)}.`,
      recommendedAction: 'Audit RBAC assignment scope and user request.',
      status: 'Blocked',
    });
    writeAudit({
      actorUserId: user.id,
      actorRole: user.roleCode,
      action: 'LEAD_ACCESS_DENIED',
      entityType: 'lead',
      entityId: String(row.lead_code),
      details: 'Record-level permission denied access to unassigned lead.',
      ipAddress: req.clientIp || '127.0.0.1',
      deviceCode: user.deviceCode,
      outcome: 'Denied',
    });
    res.status(403).json({ error: 'You are not authorised to view this student record.' });
    return;
  }

  // Track viewing frequency for anomaly detection (5-minute rolling window; production spike threshold: 300 records / 5 min)
  const nowMs = Date.now();
  const prevViews = (profileViewHistory.get(user.id) || []).filter((t) => nowMs - t < 5 * 60 * 1000);
  prevViews.push(nowMs);
  profileViewHistory.set(user.id, prevViews);
  if (prevViews.length >= 18) {
    const risk = computeAnomalyRiskScore({
      recentProfileViewsIn10Min: prevViews.length,
      recentFailedLoginsIn15Min: 0,
      exportAttemptsIn1Hour: 0,
      isUnusualHour: false,
      isUnregisteredDevice: false,
      isUnauthorisedNetwork: false,
    });
    writeSecurityEvent({
      eventType: 'HIGH_FREQ_VIEWING',
      severity: risk.severity,
      riskScore: risk.riskScore,
      userId: user.id,
      deviceCode: user.deviceCode,
      ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: `/api/leads/${leadId}`,
      details: `High-frequency student record viewing: ${prevViews.length} views in 5 minutes (demo sensitivity; production spike rule: 300 records / 5 min).`,
      recommendedAction: 'Review user activity for potential scraping or insider exfiltration.',
      status: 'Open',
    });
  }

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'LEAD_VIEWED',
    entityType: 'lead',
    entityId: String(row.lead_code),
    details: 'Opened student profile overview.',
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  const interactions = db.prepare(`
    SELECT ie.id, ie.event_code AS eventCode, ie.student_id AS studentId, ie.lead_id AS leadId,
           ie.channel, ie.direction, ie.event_type AS eventType, ie.sender,
           ie.counsellor_id AS counsellorId, u.name AS counsellorName,
           ie.summary, ie.delivery_status AS deliveryStatus, ie.is_simulated AS isSimulated,
           ie.consent_ref AS consentRef, ie.created_at AS createdAt
    FROM interaction_events ie
    LEFT JOIN users u ON u.id = ie.counsellor_id
    WHERE ie.lead_id = ?
    ORDER BY ie.created_at DESC
  `).all(leadId);

  const sessions = db.prepare(`
    SELECT cs.id, cs.lead_id AS leadId, cs.student_id AS studentId, cs.counsellor_id AS counsellorId,
           u.name AS counsellorName, cs.scheduled_at AS scheduledAt, cs.mode, cs.status, cs.outcome, cs.notes
    FROM counselling_sessions cs
    JOIN users u ON u.id = cs.counsellor_id
    WHERE cs.lead_id = ?
    ORDER BY cs.scheduled_at DESC
  `).all(leadId);

  const applications = db.prepare(`
    SELECT aa.id, aa.application_no AS applicationNo, p.name AS programmeName, aa.status,
           aa.fee_status AS feeStatus, aa.fee_paid_inr AS feePaidInr, aa.submitted_at AS submittedAt,
           aa.decision_at AS decisionAt, aa.updated_at AS updatedAt
    FROM admission_applications aa
    JOIN programmes p ON p.id = aa.programme_id
    WHERE aa.lead_id = ?
  `).all(leadId);

  const documents = db.prepare(`
    SELECT d.id, d.doc_type AS docType, d.file_name AS fileName, d.status, u.name AS verifiedByName, d.updated_at AS updatedAt
    FROM documents d LEFT JOIN users u ON u.id = d.verified_by
    WHERE d.lead_id = ?
  `).all(leadId);

  const tasks = db.prepare(`
    SELECT t.id, t.category, t.title, t.priority, t.status, t.due_at AS dueAt, t.completed_at AS completedAt,
           u.name AS assignedToName, t.notes
    FROM tasks t JOIN users u ON u.id = t.assigned_to
    WHERE t.lead_id = ? ORDER BY t.due_at ASC
  `).all(leadId);

  const notes = db.prepare(`
    SELECT n.id, n.content, u.name AS authorName, n.created_at AS createdAt
    FROM counselling_notes n JOIN users u ON u.id = n.author_id
    WHERE n.lead_id = ? ORDER BY n.created_at DESC
  `).all(leadId);

  const stageHistory = db.prepare(`
    SELECT h.id, h.from_stage AS fromStage, h.to_stage AS toStage, u.name AS changedByName,
           h.reason, h.duration_hours AS durationHours, h.created_at AS createdAt
    FROM admission_stage_history h LEFT JOIN users u ON u.id = h.changed_by
    WHERE h.lead_id = ? ORDER BY h.created_at DESC
  `).all(leadId);

  const assessments = db.prepare(`
    SELECT a.id, a.lead_id AS leadId, a.temperature, a.engagement_score AS engagementScore,
           a.reasons_json, a.recommended_action AS recommendedAction, a.model_label AS modelLabel,
           u.name AS overriddenByName, a.override_reason AS overrideReason, a.is_override AS isOverride,
           a.created_at AS createdAt
    FROM ai_lead_assessments a LEFT JOIN users u ON u.id = a.overridden_by
    WHERE a.lead_id = ? ORDER BY a.created_at DESC LIMIT 6
  `).all(leadId).map((a) => ({
    ...a,
    reasons: JSON.parse(String(a.reasons_json || '[]')),
    isOverride: Number(a.isOverride) === 1,
  }));

  const summaries = db.prepare(`
    SELECT sm.id, sm.lead_id AS leadId, sm.student_id AS studentId, u1.name AS generatedByName,
           sm.trigger_type AS triggerType, sm.summary_json, sm.status, u2.name AS reviewedByName,
           sm.reviewed_at AS reviewedAt, sm.created_at AS createdAt
    FROM ai_summaries sm
    LEFT JOIN users u1 ON u1.id = sm.generated_by
    LEFT JOIN users u2 ON u2.id = sm.reviewed_by
    WHERE sm.lead_id = ? ORDER BY sm.created_at DESC LIMIT 5
  `).all(leadId).map((sm) => ({
    ...sm,
    summary: JSON.parse(String(sm.summary_json || '{}')),
  }));

  const auditHistory = ['TEAM_LEAD', 'MANAGER', 'SECURITY_ADMIN'].includes(user.roleCode)
    ? db.prepare(`
        SELECT al.id, u.name AS actorName, al.actor_role AS actorRole, al.action,
               al.details, al.outcome, al.device_code AS deviceCode, al.created_at AS createdAt
        FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_user_id
        WHERE al.entity_id = ? ORDER BY al.created_at DESC LIMIT 25
      `).all(String(row.lead_code))
    : [];

  const zohoFlowLogs = db.prepare(`
    SELECT id, event_type AS eventType, trigger_mode AS triggerMode, status,
           http_status AS httpStatus, summary, recipient_masked AS recipientMasked,
           created_at AS createdAt
    FROM zoho_flow_logs
    WHERE lead_id = ?
    ORDER BY created_at DESC
    LIMIT 10
  `).all(leadId).map((zRow) => ({
    ...zRow,
    recipientMasked: user.roleCode === 'SECURITY_ADMIN' ? 'REDACTED' : zRow.recipientMasked,
  }));

  res.json({
    lead: mapLeadRow(row, user.roleCode),
    interactions: interactions.map((i) => ({ ...i, isSimulated: Number(i.isSimulated) === 1 })),
    sessions,
    applications,
    documents,
    tasks,
    notes,
    stageHistory,
    assessments,
    summaries,
    auditHistory,
    zohoFlowLogs,
    canViewAudit: ['TEAM_LEAD', 'MANAGER', 'SECURITY_ADMIN'].includes(user.roleCode),
    canRevealContact: user.roleCode !== 'SECURITY_ADMIN',
  });
});

// Single-record contact reveal (audited; strictly denied for Security Admin)
app.post('/api/leads/:id/reveal-contact', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const leadId = Number(req.params.id);
  const row = db.prepare(`
    SELECT l.id, l.lead_code, l.assigned_counsellor_id, l.team_id, s.phone_enc, s.email_enc, s.phone_masked, s.email_masked
    FROM leads l JOIN students s ON s.id = l.student_id WHERE l.id = ?
  `).get(leadId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }

  if (user.roleCode === 'SECURITY_ADMIN' && getPolicyEnabled('block_secadmin_pii')) {
    writeAudit({
      actorUserId: user.id, actorRole: user.roleCode,
      action: 'PII_REVEAL_DENIED', entityType: 'lead', entityId: String(row.lead_code),
      details: 'Security Admin role does not automatically hold unrestricted student contact PII access.',
      ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Denied',
    });
    res.status(403).json({ error: 'Policy denies unrestricted student contact reveal for Security Administrators.' });
    return;
  }

  if (!canAccessLead(user, {
    assigned_counsellor_id: row.assigned_counsellor_id ? Number(row.assigned_counsellor_id) : null,
    team_id: row.team_id ? Number(row.team_id) : null,
  })) {
    res.status(403).json({ error: 'Not authorised to reveal this contact.' });
    return;
  }

  const phone = decryptField(String(row.phone_enc)) || `${String(row.phone_masked)} (key rotated)`;
  const email = decryptField(String(row.email_enc)) || `${String(row.email_masked)} (key rotated)`;
  writeAudit({
    actorUserId: user.id, actorRole: user.roleCode,
    action: 'PII_CONTACT_REVEALED', entityType: 'lead', entityId: String(row.lead_code),
    details: 'Single-record contact detail revealed for authorised counselling workflow.',
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Allowed',
  });
  res.json({ phone, email });
});

app.patch('/api/leads/:id/stage', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const leadId = Number(req.params.id);
  const parsed = z.object({
    stage: z.enum(PIPELINE_STAGES),
    reason: z.string().max(300).optional(),
    lostReason: z.string().max(200).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid stage update.' });
    return;
  }
  const lead = db.prepare('SELECT id, lead_code, student_id, programme_id, stage, assigned_counsellor_id, team_id, updated_at FROM leads WHERE id = ?').get(leadId) as Record<string, unknown> | undefined;
  if (!lead) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  if (user.roleCode === 'SECURITY_ADMIN' || !canAccessLead(user, {
    assigned_counsellor_id: lead.assigned_counsellor_id ? Number(lead.assigned_counsellor_id) : null,
    team_id: lead.team_id ? Number(lead.team_id) : null,
  })) {
    res.status(403).json({ error: 'Not authorised to update this lead stage.' });
    return;
  }

  const fromStage = String(lead.stage);
  const toStage = parsed.data.stage;
  if (fromStage === toStage) {
    res.json({ ok: true, stage: toStage });
    return;
  }
  const hoursInStage = Number(((Date.now() - new Date(String(lead.updated_at)).getTime()) / 3600000).toFixed(1));
  const nowIso = new Date().toISOString();

  db.prepare('UPDATE leads SET stage = ?, lost_reason = ?, updated_at = ? WHERE id = ?').run(
    toStage, toStage === 'Lost / Deferred / Nurture' ? (parsed.data.lostReason || parsed.data.reason || 'Deferred') : null,
    nowIso, leadId
  );
  db.prepare(`
    INSERT INTO admission_stage_history (lead_id, from_stage, to_stage, changed_by, reason, duration_hours, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(leadId, fromStage, toStage, user.id, parsed.data.reason || 'Pipeline stage update', hoursInStage, nowIso);

  // Auto-create application record when moving to Application Started+
  const appStartIdx = PIPELINE_STAGES.indexOf('Application Started');
  const toIdx = PIPELINE_STAGES.indexOf(toStage);
  if (toIdx >= appStartIdx && toStage !== 'Lost / Deferred / Nurture') {
    const existingApp = db.prepare('SELECT id FROM admission_applications WHERE lead_id = ?').get(leadId);
    if (!existingApp) {
      db.prepare(`
        INSERT INTO admission_applications (institution_id, lead_id, student_id, application_no, programme_id, status, fee_status, fee_paid_inr, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'Pending', 0, ?)
      `).run(user.institutionId, leadId, Number(lead.student_id), `APP-26-${String(Date.now()).slice(-5)}`, Number(lead.programme_id), toStage === 'Enrolled' ? 'Enrolled' : 'In Progress', nowIso);
    } else if (toStage === 'Enrolled') {
      const prog = db.prepare('SELECT annual_fee_inr FROM programmes WHERE id = ?').get(Number(lead.programme_id)) as { annual_fee_inr: number };
      db.prepare('UPDATE admission_applications SET status = ?, fee_status = ?, fee_paid_inr = ?, updated_at = ? WHERE lead_id = ?').run(
        'Enrolled', 'Paid', prog.annual_fee_inr, nowIso, leadId
      );
    }
  }

  recalcAndPersistLeadScore(leadId);
  writeAudit({
    institutionId: user.institutionId, actorUserId: user.id, actorRole: user.roleCode,
    action: 'STAGE_CHANGED', entityType: 'lead', entityId: String(lead.lead_code),
    details: `Moved stage from "${fromStage}" to "${toStage}".`,
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Allowed',
  });
  res.json({ ok: true, fromStage, toStage });
});

app.post('/api/leads/bulk-assign', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (!['TEAM_LEAD', 'MANAGER'].includes(user.roleCode)) {
    res.status(403).json({ error: 'Only Team Leads and Managers can assign leads.' });
    return;
  }
  const parsed = z.object({
    leadIds: z.array(z.number().int().positive()).min(1).max(50),
    toCounsellorIds: z.array(z.number().int().positive()).min(1).max(20),
    mode: z.enum(['single', 'round_robin']).default('single'),
    reason: z.string().trim().min(2).max(300).default('Initial allocation from unassigned queue'),
    unassignedOnly: z.boolean().default(true),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Select at least one lead and one counsellor, with a brief reason.' });
    return;
  }

  const uniqueLeadIds = Array.from(new Set(parsed.data.leadIds));
  const uniqueTargetIds = Array.from(new Set(parsed.data.toCounsellorIds));
  const targetIdsToUse = parsed.data.mode === 'single' ? [uniqueTargetIds[0]] : uniqueTargetIds;

  const targetUsers: Array<{ id: number; name: string; team_id: number | null }> = [];
  const selectTargetStmt = db.prepare(`
    SELECT id, name, team_id
    FROM users
    WHERE id = ? AND institution_id = ? AND is_active = 1 AND role_code IN ('COUNSELLOR', 'TEAM_LEAD')
  `);
  for (const tid of targetIdsToUse) {
    const tu = selectTargetStmt.get(tid, user.institutionId) as { id: number; name: string; team_id: number | null } | undefined;
    if (!tu) {
      res.status(400).json({ error: 'One or more selected counsellors are invalid or inactive.' });
      return;
    }
    targetUsers.push(tu);
  }

  const nowIso = new Date().toISOString();
  const selectLeadStmt = db.prepare(`
    SELECT l.id, l.lead_code, l.assigned_counsellor_id, l.team_id
    FROM leads l
    WHERE l.id = ? AND l.institution_id = ? AND l.archived_at IS NULL
  `);
  const updateLeadStmt = db.prepare(`
    UPDATE leads SET assigned_counsellor_id = ?, team_id = COALESCE(?, team_id), updated_at = ? WHERE id = ?
  `);
  const insertAssignStmt = db.prepare(`
    INSERT INTO lead_assignments (lead_id, from_counsellor_id, to_counsellor_id, assigned_by, reason, handover_approved, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  const insertNotifStmt = db.prepare(`
    INSERT INTO notifications (institution_id, user_id, title, body, link_page, is_read, created_at)
    VALUES (?, ?, ?, ?, 'leads', 0, ?)
  `);

  const assignedLeadCodes: string[] = [];
  const countByUser = new Map<number, { name: string; count: number; sampleCodes: string[] }>();
  let skippedCount = 0;
  let rrIdx = 0;

  db.exec('BEGIN');
  try {
    for (const lid of uniqueLeadIds) {
      const lead = selectLeadStmt.get(lid, user.institutionId) as
        | { id: number; lead_code: string; assigned_counsellor_id: number | null; team_id: number | null }
        | undefined;
      if (!lead) {
        skippedCount += 1;
        continue;
      }
      const prevOwnerId = lead.assigned_counsellor_id ? Number(lead.assigned_counsellor_id) : null;
      if (!canAccessLead(user, { assigned_counsellor_id: prevOwnerId, team_id: lead.team_id ? Number(lead.team_id) : null })) {
        skippedCount += 1;
        continue;
      }
      if (parsed.data.unassignedOnly && prevOwnerId !== null) {
        skippedCount += 1;
        continue;
      }

      const targetUser = targetUsers[rrIdx % targetUsers.length];
      rrIdx += 1;

      updateLeadStmt.run(targetUser.id, targetUser.team_id, nowIso, lead.id);
      insertAssignStmt.run(lead.id, prevOwnerId, targetUser.id, user.id, parsed.data.reason, nowIso);
      assignedLeadCodes.push(String(lead.lead_code));

      const entry = countByUser.get(targetUser.id) || { name: targetUser.name, count: 0, sampleCodes: [] };
      entry.count += 1;
      if (entry.sampleCodes.length < 3) entry.sampleCodes.push(String(lead.lead_code));
      countByUser.set(targetUser.id, entry);
    }

    for (const [uid, info] of countByUser.entries()) {
      const codeSummary = info.sampleCodes.join(', ') + (info.count > info.sampleCodes.length ? ` +${info.count - info.sampleCodes.length} more` : '');
      insertNotifStmt.run(
        user.institutionId,
        uid,
        `${info.count} lead${info.count === 1 ? '' : 's'} assigned`,
        `${user.name} assigned ${codeSummary} to your queue.`,
        nowIso
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  if (assignedLeadCodes.length === 0) {
    res.status(400).json({ error: 'No eligible leads were assigned. Verify the selected rows are unassigned and within your scope.' });
    return;
  }

  const distribution = Array.from(countByUser.values()).map((v) => `${v.name}: ${v.count}`).join(', ');
  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'LEAD_BULK_ASSIGNED',
    entityType: 'lead_batch',
    entityId: `${assignedLeadCodes.length}_LEADS`,
    details: `Bulk assigned ${assignedLeadCodes.length} lead(s) (${parsed.data.mode}) → ${distribution}. Skipped: ${skippedCount}. Reason: ${parsed.data.reason}`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  res.json({
    ok: true,
    assignedCount: assignedLeadCodes.length,
    skippedCount,
    distribution,
  });
});

app.post('/api/leads/:id/reassign', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (!['TEAM_LEAD', 'MANAGER'].includes(user.roleCode)) {
    res.status(403).json({ error: 'Only Team Leads and Managers can assign or reassign leads.' });
    return;
  }
  const leadId = Number(req.params.id);
  const parsed = z.object({
    toCounsellorId: z.number().int().positive(),
    reason: z.string().trim().min(2).max(300),
  }).safeParse(req.body);
  if (!parsed.success || !Number.isInteger(leadId) || leadId <= 0) {
    res.status(400).json({ error: 'Invalid assignment request.' });
    return;
  }

  const lead = db.prepare(`
    SELECT l.*, s.full_name, s.city, s.qualification, p.name AS programme_name
    FROM leads l JOIN students s ON s.id = l.student_id JOIN programmes p ON p.id = l.programme_id
    WHERE l.id = ? AND l.institution_id = ? AND l.archived_at IS NULL
  `).get(leadId, user.institutionId) as Record<string, unknown> | undefined;
  if (!lead) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }

  const prevOwnerId = lead.assigned_counsellor_id ? Number(lead.assigned_counsellor_id) : null;
  if (!canAccessLead(user, { assigned_counsellor_id: prevOwnerId, team_id: lead.team_id ? Number(lead.team_id) : null })) {
    writeAudit({
      institutionId: user.institutionId, actorUserId: user.id, actorRole: user.roleCode,
      action: 'LEAD_ASSIGN_DENIED', entityType: 'lead', entityId: String(lead.lead_code),
      details: `${user.name} attempted to assign lead outside their team scope.`,
      ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Denied',
    });
    res.status(403).json({ error: 'This lead belongs to another team and cannot be reassigned from your role.' });
    return;
  }

  const targetUser = db.prepare(`
    SELECT id, name, team_id
    FROM users
    WHERE id = ? AND institution_id = ? AND is_active = 1 AND role_code IN ('COUNSELLOR', 'TEAM_LEAD')
  `).get(parsed.data.toCounsellorId, user.institutionId) as
    | { id: number; name: string; team_id: number | null }
    | undefined;
  if (!targetUser) {
    res.status(404).json({ error: 'Target counsellor not found or not eligible for assignment.' });
    return;
  }

  const wasUnassigned = prevOwnerId === null;
  const nowIso = new Date().toISOString();
  db.prepare('UPDATE leads SET assigned_counsellor_id = ?, team_id = COALESCE(?, team_id), updated_at = ? WHERE id = ?').run(
    targetUser.id, targetUser.team_id, nowIso, leadId
  );
  db.prepare(`
    INSERT INTO lead_assignments (lead_id, from_counsellor_id, to_counsellor_id, assigned_by, reason, handover_approved, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `).run(leadId, prevOwnerId, targetUser.id, user.id, parsed.data.reason, nowIso);

  const interactions = db.prepare('SELECT channel, direction, summary, created_at AS createdAt FROM interaction_events WHERE lead_id = ? ORDER BY created_at DESC').all(leadId) as Array<{ channel: string; direction: string; summary: string; createdAt: string }>;
  const sessions = db.prepare('SELECT mode, status, outcome, notes, scheduled_at AS scheduledAt FROM counselling_sessions WHERE lead_id = ?').all(leadId) as Array<{ mode: string; status: string; outcome: string | null; notes: string | null; scheduledAt: string }>;
  const notes = db.prepare('SELECT content, created_at AS createdAt FROM counselling_notes WHERE lead_id = ?').all(leadId) as Array<{ content: string; createdAt: string }>;
  const pendingTasks = db.prepare("SELECT title, category, due_at AS dueAt FROM tasks WHERE lead_id = ? AND status != 'Completed'").all(leadId) as Array<{ title: string; category: string; dueAt: string }>;

  const shouldGenerateSummary = !wasUnassigned || interactions.length > 0 || sessions.length > 0 || notes.length > 0;
  if (shouldGenerateSummary) {
    const summaryObj = buildStructuredSummary({
      studentName: String(lead.full_name),
      programmeName: String(lead.programme_name),
      stage: String(lead.stage),
      temperature: String(lead.temperature),
      city: String(lead.city),
      qualification: String(lead.qualification),
      nextFollowUpAt: lead.next_follow_up_at ? String(lead.next_follow_up_at) : null,
      interactions, sessions, notes, pendingTasks,
    });
    db.prepare(`
      INSERT INTO ai_summaries (lead_id, student_id, generated_by, trigger_type, summary_json, status, created_at)
      VALUES (?, ?, ?, 'Handover', ?, 'Draft', ?)
    `).run(leadId, Number(lead.student_id), user.id, JSON.stringify(summaryObj), nowIso);
  }

  db.prepare(`
    INSERT INTO notifications (institution_id, user_id, title, body, link_page, is_read, created_at)
    VALUES (?, ?, ?, ?, 'leads', 0, ?)
  `).run(
    user.institutionId,
    targetUser.id,
    wasUnassigned ? `New lead assigned: ${String(lead.lead_code)}` : `Lead reassigned: ${String(lead.lead_code)}`,
    wasUnassigned
      ? `${String(lead.full_name)} has been assigned to you from the unassigned queue${shouldGenerateSummary ? ' with a starter AI summary ready' : ''}.`
      : `${String(lead.full_name)} reassigned with an AI handover summary ready for review.`,
    nowIso
  );

  writeAudit({
    institutionId: user.institutionId, actorUserId: user.id, actorRole: user.roleCode,
    action: wasUnassigned ? 'LEAD_ASSIGNED' : 'LEAD_REASSIGNED',
    entityType: 'lead', entityId: String(lead.lead_code),
    details: wasUnassigned
      ? `Assigned unassigned lead to ${targetUser.name}. Reason: ${parsed.data.reason}.${shouldGenerateSummary ? ' Starter AI summary generated.' : ''}`
      : `Reassigned to ${targetUser.name}. Reason: ${parsed.data.reason}. Smart handover summary generated.`,
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Allowed',
  });
  res.json({ ok: true, assignedTo: targetUser.name, wasUnassigned, handoverSummaryCreated: shouldGenerateSummary });
});

app.post('/api/leads/:id/notes', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const leadId = Number(req.params.id);
  const parsed = z.object({ content: z.string().min(2).max(1000) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Note text is required.' });
    return;
  }
  const lead = db.prepare('SELECT id, student_id, lead_code, assigned_counsellor_id, team_id FROM leads WHERE id = ?').get(leadId) as Record<string, unknown> | undefined;
  if (!lead || user.roleCode === 'SECURITY_ADMIN' || !canAccessLead(user, {
    assigned_counsellor_id: lead.assigned_counsellor_id ? Number(lead.assigned_counsellor_id) : null,
    team_id: lead.team_id ? Number(lead.team_id) : null,
  })) {
    res.status(403).json({ error: 'Not authorised.' });
    return;
  }
  db.prepare('INSERT INTO counselling_notes (lead_id, student_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?)').run(
    leadId, Number(lead.student_id), user.id, parsed.data.content.trim(), new Date().toISOString()
  );
  res.status(201).json({ ok: true });
});

app.post('/api/leads/:id/documents/:docId/status', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const parsed = z.object({ status: z.enum(['Pending', 'Submitted', 'Verified', 'Rejected']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid document status.' });
    return;
  }
  db.prepare('UPDATE documents SET status = ?, verified_by = ?, updated_at = ? WHERE id = ? AND lead_id = ?').run(
    parsed.data.status, user.id, new Date().toISOString(), Number(req.params.docId), Number(req.params.id)
  );
  res.json({ ok: true });
});

// ==========================================
// COMMUNICATION HUB (Central Event Gateway)
// ==========================================

app.get('/api/communications', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const channel = String(req.query.channel || 'All');
  const search = String(req.query.search || '').trim();

  const clauses: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (user.roleCode === 'COUNSELLOR') {
    clauses.push('l.assigned_counsellor_id = ?');
    params.push(user.id);
  } else if (user.roleCode === 'TEAM_LEAD') {
    clauses.push('(l.team_id = ? OR l.assigned_counsellor_id = ? OR l.assigned_counsellor_id IS NULL)');
    params.push(user.teamId ?? -1, user.id);
  }
  if (channel !== 'All') {
    clauses.push('ie.channel = ?');
    params.push(channel);
  }
  if (search) {
    const q = `%${search}%`;
    clauses.push('(s.full_name LIKE ? OR ie.summary LIKE ? OR l.lead_code LIKE ?)');
    params.push(q, q, q);
  }

  const adapters = db.prepare('SELECT channel, label, mode, status, last_event_at AS lastEventAt, total_events AS totalEvents FROM communication_adapters ORDER BY label').all();
  const events = db.prepare(`
    SELECT ie.id, ie.event_code AS eventCode, ie.student_id AS studentId, ie.lead_id AS leadId,
           l.lead_code AS leadCode, s.full_name AS studentName, ie.channel, ie.direction,
           ie.event_type AS eventType, ie.sender, u.name AS counsellorName,
           ie.summary, ie.delivery_status AS deliveryStatus, ie.is_simulated AS isSimulated,
           ie.consent_ref AS consentRef, ie.created_at AS createdAt
    FROM interaction_events ie
    JOIN leads l ON l.id = ie.lead_id
    JOIN students s ON s.id = ie.student_id
    LEFT JOIN users u ON u.id = ie.counsellor_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY ie.created_at DESC
    LIMIT 100
  `).all(...params).map((e) => ({
    ...e,
    studentName: user.roleCode === 'SECURITY_ADMIN' ? `Redacted (${String(e.leadCode)})` : e.studentName,
    isSimulated: Number(e.isSimulated) === 1,
  }));

  res.json({ adapters, events });
});

app.post('/api/communications/ingest', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (user.roleCode === 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Security Admins cannot ingest student communication events.' });
    return;
  }
  const parsed = z.object({
    leadId: z.number().int().positive(),
    channel: z.enum(['website', 'whatsapp', 'phone', 'sms', 'email', 'webchat', 'video', 'walkin']),
    direction: z.enum(['Incoming', 'Outgoing']),
    summary: z.string().min(4).max(800),
    idempotencyKey: z.string().max(120).optional(),
    simulateFailure: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid interaction payload.' });
    return;
  }
  const lead = db.prepare(`
    SELECT l.id, l.student_id, l.lead_code, l.assigned_counsellor_id, l.team_id, s.full_name, s.student_code
    FROM leads l JOIN students s ON s.id = l.student_id WHERE l.id = ?
  `).get(parsed.data.leadId) as Record<string, unknown> | undefined;
  if (!lead || !canAccessLead(user, {
    assigned_counsellor_id: lead.assigned_counsellor_id ? Number(lead.assigned_counsellor_id) : null,
    team_id: lead.team_id ? Number(lead.team_id) : null,
  })) {
    res.status(403).json({ error: 'Lead not found or access denied.' });
    return;
  }

  const idemKey = parsed.data.idempotencyKey || `${parsed.data.leadId}-${parsed.data.channel}-${Date.now()}`;
  const existing = db.prepare('SELECT id FROM interaction_events WHERE idempotency_key = ?').get(idemKey);
  if (existing) {
    res.status(409).json({ error: 'Duplicate event prevented by idempotency check.' });
    return;
  }

  const nowIso = new Date().toISOString();
  const deliveryStatus = parsed.data.simulateFailure
    ? 'Failed'
    : parsed.data.direction === 'Incoming'
      ? 'Received'
      : 'Simulated';

  const ins = db.prepare(`
    INSERT INTO interaction_events (institution_id, student_id, lead_id, event_code, channel, direction, event_type, sender, counsellor_id, summary, delivery_status, is_simulated, idempotency_key, consent_ref, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    user.institutionId, Number(lead.student_id), parsed.data.leadId,
    `EVT-${parsed.data.leadId}-${String(Date.now()).slice(-5)}`,
    parsed.data.channel, parsed.data.direction,
    parsed.data.direction === 'Incoming' ? 'student_message' : 'counsellor_outreach',
    parsed.data.direction === 'Incoming' ? String(lead.full_name) : user.name,
    user.id, parsed.data.summary.trim(), deliveryStatus, idemKey,
    `CONSENT-${String(lead.student_code)}`, nowIso
  );

  db.prepare('UPDATE communication_adapters SET total_events = total_events + 1, last_event_at = ? WHERE channel = ?').run(nowIso, parsed.data.channel);
  const newScore = recalcAndPersistLeadScore(parsed.data.leadId);

  writeAudit({
    institutionId: user.institutionId, actorUserId: user.id, actorRole: user.roleCode,
    action: 'INTERACTION_LOGGED', entityType: 'lead', entityId: String(lead.lead_code),
    details: `${parsed.data.direction} ${parsed.data.channel} event recorded (status: ${deliveryStatus}, simulated).`,
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Allowed',
  });

  res.status(201).json({
    id: Number(ins.lastInsertRowid),
    deliveryStatus,
    isSimulated: true,
    updatedScore: newScore,
  });
});

app.post('/api/communications/:id/retry', requireAuth, (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  db.prepare("UPDATE interaction_events SET delivery_status = 'Simulated' WHERE id = ? AND delivery_status = 'Failed'").run(id);
  res.json({ ok: true, deliveryStatus: 'Simulated', note: 'Retried via simulated channel adapter.' });
});

// ==========================================
// ZOHO FLOW AUTOMATION WEBHOOK
// ==========================================

function getZohoFlowConfig(): {
  enabled: boolean;
  webhookUrl: string | null;
  webhookHost: string | null;
  webhookUrlMasked: string | null;
  source: 'Environment Secret' | 'Database (Encrypted)' | 'Not Configured';
  sharedSecretConfigured: boolean;
  updatedAt: string | null;
  decryptError: boolean;
} {
  const envUrl = process.env.ZOHO_FLOW_WEBHOOK_URL?.trim() || '';
  const row = db.prepare(
    `SELECT enabled, webhook_url_enc, webhook_host, webhook_url_masked, updated_at FROM integration_settings WHERE key = 'zoho_flow'`
  ).get() as
    | {
        enabled: number;
        webhook_url_enc: string | null;
        webhook_host: string | null;
        webhook_url_masked: string | null;
        updated_at: string;
      }
    | undefined;

  const enabled = row ? row.enabled === 1 : true;
  const sharedSecretConfigured = Boolean(process.env.ZOHO_FLOW_SHARED_SECRET?.trim());

  if (envUrl) {
    const check = validateZohoFlowWebhookUrl(envUrl);
    if (check.ok) {
      return {
        enabled,
        webhookUrl: check.url,
        webhookHost: check.host,
        webhookUrlMasked: check.masked,
        source: 'Environment Secret',
        sharedSecretConfigured,
        updatedAt: row?.updated_at ?? null,
        decryptError: false,
      };
    }
  }

  if (row?.webhook_url_enc) {
    try {
      const dec = decryptField(row.webhook_url_enc);
      if (!dec) {
        return {
          enabled,
          webhookUrl: null,
          webhookHost: row.webhook_host,
          webhookUrlMasked: row.webhook_url_masked,
          source: 'Database (Encrypted)',
          sharedSecretConfigured,
          updatedAt: row.updated_at,
          decryptError: true,
        };
      }
      const check = validateZohoFlowWebhookUrl(dec);
      if (check.ok) {
        return {
          enabled,
          webhookUrl: check.url,
          webhookHost: check.host,
          webhookUrlMasked: check.masked,
          source: 'Database (Encrypted)',
          sharedSecretConfigured,
          updatedAt: row.updated_at,
          decryptError: false,
        };
      }
    } catch {
      return {
        enabled,
        webhookUrl: null,
        webhookHost: row.webhook_host,
        webhookUrlMasked: row.webhook_url_masked,
        source: 'Database (Encrypted)',
        sharedSecretConfigured,
        updatedAt: row.updated_at,
        decryptError: true,
      };
    }
  }

  return {
    enabled,
    webhookUrl: null,
    webhookHost: null,
    webhookUrlMasked: null,
    source: 'Not Configured',
    sharedSecretConfigured,
    updatedAt: row?.updated_at ?? null,
    decryptError: false,
  };
}

async function triggerZohoFlowForLead(opts: {
  institutionId: number;
  institutionName: string;
  actorUserId: number;
  actorRole: string;
  ipAddress: string;
  deviceCode: string;
  leadId: number;
  studentId: number;
  leadCode: string;
  studentCode: string;
  studentName: string;
  studentEmail: string;
  emailMasked: string;
  consentEmail: boolean;
  programmeName: string;
  programmeCode: string;
  preferredCampus: string;
  city: string;
  source: string;
  stage: string;
  assignedCounsellorName: string;
  eventType: 'lead.captured' | 'lead.welcome_resend';
}): Promise<{ status: 'Sent' | 'Simulated' | 'Failed' | 'Skipped'; mode: 'Live Webhook' | 'Simulated'; summary: string; httpStatus: number | null }> {
  const nowIso = new Date().toISOString();

  if (!opts.consentEmail) {
    const summary = 'Automated welcome email skipped because email consent was declined by the student.';
    db.prepare(`
      UPDATE leads
      SET welcome_email_status = 'Skipped', welcome_email_sent_at = ?, welcome_email_mode = 'Consent Policy', welcome_email_note = ?
      WHERE id = ?
    `).run(nowIso, summary, opts.leadId);
    db.prepare(`
      INSERT INTO zoho_flow_logs (institution_id, lead_id, lead_code, student_name, recipient_masked, event_type, trigger_mode, status, http_status, summary, payload_preview_json, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'Simulated', 'Skipped', NULL, ?, NULL, ?, ?)
    `).run(
      opts.institutionId, opts.leadId, opts.leadCode, opts.studentName, opts.emailMasked,
      opts.eventType, summary, opts.actorUserId, nowIso
    );
    writeAudit({
      institutionId: opts.institutionId, actorUserId: opts.actorUserId, actorRole: opts.actorRole,
      action: 'ZOHO_FLOW_EMAIL_SKIPPED', entityType: 'lead', entityId: opts.leadCode,
      details: summary, ipAddress: opts.ipAddress, deviceCode: opts.deviceCode, outcome: 'Allowed',
    });
    return { status: 'Skipped', mode: 'Simulated', summary, httpStatus: null };
  }

  const cfg = getZohoFlowConfig();
  const payload: ZohoFlowPayload = {
    event_type: opts.eventType,
    source_system: 'EduCRM',
    institution: opts.institutionName,
    timestamp: nowIso,
    lead_code: opts.leadCode,
    student_name: opts.studentName,
    student_email: opts.studentEmail,
    programme_name: opts.programmeName,
    programme_code: opts.programmeCode,
    preferred_campus: opts.preferredCampus,
    city: opts.city,
    lead_source: opts.source,
    stage: opts.stage,
    assigned_counsellor: opts.assignedCounsellorName,
    email_subject: `Thank you for your enquiry — ${opts.programmeName}`,
    email_preview: `Hi ${opts.studentName}, thank you for enquiring about ${opts.programmeName} (${opts.preferredCampus}) via ${opts.source}. Reference ID: ${opts.leadCode}. ${opts.assignedCounsellorName} will reach out shortly.`,
  };

  const result = await dispatchZohoFlowWebhook({
    webhookUrl: cfg.webhookUrl,
    enabled: cfg.enabled,
    payload,
    sharedSecret: process.env.ZOHO_FLOW_SHARED_SECRET,
  });

  const payloadPreview = JSON.stringify({
    event_type: payload.event_type,
    lead_code: payload.lead_code,
    recipient: opts.emailMasked,
    programme_name: payload.programme_name,
    lead_source: payload.lead_source,
    assigned_counsellor: payload.assigned_counsellor,
    phone_included: false,
  });

  db.prepare(`
    UPDATE leads
    SET welcome_email_status = ?, welcome_email_sent_at = ?, welcome_email_mode = ?, welcome_email_note = ?
    WHERE id = ?
  `).run(result.status, nowIso, result.triggerMode, result.summary, opts.leadId);

  db.prepare(`
    INSERT INTO zoho_flow_logs (institution_id, lead_id, lead_code, student_name, recipient_masked, event_type, trigger_mode, status, http_status, summary, payload_preview_json, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    opts.institutionId, opts.leadId, opts.leadCode, opts.studentName, opts.emailMasked,
    opts.eventType, result.triggerMode, result.status, result.httpStatus,
    result.summary, payloadPreview, opts.actorUserId, nowIso
  );

  // Also record in the central Communication Hub timeline under Email
  const isSimulated = result.triggerMode === 'Simulated' ? 1 : 0;
  const deliveryStatus = result.status === 'Sent' ? 'Sent via Zoho Flow' : result.status;
  db.prepare(`
    INSERT INTO interaction_events (institution_id, student_id, lead_id, event_code, channel, direction, event_type, sender, counsellor_id, summary, delivery_status, is_simulated, idempotency_key, consent_ref, created_at)
    VALUES (?, ?, ?, ?, 'email', 'Outgoing', 'zoho_flow_welcome_email', 'Zoho Flow Automation', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    opts.institutionId, opts.studentId, opts.leadId,
    `EVT-ZF-${opts.leadId}-${String(Date.now()).slice(-6)}`,
    opts.actorUserId,
    `Automated welcome email (${result.triggerMode}): ${result.summary}`,
    deliveryStatus, isSimulated,
    `zf-${opts.leadId}-${opts.eventType}-${Date.now()}`,
    `CONSENT-${opts.studentCode}`,
    nowIso
  );
  db.prepare('UPDATE communication_adapters SET total_events = total_events + 1, last_event_at = ? WHERE channel = ?').run(nowIso, 'email');

  writeAudit({
    institutionId: opts.institutionId,
    actorUserId: opts.actorUserId,
    actorRole: opts.actorRole,
    action: result.status === 'Sent'
      ? 'ZOHO_FLOW_EMAIL_SENT'
      : result.status === 'Failed'
        ? 'ZOHO_FLOW_EMAIL_FAILED'
        : 'ZOHO_FLOW_EMAIL_SIMULATED',
    entityType: 'lead',
    entityId: opts.leadCode,
    details: `${result.triggerMode} (${result.status}): ${result.summary}`,
    ipAddress: opts.ipAddress,
    deviceCode: opts.deviceCode,
    outcome: result.status === 'Failed' ? 'Flagged' : 'Allowed',
  });

  return {
    status: result.status,
    mode: result.triggerMode,
    summary: result.summary,
    httpStatus: result.httpStatus,
  };
}

app.get('/api/integrations/zoho-flow', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const cfg = getZohoFlowConfig();

  const clauses: string[] = ['z.institution_id = ?'];
  const params: Array<string | number> = [user.institutionId];
  if (user.roleCode === 'COUNSELLOR') {
    clauses.push('(l.assigned_counsellor_id = ? OR z.lead_id IS NULL)');
    params.push(user.id);
  } else if (user.roleCode === 'TEAM_LEAD') {
    clauses.push('(l.team_id = ? OR l.assigned_counsellor_id = ? OR l.assigned_counsellor_id IS NULL OR z.lead_id IS NULL)');
    params.push(user.teamId ?? -1, user.id);
  }

  const logs = db.prepare(`
    SELECT z.id, z.lead_id AS leadId, z.lead_code AS leadCode, z.student_name AS studentName,
           z.recipient_masked AS recipientMasked, z.event_type AS eventType,
           z.trigger_mode AS triggerMode, z.status, z.http_status AS httpStatus,
           z.summary, z.payload_preview_json AS payloadPreviewJson, z.created_at AS createdAt
    FROM zoho_flow_logs z
    LEFT JOIN leads l ON l.id = z.lead_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY z.created_at DESC
    LIMIT 30
  `).all(...params).map((r) => ({
    ...r,
    studentName:
      user.roleCode === 'SECURITY_ADMIN' && r.leadCode
        ? `Redacted (${String(r.leadCode)})`
        : r.studentName,
    recipientMasked:
      user.roleCode === 'SECURITY_ADMIN' && r.leadCode
        ? 'REDACTED'
        : r.recipientMasked,
  }));

  const statsRow = db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'Sent' THEN 1 ELSE 0 END) AS sent,
      SUM(CASE WHEN status = 'Simulated' THEN 1 ELSE 0 END) AS simulated,
      SUM(CASE WHEN status = 'Failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'Skipped' THEN 1 ELSE 0 END) AS skipped
    FROM zoho_flow_logs
    WHERE institution_id = ?
  `).get(user.institutionId) as { sent: number | null; simulated: number | null; failed: number | null; skipped: number | null };

  res.json({
    config: {
      enabled: cfg.enabled,
      configured: Boolean(cfg.webhookUrl),
      mode: cfg.enabled && cfg.webhookUrl ? 'Live Webhook' : 'Simulated',
      webhookHost: cfg.webhookHost,
      webhookUrlMasked: cfg.webhookUrlMasked,
      source: cfg.source,
      sharedSecretConfigured: cfg.sharedSecretConfigured,
      decryptError: cfg.decryptError,
      updatedAt: cfg.updatedAt,
      canConfigure: ['MANAGER', 'SECURITY_ADMIN'].includes(user.roleCode),
    },
    stats: {
      sent: Number(statsRow?.sent || 0),
      simulated: Number(statsRow?.simulated || 0),
      failed: Number(statsRow?.failed || 0),
      skipped: Number(statsRow?.skipped || 0),
    },
    logs,
  });
});

app.post('/api/integrations/zoho-flow/config', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (!['MANAGER', 'SECURITY_ADMIN'].includes(user.roleCode)) {
    res.status(403).json({ error: 'Only Admissions Managers or Security Admins can configure Zoho Flow.' });
    return;
  }

  const parsed = z.object({
    enabled: z.boolean(),
    webhookUrl: z.string().max(1000).optional(),
    clearStoredUrl: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Zoho Flow configuration payload.' });
    return;
  }

  const existing = db.prepare(
    `SELECT webhook_url_enc, webhook_host, webhook_url_masked FROM integration_settings WHERE key = 'zoho_flow'`
  ).get() as { webhook_url_enc: string | null; webhook_host: string | null; webhook_url_masked: string | null } | undefined;

  let encUrl = existing?.webhook_url_enc ?? null;
  let host = existing?.webhook_host ?? null;
  let masked = existing?.webhook_url_masked ?? null;

  if (parsed.data.clearStoredUrl) {
    encUrl = null;
    host = null;
    masked = null;
  } else if (parsed.data.webhookUrl && parsed.data.webhookUrl.trim().length > 0) {
    const check = validateZohoFlowWebhookUrl(parsed.data.webhookUrl);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    encUrl = encryptField(check.url);
    host = check.host;
    masked = check.masked;
  }

  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT INTO integration_settings (key, enabled, webhook_url_enc, webhook_host, webhook_url_masked, updated_by, updated_at)
    VALUES ('zoho_flow', ?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      enabled = excluded.enabled,
      webhook_url_enc = excluded.webhook_url_enc,
      webhook_host = excluded.webhook_host,
      webhook_url_masked = excluded.webhook_url_masked,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  `).run(parsed.data.enabled ? 1 : 0, encUrl, host, masked, user.id, nowIso);

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'ZOHO_FLOW_CONFIG_UPDATED',
    entityType: 'integration',
    entityId: 'zoho_flow',
    details: `Updated Zoho Flow automation (enabled=${parsed.data.enabled}, host=${host || 'none'}, cleared=${Boolean(parsed.data.clearStoredUrl)}).`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  const updated = getZohoFlowConfig();
  res.json({
    ok: true,
    config: {
      enabled: updated.enabled,
      configured: Boolean(updated.webhookUrl),
      mode: updated.enabled && updated.webhookUrl ? 'Live Webhook' : 'Simulated',
      webhookHost: updated.webhookHost,
      webhookUrlMasked: updated.webhookUrlMasked,
      source: updated.source,
      sharedSecretConfigured: updated.sharedSecretConfigured,
      updatedAt: updated.updatedAt,
    },
  });
});

app.post('/api/integrations/zoho-flow/test', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.user!;
  if (!['MANAGER', 'SECURITY_ADMIN'].includes(user.roleCode)) {
    res.status(403).json({ error: 'Only Admissions Managers or Security Admins can test Zoho Flow.' });
    return;
  }

  const parsed = z.object({
    testEmail: z.string().email().optional(),
  }).safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid test email address.' });
    return;
  }

  const targetEmail = parsed.data.testEmail?.trim() || user.email;
  const nowIso = new Date().toISOString();
  const cfg = getZohoFlowConfig();
  const payload: ZohoFlowPayload = {
    event_type: 'integration.test',
    source_system: 'EduCRM',
    institution: user.institutionName,
    timestamp: nowIso,
    lead_code: 'LD-TEST-000',
    student_name: 'Zoho Flow Connection Test',
    student_email: targetEmail,
    programme_name: 'B.Tech Computer Science (Test)',
    programme_code: 'TEST',
    preferred_campus: 'Main Campus',
    city: 'Bengaluru',
    lead_source: 'EduCRM Admin Test',
    stage: 'New Enquiry',
    assigned_counsellor: user.name,
    email_subject: 'EduCRM × Zoho Flow Test Email',
    email_preview: `This test confirms EduCRM successfully reached your Zoho Flow webhook at ${nowIso}.`,
  };

  const result = await dispatchZohoFlowWebhook({
    webhookUrl: cfg.webhookUrl,
    enabled: cfg.enabled,
    payload,
    sharedSecret: process.env.ZOHO_FLOW_SHARED_SECRET,
  });

  db.prepare(`
    INSERT INTO zoho_flow_logs (institution_id, lead_id, lead_code, student_name, recipient_masked, event_type, trigger_mode, status, http_status, summary, payload_preview_json, created_by, created_at)
    VALUES (?, NULL, 'LD-TEST-000', 'Zoho Flow Test', ?, 'integration.test', ?, ?, ?, ?, NULL, ?, ?)
  `).run(
    user.institutionId, maskEmail(targetEmail), result.triggerMode, result.status,
    result.httpStatus, result.summary, user.id, nowIso
  );

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'ZOHO_FLOW_TEST_SENT',
    entityType: 'integration',
    entityId: 'zoho_flow',
    details: `${result.triggerMode} test (${result.status}): ${result.summary}`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: result.status === 'Failed' ? 'Flagged' : 'Allowed',
  });

  res.json(result);
});

app.post('/api/leads/:id/resend-welcome-email', requireAuth, async (req: AuthedRequest, res) => {
  const user = req.user!;
  if (user.roleCode === 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Security Admins cannot trigger student emails.' });
    return;
  }
  const leadId = Number(req.params.id);
  if (!Number.isInteger(leadId) || leadId <= 0) {
    res.status(400).json({ error: 'Invalid lead ID.' });
    return;
  }

  const row = db.prepare(`
    SELECT l.id, l.lead_code, l.institution_id, l.team_id, l.assigned_counsellor_id, l.source, l.stage,
           s.id AS student_id, s.student_code, s.full_name, s.email_enc, s.email_masked,
           s.preferred_campus, s.city, s.consent_email,
           p.name AS programme_name, p.code AS programme_code,
           u.name AS counsellor_name
    FROM leads l
    JOIN students s ON s.id = l.student_id
    JOIN programmes p ON p.id = l.programme_id
    LEFT JOIN users u ON u.id = l.assigned_counsellor_id
    WHERE l.id = ? AND l.institution_id = ? AND l.archived_at IS NULL
  `).get(leadId, user.institutionId) as Record<string, unknown> | undefined;

  if (!row || !canAccessLead(user, {
    assigned_counsellor_id: row.assigned_counsellor_id ? Number(row.assigned_counsellor_id) : null,
    team_id: row.team_id ? Number(row.team_id) : null,
  })) {
    res.status(403).json({ error: 'Lead not found or access denied.' });
    return;
  }

  let plainEmail: string | null = null;
  try {
    plainEmail = decryptField(String(row.email_enc));
  } catch {
    plainEmail = null;
  }
  if (!plainEmail) {
    res.status(409).json({
      error: 'Stored email could not be decrypted with the current session key. Re-capture or update EDUCRM_ENCRYPTION_KEY.',
    });
    return;
  }

  const result = await triggerZohoFlowForLead({
    institutionId: user.institutionId,
    institutionName: user.institutionName,
    actorUserId: user.id,
    actorRole: user.roleCode,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    leadId,
    studentId: Number(row.student_id),
    leadCode: String(row.lead_code),
    studentCode: String(row.student_code),
    studentName: String(row.full_name),
    studentEmail: plainEmail,
    emailMasked: String(row.email_masked),
    consentEmail: Number(row.consent_email) === 1,
    programmeName: String(row.programme_name),
    programmeCode: String(row.programme_code),
    preferredCampus: String(row.preferred_campus),
    city: String(row.city),
    source: String(row.source),
    stage: String(row.stage),
    assignedCounsellorName: row.counsellor_name ? String(row.counsellor_name) : 'Admissions Desk',
    eventType: 'lead.welcome_resend',
  });

  res.json(result);
});

// ==========================================
// MASKED INSTITUTIONAL CLICK-TO-CALL
// ==========================================
const COLLEGE_VIRTUAL_NUMBER = process.env.EDUCRM_VIRTUAL_NUMBER?.trim() || '+91 80-4000-2026';

app.get('/api/calls/config', requireAuth, (_req, res) => {
  const liveConfigured = Boolean(process.env.EDUCRM_TELEPHONY_API_KEY?.trim());
  res.json({
    collegeCallerId: COLLEGE_VIRTUAL_NUMBER,
    mode: liveConfigured ? 'Live Cloud Telephony' : 'Simulated Masked Bridge',
    doubleMasking: true,
    note: liveConfigured
      ? 'Outbound calls route through your configured cloud telephony provider using the institutional virtual number.'
      : 'Simulated demo mode: no live PSTN calls are placed, and neither student nor counsellor personal phone numbers are exposed.',
  });
});

app.get('/api/calls', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const clauses: string[] = ['1=1'];
  const params: Array<string | number> = [];
  if (user.roleCode === 'COUNSELLOR') {
    clauses.push('mc.counsellor_id = ?');
    params.push(user.id);
  } else if (user.roleCode === 'TEAM_LEAD') {
    clauses.push('(l.team_id = ? OR mc.counsellor_id = ?)');
    params.push(user.teamId ?? -1, user.id);
  }

  const rows = db.prepare(`
    SELECT mc.id, mc.call_code AS callCode, mc.lead_id AS leadId, l.lead_code AS leadCode,
           s.full_name AS studentName, mc.counsellor_id AS counsellorId, u.name AS counsellorName,
           mc.college_caller_id AS collegeCallerId, mc.destination_masked AS destinationMasked,
           mc.provider_mode AS providerMode, mc.status, mc.duration_sec AS durationSec,
           mc.outcome, mc.notes, mc.recording_ref AS recordingRef, mc.recording_status AS recordingStatus,
           mc.transcript, mc.ai_summary AS aiSummary, mc.tone,
           mc.satisfaction_level AS satisfactionLevel, mc.satisfaction_score AS satisfactionScore,
           mc.key_points_json AS keyPointsJson, mc.next_action AS nextAction,
           mc.started_at AS startedAt, mc.connected_at AS connectedAt, mc.ended_at AS endedAt
    FROM masked_calls mc
    JOIN leads l ON l.id = mc.lead_id
    JOIN students s ON s.id = mc.student_id
    JOIN users u ON u.id = mc.counsellor_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY mc.started_at DESC
    LIMIT 30
  `).all(...params) as Array<Record<string, unknown>>;

  res.json({
    calls: rows.map((r) => {
      let keyPoints: string[] = [];
      try {
        if (r.keyPointsJson) keyPoints = JSON.parse(String(r.keyPointsJson));
      } catch {
        keyPoints = [];
      }
      return {
        ...r,
        keyPoints,
        studentName: user.roleCode === 'SECURITY_ADMIN' ? `Redacted (${String(r.leadCode)})` : r.studentName,
        transcript: user.roleCode === 'SECURITY_ADMIN' ? 'Redacted by institutional privacy policy.' : r.transcript,
      };
    }),
  });
});

app.post('/api/calls/initiate', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  if (user.roleCode === 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Security Administrators cannot place outbound student calls.' });
    return;
  }
  const parsed = z.object({
    leadId: z.number().int().positive(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid lead ID.' });
    return;
  }

  const lead = db.prepare(`
    SELECT l.id, l.lead_code, l.student_id, l.assigned_counsellor_id, l.team_id,
           s.full_name, s.student_code, s.phone_masked, s.phone_enc, s.consent_call
    FROM leads l JOIN students s ON s.id = l.student_id
    WHERE l.id = ?
  `).get(parsed.data.leadId) as Record<string, unknown> | undefined;

  if (!lead) {
    res.status(404).json({ error: 'Student lead not found.' });
    return;
  }
  if (!canAccessLead(user, {
    assigned_counsellor_id: lead.assigned_counsellor_id ? Number(lead.assigned_counsellor_id) : null,
    team_id: lead.team_id ? Number(lead.team_id) : null,
  })) {
    writeSecurityEvent({
      institutionId: user.institutionId,
      eventType: 'UNAUTHORISED_RECORD_ACCESS',
      severity: 'High',
      riskScore: 80,
      userId: user.id,
      deviceCode: user.deviceCode,
      ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: String(lead.lead_code),
      details: `${user.name} attempted a masked call to unassigned lead ${String(lead.lead_code)}.`,
      recommendedAction: 'Audit RBAC assignment scope.',
      status: 'Blocked',
    });
    res.status(403).json({ error: 'You are not authorised to call this student record.' });
    return;
  }

  // Enforce student phone call consent server-side before placing call
  if (Number(lead.consent_call) !== 1) {
    writeAudit({
      institutionId: user.institutionId,
      actorUserId: user.id,
      actorRole: user.roleCode,
      action: 'CALL_BLOCKED_NO_CONSENT',
      entityType: 'lead',
      entityId: String(lead.lead_code),
      details: 'Masked outbound call blocked because student has declined phone call consent.',
      ipAddress: req.clientIp || '127.0.0.1',
      deviceCode: user.deviceCode,
      outcome: 'Denied',
    });
    res.status(403).json({
      error: 'Phone call blocked: this student has not opted in for phone call consent.',
      code: 'CALL_CONSENT_DENIED',
    });
    return;
  }

  // Server-side bridge lookup only (raw number is never sent to browser)
  const providerMode = process.env.EDUCRM_TELEPHONY_API_KEY?.trim()
    ? 'Live Cloud Telephony'
    : 'Simulated Masked Bridge';
  const callCode = `CALL-26-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const nowIso = new Date().toISOString();

  const ins = db.prepare(`
    INSERT INTO masked_calls (
      institution_id, call_code, lead_id, student_id, counsellor_id,
      college_caller_id, destination_masked, provider_mode, status, duration_sec, started_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Ringing', 0, ?)
  `).run(
    user.institutionId,
    callCode,
    Number(lead.id),
    Number(lead.student_id),
    user.id,
    COLLEGE_VIRTUAL_NUMBER,
    String(lead.phone_masked),
    providerMode,
    nowIso
  );

  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: 'MASKED_CALL_INITIATED',
    entityType: 'lead',
    entityId: String(lead.lead_code),
    details: `Initiated masked call ${callCode} via common college line ${COLLEGE_VIRTUAL_NUMBER} → ${String(lead.phone_masked)} (${providerMode}). Personal numbers hidden.`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });

  res.status(201).json({
    id: Number(ins.lastInsertRowid),
    callCode,
    leadId: Number(lead.id),
    leadCode: String(lead.lead_code),
    studentName: String(lead.full_name),
    collegeCallerId: COLLEGE_VIRTUAL_NUMBER,
    destinationMasked: String(lead.phone_masked),
    providerMode,
    status: 'Ringing',
    startedAt: nowIso,
  });
});

app.patch('/api/calls/:id/state', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const callId = Number(req.params.id);
  const parsed = z.object({
    status: z.enum(['Connected', 'Completed', 'No Answer', 'Busy', 'Failed', 'Cancelled']),
    durationSec: z.number().int().min(0).max(14400).optional(),
    outcome: z.string().max(160).optional(),
    notes: z.string().max(800).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid call state update.' });
    return;
  }

  const row = db.prepare(`
    SELECT mc.*, l.lead_code, l.stage, s.student_code, s.full_name, p.name AS programme_name
    FROM masked_calls mc
    JOIN leads l ON l.id = mc.lead_id
    JOIN students s ON s.id = mc.student_id
    JOIN programmes p ON p.id = l.programme_id
    WHERE mc.id = ?
  `).get(callId) as Record<string, unknown> | undefined;
  if (!row) {
    res.status(404).json({ error: 'Call session not found.' });
    return;
  }
  if (Number(row.counsellor_id) !== user.id && user.roleCode !== 'MANAGER') {
    res.status(403).json({ error: 'You cannot modify another counsellor’s active call.' });
    return;
  }

  const nowIso = new Date().toISOString();
  const nextStatus = parsed.data.status;
  if (nextStatus === 'Connected') {
    db.prepare(`
      UPDATE masked_calls
      SET status = 'Connected', recording_status = 'Recording (Simulated)', connected_at = COALESCE(connected_at, ?)
      WHERE id = ?
    `).run(nowIso, callId);
    res.json({ ok: true, status: 'Connected', recordingStatus: 'Recording (Simulated)', connectedAt: nowIso });
    return;
  }

  const durationSec = parsed.data.durationSec ?? 0;
  const outcome = parsed.data.outcome?.trim() || nextStatus;
  const notes = parsed.data.notes?.trim() || '';
  const callCode = String(row.call_code);
  const recordingRef = nextStatus === 'Completed' ? `REC-${callCode.replace('CALL-', '')}.wav` : null;

  const analysis = analyzeMaskedCall({
    callCode,
    studentName: String(row.full_name),
    programmeName: String(row.programme_name),
    collegeCallerId: String(row.college_caller_id),
    status: nextStatus,
    durationSec,
    outcome,
    notes,
  });

  db.prepare(`
    UPDATE masked_calls
    SET status = ?, duration_sec = ?, outcome = ?, notes = ?,
        recording_ref = ?, recording_status = ?, transcript = ?,
        ai_summary = ?, tone = ?, satisfaction_level = ?, satisfaction_score = ?,
        key_points_json = ?, next_action = ?, ended_at = ?
    WHERE id = ?
  `).run(
    nextStatus,
    durationSec,
    outcome,
    notes,
    recordingRef,
    analysis.recordingStatus,
    analysis.transcript,
    analysis.summary,
    analysis.tone,
    analysis.satisfactionLevel,
    analysis.satisfactionScore,
    JSON.stringify(analysis.keyPoints),
    analysis.nextAction,
    nowIso,
    callId
  );

  const loggedTo: string[] = ['Call Log'];
  const mins = Math.floor(durationSec / 60);
  const secs = durationSec % 60;
  const durLabel = `${mins}m ${String(secs).padStart(2, '0')}s`;

  // 1. Unified Omnichannel Timeline (interaction_events)
  const timelineSummary = [
    analysis.summary,
    recordingRef ? `Recording: ${recordingRef} (${analysis.recordingStatus})` : `Recording: ${analysis.recordingStatus}`,
    `Tone: ${analysis.tone}`,
    analysis.satisfactionLevel !== 'Unknown' ? `Satisfaction: ${analysis.satisfactionLevel} (${analysis.satisfactionScore}/100)` : '',
  ].filter(Boolean).join(' · ');

  db.prepare(`
    INSERT INTO interaction_events (institution_id, student_id, lead_id, event_code, channel, direction, event_type, sender, counsellor_id, summary, delivery_status, is_simulated, idempotency_key, consent_ref, created_at)
    VALUES (?, ?, ?, ?, 'phone', 'Outgoing', 'masked_call', ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    user.institutionId,
    Number(row.student_id),
    Number(row.lead_id),
    `EVT-${callCode}`,
    `College Line (${String(row.college_caller_id)})`,
    user.id,
    timelineSummary,
    nextStatus === 'Failed' ? 'Failed' : 'Simulated',
    `CALL-EVT-${callCode}`,
    `CONSENT-${String(row.student_code)}`,
    nowIso
  );
  loggedTo.push('Timeline');

  db.prepare(`UPDATE communication_adapters SET total_events = total_events + 1, last_event_at = ? WHERE channel = 'phone'`).run(nowIso);
  const updatedScore = recalcAndPersistLeadScore(Number(row.lead_id));

  // 2. AI Insights → Conversation & Handover Summaries (ai_summaries)
  if (nextStatus === 'Completed') {
    const aiSummaryPayload = {
      studentInterests: [String(row.programme_name)],
      programmePreference: `${String(row.programme_name)} (${String(row.stage)})`,
      previousConversations: analysis.summary,
      questionsRaised: analysis.keyPoints,
      studentConcerns: [`Detected Tone: ${analysis.tone}`, `Satisfaction: ${analysis.satisfactionLevel} (${analysis.satisfactionScore}/100)`],
      informationShared: [`Simulated Recording Archived: ${recordingRef || 'None'}`, `Caller ID Masked: ${String(row.college_caller_id)}`],
      pendingQueries: [analysis.nextAction],
      promisesMade: notes ? [notes] : [`Outcome recorded: ${outcome}`],
      nextSteps: [analysis.nextAction],
      suggestedFollowUp: 'Follow up within 24–48 hours based on detected satisfaction.',
      modelNote: analysis.engineLabel,
    };
    db.prepare(`
      INSERT INTO ai_summaries (lead_id, student_id, generated_by, trigger_type, summary_json, status, created_at)
      VALUES (?, ?, ?, 'Masked Call', ?, 'Draft', ?)
    `).run(Number(row.lead_id), Number(row.student_id), user.id, JSON.stringify(aiSummaryPayload), nowIso);
    loggedTo.push('AI Insights');

    // 3. Auto-save Counselling Note (counselling_notes)
    const noteBody = `[Auto Call Log · ${callCode}] Tone: ${analysis.tone} | Satisfaction: ${analysis.satisfactionLevel} (${analysis.satisfactionScore}/100) | Recording: ${recordingRef} (simulated) — ${analysis.summary}`;
    db.prepare(`
      INSERT INTO counselling_notes (lead_id, student_id, author_id, content, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(Number(row.lead_id), Number(row.student_id), user.id, noteBody, nowIso);
    loggedTo.push('Notes');

    // 4. Auto-create follow-up Task when outcome implies action
    const lowerOut = outcome.toLowerCase();
    if (
      lowerOut.includes('fee schedule') ||
      lowerOut.includes('call back') ||
      lowerOut.includes('parent') ||
      lowerOut.includes('scheduled counselling')
    ) {
      const dueIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      db.prepare(`
        INSERT INTO tasks (institution_id, lead_id, student_id, assigned_to, created_by, category, title, priority, status, due_at, notes, created_at)
        VALUES (?, ?, ?, ?, ?, 'Call Follow-up', ?, ?, 'Pending', ?, ?, ?)
      `).run(
        user.institutionId,
        Number(row.lead_id),
        Number(row.student_id),
        user.id,
        user.id,
        `Follow-up after ${callCode}: ${outcome}`,
        analysis.satisfactionLevel === 'High' ? 'High' : 'Medium',
        dueIso,
        analysis.nextAction,
        nowIso
      );
      loggedTo.push('Follow-up Task');
    }
  }

  // 5. Append-only Audit Log
  writeAudit({
    institutionId: user.institutionId,
    actorUserId: user.id,
    actorRole: user.roleCode,
    action: nextStatus === 'Completed' ? 'MASKED_CALL_RECORDED_AND_SUMMARISED' : 'MASKED_CALL_ENDED',
    entityType: 'lead',
    entityId: String(row.lead_code),
    details: `Call ${callCode} ended (${nextStatus}, ${durLabel}). Recording: ${recordingRef || 'None'} (${analysis.recordingStatus}). Tone: ${analysis.tone}. Satisfaction: ${analysis.satisfactionLevel} (${analysis.satisfactionScore}/100).`,
    ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode,
    outcome: 'Allowed',
  });
  loggedTo.push('Audit Log');

  res.json({
    ok: true,
    status: nextStatus,
    durationSec,
    updatedScore,
    postCallReport: {
      callCode,
      durationSec,
      recordingRef,
      recordingStatus: analysis.recordingStatus,
      summary: analysis.summary,
      tone: analysis.tone,
      satisfactionLevel: analysis.satisfactionLevel,
      satisfactionScore: analysis.satisfactionScore,
      keyPoints: analysis.keyPoints,
      nextAction: analysis.nextAction,
      transcript: analysis.transcript,
      engineLabel: analysis.engineLabel,
      loggedTo,
    },
  });
});

// ==========================================
// TASKS & COUNSELLING SESSIONS
// ==========================================

app.get('/api/tasks', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const view = String(req.query.view || 'all');
  const clauses: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (user.roleCode === 'COUNSELLOR' || view === 'mine') {
    clauses.push('t.assigned_to = ?');
    params.push(user.id);
  }
  if (view === 'today') clauses.push("t.status != 'Completed' AND date(t.due_at) = date('now')");
  else if (view === 'upcoming') clauses.push("t.status = 'Pending' AND date(t.due_at) > date('now')");
  else if (view === 'overdue') clauses.push("(t.status = 'Overdue' OR (t.status = 'Pending' AND t.due_at < datetime('now')))");
  else if (view === 'completed') clauses.push("t.status = 'Completed'");

  const tasks = db.prepare(`
    SELECT t.id, t.lead_id AS leadId, l.lead_code AS leadCode, t.student_id AS studentId,
           s.full_name AS studentName, p.name AS programmeName, t.assigned_to AS assignedTo,
           u.name AS assignedToName, t.category, t.title, t.priority, t.status, t.due_at AS dueAt,
           t.completed_at AS completedAt, t.notes
    FROM tasks t
    JOIN users u ON u.id = t.assigned_to
    LEFT JOIN leads l ON l.id = t.lead_id
    LEFT JOIN students s ON s.id = t.student_id
    LEFT JOIN programmes p ON p.id = l.programme_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY CASE t.status WHEN 'Overdue' THEN 1 WHEN 'Pending' THEN 2 ELSE 3 END, t.due_at ASC
    LIMIT 120
  `).all(...params);
  res.json({ tasks });
});

app.post('/api/tasks', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const parsed = z.object({
    leadId: z.number().int().positive().nullable().optional(),
    title: z.string().min(3).max(160),
    category: z.string().min(2).max(60),
    priority: z.enum(['High', 'Medium', 'Low']),
    dueAt: z.string().min(8),
    assignedTo: z.number().int().positive().optional(),
    notes: z.string().max(400).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid task details.' });
    return;
  }

  let studentId: number | null = null;
  if (parsed.data.leadId) {
    const l = db.prepare('SELECT student_id FROM leads WHERE id = ?').get(parsed.data.leadId) as { student_id: number } | undefined;
    studentId = l?.student_id ?? null;
  }
  const assignee = user.roleCode === 'COUNSELLOR' ? user.id : (parsed.data.assignedTo ?? user.id);
  const ins = db.prepare(`
    INSERT INTO tasks (institution_id, lead_id, student_id, assigned_to, created_by, category, title, priority, status, due_at, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?)
  `).run(
    user.institutionId, parsed.data.leadId ?? null, studentId, assignee, user.id,
    parsed.data.category, parsed.data.title.trim(), parsed.data.priority,
    parsed.data.dueAt, parsed.data.notes || null, new Date().toISOString()
  );
  res.status(201).json({ id: Number(ins.lastInsertRowid) });
});

app.patch('/api/tasks/:id', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const id = Number(req.params.id);
  const parsed = z.object({
    status: z.enum(['Pending', 'Completed', 'Overdue']).optional(),
    dueAt: z.string().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid task update.' });
    return;
  }
  const existing = db.prepare('SELECT id, assigned_to FROM tasks WHERE id = ?').get(id) as { id: number; assigned_to: number } | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Task not found.' });
    return;
  }
  if (user.roleCode === 'COUNSELLOR' && existing.assigned_to !== user.id) {
    res.status(403).json({ error: 'Cannot modify another counsellor’s task.' });
    return;
  }
  if (parsed.data.status) {
    db.prepare('UPDATE tasks SET status = ?, completed_at = ? WHERE id = ?').run(
      parsed.data.status, parsed.data.status === 'Completed' ? new Date().toISOString() : null, id
    );
  }
  if (parsed.data.dueAt) {
    db.prepare("UPDATE tasks SET due_at = ?, status = 'Pending' WHERE id = ?").run(parsed.data.dueAt, id);
  }
  res.json({ ok: true });
});

app.post('/api/sessions', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const parsed = z.object({
    leadId: z.number().int().positive(),
    scheduledAt: z.string().min(8),
    mode: z.enum(['Video', 'In-Person', 'Phone']),
    notes: z.string().max(400).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid counselling session request.' });
    return;
  }
  const lead = db.prepare('SELECT id, student_id, lead_code, assigned_counsellor_id, team_id, stage FROM leads WHERE id = ?').get(parsed.data.leadId) as Record<string, unknown> | undefined;
  if (!lead || user.roleCode === 'SECURITY_ADMIN' || !canAccessLead(user, {
    assigned_counsellor_id: lead.assigned_counsellor_id ? Number(lead.assigned_counsellor_id) : null,
    team_id: lead.team_id ? Number(lead.team_id) : null,
  })) {
    res.status(403).json({ error: 'Lead not found or access denied.' });
    return;
  }
  const nowIso = new Date().toISOString();
  const ins = db.prepare(`
    INSERT INTO counselling_sessions (institution_id, lead_id, student_id, counsellor_id, scheduled_at, mode, status, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'Scheduled', ?, ?)
  `).run(user.institutionId, Number(lead.id), Number(lead.student_id), user.id, parsed.data.scheduledAt, parsed.data.mode, parsed.data.notes || null, nowIso);

  db.prepare(`
    INSERT INTO interaction_events (institution_id, student_id, lead_id, event_code, channel, direction, event_type, sender, counsellor_id, summary, delivery_status, is_simulated, idempotency_key, created_at)
    VALUES (?, ?, ?, ?, 'video', 'Outgoing', 'session_scheduled', ?, ?, ?, 'Simulated', 1, ?, ?)
  `).run(user.institutionId, Number(lead.student_id), Number(lead.id), `EVT-CS-${ins.lastInsertRowid}`, user.name, user.id, `Scheduled ${parsed.data.mode} counselling session for ${new Date(parsed.data.scheduledAt).toLocaleString('en-IN')}.`, `sess-${ins.lastInsertRowid}`, nowIso);

  if (['New Enquiry', 'Contact Attempted', 'Contacted', 'Qualified'].includes(String(lead.stage))) {
    db.prepare("UPDATE leads SET stage = 'Counselling Scheduled', updated_at = ? WHERE id = ?").run(nowIso, Number(lead.id));
    db.prepare("INSERT INTO admission_stage_history (lead_id, from_stage, to_stage, changed_by, reason, duration_hours, created_at) VALUES (?, ?, 'Counselling Scheduled', ?, 'Auto-updated from scheduled session', 0, ?)").run(Number(lead.id), String(lead.stage), user.id, nowIso);
  }
  recalcAndPersistLeadScore(Number(lead.id));
  res.status(201).json({ id: Number(ins.lastInsertRowid) });
});

app.patch('/api/sessions/:id', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const id = Number(req.params.id);
  const parsed = z.object({
    status: z.enum(['Scheduled', 'Completed', 'Cancelled', 'No-Show']),
    outcome: z.string().max(400).optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid update.' });
    return;
  }
  const sess = db.prepare('SELECT id, lead_id, student_id FROM counselling_sessions WHERE id = ?').get(id) as { id: number; lead_id: number; student_id: number } | undefined;
  if (!sess) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  db.prepare('UPDATE counselling_sessions SET status = ?, outcome = ? WHERE id = ?').run(parsed.data.status, parsed.data.outcome || null, id);
  if (parsed.data.status === 'Completed') {
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE leads SET stage = 'Counselling Completed', updated_at = ? WHERE id = ? AND stage IN ('Counselling Scheduled','Qualified','Contacted')").run(nowIso, sess.lead_id);
    db.prepare(`
      INSERT INTO interaction_events (institution_id, student_id, lead_id, event_code, channel, direction, event_type, sender, counsellor_id, summary, delivery_status, is_simulated, idempotency_key, created_at)
      VALUES (?, ?, ?, ?, 'video', 'Outgoing', 'session_completed', ?, ?, ?, 'Simulated', 1, ?, ?)
    `).run(user.institutionId, sess.student_id, sess.lead_id, `EVT-CSC-${id}-${Date.now()}`, user.name, user.id, `Counselling completed. Outcome: ${parsed.data.outcome || 'Student engaged.'}`, `sess-done-${id}-${Date.now()}`, nowIso);
    recalcAndPersistLeadScore(sess.lead_id);
  }
  res.json({ ok: true });
});

// ==========================================
// AI INTELLIGENCE ROUTES
// ==========================================

app.get('/api/ai/insights', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const chatStats = db.prepare(`
    SELECT COUNT(*) AS totalConversations,
           SUM(CASE WHEN resolved = 1 THEN 1 ELSE 0 END) AS resolved,
           SUM(CASE WHEN escalated = 1 THEN 1 ELSE 0 END) AS unresolved,
           SUM(CASE WHEN confidence < 0.55 THEN 1 ELSE 0 END) AS lowConfidence,
           SUM(CASE WHEN escalated = 1 THEN 1 ELSE 0 END) AS handovers,
           ROUND(AVG(confidence) * 100, 1) AS avgConfidencePct
    FROM chatbot_conversations
  `).get() as Record<string, number>;

  const feedbackRows = db.prepare(`
    SELECT rating, COUNT(*) AS cnt FROM chatbot_feedback GROUP BY rating
  `).all() as Array<{ rating: string; cnt: number }>;

  const topQuestions = db.prepare(`
    SELECT question, confidence, resolved, escalated, created_at AS createdAt
    FROM chatbot_conversations ORDER BY created_at DESC LIMIT 12
  `).all();

  const recentNegFeedback = db.prepare(`
    SELECT cf.rating, cf.reason, cf.comment, cc.question, cf.created_at AS createdAt
    FROM chatbot_feedback cf JOIN chatbot_conversations cc ON cc.id = cf.conversation_id
    WHERE cf.rating != 'Helpful' ORDER BY cf.created_at DESC LIMIT 6
  `).all();

  const tempBreakdown = db.prepare(`
    SELECT temperature AS name, COUNT(*) AS value FROM leads WHERE archived_at IS NULL GROUP BY temperature
  `).all();

  const recentSummaries = db.prepare(`
    SELECT sm.id, sm.lead_id AS leadId, l.lead_code AS leadCode, s.full_name AS studentName,
           sm.trigger_type AS triggerType, sm.status, sm.created_at AS createdAt,
           u.name AS generatedByName
    FROM ai_summaries sm
    JOIN leads l ON l.id = sm.lead_id
    JOIN students s ON s.id = sm.student_id
    LEFT JOIN users u ON u.id = sm.generated_by
    ORDER BY sm.created_at DESC LIMIT 10
  `).all().map((sm) => ({
    ...sm,
    studentName: user.roleCode === 'SECURITY_ADMIN' ? `Redacted (${String(sm.leadCode)})` : sm.studentName,
  }));

  const anomalies = db.prepare(`
    SELECT id, event_type AS eventType, severity, risk_score AS riskScore,
           device_code AS deviceCode, ip_address AS ipAddress, details, recommended_action AS recommendedAction,
           status, created_at AS createdAt
    FROM security_events ORDER BY risk_score DESC, created_at DESC LIMIT 8
  `).all();

  const kbDocs = db.prepare('SELECT id, doc_code AS docCode, title, category, content, version, updated_at AS updatedAt FROM knowledge_base_documents ORDER BY category, title').all();

  res.json({
    chatbotAnalytics: { ...chatStats, feedbackBreakdown: feedbackRows, topQuestions, recentNegFeedback },
    leadScoringSummary: { temperatureBreakdown: tempBreakdown },
    recentSummaries,
    anomalies,
    kbDocs,
  });
});

app.post('/api/ai/score/:leadId', requireAuth, (req: AuthedRequest, res) => {
  const leadId = Number(req.params.leadId);
  const result = recalcAndPersistLeadScore(leadId);
  if (!result) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  res.json({ assessment: result });
});

app.post('/api/ai/score/:leadId/override', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const leadId = Number(req.params.leadId);
  const parsed = z.object({
    temperature: z.enum(['Hot', 'Warm', 'Cold']),
    reason: z.string().min(3).max(300),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide temperature and override justification.' });
    return;
  }
  const lead = db.prepare('SELECT id, lead_code, engagement_score FROM leads WHERE id = ?').get(leadId) as { id: number; lead_code: string; engagement_score: number } | undefined;
  if (!lead) {
    res.status(404).json({ error: 'Lead not found.' });
    return;
  }
  db.prepare('UPDATE leads SET temperature = ?, updated_at = ? WHERE id = ?').run(parsed.data.temperature, new Date().toISOString(), leadId);
  db.prepare(`
    INSERT INTO ai_lead_assessments (lead_id, temperature, engagement_score, reasons_json, recommended_action, model_label, overridden_by, override_reason, is_override, created_at)
    VALUES (?, ?, ?, ?, 'Manual counsellor override applied — monitor upcoming interaction.', 'Human Counsellor Override', ?, ?, 1, ?)
  `).run(leadId, parsed.data.temperature, lead.engagement_score, JSON.stringify([`Counsellor override: ${parsed.data.reason}`]), user.id, parsed.data.reason, new Date().toISOString());

  writeAudit({
    actorUserId: user.id, actorRole: user.roleCode,
    action: 'AI_SCORE_OVERRIDDEN', entityType: 'lead', entityId: lead.lead_code,
    details: `Overrode AI classification to ${parsed.data.temperature}. Reason: ${parsed.data.reason}`,
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Allowed',
  });
  res.json({ ok: true, temperature: parsed.data.temperature });
});

app.post('/api/ai/summarize/:leadId', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const leadId = Number(req.params.leadId);
  const lead = db.prepare(`
    SELECT l.*, s.full_name, s.city, s.qualification, p.name AS programme_name
    FROM leads l JOIN students s ON s.id = l.student_id JOIN programmes p ON p.id = l.programme_id
    WHERE l.id = ?
  `).get(leadId) as Record<string, unknown> | undefined;
  if (!lead || user.roleCode === 'SECURITY_ADMIN' || !canAccessLead(user, {
    assigned_counsellor_id: lead.assigned_counsellor_id ? Number(lead.assigned_counsellor_id) : null,
    team_id: lead.team_id ? Number(lead.team_id) : null,
  })) {
    res.status(403).json({ error: 'Not authorised to summarise this lead.' });
    return;
  }

  const interactions = db.prepare('SELECT channel, direction, summary, created_at AS createdAt FROM interaction_events WHERE lead_id = ? ORDER BY created_at DESC').all(leadId) as Array<{ channel: string; direction: string; summary: string; createdAt: string }>;
  const sessions = db.prepare('SELECT mode, status, outcome, notes, scheduled_at AS scheduledAt FROM counselling_sessions WHERE lead_id = ?').all(leadId) as Array<{ mode: string; status: string; outcome: string | null; notes: string | null; scheduledAt: string }>;
  const notes = db.prepare('SELECT content, created_at AS createdAt FROM counselling_notes WHERE lead_id = ?').all(leadId) as Array<{ content: string; createdAt: string }>;
  const pendingTasks = db.prepare("SELECT title, category, due_at AS dueAt FROM tasks WHERE lead_id = ? AND status != 'Completed'").all(leadId) as Array<{ title: string; category: string; dueAt: string }>;

  const summary = buildStructuredSummary({
    studentName: String(lead.full_name),
    programmeName: String(lead.programme_name),
    stage: String(lead.stage),
    temperature: String(lead.temperature),
    city: String(lead.city),
    qualification: String(lead.qualification),
    nextFollowUpAt: lead.next_follow_up_at ? String(lead.next_follow_up_at) : null,
    interactions, sessions, notes, pendingTasks,
  });

  const ins = db.prepare(`
    INSERT INTO ai_summaries (lead_id, student_id, generated_by, trigger_type, summary_json, status, created_at)
    VALUES (?, ?, ?, 'Manual', ?, 'Draft', ?)
  `).run(leadId, Number(lead.student_id), user.id, JSON.stringify(summary), new Date().toISOString());

  writeAudit({
    actorUserId: user.id, actorRole: user.roleCode,
    action: 'AI_SUMMARY_GENERATED', entityType: 'lead', entityId: String(lead.lead_code),
    details: 'Generated local extractive conversation summary inside institution boundary.',
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Allowed',
  });
  res.status(201).json({ id: Number(ins.lastInsertRowid), summary, status: 'Draft' });
});

app.patch('/api/ai/summaries/:id/review', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const parsed = z.object({ status: z.enum(['Reviewed', 'Approved']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  db.prepare('UPDATE ai_summaries SET status = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?').run(
    parsed.data.status, user.id, new Date().toISOString(), Number(req.params.id)
  );
  res.json({ ok: true });
});

// ==========================================
// REPORTS, SECURITY CENTRE, ADMIN, COSTS
// ==========================================

app.get('/api/reports', requireAuth, (req: AuthedRequest, res) => {
  const progFilter = String(req.query.programmeId || 'All');
  const progWhere = progFilter !== 'All' ? 'AND l.programme_id = ?' : '';
  const progParams = progFilter !== 'All' ? [Number(progFilter)] : [];

  const totals = db.prepare(`
    SELECT COUNT(*) AS totalEnquiries,
           SUM(CASE WHEN l.stage NOT IN ('Enrolled','Lost / Deferred / Nurture') THEN 1 ELSE 0 END) AS activeLeads,
           SUM(CASE WHEN l.stage IN ('Application Started','Documents Pending','Application Submitted','Application Under Review','Offer / Admission Decision','Fee Payment Pending','Enrolled') THEN 1 ELSE 0 END) AS applications,
           SUM(CASE WHEN l.stage = 'Enrolled' THEN 1 ELSE 0 END) AS enrolled,
           SUM(CASE WHEN l.stage = 'Lost / Deferred / Nurture' THEN 1 ELSE 0 END) AS lost
    FROM leads l WHERE l.archived_at IS NULL ${progWhere}
  `).get(...progParams) as Record<string, number>;

  const sources = db.prepare(`
    SELECT l.source AS name, COUNT(*) AS enquiries,
           SUM(CASE WHEN l.stage = 'Enrolled' THEN 1 ELSE 0 END) AS enrolled
    FROM leads l WHERE l.archived_at IS NULL ${progWhere}
    GROUP BY l.source ORDER BY enquiries DESC
  `).all(...progParams);

  const byProgramme = db.prepare(`
    SELECT p.code, p.name, COUNT(*) AS enquiries,
           SUM(CASE WHEN l.stage IN ('Application Started','Documents Pending','Application Submitted','Application Under Review','Offer / Admission Decision','Fee Payment Pending','Enrolled') THEN 1 ELSE 0 END) AS applications,
           SUM(CASE WHEN l.stage = 'Enrolled' THEN 1 ELSE 0 END) AS enrolled
    FROM leads l JOIN programmes p ON p.id = l.programme_id
    WHERE l.archived_at IS NULL ${progWhere}
    GROUP BY p.id ORDER BY enquiries DESC
  `).all(...progParams);

  const byCounsellor = db.prepare(`
    SELECT u.name, t.name AS teamName, COUNT(l.id) AS leads,
           SUM(CASE WHEN l.temperature = 'Hot' THEN 1 ELSE 0 END) AS hot,
           SUM(CASE WHEN l.stage = 'Enrolled' THEN 1 ELSE 0 END) AS enrolled
    FROM users u LEFT JOIN teams t ON t.id = u.team_id
    LEFT JOIN leads l ON l.assigned_counsellor_id = u.id AND l.archived_at IS NULL ${progWhere}
    WHERE u.role_code = 'COUNSELLOR'
    GROUP BY u.id ORDER BY enrolled DESC, leads DESC
  `).all(...progParams);

  const byChannel = db.prepare(`
    SELECT channel AS name, COUNT(*) AS count,
           SUM(CASE WHEN direction = 'Incoming' THEN 1 ELSE 0 END) AS incoming,
           SUM(CASE WHEN direction = 'Outgoing' THEN 1 ELSE 0 END) AS outgoing
    FROM interaction_events GROUP BY channel ORDER BY count DESC
  `).all();

  const funnel = PIPELINE_STAGES.slice(0, 13).map((stage) => {
    const cnt = (db.prepare(`SELECT COUNT(*) AS cnt FROM leads l WHERE l.archived_at IS NULL AND l.stage = ? ${progWhere}`).get(stage, ...progParams) as { cnt: number }).cnt;
    return { stage: stage.replace(' / Admission Decision', '').replace('Counselling ', 'Couns. '), fullStage: stage, count: cnt };
  });

  const aiOutcome = db.prepare(`
    SELECT temperature AS name, COUNT(*) AS leads,
           SUM(CASE WHEN stage = 'Enrolled' THEN 1 ELSE 0 END) AS enrolled
    FROM leads WHERE archived_at IS NULL ${progWhere}
    GROUP BY temperature
  `).all(...progParams);

  // Synthetic 6-month trend derived cleanly from live total scale
  const baseEnq = Math.max(12, Math.round((totals.totalEnquiries || 80) / 5));
  const trends = [
    { month: 'Jul', enquiries: Math.round(baseEnq * 0.65), applications: Math.round(baseEnq * 0.25), enrolled: Math.round(baseEnq * 0.08) },
    { month: 'Aug', enquiries: Math.round(baseEnq * 0.82), applications: Math.round(baseEnq * 0.34), enrolled: Math.round(baseEnq * 0.11) },
    { month: 'Sep', enquiries: Math.round(baseEnq * 0.94), applications: Math.round(baseEnq * 0.42), enrolled: Math.round(baseEnq * 0.14) },
    { month: 'Oct', enquiries: Math.round(baseEnq * 1.15), applications: Math.round(baseEnq * 0.51), enrolled: Math.round(baseEnq * 0.16) },
    { month: 'Nov', enquiries: Math.round(baseEnq * 1.28), applications: Math.round(baseEnq * 0.58), enrolled: Math.round(baseEnq * 0.19) },
    { month: 'Dec', enquiries: Math.round(baseEnq * 1.38), applications: Math.round(baseEnq * 0.63), enrolled: Math.round(baseEnq * 0.22) },
  ];

  res.json({ totals, sources, byProgramme, byCounsellor, byChannel, funnel, aiOutcome, trends });
});

app.get('/api/security/overview', requireAuth, (req: AuthedRequest, res) => {
  if (!['SECURITY_ADMIN', 'MANAGER'].includes(req.user!.roleCode)) {
    res.status(403).json({ error: 'Security Centre access is restricted to Security Administrators and Managers.' });
    return;
  }
  const devices = db.prepare(`
    SELECT rd.id, rd.device_code AS deviceCode, rd.device_name AS deviceName, rd.os_info AS osInfo,
           rd.status, rd.registered_at AS registeredAt, rd.last_seen_at AS lastSeenAt, u.name AS userName
    FROM registered_devices rd LEFT JOIN users u ON u.id = rd.user_id
    ORDER BY rd.status ASC, rd.registered_at DESC
  `).all();
  const networks = db.prepare(`
    SELECT id, label, cidr_or_ip AS cidrOrIp, description, is_active AS isActive, created_at AS createdAt
    FROM office_networks ORDER BY id ASC
  `).all().map((n) => ({ ...n, isActive: Number(n.isActive) === 1 }));
  const sessions = db.prepare(`
    SELECT s.id, u.name AS userName, u.role_code AS roleCode, s.device_code AS deviceCode,
           s.ip_address AS ipAddress, s.mfa_verified AS mfaVerified, s.is_active AS isActive,
           s.created_at AS createdAt, s.expires_at AS expiresAt, s.revoked_reason AS revokedReason
    FROM sessions s JOIN users u ON u.id = s.user_id
    ORDER BY s.created_at DESC LIMIT 20
  `).all().map((s) => ({ ...s, isActive: Number(s.isActive) === 1, mfaVerified: Number(s.mfaVerified) === 1 }));
  const events = db.prepare(`
    SELECT se.id, se.event_type AS eventType, se.severity, se.risk_score AS riskScore,
           se.user_id AS userId, u.name AS userName, se.device_code AS deviceCode, se.ip_address AS ipAddress,
           se.resource_ref AS resourceRef, se.details, se.recommended_action AS recommendedAction,
           se.status, se.created_at AS createdAt
    FROM security_events se LEFT JOIN users u ON u.id = se.user_id
    ORDER BY se.created_at DESC LIMIT 40
  `).all();
  const auditLogs = db.prepare(`
    SELECT al.id, u.name AS actorName, al.actor_role AS actorRole, al.action,
           al.entity_type AS entityType, al.entity_id AS entityId, al.details,
           al.ip_address AS ipAddress, al.device_code AS deviceCode, al.outcome, al.created_at AS createdAt
    FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_user_id
    ORDER BY al.created_at DESC LIMIT 50
  `).all();
  const policies = db.prepare('SELECT key, label, value_text AS valueText, enabled FROM security_policies ORDER BY id').all().map((p) => ({
    ...p,
    enabled: Number(p.enabled) === 1,
  }));

  const sampleStudent = db.prepare('SELECT phone_enc FROM students LIMIT 1').get() as { phone_enc: string } | undefined;
  const contactsDecryptable = sampleStudent ? decryptField(sampleStudent.phone_enc) !== null : true;
  const secretHealth = {
    ...getSecretHealthMetadata(),
    contactsDecryptable,
  };

  res.json({ devices, networks, sessions, events, auditLogs, policies, secretHealth });
});

app.post('/api/security/devices', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleCode !== 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Only Security Admin can register devices.' });
    return;
  }
  const parsed = z.object({
    deviceCode: z.string().min(4).max(40),
    deviceName: z.string().min(3).max(120),
    osInfo: z.string().min(2).max(60),
    userId: z.number().int().positive().nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid device details.' });
    return;
  }
  const nowIso = new Date().toISOString();
  db.prepare(`
    INSERT INTO registered_devices (institution_id, user_id, device_code, device_name, fingerprint_hash, os_info, status, registered_at, last_seen_at)
    VALUES (1, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)
  `).run(parsed.data.userId ?? null, parsed.data.deviceCode.trim().toUpperCase(), parsed.data.deviceName.trim(), `sha256:${hashToken(parsed.data.deviceCode).slice(0, 12)}`, parsed.data.osInfo.trim(), nowIso, nowIso);
  writeAudit({
    actorUserId: req.user!.id, actorRole: req.user!.roleCode,
    action: 'DEVICE_REGISTERED', entityType: 'device', entityId: parsed.data.deviceCode.trim().toUpperCase(),
    details: `Registered corporate endpoint: ${parsed.data.deviceName}.`,
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: req.user!.deviceCode, outcome: 'Allowed',
  });
  res.status(201).json({ ok: true });
});

app.patch('/api/security/devices/:id', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleCode !== 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Only Security Admin can revoke or reactivate devices.' });
    return;
  }
  const parsed = z.object({ status: z.enum(['ACTIVE', 'REVOKED']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  const dev = db.prepare('SELECT device_code FROM registered_devices WHERE id = ?').get(Number(req.params.id)) as { device_code: string } | undefined;
  if (!dev) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }
  db.prepare('UPDATE registered_devices SET status = ? WHERE id = ?').run(parsed.data.status, Number(req.params.id));
  if (parsed.data.status === 'REVOKED') {
    db.prepare("UPDATE sessions SET is_active = 0, revoked_at = ?, revoked_reason = 'Device revoked by Security Admin' WHERE device_code = ?").run(new Date().toISOString(), dev.device_code);
  }
  writeAudit({
    actorUserId: req.user!.id, actorRole: req.user!.roleCode,
    action: parsed.data.status === 'REVOKED' ? 'DEVICE_REVOKED' : 'DEVICE_REACTIVATED',
    entityType: 'device', entityId: dev.device_code,
    details: `Updated device status to ${parsed.data.status}.`,
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: req.user!.deviceCode, outcome: 'Allowed',
  });
  res.json({ ok: true });
});

app.post('/api/security/networks', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleCode !== 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Only Security Admin can manage approved networks.' });
    return;
  }
  const parsed = z.object({
    label: z.string().min(3).max(80),
    cidrOrIp: z.string().min(7).max(40),
    description: z.string().min(3).max(200),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid network entry.' });
    return;
  }
  db.prepare('INSERT INTO office_networks (institution_id, label, cidr_or_ip, description, is_active, created_at) VALUES (1, ?, ?, ?, 1, ?)').run(
    parsed.data.label, parsed.data.cidrOrIp, parsed.data.description, new Date().toISOString()
  );
  res.status(201).json({ ok: true });
});

app.post('/api/security/sessions/:id/revoke', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleCode !== 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Only Security Admin can revoke active sessions.' });
    return;
  }
  const id = Number(req.params.id);
  db.prepare("UPDATE sessions SET is_active = 0, revoked_at = ?, revoked_reason = 'Revoked by Security Admin' WHERE id = ?").run(new Date().toISOString(), id);
  writeAudit({
    actorUserId: req.user!.id, actorRole: req.user!.roleCode,
    action: 'SESSION_REVOKED', entityType: 'session', entityId: String(id),
    details: 'Administrative session revocation enforced.',
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: req.user!.deviceCode, outcome: 'Allowed',
  });
  res.json({ ok: true });
});

app.patch('/api/security/events/:id', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleCode !== 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Only Security Admin can update security incidents.' });
    return;
  }
  const parsed = z.object({ status: z.enum(['Open', 'Investigating', 'Resolved', 'Blocked']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status.' });
    return;
  }
  db.prepare('UPDATE security_events SET status = ? WHERE id = ?').run(parsed.data.status, Number(req.params.id));
  res.json({ ok: true });
});

app.patch('/api/security/policies/:key', requireAuth, (req: AuthedRequest, res) => {
  if (req.user!.roleCode !== 'SECURITY_ADMIN') {
    res.status(403).json({ error: 'Only Security Admin can modify security policies.' });
    return;
  }
  const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid policy toggle.' });
    return;
  }
  db.prepare('UPDATE security_policies SET enabled = ?, updated_by = ?, updated_at = ? WHERE key = ?').run(
    parsed.data.enabled ? 1 : 0, req.user!.id, new Date().toISOString(), req.params.key
  );
  writeAudit({
    actorUserId: req.user!.id, actorRole: req.user!.roleCode,
    action: 'POLICY_UPDATED', entityType: 'security_policy', entityId: req.params.key,
    details: `Set policy ${req.params.key} to ${parsed.data.enabled ? 'ENABLED' : 'DISABLED'}.`,
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: req.user!.deviceCode, outcome: 'Allowed',
  });
  res.json({ ok: true });
});

// Dedicated policy test endpoint for demonstrating real backend rejection + audit persistence
app.post('/api/security/simulate', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const parsed = z.object({
    scenario: z.enum(['unregistered_device', 'outside_network', 'unauthorised_record', 'bulk_export', 'high_volume_spike']),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid simulation scenario.' });
    return;
  }

  const sc = parsed.data.scenario;
  if (sc === 'unregistered_device') {
    const devCheck = checkDeviceRegistered('DEV-ROGUE-SIM-09');
    writeSecurityEvent({
      eventType: 'UNREGISTERED_DEVICE', severity: 'Critical', riskScore: 93,
      userId: user.id, deviceCode: 'DEV-ROGUE-SIM-09', ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: '/api/leads', details: `[Policy Test] ${devCheck.reason}`,
      recommendedAction: 'Endpoint remains blocked until formally registered.', status: 'Blocked',
    });
    writeAudit({
      actorUserId: user.id, actorRole: user.roleCode,
      action: 'SIM_DEVICE_BLOCKED', entityType: 'device', entityId: 'DEV-ROGUE-SIM-09',
      details: devCheck.reason || 'Unregistered device blocked.', ipAddress: req.clientIp || '127.0.0.1',
      deviceCode: 'DEV-ROGUE-SIM-09', outcome: 'Denied',
    });
    res.json({ blocked: true, httpStatus: 403, message: 'HTTP 403 Blocked — DEV-ROGUE-SIM-09 is not registered. Security alert and append-only audit event created.' });
    return;
  }
  if (sc === 'outside_network') {
    const netCheck = checkNetworkAccess('203.0.113.45');
    writeSecurityEvent({
      eventType: 'NETWORK_VIOLATION', severity: 'High', riskScore: 82,
      userId: user.id, deviceCode: user.deviceCode, ipAddress: '203.0.113.45',
      resourceRef: '/api/leads', details: `[Policy Test] Simulated IP 203.0.113.45 evaluated as: ${netCheck.label}.`,
      recommendedAction: 'Require institutional VPN tunnel.', status: 'Blocked',
    });
    writeAudit({
      actorUserId: user.id, actorRole: user.roleCode,
      action: 'SIM_NETWORK_BLOCKED', entityType: 'network', entityId: '203.0.113.45',
      details: 'Outside IP rejected by campus CIDR validation.', ipAddress: '203.0.113.45',
      deviceCode: user.deviceCode, outcome: 'Denied',
    });
    res.json({ blocked: true, httpStatus: 403, message: 'HTTP 403 Blocked — Simulated external IP 203.0.113.45 is outside approved campus CIDR ranges. Logged in Security Centre.' });
    return;
  }
  if (sc === 'unauthorised_record') {
    writeSecurityEvent({
      eventType: 'UNAUTHORISED_RECORD_ACCESS', severity: 'High', riskScore: 76,
      userId: user.id, deviceCode: user.deviceCode, ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: '/api/leads/unassigned-test', details: '[Policy Test] Record-level permission check rejected cross-counsellor student record lookup.',
      recommendedAction: 'Maintain strict counsellor ownership filter.', status: 'Blocked',
    });
    writeAudit({
      actorUserId: user.id, actorRole: user.roleCode,
      action: 'SIM_RECORD_ACCESS_DENIED', entityType: 'lead', entityId: 'LD-RESTRICTED',
      details: 'Cross-owner record access denied.', ipAddress: req.clientIp || '127.0.0.1',
      deviceCode: user.deviceCode, outcome: 'Denied',
    });
    res.json({ blocked: true, httpStatus: 403, message: 'HTTP 403 Blocked — Record-level RBAC denied cross-owner student access. Logged in audit history.' });
    return;
  }
  if (sc === 'high_volume_spike') {
    writeSecurityEvent({
      eventType: 'HIGH_FREQ_VIEWING', severity: 'High', riskScore: 89,
      userId: user.id, deviceCode: user.deviceCode, ipAddress: req.clientIp || '127.0.0.1',
      resourceRef: '/api/leads/*', details: '[Policy Test] Unusual behaviour detected: 300 student records accessed in 5 minutes (exceeds institutional threshold).',
      recommendedAction: 'Review session watermark logs, revoke active export grants, and temporarily suspend access if unverified.', status: 'Open',
    });
    writeAudit({
      actorUserId: user.id, actorRole: user.roleCode,
      action: 'SIM_BEHAVIOUR_SPIKE', entityType: 'lead_collection', entityId: '300-in-5m',
      details: 'Behaviour-based anomaly flagged: 300 records accessed within 5 minutes.',
      ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Flagged',
    });
    res.json({ blocked: false, flagged: true, message: 'Anomaly Flagged (Risk 89/100) — Simulated 300 records viewed in 5 minutes logged to Security Centre and audit history.' });
    return;
  }

  writeSecurityEvent({
    eventType: 'BULK_EXPORT_ATTEMPT', severity: 'High', riskScore: 87,
    userId: user.id, deviceCode: user.deviceCode, ipAddress: req.clientIp || '127.0.0.1',
    resourceRef: '/api/leads/export', details: '[Policy Test] Bulk student PII export attempt intercepted and denied.',
    recommendedAction: 'Require dual-authorised JIT export workflow (max 100 records, 15 min).', status: 'Blocked',
  });
  writeAudit({
    actorUserId: user.id, actorRole: user.roleCode,
    action: 'SIM_EXPORT_BLOCKED', entityType: 'lead_collection', entityId: 'all',
    details: 'Direct bulk export blocked by privacy engine.', ipAddress: req.clientIp || '127.0.0.1',
    deviceCode: user.deviceCode, outcome: 'Denied',
  });
  res.json({ blocked: true, httpStatus: 403, message: 'HTTP 403 Blocked — Direct bulk export of student PII denied. Use dual-authorised JIT export workflow.' });
});

app.get('/api/admin/overview', requireAuth, (req: AuthedRequest, res) => {
  const users = db.prepare(`
    SELECT u.id, u.name, u.email, u.role_code AS roleCode, r.label AS roleLabel,
           t.name AS teamName, u.title, u.mfa_enabled AS mfaEnabled, u.is_active AS isActive
    FROM users u JOIN roles r ON r.code = u.role_code LEFT JOIN teams t ON t.id = u.team_id
    ORDER BY u.role_code, u.name
  `).all();
  const roles = db.prepare('SELECT code, label, description, permissions_json AS permissionsJson FROM roles').all();
  const teams = db.prepare('SELECT id, name, campus FROM teams').all();
  const programmes = db.prepare('SELECT id, code, name, level, campus, annual_fee_inr AS annualFeeInr, intake_seats AS intakeSeats, duration_years AS durationYears, eligibility FROM programmes').all();
  const kbDocs = db.prepare('SELECT id, doc_code AS docCode, title, category, content, version, updated_at AS updatedAt FROM knowledge_base_documents ORDER BY category').all();
  const adapters = db.prepare('SELECT channel, label, mode, status, last_event_at AS lastEventAt, total_events AS totalEvents FROM communication_adapters').all();
  const costs = db.prepare('SELECT id, key, label, category, monthly_inr AS monthlyInr, notes FROM cost_assumptions ORDER BY category, id').all();
  res.json({ users, roles, teams, programmes, kbDocs, adapters, costs });
});

app.post('/api/admin/kb', requireAuth, (req: AuthedRequest, res) => {
  if (!['MANAGER', 'SECURITY_ADMIN'].includes(req.user!.roleCode)) {
    res.status(403).json({ error: 'Only Managers or Security Admins can publish verified KB documents.' });
    return;
  }
  const parsed = z.object({
    docCode: z.string().min(3).max(32),
    title: z.string().min(4).max(160),
    category: z.string().min(2).max(50),
    content: z.string().min(20).max(4000),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide code, title, category, and content (min 20 chars).' });
    return;
  }
  db.prepare(`
    INSERT INTO knowledge_base_documents (institution_id, doc_code, title, category, content, version, updated_by, updated_at)
    VALUES (1, ?, ?, ?, ?, '2026.1', ?, ?)
  `).run(parsed.data.docCode.trim().toUpperCase(), parsed.data.title.trim(), parsed.data.category.trim(), parsed.data.content.trim(), req.user!.id, new Date().toISOString());
  res.status(201).json({ ok: true });
});

app.delete('/api/admin/kb/:id', requireAuth, (req: AuthedRequest, res) => {
  if (!['MANAGER', 'SECURITY_ADMIN'].includes(req.user!.roleCode)) {
    res.status(403).json({ error: 'Not authorised.' });
    return;
  }
  db.prepare('DELETE FROM knowledge_base_documents WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

app.patch('/api/costs/:key', requireAuth, (req: AuthedRequest, res) => {
  if (!['MANAGER', 'SECURITY_ADMIN'].includes(req.user!.roleCode)) {
    res.status(403).json({ error: 'Only Managers can edit operating cost assumptions.' });
    return;
  }
  const parsed = z.object({ monthlyInr: z.number().int().min(0).max(5000000) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid monthly cost value.' });
    return;
  }
  db.prepare('UPDATE cost_assumptions SET monthly_inr = ?, updated_at = ? WHERE key = ?').run(
    parsed.data.monthlyInr, new Date().toISOString(), req.params.key
  );
  res.json({ ok: true });
});

app.get('/api/notifications', requireAuth, (req: AuthedRequest, res) => {
  const rows = db.prepare(`
    SELECT id, title, body, link_page AS linkPage, is_read AS isRead, created_at AS createdAt
    FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 15
  `).all(req.user!.id).map((n) => ({ ...n, isRead: Number(n.isRead) === 1 }));
  res.json({ notifications: rows });
});

app.post('/api/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user!.id);
  res.json({ ok: true });
});

// End-to-End Hackathon Demo Scenario Stepper (creates real DB rows, logs real audit entries)
app.post('/api/demo/trigger-scenario', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const nowIso = new Date().toISOString();
  const suffix = String(Date.now()).slice(-5);
  const prog = db.prepare("SELECT id, name, campus FROM programmes WHERE code = 'BT-AIDS'").get() as { id: number; name: string; campus: string };
  const priya = db.prepare("SELECT id, team_id FROM users WHERE email = 'priya.sharma@sahyadriedu.in'").get() as { id: number; team_id: number };

  const studentName = `Rhea Joshi (Demo ${suffix.slice(-2)})`;
  const studentCode = `STU-DM-${suffix}`;
  const leadCode = `LD-DM-${suffix}`;
  const sRes = db.prepare(`
    INSERT INTO students (institution_id, student_code, full_name, phone_enc, email_enc, phone_masked, email_masked, qualification, preferred_campus, city, consent_whatsapp, consent_email, consent_sms, consent_call, created_at)
    VALUES (1, ?, ?, ?, ?, ?, ?, '12th CBSE PCM (93%)', ?, 'Pune', 1, 1, 1, 1, ?)
  `).run(studentCode, studentName, encryptField('+91 9822012345'), encryptField(`rhea.demo${suffix}@example-edu.in`), maskPhone('+91 9822012345'), maskEmail(`rhea.demo${suffix}@example-edu.in`), prog.campus, nowIso);
  const studentId = Number(sRes.lastInsertRowid);

  const lRes = db.prepare(`
    INSERT INTO leads (institution_id, student_id, lead_code, programme_id, team_id, assigned_counsellor_id, source, stage, temperature, engagement_score, enquiry_date, next_follow_up_at, notes_summary, created_at, updated_at)
    VALUES (1, ?, ?, ?, ?, ?, 'Website', 'Application Started', 'Hot', 82, ?, ?, 'End-to-end synthetic demo scenario lead.', ?, ?)
  `).run(studentId, leadCode, prog.id, priya.team_id, priya.id, nowIso, new Date(Date.now() + 86400000).toISOString(), nowIso, nowIso);
  const leadId = Number(lRes.lastInsertRowid);

  db.prepare(`
    INSERT INTO interaction_events (institution_id, student_id, lead_id, event_code, channel, direction, event_type, sender, counsellor_id, summary, delivery_status, is_simulated, idempotency_key, created_at)
    VALUES
      (1, ?, ?, ?, 'website', 'Incoming', 'enquiry', ?, ?, 'Submitted website enquiry for B.Tech AI & DS; asked about 93% board merit scholarship.', 'Received', 1, ?, ?),
      (1, ?, ?, ?, 'whatsapp', 'Incoming', 'student_message', ?, ?, 'Simulated WhatsApp reply: Confirmed interest in Pune campus hostel tour this Saturday.', 'Received', 1, ?, ?)
  `).run(
    studentId, leadId, `EVT-DM1-${suffix}`, studentName, priya.id, `dm1-${suffix}`, new Date(Date.now() - 3600000).toISOString(),
    studentId, leadId, `EVT-DM2-${suffix}`, studentName, priya.id, `dm2-${suffix}`, nowIso
  );

  db.prepare(`
    INSERT INTO counselling_sessions (institution_id, lead_id, student_id, counsellor_id, scheduled_at, mode, status, outcome, notes, created_at)
    VALUES (1, ?, ?, ?, ?, 'Video', 'Completed', 'Confirmed 25% Merit Scholarship eligibility; application initiated.', 'Demo scenario completed session.', ?)
  `).run(leadId, studentId, priya.id, nowIso, nowIso);

  db.prepare(`
    INSERT INTO admission_applications (institution_id, lead_id, student_id, application_no, programme_id, status, fee_status, fee_paid_inr, updated_at)
    VALUES (1, ?, ?, ?, ?, 'In Progress', 'Pending', 0, ?)
  `).run(leadId, studentId, `APP-DM-${suffix}`, prog.id, nowIso);

  const scoreRes = recalcAndPersistLeadScore(leadId);
  const summary = buildStructuredSummary({
    studentName, programmeName: prog.name, stage: 'Application Started', temperature: scoreRes?.temperature || 'Hot',
    city: 'Pune', qualification: '12th CBSE PCM (93%)', nextFollowUpAt: new Date(Date.now() + 86400000).toISOString(),
    interactions: [
      { channel: 'whatsapp', direction: 'Incoming', summary: 'Confirmed interest in Pune campus hostel tour this Saturday.', createdAt: nowIso },
      { channel: 'website', direction: 'Incoming', summary: 'Asked about 93% board merit scholarship.', createdAt: new Date(Date.now() - 3600000).toISOString() },
    ],
    sessions: [{ mode: 'Video', status: 'Completed', outcome: 'Confirmed 25% Merit Scholarship eligibility', notes: null, scheduledAt: nowIso }],
    notes: [], pendingTasks: [],
  });
  db.prepare(`
    INSERT INTO ai_summaries (lead_id, student_id, generated_by, trigger_type, summary_json, status, created_at)
    VALUES (?, ?, ?, 'Session', ?, 'Draft', ?)
  `).run(leadId, studentId, user.id, JSON.stringify(summary), nowIso);

  writeSecurityEvent({
    eventType: 'UNREGISTERED_DEVICE', severity: 'Critical', riskScore: 94,
    userId: user.id, deviceCode: 'DEV-UNKNOWN-DEMO', ipAddress: req.clientIp || '127.0.0.1',
    resourceRef: `/api/leads/${leadId}`,
    details: `[Demo Scenario] Unregistered device DEV-UNKNOWN-DEMO blocked from viewing ${leadCode}.`,
    recommendedAction: 'Keep device blocked and inspect audit trail.', status: 'Blocked',
  });
  writeAudit({
    actorUserId: user.id, actorRole: user.roleCode,
    action: 'DEMO_SCENARIO_COMPLETED', entityType: 'lead', entityId: leadCode,
    details: 'Executed full end-to-end admissions + AI + security block demo scenario.',
    ipAddress: req.clientIp || '127.0.0.1', deviceCode: user.deviceCode, outcome: 'Allowed',
  });

  res.status(201).json({ leadId, leadCode, studentName, score: scoreRes });
});

// ==========================================
// VITE DEV MIDDLEWARE / STATIC PROD SERVING
// ==========================================
async function startServer() {
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`EduCRM server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start EduCRM server:', err);
  process.exit(1);
});
