import mongoose, { type Model, type Types } from 'mongoose';
import { WORKSPACE_ROLES, type WorkspaceRole } from '@intellivia/shared';
import { tenantPlugin } from '../plugins/tenant-plugin.js';

export type WorkspaceMemberStatus = 'active' | 'invited' | 'revoked';

export interface WorkspaceMemberDoc {
  organizationId: Types.ObjectId;
  workspaceId: Types.ObjectId;
  userId: Types.ObjectId;
  role: WorkspaceRole;
  status: WorkspaceMemberStatus;
  invitedByUserId?: Types.ObjectId;
  acceptedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const workspaceMemberSchema = new mongoose.Schema<WorkspaceMemberDoc>(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    role: {
      type: String,
      enum: WORKSPACE_ROLES,
      required: true,
    },
    status: {
      type: String,
      enum: ['active', 'invited', 'revoked'],
      required: true,
      default: 'active',
    },
    invitedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    acceptedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    collection: 'workspace_members',
  }
);

workspaceMemberSchema.plugin(tenantPlugin);
workspaceMemberSchema.index({ workspaceId: 1, userId: 1 }, { unique: true });
workspaceMemberSchema.index({ userId: 1, status: 1 });

export const WorkspaceMemberModel: Model<WorkspaceMemberDoc> =
  (mongoose.models.WorkspaceMember as Model<WorkspaceMemberDoc> | undefined) ??
  mongoose.model<WorkspaceMemberDoc>('WorkspaceMember', workspaceMemberSchema);
