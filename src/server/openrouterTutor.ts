import { z } from 'zod';
import { AI_CONFIG, getOpenRouterKey, hasOpenRouterKey } from './aiConfig.ts';

export const OPENROUTER_TUTOR_MODEL = 'openai/gpt-6-luna';

export class OpenRouterTutorError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly code: string = 'OPENROUTER_TUTOR_ERROR',
  ) {
    super(message);
    this.name = 'OpenRouterTutorError';
  }
}

export function hasOpenRouterTutorKey(): boolean {
  return hasOpenRouterKey();
}

export const tutorOpeningSchema = z.object({
  content: z.string().trim().min(1),
  usedSourceIndices: z.array(z.number().int().positive()),
  knowledgeOrigin: z.enum(['documents', 'mixed', 'general']),
  stage: z.enum(['diagnose', 'explain', 'demonstrate', 'question', 'evaluate', 'adapt', 'practice', 'validate']),
  hintText: z.string().nullable(),
});

const evaluationSchema = z.object({
  verdict: z.enum(['correct', 'partial', 'incorrect', 'insufficient_answer']),
  misconception: z.string().nullable(),
  feedbackSummary: z.string(),
  nextStage: z.enum(['diagnose', 'explain', 'demonstrate', 'question', 'evaluate', 'adapt', 'practice', 'validate']),
  difficultyAdjustment: z.enum(['decrease', 'maintain', 'increase']),
  masteryDelta: z.number(),
});

const objectiveUpdateSchema = z.object({
  shouldUpdate: z.boolean(),
  objective: z.string(),
  objectiveKind: z.enum(['foundations', 'review', 'exercises', 'exam_prep', 'diagnose_gaps', 'advanced', 'custom']),
  isNewObjective: z.boolean(),
});

const roadmapUpdateSchema = z.object({
  milestoneTitle: z.string().trim().min(1),
  action: z.enum(['set_in_progress', 'mark_completed', 'mark_needs_review', 'mark_already_familiar', 'mark_skipped_by_student', 'add_milestone', 'reorder_milestone', 'update_description']),
  description: z.string().optional(),
  evidenceNote: z.string().optional(),
  insertAfterTitle: z.string().optional(),
});

export const tutorTurnSchema = z.object({
  content: z.string().trim().min(1),
  usedSourceIndices: z.array(z.number().int().positive()).default([]),
  knowledgeOrigin: z.enum(['documents', 'mixed', 'general']).default('general'),
  hintText: z.string().nullable().default(null),
  nextStage: z.enum(['diagnose', 'explain', 'demonstrate', 'question', 'evaluate', 'adapt', 'practice', 'validate']),
  difficulty: z.enum(['beginner', 'intermediate', 'exam_ready']).default('beginner'),
  conceptName: z.string().default(''),
  nextRecommendedAction: z.string().default(''),
  didEvaluateAnswer: z.boolean().default(false),
  evaluation: evaluationSchema.nullable().default(null),
  objectiveUpdate: objectiveUpdateSchema.nullable().default(null),
  roadmapUpdates: z.array(roadmapUpdateSchema).default([]),
});

export const roadmapResponseSchema = z.object({
  title: z.string().trim().min(1),
  summary: z.string(),
  sourceBasis: z.enum(['course_documents', 'mixed', 'general_curriculum']),
  sourceLimitationNote: z.string(),
  nextRecommendedAction: z.string(),
  milestones: z.array(z.object({
    title: z.string().trim().min(1),
    description: z.string(),
    prerequisites: z.array(z.string()),
    documentRefNames: z.array(z.string()),
  })).min(1),
});

const apiErrorMessage = (status: number): string => {
  if (status === 401 || status === 403) return 'OpenRouter rejected the configured API key. Check OPENROUTER_API_KEY.';
  if (status === 429) return 'OpenRouter is rate limiting tutor requests. Wait briefly and retry.';
  if (status >= 500) return 'OpenRouter is temporarily unavailable. Please retry.';
  return `OpenRouter tutor request failed (HTTP ${status}).`;
};

