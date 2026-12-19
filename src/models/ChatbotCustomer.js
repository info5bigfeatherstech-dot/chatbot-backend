import mongoose from 'mongoose';

const chatbotCustomerSchema = new mongoose.Schema(
  {
    externalCustomerId: {
      type: String,
      index: true,
      sparse: true,
      unique: true,
    },
    sessionId: {
      type: String,
      index: true,
      default: null,
    },
    isAuthenticated: {
      type: Boolean,
      default: false,
      index: true,
    },
    displayLabel: {
      type: String,
      default: 'Guest',
      maxlength: 120,
    },
    totalConversations: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalMessages: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    collection: 'chatbot_customers',
  }
);

chatbotCustomerSchema.index({ lastSeenAt: -1 });

export const ChatbotCustomer = mongoose.model('ChatbotCustomer', chatbotCustomerSchema);
export default ChatbotCustomer;
