// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { MedplumClient, ProfileResource } from '@medplum/core';
import { createReference, getReferenceString } from '@medplum/core';
import type { Communication } from '@medplum/fhirtypes';
import type { Message, SpacesActionPreview } from '../types/spaces';
import { isSpacesChart } from './spaceChart';

/**
 * Creates a new conversation topic (main Communication resource)
 * @param medplum - The Medplum client instance
 * @param title - The title of the conversation
 * @param model - The AI model being used
 * @returns The created Communication resource
 */
export async function createConversationTopic(
  medplum: MedplumClient,
  title: string,
  model: string
): Promise<Communication> {
  const profile = await medplum.getProfile();
  if (!profile?.id) {
    throw new Error('Profile not found');
  }

  const topic: Communication = {
    resourceType: 'Communication',
    status: 'in-progress',
    identifier: [
      {
        system: 'http://medplum.com/ai-message',
        value: 'ai-message-topic',
      },
    ],
    sender: createReference(profile),
    topic: {
      text: title,
    },
    note: [
      {
        text: JSON.stringify({ model }),
      },
    ],
  };

  return medplum.createResource(topic);
}

/**
 * Saves a message as a Communication resource linked to the topic
 * @param medplum - The Medplum client instance
 * @param topicId - The ID of the conversation topic
 * @param message - The message to save
 * @param sender - The conversation owner for sender-scoped access policies
 * @returns The created Communication resource
 */
export async function saveMessage(
  medplum: MedplumClient,
  topicId: string,
  message: Message,
  sender?: Communication['sender']
): Promise<Communication> {
  return medplum.createResource(buildMessageCommunication(topicId, message, sender));
}

/**
 * Builds a Communication resource for a message (without saving)
 * @param topicId - The ID of the conversation topic
 * @param message - The message to convert
 * @param sender - The conversation owner for sender-scoped access policies
 * @returns The Communication resource (not saved)
 */
function buildMessageCommunication(topicId: string, message: Message, sender?: Communication['sender']): Communication {
  return {
    resourceType: 'Communication',
    status: 'completed',
    sent: new Date().toISOString(),
    ...(sender && { sender }),
    identifier: [
      {
        system: 'http://medplum.com/ai-message',
        value: 'ai-message',
      },
    ],
    partOf: [
      {
        reference: `Communication/${topicId}`,
      },
    ],
    payload: [
      {
        contentString: serializeMessage(message),
      },
    ],
  };
}

function serializeMessage(message: Message): string {
  const { communicationId: _id, ...data } = message;
  return JSON.stringify({
    ...data,
    selectedPatients: data.selectedPatients?.map((patient) =>
      'resourceType' in patient ? createReference(patient) : patient
    ),
  });
}

export async function saveActionResult(
  medplum: MedplumClient,
  message: Message,
  result: NonNullable<SpacesActionPreview['result']>
): Promise<void> {
  if (message.communicationId && message.actionPreview) {
    await medplum.patchResource('Communication', message.communicationId, [
      {
        op: 'replace',
        path: '/payload/0/contentString',
        value: serializeMessage({
          ...message,
          actionPreview: { ...message.actionPreview, result },
        }),
      },
    ]);
  }
}

/**
 * Touches a conversation topic so its meta.lastUpdated reflects the latest message
 * activity. loadRecentTopics sorts topics by -_lastUpdated, so without this a topic
 * would keep its creation-time position no matter how recently it was used.
 * @param medplum - The Medplum client instance
 * @param topicId - The ID of the conversation topic
 * @returns The updated Communication resource
 */
export async function touchConversationTopic(medplum: MedplumClient, topicId: string): Promise<Communication> {
  return medplum.patchResource('Communication', topicId, [
    { op: 'add', path: '/sent', value: new Date().toISOString() },
  ]);
}

const MESSAGE_WINDOW_SIZE = 100;

/**
 * Loads the most recent messages for a conversation topic, oldest first.
 *
 * Use sent time to preserve order after confirmations update messages. Start the window
 * with a user message so the model never receives a tool reply before its tool call.
 * @param medplum - The Medplum client instance
 * @param topicId - The ID of the conversation topic
 * @returns Array of messages in conversation order
 */
export async function loadConversationMessages(medplum: MedplumClient, topicId: string): Promise<Message[]> {
  const communications = await medplum.searchResources('Communication', {
    'part-of': `Communication/${topicId}`,
    _sort: '-_lastUpdated',
    _count: String(MESSAGE_WINDOW_SIZE),
  });

  const byCreation = (a: Communication, b: Communication): number =>
    (a.sent ?? a.meta?.lastUpdated ?? '').localeCompare(b.sent ?? b.meta?.lastUpdated ?? '');

  const messages: Message[] = [];

  for (const comm of [...communications].sort(byCreation)) {
    if (comm.payload?.[0]?.contentString) {
      try {
        const data = JSON.parse(comm.payload[0].contentString);
        messages.push({
          role: data.role,
          content: data.content,
          tool_calls: data.tool_calls,
          tool_call_id: data.tool_call_id,
          resources: data.resources,
          componentCode: data.componentCode,
          chart: isSpacesChart(data.chart) ? data.chart : undefined,
          selectedPatients: data.selectedPatients,
          actionPreview: data.actionPreview,
          communicationId: comm.id,
        });
      } catch (error) {
        if (error instanceof Error) {
          throw new Error(`Failed to parse message: ${error.message}`);
        }
        throw new Error(`Failed to parse message: ${String(error)}`);
      }
    }
  }

  const firstUserIndex = messages.findIndex((m) => m.role === 'user');
  if (firstUserIndex === -1) {
    return [];
  }
  return messages.slice(firstUserIndex);
}

/**
 * Loads recent conversation topics
 * @param medplum - The Medplum client instance
 * @param limit - Maximum number of topics to return
 * @returns Array of conversation topic Communications
 */
export async function loadRecentTopics(medplum: MedplumClient, limit = 10): Promise<Communication[]> {
  const profile = await medplum.getProfile();
  return medplum.searchResources('Communication', {
    identifier: 'http://medplum.com/ai-message|ai-message-topic',
    sender: getReferenceString(profile as ProfileResource),
    _sort: '-_lastUpdated',
    _count: String(limit),
  });
}
