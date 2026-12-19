import mongoose from 'mongoose';

const chatbotSettingSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    category: {
      type: String,
      enum: ['general', 'ai', 'security', 'rate_limit'],
      default: 'general',
      index: true,
    },
    value: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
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
    collection: 'chatbot_settings',
  }
);

export const ChatbotSetting = mongoose.model('ChatbotSetting', chatbotSettingSchema);
export default ChatbotSetting;
