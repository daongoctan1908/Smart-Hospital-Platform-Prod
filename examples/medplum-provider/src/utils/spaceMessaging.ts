// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { MedplumClient } from '@medplum/core';
import {
  createReference,
  getDisplayString,
  getReferenceString,
  isNotFound,
  OperationOutcomeError,
} from '@medplum/core';
import type {
  Communication,
  Identifier,
  OperationOutcome,
  Parameters,
  Resource,
  ResourceType,
} from '@medplum/fhirtypes';
import type { Message, SpacesChart } from '../types/spaces';
import { isSpacesChart, matchesChartSources } from './spaceChart';
import { getDirectAiMessages } from './spaceDirectAi';
import type { ReasoningEffort } from './spaceModels';
import { createConversationTopic, saveMessage } from './spacePersistence';
import type { SpaceToolContext } from './spaceTools';
import { runSpaceTool } from './spaceTools';

const fhirRequestToolsId: Identifier = {
  value: 'ai-fhir-request-tools',
  system: 'https://www.medplum.com/bots',
};

const resourceSummaryBotSseId: Identifier = {
  value: 'ai-resource-summary-sse',
  system: 'https://www.medplum.com/bots',
};

const componentGeneratorBotSseId: Identifier = {
  value: 'ai-component-generator-sse',
  system: 'https://www.medplum.com/bots',
};

export interface ToolCall {
  id: string;
  function: {
    name: string;
    arguments: string | Record<string, unknown>;
  };
}

export interface ExecuteToolCallsResult {
  messages: Message[];
  resourceRefs: string[];
}

export class StreamingCodeExtractor {
  private buffer = '';
  private code = '';
  private inCodeBlock = false;

