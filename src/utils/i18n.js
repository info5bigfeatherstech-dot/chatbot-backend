import { SUPPORTED_LANGUAGES } from '../constants/index.js';

const MESSAGES = {
  welcome: {
    [SUPPORTED_LANGUAGES.EN]: 'Hi! How can I help you today?',
    [SUPPORTED_LANGUAGES.HI_EN]: 'Namaste! Main aapki kaise madad kar sakta hoon?',
  },
  languageRequired: {
    [SUPPORTED_LANGUAGES.EN]: 'Please select a valid language (en or hi-en) before starting the chat.',
    [SUPPORTED_LANGUAGES.HI_EN]:
      'Chat shuru karne se pehle kripya sahi language (en ya hi-en) select karein.',
  },
  authRequiredForTool: {
    [SUPPORTED_LANGUAGES.EN]:
      'Authentication is required to access your profile, saved addresses, orders, or shipment details. Please sign in to continue.',
    [SUPPORTED_LANGUAGES.HI_EN]:
      'Apni profile, saved addresses, orders ya shipment ki jaankari dekhne ke liye kripya pehle sign in karein.',
  },
  outOfScope: {
    [SUPPORTED_LANGUAGES.EN]:
      "I'm ShopMate, Fabuniqo's shopping assistant. I can only help with Fabuniqo products, categories, orders, delivery, payments, returns, and your account. How can I assist you with Fabuniqo today?",
    [SUPPORTED_LANGUAGES.HI_EN]:
      'Main ShopMate hoon, Fabuniqo ka shopping assistant. Main sirf Fabuniqo ke products, categories, orders, delivery, payments, returns aur aapke account se judi madad kar sakta hoon. Aaj main aapki kya madad kar sakta hoon?',
  },
  errors: {
    VALIDATION_ERROR: {
      [SUPPORTED_LANGUAGES.EN]: 'Please check your input and try again.',
      [SUPPORTED_LANGUAGES.HI_EN]: 'Kripya apna input check karein aur dobara koshish karein.',
    },
    UNAUTHORIZED: {
      [SUPPORTED_LANGUAGES.EN]: 'Authentication is required to continue.',
      [SUPPORTED_LANGUAGES.HI_EN]: 'Aage badhne ke liye login karna zaroori hai.',
    },
    FORBIDDEN: {
      [SUPPORTED_LANGUAGES.EN]: 'You do not have permission to access this resource.',
      [SUPPORTED_LANGUAGES.HI_EN]: 'Aapko is jaankari ko dekhne ki anumati nahi hai.',
    },
    NOT_FOUND: {
      [SUPPORTED_LANGUAGES.EN]: 'The requested conversation or resource was not found.',
      [SUPPORTED_LANGUAGES.HI_EN]: 'Maangi gayi conversation ya jaankari nahi mili.',
    },
    RATE_LIMIT_EXCEEDED: {
      [SUPPORTED_LANGUAGES.EN]: 'Too many requests, please wait a moment and try again.',
      [SUPPORTED_LANGUAGES.HI_EN]: 'Bahut zyada requests bheji gayi hain, kripya thodi der baad try karein.',
    },
    SERVICE_UNAVAILABLE: {
      [SUPPORTED_LANGUAGES.EN]: 'AI assistant is temporarily unavailable. Please try again shortly.',
      [SUPPORTED_LANGUAGES.HI_EN]: 'AI assistant abhi uplabdh nahi hai. Kripya thodi der mein dobara koshish karein.',
    },
    GATEWAY_TIMEOUT: {
      [SUPPORTED_LANGUAGES.EN]: 'The AI assistant took too long to respond. Please try again.',
      [SUPPORTED_LANGUAGES.HI_EN]: 'AI assistant ko jawab dene mein zyada samay lag gaya. Kripya dobara try karein.',
    },
    INTERNAL_ERROR: {
      [SUPPORTED_LANGUAGES.EN]: 'Something went wrong. Please try again.',
      [SUPPORTED_LANGUAGES.HI_EN]: 'Kuch gadbad ho gayi hai. Kripya dobara koshish karein.',
    },
  },
};

export function normalizeLanguage(lang) {
  if (lang === SUPPORTED_LANGUAGES.HI_EN) return SUPPORTED_LANGUAGES.HI_EN;
  return SUPPORTED_LANGUAGES.EN;
}

export function getWelcomeMessage(language) {
  const lang = normalizeLanguage(language);
  return MESSAGES.welcome[lang];
}

export function getLanguageRequiredMessage(language) {
  const lang = normalizeLanguage(language);
  return MESSAGES.languageRequired[lang];
}

export function getAuthRequiredToolMessage(language) {
  const lang = normalizeLanguage(language);
  return MESSAGES.authRequiredForTool[lang];
}

export function getOutOfScopeMessage(language) {
  const lang = normalizeLanguage(language);
  return MESSAGES.outOfScope[lang];
}

export function getLocalizedErrorMessage(code, fallbackMessage, language) {
  if (!language) return fallbackMessage;
  const lang = normalizeLanguage(language);
  const entry = MESSAGES.errors[code];
  if (entry && entry[lang]) {
    return entry[lang];
  }
  if (lang === SUPPORTED_LANGUAGES.HI_EN) {
    return MESSAGES.errors.INTERNAL_ERROR[SUPPORTED_LANGUAGES.HI_EN];
  }
  return fallbackMessage;
}
