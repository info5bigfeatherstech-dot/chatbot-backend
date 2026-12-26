import mongoose from 'mongoose';

const systemPromptSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      default: 'default',
    },
    content: {
      type: String,
      required: true,
      trim: true,
      maxlength: 16000,
    },
    version: {
      type: Number,
      required: true,
      min: 1,
    },
    isActive: {
      type: Boolean,
      default: false,
      index: true,
    },
    isReset: {
      type: Boolean,
      default: false,
    },
    updatedBy: {
      id: { type: String, default: null },
      email: { type: String, default: null },
      name: { type: String, default: null },
    },
  },
  {
    timestamps: true,
    collection: 'system_prompts',
  }
);

// Ensure at most one active system prompt document per key while retaining all historical versions
systemPromptSchema.index(
  { key: 1 },
  { unique: true, partialFilterExpression: { isActive: true } }
);
systemPromptSchema.index({ key: 1, version: -1 });

export const SystemPrompt = mongoose.model('SystemPrompt', systemPromptSchema);
export default SystemPrompt;
