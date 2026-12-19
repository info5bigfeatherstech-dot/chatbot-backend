import mongoose from 'mongoose';

const toolConfigurationSchema = new mongoose.Schema(
  {
    toolName: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    enabled: {
      type: Boolean,
      default: true,
      index: true,
    },
    requiresAuth: {
      type: Boolean,
      default: false,
    },
    timeoutMs: {
      type: Number,
      default: 15000,
      min: 500,
      max: 60000,
    },
    description: {
      type: String,
      default: '',
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AdminUser',
      default: null,
    },
  },
  {
    timestamps: true,
    collection: 'tool_configurations',
  }
);

export const ToolConfiguration = mongoose.model('ToolConfiguration', toolConfigurationSchema);
export default ToolConfiguration;
