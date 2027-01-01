import { describe, expect, it } from 'vitest';
import { FORMAT_DIMENSIONS, parseCreativeOgParams } from '../src/lib/og-creative.js';
import { GET, runtime } from '../src/app/api/og/creative/route.js';

describe('@vercel/og creative edge route', () => {
  it('declares edge runtime and supports all 4 social aspect ratios', () => {
    expect(runtime).toBe('edge');
    expect(FORMAT_DIMENSIONS['1:1']).toEqual({ width: 1080, height: 1080 });
    expect(FORMAT_DIMENSIONS['4:5']).toEqual({ width: 1080, height: 1350 });
    expect(FORMAT_DIMENSIONS['9:16']).toEqual({ width: 1080, height: 1920 });
    expect(FORMAT_DIMENSIONS['16:9']).toEqual({ width: 1200, height: 675 });
  });

  it('clamps out-of-bounds dimensions and sanitizes hex colors to prevent DoS/CSS injection', () => {
    const clamped = parseCreativeOgParams(
      'https://app.intelliviaai.com/api/og/creative?format=4:5&w=999999&h=10&primaryColor=red%3Bbackground:url(x)&headline=Spring%20Offer'
    );
    expect(clamped.format).toBe('4:5');
    expect(clamped.width).toBe(1920);
    expect(clamped.height).toBe(256);
    expect(clamped.primaryColor).toBe('#0F172A');
    expect(clamped.headline).toBe('Spring Offer');

    const fallback = parseCreativeOgParams(
      'https://app.intelliviaai.com/api/og/creative?format=9:16&w=NaN&h=-50&primaryColor=%231E293B'
    );
    expect(fallback.width).toBe(1080);
    expect(fallback.height).toBe(1920);
    expect(fallback.primaryColor).toBe('#1E293B');
  });

  it('renders an image/png Response via @vercel/og ImageResponse', async () => {
    const res = await GET(
      new Request(
        'https://app.intelliviaai.com/api/og/creative?format=4:5&w=1080&h=1350&headline=Spring+Checkup&subhead=Book+today&primaryColor=%230F172A'
      )
    );
    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/png');
    expect(res.headers.get('cache-control')).toContain('immutable');
  });
});
