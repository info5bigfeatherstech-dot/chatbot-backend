/**
 * Provider-independent AIProvider interface.
 * All AI providers (Ollama, OpenAI, etc.) must extend this class and return
 * normalized responses, streaming events, and tool calls.
 */
export class AIProvider {
  get name() {
    throw new Error('AIProvider.name getter must be implemented');
  }

  get defaultModel() {
    throw new Error('AIProvider.defaultModel getter must be implemented');
  }

  /**
   * Execute a non-streaming chat completion.
   * @param {Object} params
   * @param {Array<{role: string, content: string, toolCalls?: Array, toolCallId?: string, name?: string}>} params.messages
   * @param {Array<{name: string, description: string, parameters: Object}>} [params.tools]
   * @param {string} [params.model]
   * @param {number} [params.temperature]
   * @param {number} [params.maxTokens]
   * @param {AbortSignal} [params.signal]
   * @returns {Promise<{
   *   content: string,
   *   toolCalls: Array<{id: string, name: string, arguments: Object}>,
   *   usage: {promptTokens: number, completionTokens: number, totalTokens: number},
   *   model: string,
   *   provider: string,
   *   finishReason: string
   * }>}
   */
  async chat(_params) {
    throw new Error('AIProvider.chat() must be implemented');
  }

  /**
   * Execute a streaming chat completion.
   * Yields normalized events:
   * - { type: 'content', delta: string }
   * - { type: 'tool_calls', toolCalls: Array<{id: string, name: string, arguments: Object}> }
   * - { type: 'done', usage: {promptTokens: number, completionTokens: number, totalTokens: number}, model: string, provider: string, finishReason: string }
   * @param {Object} params
   */
  async *streamChat(_params) {
    throw new Error('AIProvider.streamChat() must be implemented');
  }

  /**
   * Check provider availability and configured model readiness.
   * @returns {Promise<{healthy: boolean, provider: string, model: string, latencyMs: number, details?: Object}>}
   */
  async checkHealth() {
    throw new Error('AIProvider.checkHealth() must be implemented');
  }
}

export default AIProvider;
