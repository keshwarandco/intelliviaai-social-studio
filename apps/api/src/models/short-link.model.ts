import mongoose, { type Model, type Types } from 'mongoose';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export interface ShortLinkDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  code: string;
  destinationUrl: string;
  title?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  adCampaignId?: Types.ObjectId;
  funnelId?: Types.ObjectId;
  clicksCount: number;
  lastClickedAt?: Date;
  createdByUserId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const shortLinkSchema = new mongoose.Schema<ShortLinkDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    code: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    destinationUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    title: {
      type: String,
      trim: true,
      maxlength: 160,
    },
    utmSource: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    utmMedium: {
      type: String,
      trim: true,
      maxlength: 100,
    },
    utmCampaign: {
      type: String,
      trim: true,
      maxlength: 120,
    },
    adCampaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AdCampaign',
    },
    funnelId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FunnelPage',
    },
    clicksCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    lastClickedAt: {
      type: Date,
    },
    createdByUserId: {
      type: String,
      trim: true,
      maxlength: 128,
    },
  },
  {
    timestamps: true,
    collection: 'short_links',
  }
);

shortLinkSchema.plugin(tenantPlugin);
shortLinkSchema.index({ code: 1 }, { unique: true });
shortLinkSchema.index({ workspaceId: 1, createdAt: -1 });

export const ShortLinkModel: Model<ShortLinkDoc> =
  (mongoose.models.ShortLink as Model<ShortLinkDoc> | undefined) ??
  mongoose.model<ShortLinkDoc>('ShortLink', shortLinkSchema);
