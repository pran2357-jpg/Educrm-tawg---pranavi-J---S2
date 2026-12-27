import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { encryptField, hashPassword, maskEmail, maskPhone } from './security.ts';
import { computeExplainableLeadScore } from './ai.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'educrm.sqlite');

export function openDatabase(): DatabaseSync {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  seedIfEmpty(db);
  return db;
}

function initSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS institutions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      domain TEXT NOT NULL,
      fee_currency TEXT NOT NULL DEFAULT 'INR',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roles (
      code TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      permissions_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      name TEXT NOT NULL,
      campus TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      team_id INTEGER REFERENCES teams(id),
      role_code TEXT NOT NULL REFERENCES roles(code),
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      avatar_url TEXT,
      title TEXT NOT NULL,
      mfa_enabled INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS registered_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      user_id INTEGER REFERENCES users(id),
      device_code TEXT NOT NULL UNIQUE,
      device_name TEXT NOT NULL,
      fingerprint_hash TEXT NOT NULL,
      os_info TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
      registered_at TEXT NOT NULL,
      last_seen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS office_networks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      label TEXT NOT NULL,
      cidr_or_ip TEXT NOT NULL,
      description TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id),
      device_code TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      mfa_verified INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      revoked_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS programmes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      level TEXT NOT NULL,
      campus TEXT NOT NULL,
      annual_fee_inr INTEGER NOT NULL,
      intake_seats INTEGER NOT NULL,
      duration_years REAL NOT NULL,
      eligibility TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      student_code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      phone_enc TEXT NOT NULL,
      email_enc TEXT NOT NULL,
      phone_masked TEXT NOT NULL,
      email_masked TEXT NOT NULL,
      qualification TEXT NOT NULL,
      preferred_campus TEXT NOT NULL,
      city TEXT NOT NULL,
      consent_whatsapp INTEGER NOT NULL DEFAULT 1,
      consent_email INTEGER NOT NULL DEFAULT 1,
      consent_sms INTEGER NOT NULL DEFAULT 1,
      consent_call INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      lead_code TEXT NOT NULL UNIQUE,
      programme_id INTEGER NOT NULL REFERENCES programmes(id),
      team_id INTEGER REFERENCES teams(id),
      assigned_counsellor_id INTEGER REFERENCES users(id),
      source TEXT NOT NULL,
      stage TEXT NOT NULL,
      temperature TEXT NOT NULL CHECK (temperature IN ('Hot','Warm','Cold')),
      engagement_score INTEGER NOT NULL DEFAULT 50,
      enquiry_date TEXT NOT NULL,
      next_follow_up_at TEXT,
      lost_reason TEXT,
      notes_summary TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lead_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      from_counsellor_id INTEGER REFERENCES users(id),
      to_counsellor_id INTEGER REFERENCES users(id),
      assigned_by INTEGER REFERENCES users(id),
      reason TEXT NOT NULL,
      handover_approved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admission_applications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      application_no TEXT NOT NULL UNIQUE,
      programme_id INTEGER NOT NULL REFERENCES programmes(id),
      status TEXT NOT NULL,
      fee_status TEXT NOT NULL DEFAULT 'Pending',
      fee_paid_inr INTEGER NOT NULL DEFAULT 0,
      submitted_at TEXT,
      decision_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admission_stage_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      from_stage TEXT,
      to_stage TEXT NOT NULL,
      changed_by INTEGER REFERENCES users(id),
      reason TEXT,
      duration_hours REAL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL REFERENCES students(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      doc_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Submitted','Verified','Rejected')),
      verified_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS communication_adapters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      channel TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'Simulated' CHECK (mode IN ('Simulated','Connected')),
      status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Degraded','Paused')),
      last_event_at TEXT,
      total_events INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS interaction_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      event_code TEXT NOT NULL UNIQUE,
      channel TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('Incoming','Outgoing')),
      event_type TEXT NOT NULL,
      sender TEXT NOT NULL,
      counsellor_id INTEGER REFERENCES users(id),
      summary TEXT NOT NULL,
      delivery_status TEXT NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 1,
      idempotency_key TEXT UNIQUE,
      consent_ref TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      lead_id INTEGER REFERENCES leads(id),
      student_id INTEGER REFERENCES students(id),
      assigned_to INTEGER NOT NULL REFERENCES users(id),
      created_by INTEGER REFERENCES users(id),
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('High','Medium','Low')),
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Completed','Overdue')),
      due_at TEXT NOT NULL,
      completed_at TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS counselling_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      counsellor_id INTEGER NOT NULL REFERENCES users(id),
      scheduled_at TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('Video','In-Person','Phone')),
      status TEXT NOT NULL CHECK (status IN ('Scheduled','Completed','Cancelled','No-Show')),
      outcome TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS counselling_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      author_id INTEGER NOT NULL REFERENCES users(id),
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_lead_assessments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      temperature TEXT NOT NULL CHECK (temperature IN ('Hot','Warm','Cold')),
      engagement_score INTEGER NOT NULL,
      reasons_json TEXT NOT NULL,
      recommended_action TEXT NOT NULL,
      model_label TEXT NOT NULL,
      overridden_by INTEGER REFERENCES users(id),
      override_reason TEXT,
      is_override INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      generated_by INTEGER REFERENCES users(id),
      trigger_type TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Reviewed','Approved')),
      reviewed_by INTEGER REFERENCES users(id),
      reviewed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS knowledge_base_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      doc_code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '2026.1',
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chatbot_conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      session_key TEXT NOT NULL,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      confidence REAL NOT NULL,
      sources_json TEXT NOT NULL,
      resolved INTEGER NOT NULL DEFAULT 0,
      escalated INTEGER NOT NULL DEFAULT 0,
      consent_captured INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chatbot_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL REFERENCES chatbot_conversations(id),
      rating TEXT NOT NULL CHECK (rating IN ('Helpful','Somewhat helpful','Not helpful')),
      reason TEXT,
      comment TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('Critical','High','Medium','Low')),
      risk_score INTEGER NOT NULL,
      user_id INTEGER REFERENCES users(id),
      device_code TEXT,
      ip_address TEXT NOT NULL,
      resource_ref TEXT,
      details TEXT NOT NULL,
      recommended_action TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','Investigating','Resolved','Blocked')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      actor_user_id INTEGER REFERENCES users(id),
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT NOT NULL,
      ip_address TEXT NOT NULL,
      device_code TEXT,
      outcome TEXT NOT NULL CHECK (outcome IN ('Allowed','Denied','Flagged')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      link_page TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS security_policies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      key TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      value_text TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cost_assumptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      key TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('Fixed','Variable')),
      monthly_inr INTEGER NOT NULL,
      notes TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Indexes for performance
    CREATE INDEX IF NOT EXISTS idx_leads_counsellor ON leads(assigned_counsellor_id);
    CREATE INDEX IF NOT EXISTS idx_leads_stage ON leads(stage);
    CREATE INDEX IF NOT EXISTS idx_leads_programme ON leads(programme_id);
    CREATE INDEX IF NOT EXISTS idx_interactions_lead ON interaction_events(lead_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assigned_to, status, due_at);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_sec_events_status ON security_events(severity, status);

    -- Append-only enforcement on audit_logs at the database engine level
    CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
    BEFORE UPDATE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'Audit logs are strictly append-only.');
    END;

    CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'Audit logs are strictly append-only.');
    END;

    -- Just-in-time dual-authorisation export requests (max 100 records, 15-min TTL, blinded DPO)
    CREATE TABLE IF NOT EXISTS export_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      request_code TEXT NOT NULL UNIQUE,
      requested_by INTEGER NOT NULL REFERENCES users(id),
      justification TEXT NOT NULL,
      record_limit INTEGER NOT NULL DEFAULT 100 CHECK (record_limit >= 1 AND record_limit <= 100),
      include_sensitive INTEGER NOT NULL DEFAULT 0,
      director_status TEXT NOT NULL DEFAULT 'Pending' CHECK (director_status IN ('Pending','Approved','Rejected')),
      director_approved_by INTEGER REFERENCES users(id),
      director_approved_at TEXT,
      dpo_status TEXT NOT NULL DEFAULT 'Pending' CHECK (dpo_status IN ('Pending','Approved','Rejected')),
      dpo_approver_label TEXT NOT NULL DEFAULT 'Data Protection Officer (Identity Hidden)',
      dpo_approved_at TEXT,
      status TEXT NOT NULL DEFAULT 'Pending Approval' CHECK (status IN ('Pending Approval','Ready','Downloaded','Expired','Revoked','Rejected')),
      download_token_hash TEXT,
      expires_at TEXT,
      downloaded_at TEXT,
      revoked_at TEXT,
      records_exported INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );

    -- Server-side scrypt-hashed passkeys for one-time bootstrap when env vars are unset
    CREATE TABLE IF NOT EXISTS governance_passkeys (
      key_name TEXT PRIMARY KEY,
      passkey_hash TEXT NOT NULL,
      passkey_salt TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- Masked institutional click-to-call sessions (never stores raw student or counsellor phone numbers)
    CREATE TABLE IF NOT EXISTS masked_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      call_code TEXT NOT NULL UNIQUE,
      lead_id INTEGER NOT NULL REFERENCES leads(id),
      student_id INTEGER NOT NULL REFERENCES students(id),
      counsellor_id INTEGER NOT NULL REFERENCES users(id),
      college_caller_id TEXT NOT NULL,
      destination_masked TEXT NOT NULL,
      provider_mode TEXT NOT NULL DEFAULT 'Simulated Masked Bridge',
      status TEXT NOT NULL DEFAULT 'Ringing' CHECK (status IN ('Ringing','Connected','Completed','No Answer','Busy','Failed','Cancelled')),
      duration_sec INTEGER NOT NULL DEFAULT 0,
      outcome TEXT,
      notes TEXT,
      recording_ref TEXT,
      recording_status TEXT DEFAULT 'Pending',
      transcript TEXT,
      ai_summary TEXT,
      tone TEXT,
      satisfaction_level TEXT,
      satisfaction_score INTEGER,
      key_points_json TEXT,
      next_action TEXT,
      started_at TEXT NOT NULL,
      connected_at TEXT,
      ended_at TEXT
    );
    -- External integration settings (webhook URLs encrypted at rest)
    CREATE TABLE IF NOT EXISTS integration_settings (
      key TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      webhook_url_enc TEXT,
      webhook_host TEXT,
      webhook_url_masked TEXT,
      updated_by INTEGER REFERENCES users(id),
      updated_at TEXT NOT NULL
    );

    -- Outbound Zoho Flow automation delivery log
    CREATE TABLE IF NOT EXISTS zoho_flow_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      institution_id INTEGER NOT NULL REFERENCES institutions(id),
      lead_id INTEGER REFERENCES leads(id),
      lead_code TEXT,
      student_name TEXT,
      recipient_masked TEXT,
      event_type TEXT NOT NULL,
      trigger_mode TEXT NOT NULL DEFAULT 'Simulated' CHECK (trigger_mode IN ('Live Webhook','Simulated')),
      status TEXT NOT NULL CHECK (status IN ('Sent','Simulated','Failed','Skipped')),
      http_status INTEGER,
      summary TEXT NOT NULL,
      payload_preview_json TEXT,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_zoho_flow_logs_lead ON zoho_flow_logs(lead_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_zoho_flow_logs_created ON zoho_flow_logs(created_at);
  `);

  // Safe idempotent column additions for pre-existing databases
  const existingCols = new Set(
    (db.prepare(`PRAGMA table_info(masked_calls)`).all() as Array<{ name: string }>).map((c) => c.name)
  );
  const newCols: Array<[string, string]> = [
    ['recording_ref', 'TEXT'],
    ['recording_status', "TEXT DEFAULT 'Pending'"],
    ['transcript', 'TEXT'],
    ['ai_summary', 'TEXT'],
    ['tone', 'TEXT'],
    ['satisfaction_level', 'TEXT'],
    ['satisfaction_score', 'INTEGER'],
    ['key_points_json', 'TEXT'],
    ['next_action', 'TEXT'],
  ];
  for (const [col, def] of newCols) {
    if (!existingCols.has(col)) {
      db.exec(`ALTER TABLE masked_calls ADD COLUMN ${col} ${def}`);
    }
  }

  const existingLeadCols = new Set(
    (db.prepare(`PRAGMA table_info(leads)`).all() as Array<{ name: string }>).map((c) => c.name)
  );
  const newLeadCols: Array<[string, string]> = [
    ['welcome_email_status', 'TEXT'],
    ['welcome_email_sent_at', 'TEXT'],
    ['welcome_email_mode', 'TEXT'],
    ['welcome_email_note', 'TEXT'],
  ];
  for (const [col, def] of newLeadCols) {
    if (!existingLeadCols.has(col)) {
      db.exec(`ALTER TABLE leads ADD COLUMN ${col} ${def}`);
    }
  }
}

function mulberry32(seed: number) {
  let a = seed;
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hoursAgoIso(hours: number): string {
  return new Date(Date.now() - hours * 3600 * 1000).toISOString();
}

function daysFromNowIso(days: number, hour = 11): string {
  const d = new Date(Date.now() + days * 86400 * 1000);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

function seedIfEmpty(db: DatabaseSync) {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM institutions').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const rand = mulberry32(20261226);
  const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
  const nowIso = new Date().toISOString();

  // 1. Institution
  const instRes = db.prepare(`
    INSERT INTO institutions (code, name, city, domain, fee_currency, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run('SIHE-PUNE', 'Sahyadri Institute of Higher Education', 'Pune', 'sahyadriedu.in', 'INR', nowIso);
  const instId = Number(instRes.lastInsertRowid);

  // 2. Roles
  const roleDefs = [
    ['COUNSELLOR', 'Admissions Counsellor', 'Accesses assigned leads only, logs interactions, schedules counselling, reviews AI scores.', JSON.stringify(['leads:own', 'pipeline:own', 'comms:own', 'tasks:own', 'ai:own'])],
    ['TEAM_LEAD', 'Team Lead', 'Manages team leads, reassigns enquiries, monitors overdue follow-ups and counsellor productivity.', JSON.stringify(['leads:team', 'leads:reassign', 'pipeline:team', 'comms:team', 'tasks:team', 'ai:team', 'reports:team'])],
    ['MANAGER', 'Admissions Manager', 'Institution-wide visibility into funnel, programme analytics, campaigns, cost model, and AI insights.', JSON.stringify(['leads:all_masked', 'leads:reassign', 'pipeline:all', 'reports:all', 'ai:all', 'admin:read', 'cost:manage'])],
    ['SECURITY_ADMIN', 'Security Administrator', 'Manages devices, networks, sessions, policies, incidents, and audit logs without unrestricted student PII access.', JSON.stringify(['security:all', 'audit:all', 'devices:all', 'networks:all', 'admin:security'])],
  ];
  const insertRole = db.prepare('INSERT INTO roles (code, label, description, permissions_json) VALUES (?, ?, ?, ?)');
  for (const r of roleDefs) insertRole.run(...r);

  // 3. Teams
  const insertTeam = db.prepare('INSERT INTO teams (institution_id, name, campus, created_at) VALUES (?, ?, ?, ?)');
  const tEng = Number(insertTeam.run(instId, 'Engineering & Technology Desk', 'Pune Main Campus', nowIso).lastInsertRowid);
  const tMgmt = Number(insertTeam.run(instId, 'Management & Commerce Desk', 'Pune Main Campus', nowIso).lastInsertRowid);
  const tSci = Number(insertTeam.run(instId, 'Sciences & Design Desk', 'Bengaluru City Campus', nowIso).lastInsertRowid);

  // 4. Users (synthetic demo users hashed via scrypt)
  const demoSecret = process.env.EDUCRM_DEMO_PASSCODE || 'EduDemo@2026';
  const insertUser = db.prepare(`
    INSERT INTO users (institution_id, team_id, role_code, name, email, password_hash, password_salt, avatar_url, title, mfa_enabled, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)
  `);

  const addUser = (teamId: number | null, role: string, name: string, email: string, avatar: string | null, title: string) => {
    const { hash, salt } = hashPassword(demoSecret);
    return Number(insertUser.run(instId, teamId, role, name, email, hash, salt, avatar, title, nowIso).lastInsertRowid);
  };

  const priyaId = addUser(tEng, 'COUNSELLOR', 'Priya Sharma', 'priya.sharma@sahyadriedu.in', '/src/assets/images/avatar_counsellor_priya_1798311079117.jpg', 'Senior Admissions Counsellor');
  const aaravId = addUser(tEng, 'COUNSELLOR', 'Aarav Mehta', 'aarav.mehta@sahyadriedu.in', null, 'Admissions Counsellor');
  const snehaId = addUser(tMgmt, 'COUNSELLOR', 'Sneha Nair', 'sneha.nair@sahyadriedu.in', null, 'PG & MBA Counsellor');
  const kabirId = addUser(tSci, 'COUNSELLOR', 'Kabir Verma', 'kabir.verma@sahyadriedu.in', null, 'Design & Sciences Counsellor');
  const rohanId = addUser(tEng, 'TEAM_LEAD', 'Rohan Kulkarni', 'rohan.kulkarni@sahyadriedu.in', '/src/assets/images/avatar_teamlead_rohan_1798311079929.jpg', 'Admissions Team Lead');
  const ananyaId = addUser(null, 'MANAGER', 'Dr. Ananya Menon', 'ananya.menon@sahyadriedu.in', '/src/assets/images/avatar_manager_ananya_1798311080100.jpg', 'Director of Admissions');
  const vikramId = addUser(null, 'SECURITY_ADMIN', 'Vikram Deshmukh', 'vikram.deshmukh@sahyadriedu.in', '/src/assets/images/avatar_secadmin_vikram_1798311080900.jpg', 'Information Security Officer');

  const counsellorIds = [priyaId, aaravId, snehaId, kabirId];

  // 5. Registered Devices
  const insertDevice = db.prepare(`
    INSERT INTO registered_devices (institution_id, user_id, device_code, device_name, fingerprint_hash, os_info, status, registered_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertDevice.run(instId, priyaId, 'DEV-PRIYA-01', 'ThinkPad T14 — Admissions Desk 04', 'sha256:9f2c...b41a', 'Windows 11 Enterprise', 'ACTIVE', hoursAgoIso(720), hoursAgoIso(1));
  insertDevice.run(instId, aaravId, 'DEV-AARAV-02', 'Dell Latitude 5440 — Desk 07', 'sha256:4a8e...20cf', 'Windows 11 Enterprise', 'ACTIVE', hoursAgoIso(650), hoursAgoIso(3));
  insertDevice.run(instId, snehaId, 'DEV-SNEHA-03', 'HP EliteBook 840 — MBA Desk 02', 'sha256:7d10...9e3b', 'Windows 11 Enterprise', 'ACTIVE', hoursAgoIso(520), hoursAgoIso(2));
  insertDevice.run(instId, kabirId, 'DEV-KABIR-04', 'MacBook Air M3 — Design Desk', 'sha256:1b6f...c08d', 'macOS 15 Sequoia', 'ACTIVE', hoursAgoIso(490), hoursAgoIso(4));
  insertDevice.run(instId, rohanId, 'DEV-ROHAN-TL', 'ThinkPad X1 Carbon — Team Lead', 'sha256:3e91...f812', 'Ubuntu 24.04 LTS', 'ACTIVE', hoursAgoIso(840), hoursAgoIso(0.5));
  insertDevice.run(instId, ananyaId, 'DEV-ANANYA-MG', 'MacBook Pro 14 — Director Office', 'sha256:5c42...a67e', 'macOS 15 Sequoia', 'ACTIVE', hoursAgoIso(920), hoursAgoIso(0.8));
  insertDevice.run(instId, vikramId, 'DEV-VIKRAM-SA', 'ThinkPad P16s — SOC Workstation', 'sha256:8e12...d944', 'Ubuntu 24.04 LTS', 'ACTIVE', hoursAgoIso(960), hoursAgoIso(0.2));
  insertDevice.run(instId, aaravId, 'DEV-OLD-99', 'Personal Laptop (Revoked)', 'sha256:0f00...dead', 'Windows 10 Home', 'REVOKED', hoursAgoIso(1200), hoursAgoIso(48));

  // 6. Office Networks
  const insertNet = db.prepare(`
    INSERT INTO office_networks (institution_id, label, cidr_or_ip, description, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertNet.run(instId, 'Pune Admissions Wing LAN', '10.24.0.0/16', 'Primary wired VLAN inside Pune Admissions Block', 1, nowIso);
  insertNet.run(instId, 'Bengaluru City Campus VPN', '172.16.40.0/24', 'Approved institutional WireGuard gateway subnet', 1, nowIso);
  insertNet.run(instId, 'Local Sandbox Host', '127.0.0.1/32', 'Controlled local server host for evaluation environment', 1, nowIso);
  insertNet.run(instId, 'Private Docker / Preview Bridge', '192.168.0.0/16', 'Internal institutional reverse-proxy bridge', 1, nowIso);

  // 7. Programmes
  const progDefs = [
    ['BT-CSE', 'B.Tech Computer Science & Engineering', 'UG', 'Pune Main Campus', 245000, 180, 4, '10+2 PCM with minimum 60% aggregate and JEE Main / MHT-CET score'],
    ['BT-AIDS', 'B.Tech Artificial Intelligence & Data Science', 'UG', 'Pune Main Campus', 265000, 120, 4, '10+2 PCM with minimum 60% aggregate and valid entrance score'],
    ['MBA-GEN', 'Master of Business Administration (MBA)', 'PG', 'Pune Main Campus', 385000, 120, 2, 'Graduation in any discipline (50%+) with CAT / MAT / CMAT / CET'],
    ['BBA-HON', 'BBA (Honours) Digital Business', 'UG', 'Pune Main Campus', 155000, 90, 4, '10+2 in any stream with minimum 55% aggregate'],
    ['BSC-DS', 'B.Sc Data Science & Analytics', 'UG', 'Bengaluru City Campus', 140000, 60, 3, '10+2 with Mathematics / Statistics (55%+)'],
    ['MT-CYB', 'M.Tech Cybersecurity & Cloud Systems', 'PG', 'Pune Main Campus', 210000, 40, 2, 'B.E./B.Tech in CS/IT/ECE with 60%+ or valid GATE score'],
    ['BD-UX', 'B.Des Interaction & UX Design', 'UG', 'Bengaluru City Campus', 295000, 60, 4, '10+2 in any stream + Portfolio & Design Aptitude Test'],
    ['MSC-FIN', 'M.Sc Quantitative Finance & FinTech', 'PG', 'Bengaluru City Campus', 225000, 45, 2, 'Bachelor degree in Commerce, Economics, Maths or Engineering (55%+)'],
  ] as const;
  const insertProg = db.prepare(`
    INSERT INTO programmes (institution_id, code, name, level, campus, annual_fee_inr, intake_seats, duration_years, eligibility)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const progRows: Array<{ id: number; teamId: number; name: string; campus: string; fee: number }> = [];
  for (const p of progDefs) {
    const id = Number(insertProg.run(instId, p[0], p[1], p[2], p[3], p[4], p[5], p[6], p[7]).lastInsertRowid);
    const teamId = ['BT-CSE', 'BT-AIDS', 'MT-CYB'].includes(p[0])
      ? tEng
      : ['MBA-GEN', 'BBA-HON'].includes(p[0])
        ? tMgmt
        : tSci;
    progRows.push({ id, teamId, name: p[1], campus: p[3], fee: p[4] });
  }

  // 8. Communication Adapters
  const adapters = [
    ['website', 'Website Enquiry Forms', 'Simulated', 'Active'],
    ['whatsapp', 'WhatsApp Business Gateway', 'Simulated', 'Active'],
    ['phone', 'SIP / Telephony Call Logs', 'Simulated', 'Active'],
    ['sms', 'Transactional SMS Gateway', 'Simulated', 'Active'],
    ['email', 'Institutional SMTP Relay', 'Simulated', 'Active'],
    ['webchat', 'Website RAG Chat Handover', 'Simulated', 'Active'],
    ['video', 'Video Counselling Bridge', 'Simulated', 'Active'],
    ['walkin', 'Campus Walk-in Reception Desk', 'Simulated', 'Active'],
  ] as const;
  const insertAdapter = db.prepare(`
    INSERT INTO communication_adapters (institution_id, channel, label, mode, status, last_event_at, total_events)
    VALUES (?, ?, ?, ?, ?, ?, 0)
  `);
  for (const a of adapters) insertAdapter.run(instId, a[0], a[1], a[2], a[3], hoursAgoIso(1));

  // 9. Synthetic 110 Students & Leads across all 14 stages
  const firstNames = [
    'Aarav', 'Ananya', 'Rohan', 'Diya', 'Ishaan', 'Meera', 'Vihaan', 'Kavya', 'Aditya', 'Riya',
    'Siddharth', 'Nisha', 'Arjun', 'Sneha', 'Pranav', 'Tanvi', 'Karthik', 'Shruti', 'Dev', 'Pooja',
    'Harsh', 'Aditi', 'Nikhil', 'Sanya', 'Varun', 'Aishwarya', 'Yash', 'Mansi', 'Kunal', 'Bhavna',
    'Rishabh', 'Kriti', 'Akash', 'Neha', 'Vivek', 'Swati', 'Gaurav', 'Prachi', 'Manish', 'Simran',
    'Saurabh', 'Divya', 'Tarun', 'Pallavi', 'Samarth', 'Ritika', 'Omkar', 'Shreya', 'Chinmay', 'Isha',
  ];
  const lastNames = [
    'Patel', 'Sharma', 'Kulkarni', 'Iyer', 'Desai', 'Nair', 'Verma', 'Joshi', 'Gupta', 'Reddy',
    'Menon', 'Bhat', 'Choudhary', 'Rao', 'Malhotra', 'Mehta', 'Singhania', 'Bansal', 'Saxena', 'Patil',
    'Kapoor', 'Shetty', 'Agarwal', 'Bose', 'Jain', 'Tiwari', 'Chauhan', 'Gokhale', 'Sawant', 'Hegde',
  ];
  const cities = [
    'Pune', 'Mumbai', 'Bengaluru', 'Hyderabad', 'Nagpur', 'Nashik', 'Ahmedabad', 'Indore',
    'Jaipur', 'Surat', 'Chennai', 'Kochi', 'Bhopal', 'Chandigarh', 'Lucknow', 'Noida', 'Thane', 'Kolhapur',
  ];
  const quals = ['12th CBSE PCM (88%)', '12th HSC Science (84%)', '12th ICSE Commerce (91%)', 'B.E. Computer Engg (7.9 CGPA)', 'B.Com Honours (76%)', 'B.Sc Mathematics (82%)', '12th CBSE Humanities (85%)', 'B.Tech IT (8.4 CGPA)'];
  const sources = ['Website', 'WhatsApp', 'Phone', 'Referral', 'Campaign', 'Walk-in', 'Web Chat', 'Email', 'SMS', 'Video Counselling'];
  const stages = [
    'New Enquiry',
    'Contact Attempted',
    'Contacted',
    'Qualified',
    'Counselling Scheduled',
    'Counselling Completed',
    'Application Started',
    'Documents Pending',
    'Application Submitted',
    'Application Under Review',
    'Offer / Admission Decision',
    'Fee Payment Pending',
    'Enrolled',
    'Lost / Deferred / Nurture',
  ];

  const insertStudent = db.prepare(`
    INSERT INTO students (institution_id, student_code, full_name, phone_enc, email_enc, phone_masked, email_masked, qualification, preferred_campus, city, consent_whatsapp, consent_email, consent_sms, consent_call, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertLead = db.prepare(`
    INSERT INTO leads (institution_id, student_id, lead_code, programme_id, team_id, assigned_counsellor_id, source, stage, temperature, engagement_score, enquiry_date, next_follow_up_at, lost_reason, notes_summary, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertHistory = db.prepare(`
    INSERT INTO admission_stage_history (lead_id, from_stage, to_stage, changed_by, reason, duration_hours, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertInteraction = db.prepare(`
    INSERT INTO interaction_events (institution_id, student_id, lead_id, event_code, channel, direction, event_type, sender, counsellor_id, summary, delivery_status, is_simulated, idempotency_key, consent_ref, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);
  const insertApp = db.prepare(`
    INSERT INTO admission_applications (institution_id, lead_id, student_id, application_no, programme_id, status, fee_status, fee_paid_inr, submitted_at, decision_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertDoc = db.prepare(`
    INSERT INTO documents (student_id, lead_id, doc_type, file_name, status, verified_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertSession = db.prepare(`
    INSERT INTO counselling_sessions (institution_id, lead_id, student_id, counsellor_id, scheduled_at, mode, status, outcome, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertNote = db.prepare(`
    INSERT INTO counselling_notes (lead_id, student_id, author_id, content, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertTask = db.prepare(`
    INSERT INTO tasks (institution_id, lead_id, student_id, assigned_to, created_by, category, title, priority, status, due_at, completed_at, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertAssess = db.prepare(`
    INSERT INTO ai_lead_assessments (lead_id, temperature, engagement_score, reasons_json, recommended_action, model_label, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const stageWeighted = [
    0, 0, 0, 1, 1, 2, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 10, 11, 11, 12, 12, 12, 13,
  ];
  const lostReasons = ['Joined competing institution', 'Relocation deferred to 2027', 'Budget / fee constraint', 'Entrance exam score below cutoff', 'No response after 5 attempts'];

  const totalLeads = 110;
  const channelCounts = new Map<string, number>();

  for (let i = 1; i <= totalLeads; i++) {
    const fname = firstNames[(i * 7 + Math.floor(rand() * firstNames.length)) % firstNames.length];
    const lname = lastNames[(i * 11 + Math.floor(rand() * lastNames.length)) % lastNames.length];
    const fullName = `${fname} ${lname}`;
    const city = pick(cities);
    const prog = progRows[i % progRows.length];
    const phoneNum = `+91 9${String(800000000 + Math.floor(rand() * 190000000))}`;
    const emailRaw = `${fname.toLowerCase()}.${lname.toLowerCase()}${i}@example-edu.in`;
    const studentCode = `STU-26-${String(1000 + i)}`;
    const leadCode = `LD-26-${String(1000 + i)}`;
    const enqHoursAgo = 6 + Math.floor(rand() * 680);
    const enqIso = hoursAgoIso(enqHoursAgo);
    const updatedIso = hoursAgoIso(Math.max(1, Math.floor(enqHoursAgo * rand() * 0.45)));

    // Keep 6 unassigned leads for Team Lead demo
    let counsellorId: number | null = null;
    if (i <= 104) {
      if (prog.teamId === tEng) {
        counsellorId = i % 3 === 0 ? aaravId : priyaId; // Give Priya rich workload
      } else if (prog.teamId === tMgmt) {
        counsellorId = i % 4 === 0 ? priyaId : snehaId;
      } else {
        counsellorId = i % 5 === 0 ? priyaId : kabirId;
      }
    }

    const stageIdx = i <= 3 ? 0 : stageWeighted[Math.floor(rand() * stageWeighted.length)];
    const stage = stages[stageIdx];
    const source = pick(sources);

    const studentRes = insertStudent.run(
      instId, studentCode, fullName,
      encryptField(phoneNum), encryptField(emailRaw),
      maskPhone(phoneNum), maskEmail(emailRaw),
      pick(quals), prog.campus, city,
      rand() > 0.12 ? 1 : 0, 1, rand() > 0.25 ? 1 : 0, rand() > 0.1 ? 1 : 0,
      enqIso
    );
    const studentId = Number(studentRes.lastInsertRowid);

    const nextFollow =
      stage === 'Enrolled' || stage === 'Lost / Deferred / Nurture'
        ? null
        : i % 9 === 0
          ? hoursAgoIso(6 + Math.floor(rand() * 36)) // Overdue
          : i % 4 === 0
            ? daysFromNowIso(0, 11 + (i % 6)) // Due today
            : daysFromNowIso(1 + Math.floor(rand() * 6), 10 + (i % 6));

    const leadRes = insertLead.run(
      instId, studentId, leadCode, prog.id, prog.teamId, counsellorId,
      source, stage, 'Warm', 50, enqIso, nextFollow,
      stage === 'Lost / Deferred / Nurture' ? pick(lostReasons) : null,
      `Prospective applicant from ${city} interested in ${prog.name}.`,
      enqIso, updatedIso
    );
    const leadId = Number(leadRes.lastInsertRowid);

    // Stage history progression
    const stepCount = Math.min(stageIdx, 4);
    let prevStage: string | null = null;
    for (let s = 0; s <= stepCount; s++) {
      const targetStage = s === stepCount ? stage : stages[Math.min(s * Math.max(1, Math.floor(stageIdx / Math.max(1, stepCount))), stageIdx)];
      if (targetStage === prevStage) continue;
      insertHistory.run(leadId, prevStage, targetStage, counsellorId || rohanId, prevStage ? 'Progression update' : 'Enquiry captured', Number((4 + rand() * 40).toFixed(1)), hoursAgoIso(Math.max(1, enqHoursAgo - s * 14)));
      prevStage = targetStage;
    }

    // Interactions across unified timeline
    const interCount = 1 + Math.floor(rand() * 4);
    let incomingCount = 0;
    let lastInterAtHours = enqHoursAgo;
    let lastDirection: 'Incoming' | 'Outgoing' = 'Incoming';

    for (let k = 0; k < interCount; k++) {
      const ch = k === 0
        ? source.toLowerCase().replace(/[^a-z]/g, '').replace('videocounselling', 'video').replace('walkin', 'walkin').replace('webchat', 'webchat') || 'website'
        : pick(['whatsapp', 'phone', 'email', 'sms', 'webchat', 'video', 'walkin']);
      const normCh = ['website', 'whatsapp', 'phone', 'sms', 'email', 'webchat', 'video', 'walkin'].includes(ch) ? ch : 'website';
      const dir: 'Incoming' | 'Outgoing' = k === 0 || (k === interCount - 1 && i % 5 === 0) ? 'Incoming' : (rand() > 0.45 ? 'Outgoing' : 'Incoming');
      if (dir === 'Incoming') incomingCount++;
      lastDirection = dir;
      const evHoursAgo = Math.max(1, Math.floor(enqHoursAgo - (k * enqHoursAgo) / (interCount + 0.5)));
      lastInterAtHours = Math.min(lastInterAtHours, evHoursAgo);

      const summariesIncoming = [
        `Submitted enquiry for ${prog.name} via ${normCh}. Asked about eligibility and fee schedule.`,
        `Asked on ${normCh}: "Is hostel accommodation available at ${prog.campus} and what are merit scholarship cutoffs?"`,
        `Shared 12th marksheet score and asked for counselling slot this week.`,
        `Requested fee instalment details and education loan assistance letter.`,
      ];
      const summariesOutgoing = [
        `Shared verified ${prog.name} brochure and annual fee breakup (₹${prog.fee.toLocaleString('en-IN')}).`,
        `Called student to discuss entrance test cutoff and campus tour options.`,
        `Sent scholarship criteria email and upcoming application portal deadline.`,
        `Confirmed video counselling link and requested academic documents ready.`,
      ];
      const sum = dir === 'Incoming' ? pick(summariesIncoming) : pick(summariesOutgoing);
      const status = k === 3 && rand() > 0.8 ? 'Failed' : (dir === 'Incoming' ? 'Received' : 'Simulated');

      insertInteraction.run(
        instId, studentId, leadId,
        `EVT-${leadId}-${k + 1}`, normCh, dir,
        dir === 'Incoming' ? 'student_message' : 'counsellor_outreach',
        dir === 'Incoming' ? fullName : (counsellorId ? 'Admissions Desk' : 'Admissions Gateway'),
        counsellorId, sum, status, `seed-${leadId}-${k + 1}`,
        `CONSENT-2026-${studentCode}`, hoursAgoIso(evHoursAgo)
      );
      channelCounts.set(normCh, (channelCounts.get(normCh) || 0) + 1);
    }

    // Counselling session for stage >= Counselling Scheduled
    const hasScheduled = stageIdx >= 4 && stageIdx !== 13;
    const hasCompleted = stageIdx >= 5 && stageIdx !== 13;
    if (hasScheduled && counsellorId) {
      insertSession.run(
        instId, leadId, studentId, counsellorId,
        hasCompleted ? hoursAgoIso(12 + Math.floor(rand() * 120)) : daysFromNowIso(i % 3 === 0 ? 0 : 1, 10 + (i % 6)),
        pick(['Video', 'In-Person', 'Phone']),
        hasCompleted ? 'Completed' : 'Scheduled',
        hasCompleted ? `Student satisfied with curriculum and placement stats; keen to proceed to application.` : null,
        hasCompleted ? `Discussed scholarship slab and ${prog.campus} hostel availability.` : `Pre-session reminder sent via simulated email.`,
        hoursAgoIso(Math.min(enqHoursAgo, 72))
      );
      insertNote.run(leadId, studentId, counsellorId, `Promised to send updated scholarship form and fee schedule after reviewing marksheet.`, hoursAgoIso(Math.min(enqHoursAgo, 24)));
    }

    // Application & documents for stage >= Application Started
    const hasApp = stageIdx >= 6 && stageIdx !== 13;
    if (hasApp) {
      const appStatus = stage === 'Enrolled' ? 'Enrolled' : stage === 'Fee Payment Pending' ? 'Offer Accepted' : stage === 'Offer / Admission Decision' ? 'Offer Issued' : stage === 'Application Under Review' ? 'Under Review' : stage === 'Application Submitted' ? 'Submitted' : 'In Progress';
      const feeStatus = stage === 'Enrolled' ? 'Paid' : stage === 'Fee Payment Pending' ? 'Awaiting Payment' : 'Pending';
      const feePaid = stage === 'Enrolled' ? prog.fee : (stage === 'Fee Payment Pending' ? 25000 : 0);
      insertApp.run(instId, leadId, studentId, `APP-26-${String(5000 + i)}`, prog.id, appStatus, feeStatus, feePaid, stageIdx >= 8 ? hoursAgoIso(48) : null, stageIdx >= 10 ? hoursAgoIso(12) : null, updatedIso);

      const docs = ['10th Marksheet', '12th Marksheet / Graduation Transcript', 'Government Photo ID', 'Entrance Exam Scorecard'];
      docs.forEach((docType, dIdx) => {
        const dStatus = stage === 'Enrolled' || stageIdx >= 9 ? 'Verified' : dIdx < 2 ? 'Submitted' : 'Pending';
        insertDoc.run(studentId, leadId, docType, `${docType.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${studentCode}.pdf`, dStatus, dStatus === 'Verified' ? (counsellorId || rohanId) : null, updatedIso);
      });
    }

    // Compute explainable AI lead score
    const scoreResult = computeExplainableLeadScore({
      stage,
      interactionCount: interCount,
      incomingCount,
      hasCounsellingCompleted: hasCompleted,
      hasCounsellingScheduled: hasScheduled,
      hasApplicationStarted: hasApp,
      daysSinceLastInteraction: Math.floor(lastInterAtHours / 24),
      unansweredIncoming: lastDirection === 'Incoming' ? 1 : 0,
      explicitProgrammeInterest: true,
    });
    db.prepare('UPDATE leads SET temperature = ?, engagement_score = ? WHERE id = ?').run(scoreResult.temperature, scoreResult.engagementScore, leadId);
    insertAssess.run(leadId, scoreResult.temperature, scoreResult.engagementScore, JSON.stringify(scoreResult.reasons), scoreResult.recommendedAction, scoreResult.modelLabel, updatedIso);

    // Seed tasks for first 45 active leads
    if (i <= 45 && counsellorId && stage !== 'Enrolled' && stage !== 'Lost / Deferred / Nurture') {
      const tCat = pick(['First contact', 'Counselling follow-up', 'Fee clarification', 'Document collection', 'Application assistance', 'Admission confirmation']);
      const isOverdue = i % 5 === 0;
      const isCompleted = i % 8 === 0;
      const dueIso = isOverdue ? hoursAgoIso(8 + i) : (i % 3 === 0 ? daysFromNowIso(0, 14 + (i % 4)) : daysFromNowIso(1 + (i % 5), 11));
      insertTask.run(
        instId, leadId, studentId, counsellorId, rohanId, tCat,
        `${tCat} — ${fullName}`,
        scoreResult.temperature === 'Hot' || isOverdue ? 'High' : (scoreResult.temperature === 'Warm' ? 'Medium' : 'Low'),
        isCompleted ? 'Completed' : (isOverdue ? 'Overdue' : 'Pending'),
        dueIso, isCompleted ? hoursAgoIso(3) : null,
        `Follow up regarding ${prog.name} (${stage}).`,
        hoursAgoIso(24)
      );
    }
  }

  // Update adapter event counts
  const updAdapter = db.prepare('UPDATE communication_adapters SET total_events = ?, last_event_at = ? WHERE channel = ?');
  for (const [ch, cnt] of channelCounts.entries()) {
    updAdapter.run(cnt, hoursAgoIso(1), ch);
  }

  // 10. Verified Institutional Knowledge Base Documents (for local RAG assistant)
  const kbDocs = [
    ['KB-FEE-26', 'Fee Structure & Instalment Policy 2026–27', 'Fees',
      'B.Tech Computer Science & Engineering annual tuition fee is ₹2,45,000. B.Tech Artificial Intelligence & Data Science annual tuition fee is ₹2,65,000. MBA annual tuition fee is ₹3,85,000. BBA (Honours) is ₹1,55,000 per year. B.Sc Data Science is ₹1,40,000 per year. M.Tech Cybersecurity is ₹2,10,000 per year. B.Des Interaction & UX Design is ₹2,95,000 per year. M.Sc Quantitative Finance is ₹2,25,000 per year.\n\nFee instalment policy: Students may pay annual tuition in 2 equal semester instalments (50% before orientation, 50% before Semester 2). A refundable caution deposit of ₹10,000 applies once at admission. Zero-interest education loan documentation support is provided with SBI, HDFC Credila, and ICICI Bank.'],
    ['KB-SCH-26', 'Merit & Need-Based Scholarships 2026', 'Scholarships',
      'Sahyadri Merit Scholarship grants 50% tuition fee waiver for students scoring 95% and above in 12th Board exams or above 95 percentile in JEE Main / CAT. A 25% tuition waiver applies to scores between 90% and 94.9%, and a 15% waiver for 85% to 89.9%.\n\nSports and Defence Wards scholarship offers an additional 10% concession on tuition fees upon verification of national/state certificates or service records. Scholarships renew annually subject to maintaining 7.5 CGPA and 80% attendance.'],
    ['KB-HOS-26', 'Hostel & Campus Facilities Guide', 'Hostel',
      'On-campus residential hostels are available separately for men and women at both Pune Main Campus and Bengaluru City Campus. Non-AC twin-sharing rooms cost ₹98,000 per year including vegetarian and balanced mess meals. AC twin-sharing rooms cost ₹1,32,000 per year with Wi-Fi, 24x7 power backup, gym, medical clinic, and biometric security.\n\nHostel allocation operates on a first-come, first-served basis after seat confirmation deposit of ₹25,000.'],
    ['KB-ELI-26', 'Eligibility Criteria & Entrance Exams', 'Eligibility',
      'Undergraduate B.Tech programmes (CSE and AI & DS) require 10+2 with Physics, Chemistry, and Mathematics (minimum 60% aggregate) plus a valid JEE Main or MHT-CET score. BBA (Honours) accepts 10+2 from any stream with 55% aggregate. B.Sc Data Science requires Mathematics or Statistics in 10+2 (55%+). B.Des requires 10+2 in any stream plus a portfolio review and Design Aptitude Test.\n\nPostgraduate MBA requires graduation in any discipline (50%+) and a valid CAT, MAT, CMAT, or MAH-CET score. M.Tech Cybersecurity requires B.E./B.Tech in CS/IT/ECE with 60%+ or valid GATE score.'],
    ['KB-PLC-26', 'Placement Outcomes & Career Support 2025', 'Placements',
      'The 2025 placement cohort achieved 92.4% placement across engineering and management programmes. Average domestic CTC for B.Tech CSE & AI was ₹9.8 LPA, with the highest package at ₹34 LPA. MBA average CTC stood at ₹11.2 LPA with highest offer ₹26.5 LPA.\n\nKey recruiting sectors include cloud software, fintech, data engineering, consulting, and automotive R&D. Mandatory 6-month industry internships are integrated into the final year.'],
    ['KB-ADM-26', 'Admission Calendar & Important Deadlines', 'Calendar',
      'Applications for the 2026–27 academic intake close on 31 July 2026 for UG programmes and 15 July 2026 for PG programmes. Early-action scholarship round closes on 15 May 2026. Document verification windows run every Monday to Saturday from 9:30 AM to 5:30 PM IST. Academic orientation begins on 10 August 2026.'],
    ['KB-DOC-26', 'Mandatory Documents for Verification', 'FAQ',
      'Required documents for admission confirmation include: 10th Board marksheet and passing certificate, 12th Board marksheet (or graduation semester marksheets for PG), valid entrance exam scorecard (JEE/CET/CAT/GATE), Transfer or Migration Certificate, Government photo ID (Aadhaar/Passport), and two passport-size photographs.'],
  ];
  const insertKb = db.prepare(`
    INSERT INTO knowledge_base_documents (institution_id, doc_code, title, category, content, version, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, '2026.1', ?, ?)
  `);
  for (const doc of kbDocs) insertKb.run(instId, doc[0], doc[1], doc[2], doc[3], ananyaId, nowIso);

  // 11. Seed sample chatbot conversations & feedback
  const insertChat = db.prepare(`
    INSERT INTO chatbot_conversations (institution_id, session_key, question, answer, confidence, sources_json, resolved, escalated, consent_captured, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertFb = db.prepare(`
    INSERT INTO chatbot_feedback (conversation_id, rating, reason, comment, created_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const c1 = Number(insertChat.run(instId, 'anon-101', 'What is the annual fee for B.Tech AI & Data Science?', 'B.Tech Artificial Intelligence & Data Science annual tuition fee is ₹2,65,000, payable in 2 equal semester instalments.', 0.89, JSON.stringify([{ docCode: 'KB-FEE-26', title: 'Fee Structure & Instalment Policy 2026–27', category: 'Fees' }]), 1, 0, 1, hoursAgoIso(18)).lastInsertRowid);
  insertFb.run(c1, 'Helpful', null, 'Clear fee breakup', hoursAgoIso(17.9));
  const c2 = Number(insertChat.run(instId, 'anon-102', 'Do you offer scholarships for 92% in 12th boards?', 'A 25% tuition waiver applies to scores between 90% and 94.9% in 12th Board exams.', 0.84, JSON.stringify([{ docCode: 'KB-SCH-26', title: 'Merit & Need-Based Scholarships 2026', category: 'Scholarships' }]), 1, 0, 0, hoursAgoIso(14)).lastInsertRowid);
  insertFb.run(c2, 'Helpful', null, null, hoursAgoIso(13.9));
  const c3 = Number(insertChat.run(instId, 'anon-103', 'Is there a hostel with AC rooms and what is the fee?', 'AC twin-sharing rooms cost ₹1,32,000 per year including meals, Wi-Fi, and 24x7 power backup.', 0.82, JSON.stringify([{ docCode: 'KB-HOS-26', title: 'Hostel & Campus Facilities Guide', category: 'Hostel' }]), 1, 0, 1, hoursAgoIso(9)).lastInsertRowid);
  insertFb.run(c3, 'Somewhat helpful', 'Wanted room photos', 'Please add floor plans', hoursAgoIso(8.8));
  const c4 = Number(insertChat.run(instId, 'anon-104', 'Can I get an exact hostel room reservation for my cousin next month?', 'Verified institutional documents do not contain real-time room inventory. Flagged for counsellor handover.', 0.24, JSON.stringify([]), 0, 1, 0, hoursAgoIso(5)).lastInsertRowid);
  insertFb.run(c4, 'Not helpful', 'Needs live counsellor answer', null, hoursAgoIso(4.9));

  // 12. Synthetic Security Events & Append-Only Audit Logs
  const insertSec = db.prepare(`
    INSERT INTO security_events (institution_id, event_type, severity, risk_score, user_id, device_code, ip_address, resource_ref, details, recommended_action, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertSec.run(instId, 'UNREGISTERED_DEVICE', 'Critical', 91, aaravId, 'DEV-UNKNOWN-X7', '10.24.18.42', '/api/leads', 'Blocked access attempt from unregistered hardware device fingerprint.', 'Confirm device ownership with Team Lead and keep endpoint blocked.', 'Blocked', hoursAgoIso(4));
  insertSec.run(instId, 'BULK_EXPORT_ATTEMPT', 'High', 84, aaravId, 'DEV-AARAV-02', '10.24.12.19', '/api/leads/export', 'Counsellor attempted bulk CSV export of 110 student records. Request rejected by RBAC.', 'Review data-handling policy acknowledgement with counsellor.', 'Open', hoursAgoIso(11));
  insertSec.run(instId, 'NETWORK_VIOLATION', 'High', 79, snehaId, 'DEV-SNEHA-03', '103.21.125.88', '/api/auth/login', 'Authentication attempted outside approved campus IP/VPN CIDR ranges.', 'Verify whether user requires temporary campus VPN credentials.', 'Investigating', hoursAgoIso(19));
  insertSec.run(instId, 'FAILED_LOGIN_BURST', 'Medium', 62, null, 'DEV-UNKNOWN-02', '10.24.18.99', '/api/auth/login', '5 consecutive failed login attempts within 6 minutes.', 'Keep IP rate-limited and monitor for credential stuffing.', 'Resolved', hoursAgoIso(36));
  insertSec.run(instId, 'HIGH_FREQ_VIEWING', 'Medium', 58, kabirId, 'DEV-KABIR-04', '172.16.40.15', '/api/leads/:id', 'Anomaly detector flagged 22 student profile views within 10 minutes (baseline: 4).', 'Check if bulk verification task was assigned.', 'Open', hoursAgoIso(7));

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (institution_id, actor_user_id, actor_role, action, entity_type, entity_id, details, ip_address, device_code, outcome, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertAudit.run(instId, priyaId, 'COUNSELLOR', 'AUTH_LOGIN_SUCCESS', 'session', 'sess-seed-1', 'Verified password, MFA code, registered device DEV-PRIYA-01, and campus network.', '10.24.12.11', 'DEV-PRIYA-01', 'Allowed', hoursAgoIso(3));
  insertAudit.run(instId, aaravId, 'COUNSELLOR', 'EXPORT_BLOCKED', 'lead_collection', 'all', 'Bulk PII export denied by RBAC policy enforcement.', '10.24.12.19', 'DEV-AARAV-02', 'Denied', hoursAgoIso(11));
  insertAudit.run(instId, null, 'ANONYMOUS', 'DEVICE_REJECTED', 'device', 'DEV-UNKNOWN-X7', 'Unregistered device attempted to read /api/leads.', '10.24.18.42', 'DEV-UNKNOWN-X7', 'Denied', hoursAgoIso(4));
  insertAudit.run(instId, rohanId, 'TEAM_LEAD', 'LEAD_REASSIGNED', 'lead', 'LD-26-1008', 'Reassigned lead from Aarav Mehta to Priya Sharma for faster follow-up.', '10.24.12.04', 'DEV-ROHAN-TL', 'Allowed', hoursAgoIso(14));
  insertAudit.run(instId, ananyaId, 'MANAGER', 'REPORT_VIEWED', 'analytics', 'institution_funnel', 'Viewed anonymised institution-wide admissions funnel report.', '10.24.10.02', 'DEV-ANANYA-MG', 'Allowed', hoursAgoIso(2));
  insertAudit.run(instId, vikramId, 'SECURITY_ADMIN', 'DEVICE_REVOKED', 'device', 'DEV-OLD-99', 'Revoked personal laptop following endpoint compliance audit.', '10.24.1.10', 'DEV-VIKRAM-SA', 'Allowed', hoursAgoIso(48));

  // 13. Security Policies
  const policies = [
    ['enforce_registered_device', 'Require Registered Device Check', 'Reject API requests from unregistered or revoked device IDs', 1],
    ['enforce_office_network', 'Require Campus Network / VPN Validation', 'Block authenticated traffic outside approved CIDR ranges', 1],
    ['enforce_mfa', 'Mandatory MFA Verification', 'Require 6-digit verification step on every interactive login', 1],
    ['mask_student_contacts', 'Mask Student Phone & Email by Default', 'Show masked values in listings; log every single-record reveal', 1],
    ['block_bulk_export', 'Block Unrestricted Bulk PII Exports', 'Deny CSV/JSON bulk exports containing student contact details', 1],
    ['block_secadmin_pii', 'Zero Unrestricted PII for Security Admin', 'Prevent Security Admin role from revealing raw student contacts', 1],
  ] as const;
  const insertPol = db.prepare(`
    INSERT INTO security_policies (institution_id, key, label, value_text, enabled, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const p of policies) insertPol.run(instId, p[0], p[1], p[2], p[3], vikramId, nowIso);

  // 14. Cost Calculator Assumptions (INR / month)
  const costDefs = [
    ['hardware_dep', 'Local On-Prem Data Node Depreciation', 'Fixed', 6500, '36-month depreciation on reused workstation/mini-server (64GB RAM, NVMe RAID)'],
    ['electricity', 'Electricity & UPS Power', 'Fixed', 2800, 'Approx. 180W continuous load at ₹8/kWh plus cooling allocation'],
    ['storage_backup', 'Encrypted Storage & Offsite Backups', 'Fixed', 2200, 'Local RAID-1 NVMe + encrypted nightly archive'],
    ['local_ai', 'Local AI Inference Compute', 'Fixed', 4500, 'Amortised local inference hardware (no per-token external PII API fees)'],
    ['maintenance', 'IT Maintenance & Patching', 'Fixed', 5000, 'Shared campus IT administration overhead'],
    ['sms_whatsapp', 'SMS / WhatsApp Gateway Usage', 'Variable', 3200, 'Institutional transactional messaging notifications (estimated)'],
    ['telephony_email', 'Email Relay & Telephony Integration', 'Variable', 2400, 'SMTP & SIP trunk monthly variable allowance'],
    ['support', 'Annual Support & Training Reserve', 'Variable', 3000, 'Counsellor onboarding and periodic security audits'],
  ] as const;
  const insertCost = db.prepare(`
    INSERT INTO cost_assumptions (institution_id, key, label, category, monthly_inr, notes, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const c of costDefs) insertCost.run(instId, c[0], c[1], c[2], c[3], c[4], nowIso);

  // 15. Notifications
  const insertNotif = db.prepare(`
    INSERT INTO notifications (institution_id, user_id, title, body, link_page, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?)
  `);
  insertNotif.run(instId, priyaId, 'Hot lead awaiting reply', '3 assigned leads have unanswered WhatsApp or web chat queries.', 'leads', hoursAgoIso(1));
  insertNotif.run(instId, priyaId, 'Counselling sessions today', 'Check today’s scheduled video and in-person counselling slots.', 'tasks', hoursAgoIso(3));
  insertNotif.run(instId, rohanId, '6 unassigned enquiries', 'New leads in Engineering & Management desks await counsellor allocation.', 'leads', hoursAgoIso(2));
  insertNotif.run(instId, ananyaId, 'Weekly funnel report updated', 'B.Tech CSE & MBA lead-to-application conversion crossed target benchmark.', 'reports', hoursAgoIso(5));
  insertNotif.run(instId, vikramId, 'Critical blocked device alert', 'DEV-UNKNOWN-X7 was blocked from accessing /api/leads.', 'security', hoursAgoIso(4));
}
