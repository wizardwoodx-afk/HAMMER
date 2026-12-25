/**
 * SelfImpulse Enterprise Agent Platform
 * src/model/wire-types.ts
 *
 * Complete vendor wire-format type surfaces used by the adapters. These
 * mirror the public API schemas of each provider so request/response
 * handling is fully typed without any vendor SDK dependency.
 */

// ---------------------------------------------------------------------------
// OpenAI-compatible (OpenAI, Azure OpenAI, Groq, Together, vLLM)
// ---------------------------------------------------------------------------
export interface OpenAiChatRequest {
  model: string;
  messages: OpenAiMessage[];
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  response_format?: { type: 'text' | 'json_object' };
  stream?: boolean;
  n?: number;
  stop?: string | string[];
  user?: string;
}

export interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | OpenAiContentPart[];
  name?: string;
  tool_call_id?: string;
}

export interface OpenAiContentPart {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: { url: string; detail?: 'auto' | 'low' | 'high' };
}

export interface OpenAiChatResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: { role: string; content: string | null; refusal?: string | null };
    finish_reason: 'stop' | 'length' | 'tool_calls' | 'content_filter';
  }>;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  system_fingerprint?: string;
}

export interface OpenAiErrorResponse {
  error: { message: string; type: string; param?: string; code?: string };
}

// ---------------------------------------------------------------------------
// Anthropic Messages API
// ---------------------------------------------------------------------------
export interface AnthropicMessagesRequest {
  model: string;
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string | AnthropicContentBlock[] }>;
  max_tokens: number;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
}

export interface AnthropicContentBlock {
  type: 'text' | 'image' | 'tool_use' | 'tool_result';
  text?: string;
  source?: { type: 'base64'; media_type: string; data: string };
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

export interface AnthropicMessagesResponse {
  id: string;
  type: 'message';
  role: 'assistant';
  model: string;
  content: AnthropicContentBlock[];
  stop_reason: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'tool_use';
  usage: { input_tokens: number; output_tokens: number };
}

export interface AnthropicErrorResponse {
  type: 'error';
  error: { type: string; message: string };
}

// ---------------------------------------------------------------------------
// Google Generative Language API (Gemini)
// ---------------------------------------------------------------------------
export interface GeminiGenerateRequest {
  contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }>;
  systemInstruction?: { parts: GeminiPart[] };
  tools?: Array<{ functionDeclarations?: GeminiFunctionDeclaration[] }>;
  generationConfig?: GeminiGenerationConfig;
  safetySettings?: GeminiSafetySetting[];
}

export interface GeminiPart { text?: string; inlineData?: { mimeType: string; data: string } }

export interface GeminiFunctionDeclaration {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
}

export interface GeminiGenerationConfig {
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
  responseMimeType?: 'text/plain' | 'application/json';
  responseSchema?: Record<string, unknown>;
}

export interface GeminiSafetySetting {
  category: string;
  threshold: 'BLOCK_NONE' | 'BLOCK_ONLY_HIGH' | 'BLOCK_MEDIUM_AND_ABOVE' | 'BLOCK_LOW_AND_ABOVE';
}

export interface GeminiGenerateResponse {
  candidates: Array<{
    content: { role: string; parts: GeminiPart[] };
    finishReason?: 'STOP' | 'MAX_TOKENS' | 'SAFETY' | 'RECITATION';
    safetyRatings?: Array<{ category: string; probability: string }>;
  }>;
  usageMetadata: { promptTokenCount: number; candidatesTokenCount: number; totalTokenCount: number };
  promptFeedback?: { blockReason?: string };
}

// ---------------------------------------------------------------------------
// AWS Bedrock Converse API
// ---------------------------------------------------------------------------
export interface BedrockConverseRequest {
  modelId: string;
  system?: Array<{ text: string }>;
  messages: Array<{
    role: 'user' | 'assistant';
    content: Array<{ text?: string; image?: { format: 'png' | 'jpeg' | 'gif' | 'webp'; source: { bytes: string } } }>;
  }>;
  inferenceConfig?: { maxTokens?: number; temperature?: number; topP?: number; stopSequences?: string[] };
  additionalModelRequestFields?: Record<string, unknown>;
}

export interface BedrockConverseResponse {
  output: { message: { role: 'assistant'; content: Array<{ text?: string }> } };
  stopReason?: 'end_turn' | 'max_tokens' | 'stop_sequence' | 'content_filtered';
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  metrics?: { latencyMs: number };
}

// ---------------------------------------------------------------------------
// Mistral Chat API
// ---------------------------------------------------------------------------
export interface MistralChatRequest {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  random_seed?: number;
  safe_prompt?: boolean;
  response_format?: { type: 'text' | 'json_object' };
  tool_choice?: 'auto' | 'none' | 'any';
}

export interface MistralChatResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: { role: string; content: string };
    finish_reason: 'stop' | 'length' | 'tool_calls' | 'content_filter';
  }>;
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

// ---------------------------------------------------------------------------
// Ollama / vLLM on-premises
// ---------------------------------------------------------------------------
export interface OllamaChatRequest {
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  stream?: boolean;
  format?: 'json';
  options?: {
    num_predict?: number;
    temperature?: number;
    top_p?: number;
    top_k?: number;
    num_ctx?: number;
    stop?: string[];
  };
}

export interface OllamaChatResponse {
  model: string;
  created_at: string;
  message: { role: 'assistant'; content: string };
  done: boolean;
  total_duration?: number;
  prompt_eval_count?: number;
  eval_count?: number;
}

/** Type guard helpers for safe wire parsing. */
export function isOpenAiError(value: unknown): value is OpenAiErrorResponse {
  return typeof value === 'object' && value !== null && 'error' in value;
}

export function isAnthropicError(value: unknown): value is AnthropicErrorResponse {
  return typeof value === 'object' && value !== null && 'type' in value && (value as { type?: string }).type === 'error';
}
