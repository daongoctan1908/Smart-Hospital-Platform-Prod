// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { BotEvent, BotResponseStream, MedplumClient } from '@medplum/core';
import type { Parameters, ParametersParameter, Project } from '@medplum/fhirtypes';
import { transferableAbortController } from 'node:util';

export const BOT_IDENTIFIER_SYSTEM = 'https://www.medplum.com/bots';
export const PROMPT_IDENTIFIER_SYSTEM = 'http://medplum.com/ai-spaces';
export const TRANSLATOR = 'ai-fhir-request-tools';
export const SUMMARY = 'ai-resource-summary-sse';
export const CHART = 'ai-component-generator-sse';

export function parameter(input: Parameters, name: string): string | undefined {
  return input.parameter?.find((p) => p.name === name)?.valueString;
}

export function parameters(...parameter: ParametersParameter[]): Parameters {
  return { resourceType: 'Parameters', parameter };
}

export async function getPrompt(
  medplum: MedplumClient,
  identifier: string
): Promise<{ systemPrompt: string; context?: string }> {
  const { project } = await medplum.get<{ project: Project }>('auth/me');
  const prompts = await medplum.searchResources('Communication', {
    identifier: `${PROMPT_IDENTIFIER_SYSTEM}|${identifier}`,
    _sort: '-_lastUpdated',
    _count: '20',
  });
  const prompt = prompts.find((candidate) => candidate.meta?.project === project.id);
  const systemPrompt = prompt?.payload?.[0]?.contentString?.trim();
  const context = prompt?.payload?.[1]?.contentString?.trim();
  if (!systemPrompt || (identifier === TRANSLATOR && !context)) {
    throw new Error(`Spaces prompt is missing or incomplete: ${identifier}`);
  }
  return { systemPrompt, context };
}

export async function getAiInput(
  medplum: MedplumClient,
  event: BotEvent<Parameters>,
  identifier: string,
  instructions: string
): Promise<Parameters> {
  const { systemPrompt, context } = await getPrompt(medplum, identifier);
  const messages: unknown = JSON.parse(parameter(event.input, 'messages') ?? 'null');
  const model = parameter(event.input, 'model');
  if (!Array.isArray(messages) || !model) {
    throw new Error('Spaces expects messages and a model');
  }
  const systemMessage = [
    instructions,
    systemPrompt,
    context?.replaceAll('{{ref}}', event.requester?.reference ?? 'unknown'),
  ]
    .filter(Boolean)
    .join('\n\n');
  return parameters(
    { name: 'messages', valueString: JSON.stringify([{ role: 'system', content: systemMessage }, ...messages]) },
    { name: 'model', valueString: model },
    { name: 'reasoning_effort', valueString: parameter(event.input, 'reasoning_effort') ?? 'low' }
  );
}

export async function callAi(medplum: MedplumClient, input: Parameters): Promise<Parameters> {
  return medplum.post<Parameters>(medplum.fhirUrl('$ai'), input);
}

export async function sendEventStream(
  stream: BotResponseStream,
  run: (send: (frame: { content: string } | { chart: unknown }) => void, signal: AbortSignal) => Promise<void>
): Promise<void> {
  const controller = transferableAbortController();
  const disconnect = (): void => controller.abort();
  stream.once('close', disconnect);
  const send = (frame: unknown): void => {
    if (!controller.signal.aborted) {
      stream.write(`data: ${JSON.stringify(frame)}\n\n`);
    }
  };
  try {
    stream.startStreaming(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' });
    await run(send, controller.signal);
  } catch (error) {
    send({ error: error instanceof Error ? error.message : 'Spaces could not complete this response' });
  } finally {
    if (!controller.signal.aborted) {
      stream.write('data: [DONE]\n\n');
    }
    stream.removeListener('close', disconnect);
  }
}

export async function streamAi(
  medplum: MedplumClient,
  input: Parameters,
  onContent: (content: string) => void,
  signal: AbortSignal
): Promise<void> {
  const response = await medplum.wrappedFetch(medplum.fhirUrl('$ai').toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/fhir+json', Accept: 'text/event-stream' },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok || !response.body) {
    throw new Error(`Spaces model request failed (${response.status})`);
  }

  const decoder = new TextDecoder();
  let buffer = '';
  // The Bot VM provides node-fetch, whose body is a Node readable stream.
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    const lines = (buffer + decoder.decode(chunk, { stream: true })).split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) {
        continue;
      }
      const data = line.slice(5).trim();
      if (data === '[DONE]') {
        return;
      }
      const frame: { content?: unknown; error?: unknown } = JSON.parse(data);
      if (typeof frame.error === 'string') {
        throw new Error('Spaces model request failed while streaming');
      }
      if (typeof frame.content === 'string') {
        onContent(frame.content);
      }
    }
  }
  throw new Error('Spaces model stream closed before completion');
}
