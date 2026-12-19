import mongoose from 'mongoose';
import { CONVERSATION_STATUS, SUPPORTED_LANGUAGES } from '../constants/index.js';

const conversationSchema = new mongoose.Schema(
  {
    conversationId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    customerRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ChatbotCustomer',
      index: true,
      default: null,
    },
    externalCustomerId: {
      type: String,
      index: true,
      default: null,
    },
    sessionId: {
      type: String,
      index: true,
      default: null,
    },
    title: {
      type: String,
      default: 'New Conversation',
      maxlength: 200,
    },
    language: {
      type: String,
      enum: [...Object.values(SUPPORTED_LANGUAGES), null],
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: Object.values(CONVERSATION_STATUS),
      default: CONVERSATION_STATUS.ACTIVE,
      index: true,
    },
    messageCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastMessageAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    adminNotes: {
      type: String,
      default: '',
      maxlength: 2000,
    },
  },
  {
    timestamps: true,
    collection: 'conversations',
  }
);

conversationSchema.index({ externalCustomerId: 1, lastMessageAt: -1 });
conversationSchema.index({ sessionId: 1, lastMessageAt: -1 });
conversationSchema.index({ status: 1, lastMessageAt: -1 });
conversationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Conversation = mongoose.model('Conversation', conversationSchema);
export default Conversation;
