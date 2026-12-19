import mongoose from 'mongoose';

const systemLogSchema = new mongoose.Schema(
  {
    level: {
      type: String,
      enum: ['info', 'warn', 'error'],
      default: 'info',
      index: true,
    },
    category: {
      type: String,
      required: true,
      index: true,
    },
    message: {
      type: String,
      required: true,
    },
    actorId: {
      type: String,
      default: null,
      index: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    collection: 'system_logs',
  }
);

systemLogSchema.index({ createdAt: -1 });
systemLogSchema.index({ level: 1, category: 1, createdAt: -1 });

export const SystemLog = mongoose.model('SystemLog', systemLogSchema);
export default SystemLog;
