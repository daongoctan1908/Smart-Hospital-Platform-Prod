// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { Observation } from '@medplum/fhirtypes';
import { buildChart } from './chart-data';

test('separates incompatible series and keeps the dates, values and units from the records', () => {
  const first: Observation = {
    resourceType: 'Observation',
    id: 'a',
    status: 'final',
    subject: { reference: 'Patient/example' },
    code: { text: 'Lab' },
    effectiveDateTime: '2026-06-03T10:00:00+07:00',
    valueQuantity: { value: 1.2, unit: 'mg/dL' },
  };
  const result = buildChart(
    [
      first,
      {
        ...first,
        id: 'b',
        effectiveDateTime: '2026-06-01T10:00:00+07:00',
        valueQuantity: { value: 0.9, unit: 'mg/dL' },
      },
      { ...first, id: 'c', valueQuantity: { value: 2, unit: 'µmol/L' } },
      { ...first, id: 'd', valueQuantity: undefined },
    ],
    'line'
  );
  expect(result).toMatchObject({
    partial: true,
    series: [
      { unit: 'mg/dL', points: [{ label: '2026-06-01T03:00:00.000Z', value: 0.9 }, { value: 1.2 }] },
      { unit: 'µmol/L', points: [{ value: 2 }] },
    ],
  });
});

test('counts each operational record once and omits an empty chart', () => {
  const task = { resourceType: 'Task', id: 'a', status: 'requested', intent: 'order' } as const;
  expect(buildChart([], 'line')).toBeUndefined();
  expect(buildChart([task, task, { ...task, id: 'b', status: 'completed' }], 'bar')?.series).toEqual([
    {
      label: 'Task',
      points: [
        { label: 'completed', value: 1 },
        { label: 'requested', value: 1 },
      ],
    },
  ]);
});