  process(chunk: string): void {
    this.buffer += chunk;

    while (true) {
      if (!this.inCodeBlock) {
        const startMatch = this.buffer.match(/```[\w+-]*[ \t]*\r?\n/);
        if (startMatch?.index !== undefined) {
          this.inCodeBlock = true;
          this.buffer = this.buffer.slice(startMatch.index + startMatch[0].length);
        } else {
          break;
        }
      }

      if (this.inCodeBlock) {
        const endIndex = this.buffer.indexOf('```');
        if (endIndex !== -1) {
          this.code += this.buffer.slice(0, endIndex);
          this.buffer = this.buffer.slice(endIndex + 3);
          this.inCodeBlock = false;
        } else {
          // Keep last 3 chars in buffer in case ``` spans chunks
          const safeLength = Math.max(0, this.buffer.length - 3);
          this.code += this.buffer.slice(0, safeLength);
          this.buffer = this.buffer.slice(safeLength);
          break;
        }
      }
    }
  }

  getCode(): string | undefined {
    const trimmed = this.code.trim();
    return trimmed || undefined;
  }
}

export async function collectFhirData(medplum: MedplumClient, refs: string[]): Promise<Resource[]> {
  const results = await Promise.all(
    refs.map(async (ref) => {
      try {
        const [resourceType, id] = ref.split('/');
        return await medplum.readResource(resourceType as ResourceType, id);
      } catch (error) {
        if (!(error instanceof OperationOutcomeError && isNotFound(error.outcome))) {
          console.error(`Failed to fetch ${ref}:`, error);
        }
        return undefined;
      }
    })
  );
  return results.filter((resource) => resource !== undefined);
}

function toolErrorMessage(toolCall: ToolCall, message: string, details?: string): Message {
  return {
    role: 'tool',
    tool_call_id: toolCall.id,
    content: JSON.stringify({ error: true, message, ...(details !== undefined && { details }) }),
  };
}

/**
 * Runs every tool call and returns one tool message per call. OpenAI requires a reply for
 * every tool_call_id, so a call that cannot be parsed or executed still produces a message,
 * carrying the error back to the model instead of throwing.
 * @param medplum - The Medplum client instance
 * @param toolCalls - The tool calls requested by the model
 * @param context - The patient selections, times and preview for this turn
 * @param onFhirRequest - Called with a short description before each FHIR request runs
 * @returns The tool messages and the references of every resource they returned
 */
export async function executeToolCalls(
  medplum: MedplumClient,
  toolCalls: ToolCall[],
  context: SpaceToolContext,
  onFhirRequest?: (request: string) => void
): Promise<ExecuteToolCallsResult> {
  const messages: Message[] = [];
  const resourceRefs: string[] = [];

  for (const [index, toolCall] of toolCalls.entries()) {
    if (index >= 8) {
      messages.push(toolErrorMessage(toolCall, 'This step reached the tool limit'));
      continue;
    }
    const { name, arguments: args } = toolCall.function;
    onFhirRequest?.(name.replaceAll('_', ' '));
    try {
      const { data, refs } = await runSpaceTool(medplum, name, args, context);
      resourceRefs.push(...(refs ?? []));
      messages.push({
        role: 'tool',
        tool_call_id: toolCall.id,
        content: JSON.stringify(data),
      });
    } catch (error) {
      messages.push(
        toolErrorMessage(toolCall, `Unable to run ${name}`, error instanceof Error ? error.message : undefined)
      );
    }
  }

  return { messages, resourceRefs };
}

/**
 * Strip display-only fields that should not be sent to the AI API
 * @param messages - The messages to strip
 * @returns Messages with only API-relevant fields
 */
function toApiMessages(messages: Message[]): Pick<Message, 'role' | 'content' | 'tool_calls' | 'tool_call_id'>[] {
  return messages.map(({ role, content, tool_calls, tool_call_id }) => ({
    role,
    content,
    ...(tool_calls !== undefined && { tool_calls }),
    ...(tool_call_id !== undefined && { tool_call_id }),
  }));
}

/**
 * Finds the bot to run for an identifier. Several bots can share one, so the newest wins.
 * @param medplum - The Medplum client
 * @param identifier - The bot identifier
 * @returns The bot id
 */
export async function resolveBotId(medplum: MedplumClient, identifier: Identifier): Promise<string> {
  const bot = await medplum.searchOne('Bot', {
    identifier: `${identifier.system}|${identifier.value}`,
    _sort: '-_lastUpdated',
  });
  if (!bot?.id) {
    throw new Error(`Bot not found: ${identifier.value}`);
  }
  return bot.id;
}

export async function sendToBot(
  medplum: MedplumClient,
  botId: Identifier,
  messages: Message[],
  model: string,
  reasoningEffort: ReasoningEffort
): Promise<{ content?: string; toolCalls?: ToolCall[]; visualize?: boolean }> {
  const response = await medplum.executeBot(await resolveBotId(medplum, botId), {
    resourceType: 'Parameters',
    parameter: [
      { name: 'messages', valueString: JSON.stringify(toApiMessages(messages)) },
      { name: 'model', valueString: model },
      { name: 'reasoning_effort', valueString: reasoningEffort },
    ],
  });

  const content = response.parameter?.find((p: { name: string }) => p.name === 'content')?.valueString;
  const toolCallsStr = response.parameter?.find((p: { name: string }) => p.name === 'tool_calls')?.valueString;
  const toolCalls = toolCallsStr ? JSON.parse(toolCallsStr) : undefined;
  const visualize = response.parameter?.find((p: { name: string }) => p.name === 'visualize')?.valueBoolean;

  return { content, toolCalls, visualize };
}

export interface StreamingResult {
  content: string;
  code?: string;
  chart?: SpacesChart;
}

export async function sendToBotStreaming(
  medplum: MedplumClient,
  botId: Identifier,
  messages: Message[],
  model: string,
  reasoningEffort: ReasoningEffort,
  onChunk?: (chunk: string) => void,
  additionalParams?: { name: string; valueString: string }[]
): Promise<StreamingResult> {
  const url = medplum.fhirUrl('Bot', await resolveBotId(medplum, botId), '$execute').toString();
  const codeExtractor = new StreamingCodeExtractor();
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${medplum.getAccessToken()}`,
      'Content-Type': 'application/fhir+json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      resourceType: 'Parameters',
      parameter: [
        { name: 'messages', valueString: JSON.stringify(toApiMessages(messages)) },
        { name: 'model', valueString: model },
        { name: 'reasoning_effort', valueString: reasoningEffort },
        ...(additionalParams || []),
      ],
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Bot execution failed: ${response.status} - ${errorText}`);
  }

  let chart: SpacesChart | undefined;
  const content = await readStreamingContent(
    response,
    (chunk) => {
      codeExtractor.process(chunk);
      onChunk?.(chunk);
    },
    (value) => {
      if (isSpacesChart(value)) {
        chart = value;
      }
    }
  );
  return { content, code: codeExtractor.getCode(), ...(chart && { chart }) };
}

