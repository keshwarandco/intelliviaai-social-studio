export interface CredentialFieldSpec {
  key: string;
  label: string;
  required: boolean;
  secret?: boolean;
  placeholder?: string;
}

export const INTEGRATION_PROVIDER_OPTIONS = [
  'meta',
  'linkedin',
  'google_business',
  'youtube',
  'tiktok',
  'pinterest',
  'x_twitter',
  'meta_ads',
  'google_ads',
  'linkedin_ads',
  'meta_whatsapp_cloud',
  'twilio_sms',
  'smsgatewayhub_dlt',
  'msg91_dlt',
  'resend_email',
  'web_push',
  'openai',
  'anthropic',
  'google_gemini',
  'runway',
] as const;

export const PROVIDER_CREDENTIAL_FIELDS: Record<string, CredentialFieldSpec[]> = {
  openai: [{ key: 'apiKey', label: 'OpenAI API Key', required: true, secret: true, placeholder: 'sk-...' }],
  anthropic: [{ key: 'apiKey', label: 'Anthropic API Key', required: true, secret: true, placeholder: 'sk-ant-...' }],
  google_gemini: [{ key: 'apiKey', label: 'Gemini API Key', required: true, secret: true, placeholder: 'AIza...' }],
  runway: [{ key: 'apiKey', label: 'Runway API Key', required: true, secret: true, placeholder: 'rw-...' }],
  meta: [
    { key: 'accessToken', label: 'Meta System User / Page Access Token', required: true, secret: true, placeholder: 'EAAG...' },
    { key: 'pageId', label: 'Facebook Page ID', required: true, placeholder: '1029384756' },
    { key: 'igUserId', label: 'Instagram Business User ID (optional)', required: false, placeholder: '178414...' },
  ],
  linkedin: [
    { key: 'accessToken', label: 'LinkedIn Access Token', required: true, secret: true },
    { key: 'authorUrn', label: 'Author URN', required: true, placeholder: 'urn:li:organization:12345' },
  ],
  google_business: [
    { key: 'accessToken', label: 'Google OAuth Access Token', required: true, secret: true },
    { key: 'locationName', label: 'Location Resource Name', required: true, placeholder: 'accounts/123/locations/456' },
  ],
  youtube: [{ key: 'accessToken', label: 'YouTube OAuth Access Token', required: true, secret: true }],
  tiktok: [{ key: 'accessToken', label: 'TikTok Access Token', required: true, secret: true }],
  pinterest: [
    { key: 'accessToken', label: 'Pinterest Access Token', required: true, secret: true },
    { key: 'boardId', label: 'Default Board ID', required: false },
  ],
  x_twitter: [{ key: 'accessToken', label: 'X OAuth 2.0 Access Token', required: true, secret: true }],
  meta_ads: [
    { key: 'accessToken', label: 'Meta Ads Access Token', required: true, secret: true },
    { key: 'adAccountId', label: 'Meta Ad Account ID (act_...)', required: true, placeholder: 'act_123456' },
    { key: 'pixelId', label: 'Meta Pixel ID (for CAPI)', required: false },
  ],
  google_ads: [
    { key: 'accessToken', label: 'Google Ads OAuth Token', required: true, secret: true },
    { key: 'developerToken', label: 'Google Ads Developer Token', required: true, secret: true },
    { key: 'customerId', label: 'Google Ads Customer ID', required: true, placeholder: '123-456-7890' },
    { key: 'conversionActionId', label: 'Conversion Action ID (Enhanced Conversions)', required: false },
  ],
  linkedin_ads: [
    { key: 'accessToken', label: 'LinkedIn Ads Access Token', required: true, secret: true },
    { key: 'sponsoredAccountUrn', label: 'Sponsored Account URN', required: true, placeholder: 'urn:li:sponsoredAccount:123' },
  ],
  meta_whatsapp_cloud: [
    { key: 'accessToken', label: 'WhatsApp Cloud Access Token', required: true, secret: true },
    { key: 'phoneNumberId', label: 'Phone Number ID', required: true, placeholder: '10987654321' },
  ],
  twilio_sms: [
    { key: 'accountSid', label: 'Twilio Account SID', required: true, placeholder: 'AC...' },
    { key: 'authToken', label: 'Twilio Auth Token', required: true, secret: true },
    { key: 'from', label: 'From Number (E.164)', required: true, placeholder: '+15551234567' },
  ],
  smsgatewayhub_dlt: [
    { key: 'apiKey', label: 'SMSGatewayHub API Key', required: true, secret: true },
    { key: 'senderHeader', label: 'TRAI Sender Header', required: true, placeholder: 'INTLVA' },
    { key: 'dltEntityId', label: 'DLT Entity ID', required: true, placeholder: '110100000001' },
  ],
  msg91_dlt: [
    { key: 'apiKey', label: 'MSG91 Auth Key', required: true, secret: true },
    { key: 'senderHeader', label: 'TRAI Sender Header', required: true, placeholder: 'INTLVA' },
    { key: 'dltEntityId', label: 'DLT Entity ID', required: true, placeholder: '110100000001' },
  ],
  resend_email: [
    { key: 'apiKey', label: 'Resend API Key', required: true, secret: true, placeholder: 're_...' },
    { key: 'fromEmail', label: 'Verified From Email', required: true, placeholder: 'studio@yourdomain.com' },
  ],
  web_push: [
    { key: 'publicKey', label: 'VAPID Public Key', required: true },
    { key: 'privateKey', label: 'VAPID Private Key', required: true, secret: true },
  ],
};

