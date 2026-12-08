// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { MedplumClient } from '@medplum/core';
import type { Mock } from 'vitest';
import type { SpaceToolContext } from './spaceTools';
import { runSpaceTool } from './spaceTools';

function setup(): {
  mocks: { get: Mock; post: Mock; searchResources: Mock; searchResourcePages: Mock };
  medplum: MedplumClient;
  context: SpaceToolContext;
} {
  const medplum = {
    get: vi.fn(),
    post: vi.fn(),
    searchResources: vi.fn(),
    searchResourcePages: vi.fn(),
    fhirUrl: vi.fn((operation: string) => new URL(`http://localhost/fhir/R4/${operation}`)),
  };
  const context: SpaceToolContext = { slots: new Map(), selectedPatients: new Set(), ambiguousPatients: new Set() };
  return { mocks: medplum, medplum: medplum as unknown as MedplumClient, context };
}

test('rejects raw FHIR destinations and never exposes confirmation as a model tool', async () => {
  const { medplum, mocks, context } = setup();
  await expect(runSpaceTool(medplum, 'fhir_request', { method: 'POST', path: 'Patient' }, context)).rejects.toThrow(
    'Unsupported'
  );
  await expect(runSpaceTool(medplum, 'search_records', { type: 'Patient/$everything' }, context)).rejects.toThrow(
    'Unsupported'
  );
  await expect(runSpaceTool(medplum, 'confirm', { token: 'untrusted' }, context)).rejects.toThrow('Unsupported');
  expect(mocks.post).not.toHaveBeenCalled();
  expect(mocks.get).not.toHaveBeenCalled();
});

test('normalizes an unprefixed patient ID only within the patient tool contract', async () => {
  const { medplum, mocks, context } = setup();
  const id = '1d30ef75-27d8-4663-8036-9423403379d6';
  mocks.searchResources.mockResolvedValue([{ resourceType: 'Patient', id }]);
  mocks.post.mockResolvedValue({
    parameter: [{ name: 'preview', valueString: '{"kind":"task","token":"server-only-result"}' }],
  });
  await runSpaceTool(medplum, 'find_patient', { name: 'Phạm Kiểm Thử', birthDate: '1985-03-01' }, context);
  const result = await runSpaceTool(medplum, 'preview_task', { patient: id, description: 'Call' }, context);
  const [url, body] = mocks.post.mock.calls[0];
  expect(url.pathname).toBe('/fhir/R4/$spaces-preview');
  expect(JSON.parse(body.action).patient).toBe(`Patient/${id}`);
  expect(JSON.stringify(result)).not.toContain('server-only-result');
});

test('blocks patient data lookups when the translator chooses from ambiguous candidates', async () => {
  const { medplum, mocks, context } = setup();
  const primary = '1d30ef75-27d8-4663-8036-9423403379d6';
  const secondary = 'e21dedc0-8a1e-4bb2-b98f-38a2b1f685cc';
  mocks.searchResources.mockResolvedValue([
    { resourceType: 'Patient', id: primary },
    { resourceType: 'Patient', id: secondary },
  ]);
  const matches = await runSpaceTool(medplum, 'find_patient', { name: 'Phạm Kiểm Thử' }, context);
  expect(matches.data).toMatchObject({ status: 'ask-user-to-select' });
  await expect(
    runSpaceTool(medplum, 'search_records', { type: 'Observation', patient: `Patient/${primary}` }, context)
  ).rejects.toThrow('Select the patient');
  expect(mocks.get).not.toHaveBeenCalled();
});

test('filters booked appointments by the requested practitioner and date range', async () => {
  const { medplum, mocks, context } = setup();
  const id = '1d30ef75-27d8-4663-8036-9423403379d6';
  mocks.searchResourcePages.mockImplementation(async function* () {
    yield [
      {
        resourceType: 'Practitioner',
        id: 'e21dedc0-8a1e-4bb2-b98f-38a2b1f685cc',
        name: [{ text: 'Bác sĩ Kiểm Thử Nhóm' }],
      },
    ];
    yield [{ resourceType: 'Practitioner', id, name: [{ text: 'Bác sĩ Kiểm Thử' }] }];
  });
  mocks.get.mockResolvedValue({ resourceType: 'Bundle', total: 0 });
  await runSpaceTool(
    medplum,
    'search_records',
    {
      type: 'Appointment',
      practitioner: 'Bác sĩ Kiểm Thử',
      status: 'booked',
      from: '2026-12-01',
      to: '2026-12-08',
    },
    context
  );
  const search = new URL(mocks.get.mock.calls[0][0]);
  expect(mocks.searchResourcePages).toHaveBeenCalledWith('Practitioner', { name: 'Bác sĩ Kiểm Thử', _count: '100' });
  expect(search.pathname).toBe('/fhir/R4/Appointment');
  expect(search.searchParams.get('practitioner')).toBe(`Practitioner/${id}`);
  expect(search.searchParams.get('status')).toBe('booked');
  expect(search.searchParams.getAll('date')).toEqual([
    `ge${new Date('2026-12-01T00:00:00').toISOString()}`,
    `lt${new Date('2026-12-09T00:00:00').toISOString()}`,
  ]);
});

test('plots growth across pages against patient age with exact observation values and sources', async () => {
  const { context } = setup();
  const patientId = '1d30ef75-27d8-4663-8036-9423403379d6';
  const firstId = '45701636-0a53-4be7-a68b-97f7a452ff1f';
  const lastId = '4a01f86f-592f-49c1-bc1a-435ebdc32eba';
  function height(id: string, effectiveDateTime: string, value: number): object {
    return {
      resourceType: 'Observation',
      id,
      status: 'final',
      effectiveDateTime,
      code: { coding: [{ system: 'http://loinc.org', code: '8302-2', display: 'Chiều cao' }] },
      valueQuantity: { value, unit: 'cm' },
    };
  }
  const medplum = {
    readResource: vi.fn().mockResolvedValue({ resourceType: 'Patient', id: patientId, birthDate: '2024-01-10' }),
    searchResourcePages: vi.fn().mockImplementation(async function* () {
      yield [height(firstId, '2024-01-10T00:00:00.000Z', 51)];
      yield [height(lastId, '2025-01-10T00:00:00.000Z', 76)];
    }),
  };
  const result = await runSpaceTool(
    medplum as unknown as MedplumClient,
    'plot_observations',
    {
      patient: `Patient/${patientId}`,
      kind: 'growth',
      code: 'height',
      from: '2024-01-10',
      to: '2025-01-10',
    },
    context
  );
  const query = medplum.searchResourcePages.mock.calls[0][1];
  expect(query.get('code')).toBe('http://loinc.org|8302-2');
  expect(result.data).toMatchObject({ matched: 2, plotted: 2, partial: false });
  expect(context.reportChart).toMatchObject({
    kind: 'line',
    xAxis: 'age',
    series: [
      {
        unit: 'cm',
        points: [
          { age: 0, value: 51, reference: `Observation/${firstId}` },
          { age: expect.closeTo(12, 1), value: 76, reference: `Observation/${lastId}` },
        ],
      },
    ],
  });
});
