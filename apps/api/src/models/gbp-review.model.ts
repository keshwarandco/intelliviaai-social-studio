import mongoose, { type Model, type Types } from 'mongoose';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export const GBP_REVIEW_STATUSES = ['PENDING', 'DRAFTED', 'REPLIED', 'FAILED'] as const;
export type GbpReviewStatus = (typeof GBP_REVIEW_STATUSES)[number];

export interface GbpReviewDoc {
  workspaceId: Types.ObjectId;
  organizationId: Types.ObjectId;
  externalReviewId: string;
  locationName: string;
  reviewerName: string;
  starRating: number;
  comment?: string;
  reviewCreatedAt?: Date;
  reviewUpdatedAt?: Date;
  status: GbpReviewStatus;
  aiDraftText?: string;
  aiDraftIsAiGenerated?: boolean;
  aiDraftProvider?: string;
  aiDraftModel?: string;
  aiDraftedAt?: Date;
  replyText?: string;
  replyApproved: boolean;
  replyApprovedByUserId?: string;
  replyIsAiGenerated?: boolean;
  repliedAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const gbpReviewSchema = new mongoose.Schema<GbpReviewDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
      immutable: true,
    },
    externalReviewId: { type: String, required: true, trim: true, maxlength: 256 },
    locationName: { type: String, required: true, trim: true, maxlength: 512 },
    reviewerName: { type: String, required: true, trim: true, maxlength: 200 },
    starRating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, trim: true, maxlength: 8000 },
    reviewCreatedAt: { type: Date },
    reviewUpdatedAt: { type: Date },
    status: {
      type: String,
      enum: GBP_REVIEW_STATUSES,
      required: true,
      default: 'PENDING',
      index: true,
    },
    aiDraftText: { type: String, trim: true, maxlength: 4096 },
    aiDraftIsAiGenerated: { type: Boolean },
    aiDraftProvider: { type: String, trim: true, maxlength: 64 },
    aiDraftModel: { type: String, trim: true, maxlength: 128 },
    aiDraftedAt: { type: Date },
    replyText: { type: String, trim: true, maxlength: 4096 },
    replyApproved: { type: Boolean, required: true, default: false },
    replyApprovedByUserId: { type: String, trim: true, maxlength: 128 },
    replyIsAiGenerated: { type: Boolean },
    repliedAt: { type: Date },
    lastError: { type: String, trim: true, maxlength: 1000 },
  },
  {
    timestamps: true,
    collection: 'gbp_reviews',
  }
);

gbpReviewSchema.plugin(tenantPlugin);
gbpReviewSchema.index({ workspaceId: 1, externalReviewId: 1 }, { unique: true });
gbpReviewSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });

export const GbpReviewModel: Model<GbpReviewDoc> =
  (mongoose.models.GbpReview as Model<GbpReviewDoc> | undefined) ??
  mongoose.model<GbpReviewDoc>('GbpReview', gbpReviewSchema);
