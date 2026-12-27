export type RoleCode = 'COUNSELLOR' | 'TEAM_LEAD' | 'MANAGER' | 'SECURITY_ADMIN';

export type NavPage =
  | 'dashboard'
  | 'leads'
  | 'student_profile'
  | 'pipeline'
  | 'communication'
  | 'tasks'
  | 'ai_intelligence'
  | 'reports'
  | 'security'
  | 'admin';

export interface NavigateOptions {
  leadId?: number;
  leadCounsellor?: string;
  leadTemperature?: string;
  leadStage?: string;
  leadsTab?: 'directory' | 'exports';
  taskView?: 'all' | 'mine' | 'today' | 'upcoming' | 'overdue' | 'completed';
  securityTab?: 'overview' | 'devices' | 'networks' | 'sessions' | 'audit' | 'policies' | 'exports' | 'keys';
}

export const PIPELINE_STAGES = [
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
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const LEAD_SOURCES = [
  'Website',
  'WhatsApp',
  'Phone',
  'SMS',
  'Email',
  'Web Chat',
  'Video Counselling',
  'Walk-in',
  'Referral',
  'Campaign',
  'Manual',
] as const;

export type LeadTemperature = 'Hot' | 'Warm' | 'Cold';

export type ChannelType =
  | 'website'
  | 'whatsapp'
  | 'phone'
  | 'sms'
  | 'email'
  | 'webchat'
  | 'video'
  | 'walkin';

export interface AuthUser {
  id: number;
  institutionId: number;
  institutionName: string;
  teamId: number | null;
  teamName: string | null;
  roleCode: RoleCode;
  roleLabel: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  title: string;
  mfaEnabled: boolean;
  deviceCode: string;
  networkLabel: string;
  sessionId: number;
}

export interface Programme {
  id: number;
  code: string;
  name: string;
  level: string;
  campus: string;
  annualFeeInr: number;
  intakeSeats: number;
  durationYears: number;
  eligibility: string;
}

export interface CounsellorOption {
  id: number;
  name: string;
  teamId?: number | null;
  teamName?: string | null;
  roleCode?: RoleCode;
  title?: string;
}

export interface LeadRecord {
  id: number;
  leadCode: string;
  studentId: number;
  studentCode: string;
  studentName: string;
  phoneMasked: string;
  emailMasked: string;
  qualification: string;
  preferredCampus: string;
  city: string;
  programmeId: number;
  programmeCode: string;
  programmeName: string;
  programmeLevel: string;
  annualFeeInr: number;
  teamId: number | null;
  teamName: string | null;
  assignedCounsellorId: number | null;
  assignedCounsellorName: string | null;
  source: string;
  stage: PipelineStage;
  temperature: LeadTemperature;
  engagementScore: number;
  enquiryDate: string;
  nextFollowUpAt: string | null;
  lostReason: string | null;
  notesSummary: string | null;
  consentWhatsapp: boolean;
  consentEmail: boolean;
  consentSms: boolean;
  consentCall: boolean;
  lastInteractionAt: string | null;
  lastChannel: string | null;
  interactionCount: number;
  applicationStatus: string | null;
  welcomeEmailStatus: 'Sent' | 'Simulated' | 'Failed' | 'Skipped' | null;
  welcomeEmailSentAt: string | null;
  welcomeEmailMode: string | null;
  welcomeEmailNote: string | null;
  updatedAt: string;
}

export interface ZohoFlowLogRecord {
  id: number;
  leadId: number | null;
  leadCode: string | null;
  studentName: string | null;
  recipientMasked: string | null;
  eventType: string;
  triggerMode: 'Live Webhook' | 'Simulated';
  status: 'Sent' | 'Simulated' | 'Failed' | 'Skipped';
  httpStatus: number | null;
  summary: string;
  createdAt: string;
}

export interface InteractionEvent {
  id: number;
  eventCode: string;
  studentId: number;
  leadId: number;
  leadCode?: string;
  studentName?: string;
  channel: ChannelType;
  direction: 'Incoming' | 'Outgoing';
  eventType: string;
  sender: string;
  counsellorId: number | null;
  counsellorName: string | null;
  summary: string;
  deliveryStatus: string;
  isSimulated: boolean;
  consentRef: string | null;
  createdAt: string;
}

export interface TaskRecord {
  id: number;
  leadId: number | null;
  leadCode: string | null;
  studentId: number | null;
  studentName: string | null;
  programmeName: string | null;
  assignedTo: number;
  assignedToName: string;
  category: string;
  title: string;
  priority: 'High' | 'Medium' | 'Low';
  status: 'Pending' | 'Completed' | 'Overdue';
  dueAt: string;
  completedAt: string | null;
  notes: string | null;
}

export interface CounsellingSession {
  id: number;
  leadId: number;
  studentId: number;
  counsellorId: number;
  counsellorName: string;
  studentName: string;
  programmeName: string;
  scheduledAt: string;
  mode: 'Video' | 'In-Person' | 'Phone';
  status: 'Scheduled' | 'Completed' | 'Cancelled' | 'No-Show';
  outcome: string | null;
  notes: string | null;
}

export interface LeadAssessment {
  id: number;
  leadId: number;
  temperature: LeadTemperature;
  engagementScore: number;
  reasons: string[];
  recommendedAction: string;
  modelLabel: string;
  overriddenByName: string | null;
  overrideReason: string | null;
  isOverride: boolean;
  createdAt: string;
}

export interface AiSummaryContent {
  studentInterests: string[];
  programmePreference: string;
  previousConversations: string;
  questionsRaised: string[];
  studentConcerns: string[];
  informationShared: string[];
  pendingQueries: string[];
  promisesMade: string[];
  nextSteps: string[];
  suggestedFollowUp: string;
  modelNote: string;
}

export interface AiSummaryRecord {
  id: number;
  leadId: number;
  studentId: number;
  generatedByName: string;
  triggerType: string;
  summary: AiSummaryContent;
  status: 'Draft' | 'Reviewed' | 'Approved';
  reviewedByName: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface SecurityEventRecord {
  id: number;
  eventType: string;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  riskScore: number;
  userId: number | null;
  userName: string | null;
  deviceCode: string | null;
  ipAddress: string;
  resourceRef: string | null;
  details: string;
  recommendedAction: string;
  status: 'Open' | 'Investigating' | 'Resolved' | 'Blocked';
  createdAt: string;
}

export interface AuditLogRecord {
  id: number;
  actorUserId: number | null;
  actorName: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  details: string;
  ipAddress: string;
  deviceCode: string | null;
  outcome: 'Allowed' | 'Denied' | 'Flagged';
  createdAt: string;
}

export interface NotificationRecord {
  id: number;
  title: string;
  body: string;
  linkPage: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface RagMessageResult {
  id: number;
  question: string;
  answer: string;
  confidence: number;
  sources: Array<{ docCode: string; title: string; category: string; snippet: string }>;
  resolved: boolean;
  escalated: boolean;
  createdAt: string;
}

export interface KnowledgeDoc {
  id: number;
  docCode: string;
  title: string;
  category: string;
  content: string;
  version: string;
  updatedAt: string;
}

export interface CostItem {
  id: number;
  key: string;
  label: string;
  category: 'Fixed' | 'Variable';
  monthlyInr: number;
  notes: string;
}

export interface DemoAccountInfo {
  email: string;
  name: string;
  roleCode: RoleCode;
  roleLabel: string;
  title: string;
  teamName: string | null;
  deviceCode: string;
  avatarUrl: string | null;
}
