import React from 'react';
import { ImageResponse } from '@vercel/og';
import { parseCreativeOgParams } from '../../../../lib/og-creative';

export const runtime = 'edge';

export async function GET(request: Request): Promise<Response> {
  const params = parseCreativeOgParams(request.url);
  const isLight = params.theme === 'light';
  const backgroundColor = isLight ? '#F8FAFC' : params.primaryColor;
  const textColor = isLight ? '#0F172A' : '#FFFFFF';
  const subheadColor = isLight ? '#334155' : '#E2E8F0';
  const headlineSize = params.format === '16:9' ? 60 : 72;

  return new ImageResponse(
    (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          width: '100%',
          height: '100%',
          padding: '72px',
          backgroundColor,
          color: textColor,
          fontFamily: 'sans-serif',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            width: '100%',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              padding: '12px 24px',
              borderRadius: '999px',
              backgroundColor: params.accentColor,
              color: '#0F172A',
              fontSize: 24,
              fontWeight: 700,
            }}
          >
            {params.brandName}
          </div>
          <div
            style={{
              display: 'flex',
              fontSize: 20,
              opacity: 0.75,
            }}
          >
            {params.format}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '24px',
          }}
        >
          <div
            style={{
              display: 'flex',
              fontSize: headlineSize,
              fontWeight: 800,
              lineHeight: 1.12,
              letterSpacing: '-0.02em',
            }}
          >
            {params.headline}
          </div>
          {params.subhead ? (
            <div
              style={{
                display: 'flex',
                fontSize: 32,
                lineHeight: 1.35,
                color: subheadColor,
              }}
            >
              {params.subhead}
            </div>
          ) : null}
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderTop: `3px solid ${params.accentColor}`,
            paddingTop: '28px',
            fontSize: 22,
            opacity: 0.9,
          }}
        >
          <div style={{ display: 'flex' }}>{`${params.width}x${params.height}`}</div>
          <div style={{ display: 'flex', color: params.accentColor }}>Edge Rendered</div>
        </div>
      </div>
    ),
    {
      width: params.width,
      height: params.height,
      headers: {
        'Cache-Control': 'public, immutable, no-transform, max-age=31536000',
      },
    }
  );
}