export function getProviderCredentialFields(provider: string): CredentialFieldSpec[] {
  return PROVIDER_CREDENTIAL_FIELDS[provider] ?? [
    { key: 'apiKey', label: 'API Key / Token', required: true, secret: true },
  ];
}

export function buildValidatedSecrets(
  provider: string,
  authMode: 'platform_managed' | 'oauth_managed' | 'byo_app_credentials' | 'system_user_token',
  values: Record<string, string>
): { ok: true; secrets?: Record<string, string> } | { ok: false; error: string } {
  const fields = getProviderCredentialFields(provider);
  const secrets: Record<string, string> = {};

  for (const field of fields) {
    const trimmed = (values[field.key] ?? '').trim();
    if (trimmed.length > 0) {
      secrets[field.key] = trimmed;
    } else if (
      field.required &&
      authMode !== 'platform_managed' &&
      authMode !== 'oauth_managed'
    ) {
      return { ok: false, error: `${field.label} is required for ${provider} (${authMode}).` };
    }
  }

  return {
    ok: true,
    secrets: Object.keys(secrets).length > 0 ? secrets : undefined,
  };
}

export interface ComplianceMetadataFieldSpec {
  key: 'dltEntityId' | 'a2p10dlcApproved' | 'emailDkimVerified' | 'physicalAddress' | 'xApiTier';
  label: string;
  kind: 'text' | 'boolean';
  placeholder?: string;
}

export const PROVIDER_COMPLIANCE_METADATA_FIELDS: Record<string, ComplianceMetadataFieldSpec[]> = {
  x_twitter: [
    {
      key: 'xApiTier',
      label: 'X API Tier (free | basic | pro | enterprise)',
      kind: 'text',
      placeholder: 'basic',
    },
  ],
  smsgatewayhub_dlt: [
    {
      key: 'dltEntityId',
      label: 'DLT Entity ID (Compliance Metadata)',
      kind: 'text',
      placeholder: '110100000001',
    },
  ],
  msg91_dlt: [
    {
      key: 'dltEntityId',
      label: 'DLT Entity ID (Compliance Metadata)',
      kind: 'text',
      placeholder: '110100000001',
    },
  ],
  twilio_sms: [
    {
      key: 'a2p10dlcApproved',
      label: 'A2P 10DLC Approved (US / CA SMS)',
      kind: 'boolean',
    },
  ],
  resend_email: [
    {
      key: 'emailDkimVerified',
      label: 'DKIM Domain Verified (Email Compliance)',
      kind: 'boolean',
    },
    {
      key: 'physicalAddress',
      label: 'Physical Mailing Address (US CAN-SPAM / CA CASL)',
      kind: 'text',
      placeholder: '123 Market St, Suite 400, Austin, TX 78701',
    },
  ],
};

export function getProviderComplianceMetadataFields(provider: string): ComplianceMetadataFieldSpec[] {
  return PROVIDER_COMPLIANCE_METADATA_FIELDS[provider] ?? [];
}

export function buildValidatedMetadata(
  provider: string,
  values: Record<string, string>,
  secrets?: Record<string, string>
): Record<string, string> | undefined {
  const fields = getProviderComplianceMetadataFields(provider);
  const metadata: Record<string, string> = {};

  for (const field of fields) {
    const raw = (values[field.key] ?? '').trim();
    if (field.kind === 'boolean') {
      if (raw === 'true' || raw === 'false') {
        metadata[field.key] = raw;
      }
    } else if (raw.length > 0) {
      metadata[field.key] = raw;
    } else if (field.key === 'dltEntityId' && secrets?.dltEntityId?.trim()) {
      metadata.dltEntityId = secrets.dltEntityId.trim();
    }
  }

  return Object.keys(metadata).length > 0 ? metadata : undefined;
}