async function readStreamingContent(
  response: Response,
  onChunk?: (chunk: string) => void,
  onChart?: (value: unknown) => void
): Promise<string> {
  const contentType = response.headers.get('Content-Type') || '';
  const isStreaming = contentType.includes('text/event-stream');

  // Handle non-streaming (buffered) JSON response
  if (!isStreaming) {
    const data: Parameters = await response.json();
    const content = data.parameter?.find((p) => p.name === 'content')?.valueString || '';
    const chart = data.parameter?.find((p) => p.name === 'chart')?.valueString;
    if (chart) {
      onChart?.(JSON.parse(chart));
    }
    if (content) {
      onChunk?.(content);
    }
    return content;
  }

  // Handle streaming SSE response
  if (!response.body) {
    throw new Error('No response body');
  }

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let fullContent = '';
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }

        if (line.startsWith('data: ')) {
          const data = line.slice(6).trim();
          if (data === '[DONE]') {
            return fullContent;
          }
          if (!data) {
            continue;
          }

          let frame: {
            error?: unknown;
            chart?: unknown;
            content?: string;
            choices?: { delta?: { content?: string } }[];
          };
          try {
            frame = JSON.parse(data);
          } catch {
            continue;
          }

          // A failure mid-stream arrives as an error frame, not a non-2xx status
          if (typeof frame.error === 'string') {
            throw new Error(frame.error);
          }
          if (frame.chart !== undefined) {
            onChart?.(frame.chart);
          }

          const chunk = frame.content || frame.choices?.[0]?.delta?.content;
          if (chunk) {
            fullContent += chunk;
            onChunk?.(chunk);
          }
        }
      }
    }
  } finally {
    // An error frame throws out of the loop; stop reading rather than wait for the server to close
    await reader.cancel().catch(() => undefined);
  }

  throw new Error('The Spaces stream closed before completing the response');
}

/**
 * Progress callbacks fired while a message is processed. All are optional.
 */
export interface ProcessMessageEvents {
  /** The first message of a conversation created this topic. */
  onTopicCreated?: (topic: Communication) => void;
  /** The conversation grew (tool calls, tool replies); receives a copy of it so far. */
  onProgress?: (messages: Message[]) => void;
  /** A FHIR request is about to run (description), or has finished (undefined). */
  onFhirRequest?: (request: string | undefined) => void;
  /** A chunk of the summary response was received. */
  onStreamChunk?: (chunk: string) => void;
  /** Component generation has begun; the first code chunk may take a while. */
  onComponentStart?: () => void;
  /** A chunk of the generated component code was received. */
  onComponentStreamChunk?: (chunk: string) => void;
}

export interface ProcessMessageOptions {
  medplum: MedplumClient;
  /** Calls the FHIR AI operation directly instead of the Spaces bots. */
  directAi?: boolean;
  /** The conversation so far, before the user message. Never mutated. */
  messages: Message[];
  /** The message being sent. Its selectedPatients, if any, are added as context. */
  userMessage: Message;
  /** The current topic. When undefined, a topic is created from the user message. */
  topicId: string | undefined;
  model: string;
  reasoningEffort: ReasoningEffort;
  events?: ProcessMessageEvents;
}

