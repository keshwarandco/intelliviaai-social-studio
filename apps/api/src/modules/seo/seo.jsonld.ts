import type { SeoSchemaType } from '@intellivia/shared';

export interface BuildSeoJsonLdInput {
  schemaType: SeoSchemaType;
  title: string;
  slug: string;
  targetKeyword: string;
  secondaryKeywords: string[];
  metaDescription?: string;
  contentMarkdown: string;
  workspaceSlug: string;
  workspaceName: string;
  baseUrl?: string;
  publishedAt?: Date;
  updatedAt?: Date;
}

function deriveExcerpt(markdown: string, metaDescription?: string): string {
  if (metaDescription?.trim()) return metaDescription.trim();
  const plain = markdown
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>\[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.slice(0, 160);
}

function parseFaqPairs(markdown: string): Array<{ question: string; answer: string }> {
  const pairs: Array<{ question: string; answer: string }> = [];
  const sections = markdown.split(/^#{2,3}\s+/m).slice(1);
  for (const section of sections) {
    const lines = section.split('\n');
    const question = (lines[0] ?? '').trim();
    const answer = lines.slice(1).join(' ').trim();
    if (question && answer) {
      pairs.push({ question, answer });
    }
  }
  return pairs;
}

function parseHowToSteps(markdown: string): Array<{ position: number; name: string; text: string }> {
  const steps: Array<{ position: number; name: string; text: string }> = [];
  for (const rawLine of markdown.split('\n')) {
    const match = /^\s*(\d+)\.\s+(.+)$/.exec(rawLine);
    if (match) {
      const text = match[2]!.trim();
      steps.push({ position: steps.length + 1, name: `Step ${steps.length + 1}`, text });
    }
  }
  return steps;
}

/**
 * Builds a deterministic Schema.org JSON-LD payload for Article, BlogPosting,
 * FAQPage, HowTo, or Product pages.
 */
export function buildSeoJsonLd(input: BuildSeoJsonLdInput): Record<string, unknown> {
  const baseUrl = (input.baseUrl ?? 'https://app.intelliviaai.com').replace(/\/+$/, '');
  const canonicalUrl = `${baseUrl}/blog/${encodeURIComponent(input.workspaceSlug)}/${encodeURIComponent(input.slug)}`;
  const description = deriveExcerpt(input.contentMarkdown, input.metaDescription);
  const keywords = [input.targetKeyword, ...input.secondaryKeywords].filter(Boolean).join(', ');
  const wordCount = input.contentMarkdown.trim().split(/\s+/).filter(Boolean).length;

  const base: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': input.schemaType,
    headline: input.title,
    name: input.title,
    description,
    keywords,
    url: canonicalUrl,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonicalUrl },
    author: { '@type': 'Organization', name: input.workspaceName },
    publisher: { '@type': 'Organization', name: input.workspaceName },
    ...(input.publishedAt ? { datePublished: input.publishedAt.toISOString() } : {}),
    ...(input.updatedAt ? { dateModified: input.updatedAt.toISOString() } : {}),
  };

  if (input.schemaType === 'FAQPage') {
    base.mainEntity = parseFaqPairs(input.contentMarkdown).map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    }));
    return base;
  }

  if (input.schemaType === 'HowTo') {
    base.step = parseHowToSteps(input.contentMarkdown).map((step) => ({
      '@type': 'HowToStep',
      position: step.position,
      name: step.name,
      text: step.text,
    }));
    return base;
  }

  if (input.schemaType === 'Product') {
    base.brand = { '@type': 'Brand', name: input.workspaceName };
    base.category = input.targetKeyword;
    return base;
  }

  base.articleSection = input.targetKeyword;
  base.wordCount = wordCount;
  return base;
}
