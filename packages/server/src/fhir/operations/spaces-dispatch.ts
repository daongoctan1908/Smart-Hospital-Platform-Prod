// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { getExtension, isObject, isUUID } from '@medplum/core';
import type { Extension, ServiceRequest } from '@medplum/fhirtypes';
import { getConfig } from '../../config/loader';
import type { Repository } from '../repo';

export const SPACES_DISPATCH_URL = 'https://medplum.com/fhir/StructureDefinition/spaces-simulation-dispatch';
export type SimulationDelivery = { status: 'accepted' | 'rejected' | 'retry'; receipt?: string };

export async function sendSpacesSimulation(
  repo: Repository,
  projectId: string,
  reference: string
): Promise<SimulationDelivery> {
  const order = await repo.readReference<ServiceRequest>({ reference });
  const current = getExtension(order, SPACES_DISPATCH_URL);
  const requestId = current?.extension?.find(({ url }) => url === 'requestId')?.valueString;
  const status = current?.extension?.find(({ url }) => url === 'status')?.valueCode;
  const receipt = current?.extension?.find(({ url }) => url === 'receipt')?.valueString;
  if (status === 'accepted' || status === 'rejected') {
    return { status, receipt };
  }
  const { spacesSimulationUrl } = getConfig();
  if (
    !spacesSimulationUrl ||
    !requestId ||
    !isUUID(requestId) ||
    order.status !== 'on-hold' ||
    order.intent !== 'proposal'
  ) {
    return { status: 'retry' };
  }
  const category = order.category?.[0]?.text;
  if (category !== 'laboratory' && category !== 'referral') {
    return { status: 'retry' };
  }
  let result: SimulationDelivery;
  try {
    const response = await fetch(new URL('/simulated-requests', spacesSimulationUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId },
      body: JSON.stringify({ projectId, requestId, reference, category, description: order.code?.text }),
      signal: AbortSignal.timeout(4000),
      redirect: 'error',
    });
    if (!response.ok) {
      return { status: 'retry' };
    }
    const data: unknown = await response.json();
    if (
      !isObject(data) ||
      data.requestId !== requestId ||
      (data.status !== 'accepted' && data.status !== 'rejected') ||
      typeof data.receipt !== 'string' ||
      !isUUID(data.receipt)
    ) {
      return { status: 'retry' };
    }
    result = { status: data.status, receipt: data.receipt };
  } catch {
    return { status: 'retry' };
  }

  const delivery: Extension = {
    url: SPACES_DISPATCH_URL,
    extension: [
      { url: 'requestId', valueString: requestId },
      { url: 'status', valueCode: result.status },
      { url: 'receipt', valueString: result.receipt },
    ],
  };
  try {
    await repo.updateResource(
      { ...order, extension: [...(order.extension ?? []).filter((ext) => ext.url !== SPACES_DISPATCH_URL), delivery] },
      { ifMatch: order.meta?.versionId }
    );
  } catch {
    const latest = await repo.readReference<ServiceRequest>({ reference });
    const recorded = getExtension(latest, SPACES_DISPATCH_URL)?.extension;
    if (recorded?.find(({ url }) => url === 'receipt')?.valueString !== result.receipt) {
      return { status: 'retry' };
    }
  }
  return result;
}
