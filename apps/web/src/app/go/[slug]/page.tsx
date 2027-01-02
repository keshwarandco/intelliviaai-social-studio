import React from 'react';
import { PublicFunnelClient } from '../../../components/funnels/public-funnel-client';

export const dynamic = 'force-dynamic';

export default async function PublicFunnelPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  return <PublicFunnelClient slug={slug} />;
}
