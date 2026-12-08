// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { Observation, Resource } from '@medplum/fhirtypes';

interface ChartPoint {
  label: string;
  value: number;
  reference?: string;
}

interface ChartSeries {
  label: string;
  unit?: string;
  points: ChartPoint[];
}

export interface SpacesChart {
  kind: 'line' | 'bar';
  title: string;
  series: ChartSeries[];
  partial: boolean;
}

const OPERATIONS_TYPES = new Set(['Appointment', 'Encounter', 'ServiceRequest', 'Task']);
const MAX_SERIES = 4;
const MAX_POINTS = 30;

export function buildChart(resources: Resource[], kind: SpacesChart['kind']): SpacesChart | undefined {
  const unique = [...new Map(resources.filter((r) => r.id).map((r) => [`${r.resourceType}/${r.id}`, r])).values()];
  const observations = unique.filter((r): r is Observation => r.resourceType === 'Observation');
  if (kind === 'line') {
    return observationChart(observations);
  }
  const byType = new Map<string, Map<string, number>>();
  for (const resource of unique) {
    if (OPERATIONS_TYPES.has(resource.resourceType) && 'status' in resource && typeof resource.status === 'string') {
      const counts = byType.get(resource.resourceType) ?? new Map<string, number>();
      counts.set(resource.status, (counts.get(resource.status) ?? 0) + 1);
      byType.set(resource.resourceType, counts);
    }
  }
  if (byType.size === 0) {
    return undefined;
  }
  return {
    kind: 'bar',
    title: 'Records by status',
    series: [...byType].map(([label, counts]) => ({
      label,
      points: [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([label, value]) => ({ label, value })),
    })),
    partial: false,
  };
}

function observationChart(observations: Observation[]): SpacesChart | undefined {
  const byMeasure = new Map<string, ChartSeries>();
  let partial = false;
  for (const observation of observations) {
    const timestamp = observation.effectiveDateTime ?? observation.effectivePeriod?.start;
    const quantity = observation.valueQuantity;
    const value = quantity?.value;
    const subject = observation.subject?.reference;
    const coding = observation.code.coding?.[0];
    const measure = observation.code.text ?? coding?.display ?? coding?.code;
    if (
      !timestamp ||
      !Number.isFinite(Date.parse(timestamp)) ||
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      !subject ||
      !measure ||
      quantity?.comparator
    ) {
      partial = true;
      continue;
    }
    const unit = quantity?.unit ?? quantity?.code;
    const key = JSON.stringify([subject, coding?.system, coding?.code ?? measure, quantity?.system, unit]);
    const series = byMeasure.get(key) ?? { label: `${measure} (${subject})`, unit, points: [] };
    series.points.push({ label: new Date(timestamp).toISOString(), value, reference: `Observation/${observation.id}` });
    byMeasure.set(key, series);
  }
  if (byMeasure.size === 0) {
    return undefined;
  }
  const series = [...byMeasure.values()].slice(0, MAX_SERIES);
  for (const item of series) {
    item.points.sort((a, b) => a.label.localeCompare(b.label));
    if (item.points.length > MAX_POINTS) {
      item.points = item.points.slice(-MAX_POINTS);
      partial = true;
    }
  }
  return { kind: 'line', title: 'Observation trends', series, partial: partial || byMeasure.size > MAX_SERIES };
}
