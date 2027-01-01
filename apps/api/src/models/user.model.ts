import mongoose, { type Model, type Types } from 'mongoose';

export type UserStatus = 'active' | 'invited' | 'suspended';

export interface UserDoc {
  email: string;
  passwordHash: string;
  name: string;
  defaultOrganizationId?: Types.ObjectId;
  defaultWorkspaceId?: Types.ObjectId;
  status: UserStatus;
  mfaEnabled: boolean;
  lastLoginAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new mongoose.Schema<UserDoc>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 320,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    defaultOrganizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
    },
    defaultWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
    },
    status: {
      type: String,
      enum: ['active', 'invited', 'suspended'],
      required: true,
      default: 'active',
    },
    mfaEnabled: {
      type: Boolean,
      required: true,
      default: false,
    },
    lastLoginAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    collection: 'users',
  }
);

export const UserModel: Model<UserDoc> =
  (mongoose.models.User as Model<UserDoc> | undefined) ?? mongoose.model<UserDoc>('User', userSchema);