export async function generateOpenRouterTutorJson<T>(params: {
  operation: string;
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  jsonSchema: Record<string, unknown>;
}): Promise<{ value: T; model: string; promptTokens: number; completionTokens: number }> {
  const apiKey = getOpenRouterKey();
  if (!hasOpenRouterKey() || !apiKey) {
    throw new OpenRouterTutorError('OpenRouter AI is not configured. Add OPENROUTER_API_KEY to the local environment.', 503, 'AI_NOT_CONFIGURED');
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  try {
    const response = await fetch(`${AI_CONFIG.openRouterChatBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://duckely.app',
        'X-Title': 'Duckely',
      },
      body: JSON.stringify({
        model: OPENROUTER_TUTOR_MODEL,
        messages: [
          { role: 'system', content: params.systemPrompt },
          { role: 'user', content: params.userPrompt },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: params.operation.replace(/[^a-z0-9_]/gi, '_').slice(0, 64), strict: false, schema: params.jsonSchema },
        },
        temperature: 0.35,
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      let providerCode: string | null = null;
      let providerMessage: string | null = null;
      try {
        const body: unknown = await response.json();
        if (body && typeof body === 'object') {
          const rawError = (body as Record<string, unknown>).error;
          if (rawError && typeof rawError === 'object') {
            const error = rawError as Record<string, unknown>;
            providerCode = typeof error.code === 'string' || typeof error.code === 'number' ? String(error.code).slice(0, 40) : null;
            providerMessage = typeof error.message === 'string'
              ? error.message.replace(/sk-or-[0-9A-Za-z_-]{10,}/g, '[REDACTED]').replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]').slice(0, 180)
              : null;
          }
        }
      } catch { /* keep only HTTP status when the upstream body is not JSON */ }
      const code = response.status === 401 || response.status === 403 ? 'AUTHENTICATION'
        : response.status === 402 || /credit|balance|payment/i.test(providerMessage || '') ? 'INSUFFICIENT_CREDITS'
          : response.status === 404 || /model.*(not found|invalid|unavailable)/i.test(providerMessage || '') ? 'MODEL_UNAVAILABLE'
            : response.status === 429 ? 'RATE_LIMITED'
              : response.status >= 500 ? 'PROVIDER_ERROR' : 'UPSTREAM_ERROR';
      console.warn('[OpenRouter tutor] request failed', { operation: params.operation, model: OPENROUTER_TUTOR_MODEL, status: response.status, code, providerCode, providerMessage });
      throw new OpenRouterTutorError(`${apiErrorMessage(response.status)}${providerMessage ? ` OpenRouter: ${providerMessage}` : ''}`, response.status, code);
    }
    const payload: unknown = await response.json();
    const envelope = z.object({
      choices: z.array(z.object({ message: z.object({ content: z.union([z.string(), z.array(z.unknown())]).nullable().optional(), refusal: z.string().nullish() }) })).min(1),
      model: z.string().optional(),
      usage: z.object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() }).optional(),
    }).safeParse(payload);
    if (!envelope.success) {
      const raw = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
      const firstChoice = Array.isArray(raw.choices) ? raw.choices[0] : undefined;
      const message = firstChoice && typeof firstChoice === 'object'
        ? (firstChoice as Record<string, unknown>).message
        : undefined;
      console.warn('[OpenRouter tutor] malformed completion envelope', {
        operation: params.operation,
        topLevelKeys: Object.keys(raw).slice(0, 12),
        choiceCount: Array.isArray(raw.choices) ? raw.choices.length : null,
        firstChoiceKeys: firstChoice && typeof firstChoice === 'object' ? Object.keys(firstChoice).slice(0, 12) : [],
        messageKeys: message && typeof message === 'object' ? Object.keys(message).slice(0, 12) : [],
        contentType: message && typeof message === 'object' ? typeof (message as Record<string, unknown>).content : 'missing',
        issueCount: envelope.error.issues.length,
      });
      throw new OpenRouterTutorError('OpenRouter returned an invalid tutor response. Please retry.', 502, 'INVALID_RESPONSE');
    }
    const message = envelope.data.choices[0].message;
    if (message.refusal) throw new OpenRouterTutorError('The tutor request was refused. Please rephrase and retry.', 502, 'MODEL_REFUSAL');
    const content = typeof message.content === 'string'
      ? message.content
      : message.content?.map((part) => (typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string' ? part.text : '')).join('');
    if (!content?.trim()) throw new OpenRouterTutorError('OpenRouter returned an empty tutor response. Please retry.', 502, 'EMPTY_RESPONSE');
    let decoded: unknown;
    try {
      decoded = JSON.parse(content);
    } catch {
      console.warn('[OpenRouter tutor] invalid JSON response', { operation: params.operation });
      throw new OpenRouterTutorError('The tutor response could not be read. Please retry.', 502, 'INVALID_JSON');
    }
    const validated = params.schema.safeParse(decoded);
    if (!validated.success) {
      console.warn('[OpenRouter tutor] schema validation failed', { operation: params.operation, issueCount: validated.error.issues.length });
      throw new OpenRouterTutorError('The tutor returned an incomplete response. Please retry.', 502, 'SCHEMA_VALIDATION_FAILED');
    }
    return {
      value: validated.data,
      model: envelope.data.model || OPENROUTER_TUTOR_MODEL,
      promptTokens: envelope.data.usage?.prompt_tokens ?? 0,
      completionTokens: envelope.data.usage?.completion_tokens ?? 0,
    };
  } catch (error) {
    if (error instanceof OpenRouterTutorError) throw error;
    if (error instanceof Error && error.name === 'AbortError') {
      throw new OpenRouterTutorError('OpenRouter tutor request timed out after 60 seconds. Please retry.', 504, 'TIMEOUT');
    }
    throw new OpenRouterTutorError('Could not reach OpenRouter. Check the connection and retry.', 503, 'NETWORK_ERROR');
  } finally {
    clearTimeout(timeout);
  }
}
