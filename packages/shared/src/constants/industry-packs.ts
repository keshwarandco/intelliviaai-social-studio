import { z } from 'zod';

export const INDUSTRY_PACK_IDS = [
  'ecommerce_d2c',
  'healthcare_clinic',
  'legal_finance_advisory',
  'coaching_education',
  'local_hospitality_retail',
  'b2b_saas',
  'agency',
  'real_estate',
] as const;

export type IndustryPackId = (typeof INDUSTRY_PACK_IDS)[number];
export const IndustryPackIdSchema = z.enum(INDUSTRY_PACK_IDS);

export interface IndustryPackDefinition {
  id: IndustryPackId;
  name: string;
  description: string;
  defaultSubjectType:
    | 'product'
    | 'service'
    | 'profession_consultation'
    | 'course_event'
    | 'saas_plan'
    | 'property'
    | 'brand_story';
  defaultTone: 'authoritative' | 'warm' | 'luxury' | 'playful' | 'clinical' | 'hinglish_conversational';
  contentPillars: string[];
  suggestedSequences: string[];
  aiSystemPromptTemplate: string;
  posterArchetypes: string[];
  funnelTemplates: string[];
  defaultDisclaimer?: string;
  defaultProhibitedClaims: string[];
}

export const INDUSTRY_PACKS: Record<IndustryPackId, IndustryPackDefinition> = {
  ecommerce_d2c: {
    id: 'ecommerce_d2c',
    name: 'E-Commerce & D2C Brands',
    description: 'Physical SKUs, drops, bundles, UGC proof, and repeat-purchase retention flows.',
    defaultSubjectType: 'product',
    defaultTone: 'playful',
    contentPillars: ['Product Spotlight', 'Customer Reviews & UGC', 'Behind the Craft', 'Limited Offers'],
    suggestedSequences: ['abandoned_cart_recovery', 'post_purchase_vip', 'new_drop_waitlist'],
    aiSystemPromptTemplate:
      'Write conversion-focused D2C marketing copy grounded strictly in verified product attributes, ingredients, and pricing.',
    posterArchetypes: ['hero_sku_card', 'bundle_offer', 'review_quote_carousel'],
    funnelTemplates: ['product_launch_waitlist', 'quiz_bundle_finder'],
    defaultProhibitedClaims: ['miracle cure', '100% guaranteed results'],
  },
  healthcare_clinic: {
    id: 'healthcare_clinic',
    name: 'Healthcare Clinics & Practitioners',
    description: 'Clinics, doctors, dentists, physiotherapists, and specialist consultations with strict medical guardrails.',
    defaultSubjectType: 'profession_consultation',
    defaultTone: 'clinical',
    contentPillars: ['Patient Education', 'Practitioner Credentials', 'Preventive Care', 'Consultation Booking'],
    suggestedSequences: ['appointment_reminder', 'post_consult_care', 'annual_checkup_recall'],
    aiSystemPromptTemplate:
      'Write empathetic, evidence-based clinical communication. Never diagnose or promise guaranteed outcomes.',
    posterArchetypes: ['clinician_intro_card', 'treatment_faq_carousel', 'booking_cta_card'],
    funnelTemplates: ['consultation_booking', 'symptom_triage_intake'],
    defaultDisclaimer: 'Individual results vary. Information is educational and not a substitute for clinical advice.',
    defaultProhibitedClaims: ['guaranteed cure', 'miracle treatment', 'risk-free surgery'],
  },
  legal_finance_advisory: {
    id: 'legal_finance_advisory',
    name: 'Legal, Tax & Financial Advisory',
    description: 'Law firms, CPAs, CAs, wealth advisors, and compliance consultancies.',
    defaultSubjectType: 'profession_consultation',
    defaultTone: 'authoritative',
    contentPillars: ['Regulatory Briefings', 'Case Insights', 'Tax & Compliance Checklists', 'Advisory Retainers'],
    suggestedSequences: ['intake_document_nudge', 'quarterly_compliance_brief', 'discovery_call_followup'],
    aiSystemPromptTemplate:
      'Write precise, compliant advisory copy citing only verified regulatory scope and firm credentials.',
    posterArchetypes: ['regulatory_alert_card', 'checklist_carousel', 'partner_thought_leadership'],
    funnelTemplates: ['case_evaluation_intake', 'tax_readiness_audit'],
    defaultDisclaimer: 'For informational purposes only; does not constitute formal legal or financial advice.',
    defaultProhibitedClaims: ['guaranteed win', 'guaranteed returns', 'zero tax liability'],
  },
  coaching_education: {
    id: 'coaching_education',
    name: 'Coaching, Courses & Education',
    description: 'Executive coaches, cohort programs, academies, and workshop creators.',
    defaultSubjectType: 'course_event',
    defaultTone: 'warm',
    contentPillars: ['Framework Breakdowns', 'Student Transformations', 'Live Workshop Invites', 'Cohort Enrollment'],
    suggestedSequences: ['webinar_registration_drip', 'cohort_seat_closing', 'alumni_referral'],
    aiSystemPromptTemplate:
      'Write inspiring, practical educational copy highlighting curriculum outcomes and verified student testimonials.',
    posterArchetypes: ['curriculum_breakdown', 'webinar_speaker_card', 'cohort_countdown'],
    funnelTemplates: ['webinar_lead_magnet', 'cohort_application'],
    defaultDisclaimer: 'Outcomes depend on individual effort and prior background.',
    defaultProhibitedClaims: ['get rich quick', 'guaranteed six figures', 'overnight success'],
  },
  local_hospitality_retail: {
    id: 'local_hospitality_retail',
    name: 'Local Hospitality, Restaurants & Retail',
    description: 'Restaurants, cafes, salons, gyms, and multi-location brick-and-mortar venues.',
    defaultSubjectType: 'service',
    defaultTone: 'warm',
    contentPillars: ['Seasonal Specials', 'Local Community', 'Guest Reviews', 'Weekend Reservations'],
    suggestedSequences: ['table_booking_confirmation', 'review_request_after_visit', 'weekday_loyalty_offer'],
    aiSystemPromptTemplate:
      'Write inviting, neighborhood-friendly local marketing copy tailored to foot traffic, bookings, and local reviews.',
    posterArchetypes: ['menu_highlight_card', 'event_night_poster', 'five_star_review_card'],
    funnelTemplates: ['vip_table_booking', 'local_voucher_claim'],
    defaultProhibitedClaims: ['best in the world guaranteed'],
  },
  b2b_saas: {
    id: 'b2b_saas',
    name: 'B2B SaaS & Software Platforms',
    description: 'Cloud software, developer tools, AI platforms, and recurring B2B subscriptions.',
    defaultSubjectType: 'saas_plan',
    defaultTone: 'authoritative',
    contentPillars: ['Product Releases', 'ROI Benchmarks', 'Customer Architecture', 'Demo & Trial Conversion'],
    suggestedSequences: ['trial_onboarding_drip', 'demo_no_show_recovery', 'feature_launch_announcement'],
    aiSystemPromptTemplate:
      'Write clear, outcome-driven B2B SaaS copy grounded strictly in verified product capabilities and SLAs.',
    posterArchetypes: ['feature_changelog_card', 'benchmark_stat_card', 'customer_case_study'],
    funnelTemplates: ['interactive_demo_request', 'roi_calculator_capture'],
    defaultProhibitedClaims: ['100% unhackable', 'zero downtime ever'],
  },
  agency: {
    id: 'agency',
    name: 'Marketing, Creative & Consulting Agencies',
    description: 'Full-service agencies managing retainers, client portals, and multi-brand portfolios.',
    defaultSubjectType: 'service',
    defaultTone: 'luxury',
    contentPillars: ['Client Growth Stories', 'Strategy Teardowns', 'System Positioning', 'Executive Discovery'],
    suggestedSequences: ['agency_intake_nurture', 'proposal_followup', 'quarterly_business_review'],
    aiSystemPromptTemplate:
      'Write sharp, high-trust agency positioning copy focused on measurable pipeline systems and brand equity.',
    posterArchetypes: ['case_study_metrics_card', 'framework_carousel', 'discovery_invite_card'],
    funnelTemplates: ['strategy_audit_intake', 'retainer_qualification'],
    defaultProhibitedClaims: ['guaranteed viral growth', 'guaranteed #1 google rank'],
  },
  real_estate: {
    id: 'real_estate',
    name: 'Real Estate & Property Developments',
    description: 'Residential/commercial developments, brokerages, and architectural showcase campaigns.',
    defaultSubjectType: 'property',
    defaultTone: 'luxury',
    contentPillars: ['Residence Walkthroughs', 'Neighborhood Lifestyle', 'Construction & Possession Updates', 'Private Viewings'],
    suggestedSequences: ['site_visit_booking', 'brochure_download_followup', 'launch_priority_access'],
    aiSystemPromptTemplate:
      'Write refined property marketing copy using only verified pricing, dimensions, possession dates, and regulatory IDs.',
    posterArchetypes: ['hero_elevation_card', 'floorplan_highlight', 'private_viewing_invite'],
    funnelTemplates: ['private_viewing_booking', 'brochure_lead_capture'],
    defaultDisclaimer: 'Specifications, availability, and statutory registrations subject to official project disclosures.',
    defaultProhibitedClaims: ['guaranteed appreciation', 'risk-free investment'],
  },
};

/**
 * Retrieves an industry pack definition by its canonical identifier.
 */
export function getIndustryPack(id: IndustryPackId): IndustryPackDefinition {
  return INDUSTRY_PACKS[id];
}
