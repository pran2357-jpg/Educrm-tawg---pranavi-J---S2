import crypto from 'node:crypto';

const ALLOWED_ZOHO_FLOW_HOSTS = new Set([
  'flow.zoho.com',
  'flow.zoho.in',
  'flow.zoho.eu',
  'flow.zoho.com.au',
  'flow.zoho.jp',
  'flow.zoho.sa',
  'flow.zoho.uk',
  'flow.zohocloud.ca',
]);

export interface ValidatedWebhookUrl {
  ok: true;
  url: string;
  host: string;
  masked: string;
}

export interface InvalidWebhookUrl {
  ok: false;
  error: string;
}

export function validateZohoFlowWebhookUrl(raw: string): ValidatedWebhookUrl | InvalidWebhookUrl {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Webhook URL cannot be empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Please enter a valid HTTPS Zoho Flow webhook URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Zoho Flow webhook URL must use HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Webhook URL must not contain embedded credentials.' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, error: 'Webhook URL must use the standard HTTPS port (443).' };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_ZOHO_FLOW_HOSTS.has(hostname)) {
    return {
      ok: false,
      error: `Host "${hostname}" is not an approved Zoho Flow domain. Use a URL from flow.zoho.com, flow.zoho.in, flow.zoho.eu, flow.zoho.com.au, flow.zoho.jp, flow.zoho.sa, flow.zoho.uk, or flow.zohocloud.ca.`,
    };
  }
  if (!parsed.pathname || !parsed.pathname.includes('/webhook/')) {
    return {
      ok: false,
      error: 'URL does not look like a Zoho Flow incoming webhook (expected path containing /webhook/).',
    };
  }

  // Mask query parameters (such as zapikey) and truncate path tokens for safe UI display
  const pathParts = parsed.pathname.split('/').filter(Boolean);
  const maskedPath =
    pathParts.length > 2
      ? `/${pathParts[0]}/••••/${pathParts.slice(-2).join('/')}`
      : parsed.pathname;
  const hasApiKey = parsed.searchParams.has('zapikey');
  const maskedQuery = hasApiKey ? '?zapikey=••••••••' : parsed.search ? '?••••' : '';

  return {
    ok: true,
    url: parsed.toString(),
    host: hostname,
    masked: `https://${hostname}${maskedPath}${maskedQuery}`,
  };
}

export interface ZohoFlowPayload {
  event_type: 'lead.captured' | 'lead.welcome_resend' | 'integration.test';
  source_system: 'EduCRM';
  institution: string;
  timestamp: string;
  lead_code: string;
  student_name: string;
  student_email: string;
  programme_name: string;
  programme_code?: string;
  preferred_campus?: string;
  city?: string;
  lead_source?: string;
  stage?: string;
  assigned_counsellor?: string;
  email_subject: string;
  email_preview: string;
}

export interface ZohoFlowDispatchResult {
  triggerMode: 'Live Webhook' | 'Simulated';
  status: 'Sent' | 'Simulated' | 'Failed';
  httpStatus: number | null;
  summary: string;
}

export async function dispatchZohoFlowWebhook(opts: {
  webhookUrl: string | null;
  enabled: boolean;
  payload: ZohoFlowPayload;
  sharedSecret?: string;
  timeoutMs?: number;
}): Promise<ZohoFlowDispatchResult> {
  if (!opts.enabled || !opts.webhookUrl) {
    return {
      triggerMode: 'Simulated',
      status: 'Simulated',
      httpStatus: null,
      summary: opts.enabled
        ? 'Welcome email queued in simulated mode (configure a Zoho Flow webhook URL to send live emails).'
        : 'Zoho Flow automation is paused — event logged in simulated mode.',
    };
  }

  const check = validateZohoFlowWebhookUrl(opts.webhookUrl);
  if (!check.ok) {
    return {
      triggerMode: 'Live Webhook',
      status: 'Failed',
      httpStatus: null,
      summary: `Blocked invalid webhook URL: ${check.error}`,
    };
  }

  const body = JSON.stringify(opts.payload);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'EduCRM-Webhook/1.0',
    'X-EduCRM-Event': opts.payload.event_type,
  };
  if (opts.sharedSecret && opts.sharedSecret.trim().length > 0) {
    const signature = crypto
      .createHmac('sha256', opts.sharedSecret.trim())
      .update(body)
      .digest('hex');
    headers['X-EduCRM-Signature'] = `sha256=${signature}`;
  }

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 20000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(check.url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: controller.signal,
    });
    if (resp.ok) {
      return {
        triggerMode: 'Live Webhook',
        status: 'Sent',
        httpStatus: resp.status,
        summary: `Triggered Zoho Flow (${check.host}, HTTP ${resp.status}) to send automated welcome email.`,
      };
    }
    return {
      triggerMode: 'Live Webhook',
      status: 'Failed',
      httpStatus: resp.status,
      summary: `Zoho Flow returned HTTP ${resp.status}. Verify your Flow is switched ON and the webhook trigger is active.`,
    };
  } catch (err: unknown) {
    const msg =
      err instanceof Error
        ? err.name === 'AbortError'
          ? `Timed out waiting for Zoho Flow response (${Math.round(timeoutMs / 1000)}s). Check Zoho Flow's History tab — it may still have executed.`
          : 'Could not reach Zoho Flow endpoint.'
        : 'Webhook request failed.';
    return {
      triggerMode: 'Live Webhook',
      status: 'Failed',
      httpStatus: null,
      summary: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}
