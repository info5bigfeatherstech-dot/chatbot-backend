import mongoose from 'mongoose';
import { MESSAGE_ROLES } from '../constants/index.js';

const messageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: String,
      required: true,
      index: true,
    },
    role: {
      type: String,
      enum: Object.values(MESSAGE_ROLES),
      required: true,
      index: true,
    },
    content: {
      type: String,
      default: '',
    },
    requestId: {
      type: String,
      index: true,
      default: null,
    },
    toolCalls: {
      type: [
        {
          id: String,
          name: String,
          arguments: mongoose.Schema.Types.Mixed,
        },
      ],
      default: undefined,
    },
    toolCallId: {
      type: String,
      default: null,
    },
    toolName: {
      type: String,
      default: null,
    },
    products: {
      type: [mongoose.Schema.Types.Mixed],
      default: undefined,
    },
    provider: {
      type: String,
      default: null,
    },
    model: {
      type: String,
      default: null,
    },
    latencyMs: {
      type: Number,
      default: null,
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
  },
  {
    timestamps: true,
    collection: 'messages',
  }
);

messageSchema.index({ conversationId: 1, createdAt: 1 });
messageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
messageSchema.index(
  { conversationId: 1, requestId: 1, role: 1 },
  {
    unique: true,
    partialFilterExpression: { requestId: { $type: 'string' } },
  }
);

export const Message = mongoose.model('Message', messageSchema);
export default Message;
