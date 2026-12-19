import mongoose from 'mongoose';

const toolExecutionSchema = new mongoose.Schema(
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
    toolName: {
      type: String,
      required: true,
      index: true,
    },
    arguments: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    status: {
      type: String,
      enum: ['success', 'failed', 'unauthorized', 'validation_error'],
      required: true,
      index: true,
    },
    durationMs: {
      type: Number,
      required: true,
      min: 0,
    },
    cacheHit: {
      type: Boolean,
      default: false,
    },
    errorMessage: {
      type: String,
      default: null,
    },
    resultSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: 'tool_executions',
  }
);

toolExecutionSchema.index({ toolName: 1, createdAt: -1 });
toolExecutionSchema.index({ status: 1, createdAt: -1 });

export const ToolExecution = mongoose.model('ToolExecution', toolExecutionSchema);
export default ToolExecution;
