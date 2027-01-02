import mongoose, { type Model, type Types } from 'mongoose';
import {
  MOBILE_ALERT_CATEGORIES,
  MOBILE_PLATFORMS,
  WORKSPACE_ROLES,
  type MobileAlertCategory,
  type MobilePlatform,
  type WorkspaceRole,
} from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const MOBILE_DEVICE_TOKEN_STATUSES = [
  'ACTIVE',
  'REVOKED',
  'DEVICE_NOT_REGISTERED',
] as const;
export type MobileDeviceTokenStatus = (typeof MOBILE_DEVICE_TOKEN_STATUSES)[number];

export interface MobileDeviceTokenDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  userId: Types.ObjectId;
  role: WorkspaceRole;
  expoPushToken: string;
  platform: MobilePlatform;
  deviceId?: string;
  deviceName?: string;
  appVersion?: string;
  alertCategories: MobileAlertCategory[];
  status: MobileDeviceTokenStatus;
  lastPushedAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const mobileDeviceTokenSchema = new mongoose.Schema<MobileDeviceTokenDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
      immutable: true,
    },
    role: {
      type: String,
      enum: WORKSPACE_ROLES,
      required: true,
    },
    expoPushToken: {
      type: String,
      required: true,
      trim: true,
      maxlength: 255,
    },
    platform: {
      type: String,
      enum: MOBILE_PLATFORMS,
      required: true,
    },
    deviceId: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    deviceName: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    appVersion: {
      type: String,
      trim: true,
      maxlength: 40,
    },
    alertCategories: {
      type: [String],
      enum: MOBILE_ALERT_CATEGORIES,
      required: true,
      default: () => [...MOBILE_ALERT_CATEGORIES],
    },
    status: {
      type: String,
      enum: MOBILE_DEVICE_TOKEN_STATUSES,
      required: true,
      default: 'ACTIVE',
      index: true,
    },
    lastPushedAt: {
      type: Date,
    },
    lastError: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
  },
  {
    timestamps: true,
    collection: 'mobile_device_tokens',
  }
);

mobileDeviceTokenSchema.plugin(tenantPlugin);
// Global uniqueness prevents cross-user or cross-workspace Expo token hijacking.
mobileDeviceTokenSchema.index({ expoPushToken: 1 }, { unique: true });
mobileDeviceTokenSchema.index({ workspaceId: 1, userId: 1, status: 1 });
mobileDeviceTokenSchema.index({ workspaceId: 1, status: 1, alertCategories: 1 });

export const MobileDeviceTokenModel: Model<MobileDeviceTokenDoc> =
  (mongoose.models.MobileDeviceToken as Model<MobileDeviceTokenDoc> | undefined) ??
  mongoose.model<MobileDeviceTokenDoc>('MobileDeviceToken', mobileDeviceTokenSchema);
