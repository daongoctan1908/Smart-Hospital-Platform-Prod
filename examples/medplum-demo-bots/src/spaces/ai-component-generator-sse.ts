// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { BotEvent, MedplumClient } from '@medplum/core';
import type { Parameters, Resource } from '@medplum/fhirtypes';
import { buildChart } from './chart-data';
import { callAi, CHART, getAiInput, parameter, parameters, sendEventStream } from './shared';

const INSTRUCTIONS = `Choose the chart that matches the latest question and the available chart options. Reply with exactly line for observation trends or bar for counts by status. Never generate code or chart values.`;

export async function handler(medplum: MedplumClient, event: BotEvent<Parameters>): Promise<Parameters | undefined> {
  const generateChart = async (): Promise<ReturnType<typeof buildChart>> => {
    const fhirData: unknown = JSON.parse(parameter(event.input, 'fhirData') ?? 'null');
    if (!Array.isArray(fhirData) || fhirData.length > 100) {
      throw new Error('Spaces expects up to 100 records to chart');
    }
    const line = buildChart(fhirData as Resource[], 'line');
    const bar = buildChart(fhirData as Resource[], 'bar');
    const options = [line?.kind, bar?.kind].filter(Boolean);
    if (options.length === 0) {
      return undefined;
    }
    const input = await getAiInput(
      medplum,
      event,
      CHART,
      `${INSTRUCTIONS}\nAvailable chart options: ${options.join(', ')}.`
    );
    input.parameter?.push({ name: 'api', valueCode: 'responses' });
    const result = await callAi(medplum, input);
    return parameter(result, 'content')?.trim().toLowerCase() === 'bar' ? (bar ?? line) : (line ?? bar);
  };
  if (!event.responseStream) {
    return parameters({ name: 'chart', valueString: JSON.stringify((await generateChart()) ?? null) });
  }
  await sendEventStream(event.responseStream, async (send) => {
    send({ chart: (await generateChart()) ?? null });
  });
  return undefined;
}
