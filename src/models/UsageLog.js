import mongoose from 'mongoose';

const usageLogSchema = new mongoose.Schema(
  {
    conversationId: {
      type: String,
      required: true,
      index: true,
    },
    requestId: {
      type: String,
      index: true,
      default: null,
    },
    externalCustomerId: {
      type: String,
      index: true,
      default: null,
    },
    provider: {
      type: String,
      required: true,
      index: true,
    },
    model: {
      type: String,
      required: true,
      index: true,
    },
    promptTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    completionTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalTokens: {
      type: Number,
      default: 0,
      min: 0,
    },
    latencyMs: {
      type: Number,
      default: 0,
      min: 0,
    },
    stream: {
      type: Boolean,
      default: false,
    },
    toolCallsCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    status: {
      type: String,
      enum: ['success', 'failed', 'cancelled'],
      default: 'success',
      index: true,
    },
  },
  {
    timestamps: true,
    collection: 'usage_logs',
  }
);

usageLogSchema.index({ createdAt: -1 });
usageLogSchema.index({ provider: 1, model: 1, createdAt: -1 });

export const UsageLog = mongoose.model('UsageLog', usageLogSchema);
export default UsageLog;
