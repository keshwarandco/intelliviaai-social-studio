import {
  DATA_REGIONS,
  REGION_RESIDENCY_PROFILES,
  type DataRegion,
  type RegionResidencyProfile,
} from '@intellivia/shared';

export class ResidencyError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, message: string, code = 'REGION_URI_UNCONFIGURED') {
    super(message);
    this.name = 'ResidencyError';
    this.statusCode = statusCode;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export type PartialRegionUriMap = Partial<Record<DataRegion, string | undefined>>;

export interface RegionConnectionResolution {
  dataRegion: DataRegion;
  profile: RegionResidencyProfile;
  uri: string;
  mode: 'regional' | 'shared_fallback';
  strict: boolean;
}

export interface RegionPublicStatus {
  dataRegion: DataRegion;
  cloudRegion: string;
  residencyNote: string;
  timezoneDefault: string;
  mode: 'regional' | 'shared_fallback';
  strict: boolean;
  configuredRegions: DataRegion[];
}

export function parseRegionUris(rawEnv: Record<string, string | undefined>): PartialRegionUriMap {
  return {
    'uk-eu': rawEnv.MONGODB_URI_UK_EU?.trim() || undefined,
    'us-ca': rawEnv.MONGODB_URI_US_CA?.trim() || undefined,
    'ap-au': rawEnv.MONGODB_URI_AP_AU?.trim() || undefined,
    in: rawEnv.MONGODB_URI_IN?.trim() || undefined,
  };
}

export interface RegionConnectionRouterOptions {
  defaultUri: string;
  regionUris?: PartialRegionUriMap;
  strict?: boolean;
}

/**
 * Routes MongoDB connections according to Organization.dataRegion (`uk-eu`, `us-ca`,
 * `ap-au`, `in`), supporting single-cluster shared fallback in dev/staging and
 * fail-closed regional enforcement when DATA_REGION_STRICT=true.
 */
export class RegionConnectionRouter {
  private readonly defaultUri: string;
  private readonly regionUris: PartialRegionUriMap;
  private readonly strict: boolean;

  constructor(options: RegionConnectionRouterOptions) {
    this.defaultUri = options.defaultUri;
    this.regionUris = { ...(options.regionUris ?? {}) };
    this.strict = options.strict ?? false;
  }

  static fromEnv(rawEnv: Record<string, string | undefined>, fallbackUri: string): RegionConnectionRouter {
    return new RegionConnectionRouter({
      defaultUri: rawEnv.MONGODB_URI?.trim() || fallbackUri,
      regionUris: parseRegionUris(rawEnv),
      strict: rawEnv.DATA_REGION_STRICT === 'true',
    });
  }

  listConfiguredRegions(): DataRegion[] {
    return DATA_REGIONS.filter((region) => Boolean(this.regionUris[region]?.trim()));
  }

  resolveConnection(dataRegion: DataRegion): RegionConnectionResolution {
    const profile = REGION_RESIDENCY_PROFILES[dataRegion];
    const regionalUri = this.regionUris[dataRegion]?.trim();

    if (regionalUri) {
      return {
        dataRegion,
        profile,
        uri: regionalUri,
        mode: 'regional',
        strict: this.strict,
      };
    }

    if (this.strict) {
      throw new ResidencyError(
        503,
        `Strict data residency is enabled and no regional MongoDB URI is configured for "${dataRegion}"`,
        'REGION_URI_UNCONFIGURED'
      );
    }

    return {
      dataRegion,
      profile,
      uri: this.defaultUri,
      mode: 'shared_fallback',
      strict: false,
    };
  }

  describeWorkspaceResidency(dataRegion: DataRegion): RegionPublicStatus {
    const resolved = this.resolveConnection(dataRegion);
    return {
      dataRegion: resolved.dataRegion,
      cloudRegion: resolved.profile.cloudRegion,
      residencyNote: resolved.profile.residencyNote,
      timezoneDefault: resolved.profile.timezoneDefault,
      mode: resolved.mode,
      strict: resolved.strict,
      configuredRegions: this.listConfiguredRegions(),
    };
  }
}
