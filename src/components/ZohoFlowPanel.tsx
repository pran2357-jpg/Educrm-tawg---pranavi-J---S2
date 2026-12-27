import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { apiRequest, formatDateTime } from '../lib/api';
import type { ZohoFlowLogRecord } from '../types';
import WelcomeEmailBadge from './WelcomeEmailBadge';

interface ZohoFlowConfig {
  enabled: boolean;
  configured: boolean;
  mode: 'Live Webhook' | 'Simulated';
  webhookHost: string | null;
  webhookUrlMasked: string | null;
  source: 'Environment Secret' | 'Database (Encrypted)' | 'Not Configured';
  sharedSecretConfigured: boolean;
  decryptError?: boolean;
  updatedAt: string | null;
  canConfigure: boolean;
}

interface ZohoFlowStats {
  sent: number;
  simulated: number;
  failed: number;
  skipped: number;
}

interface ZohoFlowPanelProps {
  refreshTick: number;
  onOpenProfile: (leadId: number) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export default function ZohoFlowPanel({
  refreshTick,
  onOpenProfile,
  onNotify,
}: ZohoFlowPanelProps) {
  const [config, setConfig] = useState<ZohoFlowConfig | null>(null);
  const [stats, setStats] = useState<ZohoFlowStats>({ sent: 0, simulated: 0, failed: 0, skipped: 0 });
  const [logs, setLogs] = useState<ZohoFlowLogRecord[]>([]);
  const [showSetup, setShowSetup] = useState(false);

  const [webhookInput, setWebhookInput] = useState('');
  const [enabledDraft, setEnabledDraft] = useState(true);
  const [saving, setSaving] = useState(false);

  const [testEmail, setTestEmail] = useState('');
  const [testing, setTesting] = useState(false);

  const load = () => {
    apiRequest<{ config: ZohoFlowConfig; stats: ZohoFlowStats; logs: ZohoFlowLogRecord[] }>(
      '/api/integrations/zoho-flow'
    )
      .then((res) => {
        setConfig(res.config);
        setStats(res.stats);
        setLogs(res.logs);
        setEnabledDraft(res.config.enabled);
      })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, [refreshTick]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/integrations/zoho-flow/config', {
        method: 'POST',
        body: {
          enabled: enabledDraft,
          webhookUrl: webhookInput.trim() || undefined,
        },
      });
      setWebhookInput('');
      onNotify(
        webhookInput.trim()
          ? 'Zoho Flow webhook encrypted & saved. New leads will trigger live automated emails.'
          : 'Zoho Flow automation settings updated.'
      );
      load();
    } catch (err: any) {
      onNotify(err.message || 'Could not save Zoho Flow settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleClearUrl = async () => {
    setSaving(true);
    try {
      await apiRequest('/api/integrations/zoho-flow/config', {
        method: 'POST',
        body: { enabled: enabledDraft, clearStoredUrl: true },
      });
      onNotify('Stored Zoho Flow webhook URL removed. Falling back to simulated mode.');
      load();
    } catch (err: any) {
      onNotify(err.message || 'Could not clear webhook URL.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async () => {
    setTesting(true);
    try {
      const res = await apiRequest<{ status: string; triggerMode: string; summary: string }>(
        '/api/integrations/zoho-flow/test',
        {
          method: 'POST',
          body: testEmail.trim() ? { testEmail: testEmail.trim() } : {},
        }
      );
      onNotify(res.summary, res.status === 'Failed' ? 'error' : 'info');
      load();
    } catch (err: any) {
      onNotify(err.message || 'Test webhook failed.', 'error');
    } finally {
      setTesting(false);
    }
  };

  if (!config) return null;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 font-display">
            <Mail className="w-4 h-4 text-emerald-700" />
            Zoho Flow Lead-Capture Email Automation
            <span
              className={`text-[11px] font-sans font-semibold inline-flex items-center gap-1 ${
                config.mode === 'Live Webhook' ? 'text-emerald-700' : 'text-indigo-700'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  config.mode === 'Live Webhook' ? 'bg-emerald-600' : 'bg-indigo-500'
                }`}
              />
              {config.mode}
            </span>
          </div>
          <p className="text-xs text-slate-500">
            {config.configured
              ? `Connected to ${config.webhookHost} (${config.source}). Every new opted-in lead automatically sends a welcome email via Zoho Flow.`
              : 'Every newly captured lead triggers this workflow. Right now it runs in simulated mode until a Zoho Flow webhook URL is connected.'}
          </p>
          {config.webhookUrlMasked && (
            <div className="font-mono text-[11px] text-slate-500 break-all">
              Webhook: {config.webhookUrlMasked}
            </div>
          )}
          {config.decryptError && (
            <div className="text-[11px] text-amber-800 font-medium">
              Saved webhook needs to be re-entered because the server restarted with a temporary encryption key.
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {config.canConfigure && (
            <button
              type="button"
              onClick={() => setShowSetup((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 px-3 py-2 rounded-lg cursor-pointer whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {showSetup ? 'Hide Setup' : config.configured ? 'Configure Webhook' : 'Connect Zoho Flow'}
            </button>
          )}
          <button
            type="button"
            onClick={load}
            className="p-2 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 cursor-pointer"
            title="Refresh Zoho Flow status"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Compact Delivery Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
        <div className="bg-emerald-50/60 border border-emerald-100 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-emerald-700 font-medium">Sent Live</div>
          <div className="font-display text-lg font-bold text-emerald-900 tabular-nums">{stats.sent}</div>
        </div>
        <div className="bg-indigo-50/60 border border-indigo-100 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-indigo-700 font-medium">Simulated</div>
          <div className="font-display text-lg font-bold text-indigo-900 tabular-nums">{stats.simulated}</div>
        </div>
        <div className="bg-rose-50/60 border border-rose-100 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-rose-700 font-medium">Failed</div>
          <div className="font-display text-lg font-bold text-rose-900 tabular-nums">{stats.failed}</div>
        </div>
        <div className="bg-slate-50 border border-slate-200/80 rounded-xl px-3.5 py-2.5">
          <div className="text-[11px] text-slate-600 font-medium">Skipped (No Consent)</div>
          <div className="font-display text-lg font-bold text-slate-800 tabular-nums">{stats.skipped}</div>
        </div>
      </div>

      {/* Setup & Test Drawer (Manager / Security Admin only) */}
      {showSetup && config.canConfigure && (
        <div className="pt-4 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-5 gap-5">
          <form onSubmit={handleSaveConfig} className="lg:col-span-3 space-y-3">
            <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
              Webhook Endpoint (Stored Encrypted on Server)
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-600 mb-1">
                Zoho Flow Incoming Webhook URL
              </label>
              <input
                type="url"
                value={webhookInput}
                onChange={(e) => setWebhookInput(e.target.value)}
                placeholder="https://flow.zoho.in/.../flow/webhook/incoming?zapikey=..."
                className="w-full text-xs font-mono border border-slate-200 rounded-lg px-3 py-2 bg-white"
              />
              <p className="text-[11px] text-slate-400 mt-1">
                Accepts only official HTTPS Zoho Flow domains (flow.zoho.in, flow.zoho.com, flow.zoho.eu, etc.). Leave blank to keep the currently saved URL.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={enabledDraft}
                onChange={(e) => setEnabledDraft(e.target.checked)}
              />
              Enable automated welcome email on every new lead capture
            </label>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 px-3.5 py-2 rounded-lg cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Settings'}
              </button>
              {config.configured && config.source === 'Database (Encrypted)' && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleClearUrl}
                  className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 hover:bg-rose-50 border border-rose-200 px-3 py-2 rounded-lg cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Disconnect
                </button>
              )}
            </div>

            <div className="pt-3 border-t border-slate-100" />
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-800">Send Test Trigger</div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="email"
                  value={testEmail}
                  onChange={(e) => setTestEmail(e.target.value)}
                  placeholder="Optional test email (defaults to your email)"
                  className="flex-1 min-w-[200px] text-xs border border-slate-200 rounded-lg px-3 py-2"
                />
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleSendTest}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-3.5 py-2 rounded-lg cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  {testing ? 'Sending...' : 'Send Test Event'}
                </button>
              </div>
            </div>
          </form>

          <div className="lg:col-span-2 bg-slate-50 border border-slate-200/80 rounded-xl p-4 space-y-2.5 text-xs text-slate-700">
            <div className="font-semibold text-slate-900 flex items-center justify-between gap-2">
              <span>Quick Zoho Flow Setup</span>
              <a
                href="https://flow.zoho.in"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] text-emerald-700 hover:underline inline-flex items-center gap-1"
              >
                Open Flow <ExternalLink className="w-3 h-3" />
              </a>
            </div>
            <ol className="list-decimal pl-4 space-y-1.5 text-[11px] leading-relaxed">
              <li>Create a Flow triggered by <strong>Webhook</strong> and copy the HTTPS webhook URL.</li>
              <li>Paste it here and click <strong>Save Settings</strong>, then send a test event so Zoho captures the payload fields.</li>
              <li>Add a <strong>Send Mail</strong> action (Zoho Mail / Gmail / Outlook) mapped to <span className="font-mono">student_email</span>, <span className="font-mono">email_subject</span>, and <span className="font-mono">email_preview</span>.</li>
              <li>Switch the Flow <strong>ON</strong>. Every new EduCRM lead will now email automatically.</li>
            </ol>
            <div className="pt-2 border-t border-slate-200/80 text-[11px] text-slate-500">
              <strong className="text-slate-700">Privacy boundary:</strong> Raw phone numbers, internal notes, and call transcripts are never included in the webhook payload.
              {config.sharedSecretConfigured && (
                <span className="block text-emerald-700 mt-1">
                  HMAC request signing active (X-EduCRM-Signature).
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Recent Deliveries */}
      {logs.length > 0 && (
        <div className="pt-3 border-t border-slate-100 space-y-2">
          <div className="text-[11px] font-semibold text-slate-500">Recent Automated Email Triggers</div>
          <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl overflow-hidden">
            {logs.slice(0, 6).map((log) => (
              <div
                key={log.id}
                className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-slate-50/70"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <WelcomeEmailBadge status={log.status} mode={log.triggerMode} note={log.summary} compact />
                    {log.leadId && log.leadCode ? (
                      <button
                        type="button"
                        onClick={() => onOpenProfile(log.leadId!)}
                        className="font-medium text-slate-900 hover:text-indigo-700 cursor-pointer"
                      >
                        {log.studentName} <span className="font-mono text-[11px] text-slate-400">({log.leadCode})</span>
                      </button>
                    ) : (
                      <span className="font-medium text-slate-800">{log.studentName || 'Integration Test'}</span>
                    )}
                    {log.recipientMasked && (
                      <span className="font-mono text-[11px] text-slate-400">{log.recipientMasked}</span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 truncate">{log.summary}</p>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-slate-400 shrink-0 tabular-nums">
                  {log.httpStatus && <span className="font-mono">HTTP {log.httpStatus}</span>}
                  <span>{formatDateTime(log.createdAt)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
