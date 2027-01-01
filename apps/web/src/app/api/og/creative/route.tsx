import React from 'react';
import { ImageResponse } from '@vercel/og';

export const runtime = 'edge';

export type CreativeFormat = '1:1' | '4:5' | '9:16' | '16:9';

export const FORMAT_DIMENSIONS: Record<CreativeFormat, { width: number; height: number }> = {
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1200, height: 675 },
};

const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
const MIN_DIMENSION = 256;
const MAX_DIMENSION = 1920;

export interface ParsedCreativeOgParams {
  format: CreativeFormat;
  width: number;
  height: number;
  headline: string;
  subhead: string;
  brandName: string;
  primaryColor: string;
  accentColor: string;
  theme: 'dark' | 'light';
}

function clampDimension(raw: string | null, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(MAX_DIMENSION, Math.max(MIN_DIMENSION, Math.round(parsed)));
}

function normalizeHexColor(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  return HEX_COLOR_REGEX.test(trimmed) ? trimmed : fallback;
}

function normalizeText(raw: string | null, fallback: string, maxLength: number): string {
  if (!raw) return fallback;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  return trimmed.length > 0 ? trimmed.slice(0, maxLength) : fallback;
}

export function parseCreativeOgParams(requestUrl: string): ParsedCreativeOgParams {
  const { searchParams } = new URL(requestUrl);
  const rawFormat = searchParams.get('format');
  const format: CreativeFormat =
    rawFormat === '1:1' || rawFormat === '4:5' || rawFormat === '9:16' || rawFormat === '16:9'
      ? rawFormat
      : '1:1';

  const defaults = FORMAT_DIMENSIONS[format];
  const width = clampDimension(searchParams.get('w'), defaults.width);
  const height = clampDimension(searchParams.get('h'), defaults.height);

  const primaryColor = normalizeHexColor(searchParams.get('primaryColor'), '#0F172A');
  const accentColor = normalizeHexColor(searchParams.get('accentColor'), '#38BDF8');
  const theme = searchParams.get('theme') === 'light' ? 'light' : 'dark';

  return {
    format,
    width,
    height,
    headline: normalizeText(searchParams.get('headline'), 'IntelliviaAI Creative', 160),
    subhead: normalizeText(searchParams.get('subhead'), '', 240),
    brandName: normalizeText(searchParams.get('brandName'), 'IntelliviaAI', 80),
    primaryColor,
    accentColor,
    theme,
  };
}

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