export interface ProcessMessageResult {
  topicId: string | undefined;
  assistantMessage: Message;
  /** The full conversation after this exchange: input messages, user message, tool turns, reply. */
  messages: Message[];
}

const MAX_AGENT_ITERATIONS = 10;

/**
 * Sends a user message through the agent loop and returns the resulting conversation.
 *
 * The function is pure with respect to its inputs: `messages` is copied, not mutated, and
 * every intermediate message (patient context, tool calls, tool replies) is appended to the
 * copy returned in the result. Persistence happens as the exchange progresses so a failure
 * mid-loop leaves the stored conversation consistent.
 * @param options - The message, conversation and model settings
 * @returns The new topic id (if created), the assistant reply and the full message list
 */
export async function processMessage(options: ProcessMessageOptions): Promise<ProcessMessageResult> {
  const { medplum, directAi, messages, model, reasoningEffort, events = {} } = options;
  const profile = medplum.getProfile();
  if (directAi && !profile?.id) {
    throw new Error('Sign in to start a Spaces conversation');
  }
  const owner = profile ? createReference(profile) : undefined;
  const userMessage =
    directAi && !options.userMessage.content?.trim() && options.userMessage.selectedPatients?.length
      ? { ...options.userMessage, content: 'Summarize the available records for the selected patients.' }
      : options.userMessage;
  const next: Message[] = [...messages, userMessage];

  let topicId = options.topicId;
  if (!topicId) {
    const newTopic = await createConversationTopic(medplum, (userMessage.content ?? '').substring(0, 100), model);
    topicId = newTopic.id;
    events.onTopicCreated?.(newTopic);
  }

  const persist = async (message: Message): Promise<Communication | undefined> =>
    topicId ? saveMessage(medplum, topicId, message, owner) : undefined;

  await persist(userMessage);

  if (directAi) {
    const { messages: aiMessages, resources } = await getDirectAiMessages(medplum, messages, userMessage);
    const input: Parameters = {
      resourceType: 'Parameters',
      parameter: [
        { name: 'messages', valueString: JSON.stringify(aiMessages) },
        { name: 'model', valueString: model },
        { name: 'api', valueCode: 'chat' },
      ],
    };
    const response = await medplum.wrappedFetch(medplum.fhirUrl('$ai').toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+json', Accept: 'text/event-stream' },
      body: JSON.stringify(input),
    });
    if (!response.ok) {
      const outcome: OperationOutcome | undefined = await response.json().catch(() => undefined);
      if (outcome?.resourceType === 'OperationOutcome') {
        throw new OperationOutcomeError(outcome);
      }
      throw new Error(`AI request failed (${response.status})`);
    }
    const content = await readStreamingContent(response, events.onStreamChunk);
    if (!content.trim()) {
      throw new Error('The AI model returned an empty response');
    }
    const assistantMessage: Message = { role: 'assistant', content, resources };
    await persist(assistantMessage);
    return { topicId, assistantMessage, messages: [...next, assistantMessage] };
  }

  const selectedPatients = userMessage.selectedPatients ?? [];
  const toolContext: SpaceToolContext = {
    slots: new Map(),
    selectedPatients: new Set(
      selectedPatients.map((patient) => getReferenceString(patient)).filter((ref): ref is string => !!ref)
    ),
    ambiguousPatients: new Set(),
  };
  const requestContext: Message[] = [
    {
      role: 'system',
      content: `Local date: ${new Intl.DateTimeFormat('sv-SE').format(new Date())}. Timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`,
    },
  ];
  if (selectedPatients.length > 0) {
    const patientLines = selectedPatients.map((p) => {
      const displayName = 'resourceType' in p ? getDisplayString(p) : (p.display ?? 'Unknown');
      return `- ${displayName} (${getReferenceString(p)})`;
    });
    requestContext.push({
      role: 'system',
      content: `The user has pre-selected the following patient(s) for this request. Use these patient references when the request involves a patient and do not ask which patient:\n${patientLines.join('\n')}`,
    });
  }
  const messagesForBot = (): Message[] => [...messages, ...requestContext, ...next.slice(messages.length)];

  const allResourceRefs: string[] = [];
  let visualize = false;
  let content: string | undefined;
  let loopCompleted = false;

  for (let iteration = 0; iteration < MAX_AGENT_ITERATIONS; iteration++) {
    const translatorResponse = await sendToBot(medplum, fhirRequestToolsId, messagesForBot(), model, reasoningEffort);

    // No tool calls = bot is done, has final answer
    if (!translatorResponse.toolCalls || translatorResponse.toolCalls.length === 0) {
      content = translatorResponse.content;
      loopCompleted = true;
      break;
    }

    if (translatorResponse.visualize) {
      visualize = true;
    }

    const assistantMessageWithToolCalls: Message = {
      role: 'assistant',
      content: null,
      tool_calls: translatorResponse.toolCalls,
    };
    next.push(assistantMessageWithToolCalls);
    events.onProgress?.([...next]);

    const { messages: toolMessages, resourceRefs } = await executeToolCalls(
      medplum,
      translatorResponse.toolCalls,
      toolContext,
      (request) => events.onFhirRequest?.(`Step ${iteration + 1}: ${request}`)
    );
    next.push(...toolMessages);
    allResourceRefs.push(...resourceRefs);
    events.onProgress?.([...next]);

    // Saved in order, one at a time: a reload orders by creation time, and the tool_calls
    // message must precede its replies even if the loop fails midway.
    await persist(assistantMessageWithToolCalls);
    for (const toolMessage of toolMessages) {
      await persist(toolMessage);
    }

    // Reset FHIR indicator while bot thinks about next step
    events.onFhirRequest?.(undefined);
    if (toolContext.preview) {
      loopCompleted = true;
      break;
    }
  }

  // The translator bot only decides tool calls and writes little or no prose. Once a
  // conversation holds tool results, every reply (even on turns without new tool calls)
  // comes from the summary bot, which writes the answer and streams it.
  if (next.some((m) => m.role === 'tool')) {
    const result = await sendToBotStreaming(
      medplum,
      resourceSummaryBotSseId,
      messagesForBot(),
      model,
      reasoningEffort,
      events.onStreamChunk
    );
    content = result.content;
  }

  if (!loopCompleted && content) {
    content +=
      '\n\n_Note: The request reached the processing limit before fully completing. Try a more specific question or break it into smaller parts._';
  } else if (!loopCompleted) {
    content =
      'The request reached the processing limit before any results could be gathered. Try a more specific question or break it into smaller parts.';
  }

  let chart: SpacesChart | undefined = toolContext.reportChart;
  if (!chart && visualize && allResourceRefs.length > 0) {
    events.onComponentStart?.();
    const chartRefs = [...new Set(allResourceRefs)];
    const fhirData = await collectFhirData(medplum, chartRefs.slice(0, 100));
    const result = await sendToBotStreaming(
      medplum,
      componentGeneratorBotSseId,
      messagesForBot(),
      model,
      reasoningEffort,
      events.onComponentStreamChunk ?? events.onStreamChunk,
      [{ name: 'fhirData', valueString: JSON.stringify(fhirData) }]
    );
    if (result.chart && matchesChartSources(result.chart, fhirData)) {
      chart = result.chart;
    }
    if (chart && (chartRefs.length > fhirData.length || toolContext.partial)) {
      chart = { ...chart, partial: true };
    }
    if (!chart) {
      content = `${content ?? ''}\n\nNo chartable values were present in the returned records.`.trim();
    }
  }

  const uniqueRefs = allResourceRefs.length > 0 ? [...new Set(allResourceRefs)] : undefined;
  const assistantMessage: Message = {
    role: 'assistant',
    content: content || 'I received your message but was unable to generate a response. Please try again.',
    resources: uniqueRefs,
    chart,
    actionPreview: toolContext.preview,
  };

  assistantMessage.communicationId = (await persist(assistantMessage))?.id;

  return {
    topicId,
    assistantMessage,
    messages: [...next, assistantMessage],
  };
}
