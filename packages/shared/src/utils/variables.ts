export interface TemplateVariableContext {
  firstName?: string;
  fullName?: string;
  contact?: string;
  email?: string;
  brandName?: string;
  company?: string;
  market?: string;
  serviceInterest?: string;
  budgetRange?: string;
  budget?: string;
  leadId?: string;
  intakeFormLink?: string;
  intakeToken?: string;
  onboardingFormLink?: string;
  onboardingToken?: string;
  sessionDate?: string;
  sessionTime?: string;
  sessionDuration?: string;
  sessionLink?: string;
  senderName?: string;
  senderEmail?: string;
  intelliviaUrl?: string;
}

export interface TemplateVariableOptions {
  appBaseUrl?: string;
  siteUrl?: string;
}

const DEFAULT_APP_BASE_URL = 'https://app.intelliviaai.com';
const DEFAULT_SITE_URL = 'https://intelliviaai.com';

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Substitutes all 17 legacy Intellivia template variables without hardcoding local dev URLs.
 */
export function substituteTemplateVariables(
  template: string,
  context: TemplateVariableContext,
  options: TemplateVariableOptions = {}
): string {
  const appBaseUrl = trimTrailingSlash(options.appBaseUrl ?? DEFAULT_APP_BASE_URL);
  const siteUrl = trimTrailingSlash(options.siteUrl ?? DEFAULT_SITE_URL);

  const fullName = context.fullName ?? context.contact ?? '';
  const firstName = context.firstName ?? (fullName.trim().split(/\s+/)[0] || '');

  const intakeFormLink =
    context.intakeFormLink ??
    (context.intakeToken
      ? `${appBaseUrl}/intake/${encodeURIComponent(context.intakeToken)}`
      : `${appBaseUrl}/intake`);

  const onboardingFormLink =
    context.onboardingFormLink ??
    (context.onboardingToken
      ? `${appBaseUrl}/onboarding/${encodeURIComponent(context.onboardingToken)}`
      : `${appBaseUrl}/onboarding`);

  const replacements: Record<string, string> = {
    first_name: firstName,
    full_name: fullName,
    email: context.email ?? '',
    brand_name: context.brandName ?? context.company ?? '',
    market: context.market ?? '',
    service_interest: context.serviceInterest ?? '',
    budget_range: context.budgetRange ?? context.budget ?? '',
    lead_id: context.leadId ?? '',
    intake_form_link: intakeFormLink,
    onboarding_form_link: onboardingFormLink,
    session_date: context.sessionDate ?? '',
    session_time: context.sessionTime ?? '',
    session_duration: context.sessionDuration ?? '',
    session_link: context.sessionLink ?? '',
    sender_name: context.senderName ?? '',
    sender_email: context.senderEmail ?? '',
    intellivia_url: context.intelliviaUrl ?? siteUrl,
  };

  return template.replace(/\{\{([a-z0-9_]+)\}\}/g, (match, key: string) => {
    return Object.prototype.hasOwnProperty.call(replacements, key) ? replacements[key] : match;
  });
}
