// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { isObject, isUUID } from '@medplum/core';
import type { Observation, Resource } from '@medplum/fhirtypes';
import type { SpacesChart } from '../types/spaces';

export function isSpacesChart(value: unknown): value is SpacesChart {
  return (
    isObject(value) &&
    (value.kind === 'line' || value.kind === 'bar') &&
    (value.xAxis === undefined || (value.kind === 'line' && (value.xAxis === 'date' || value.xAxis === 'age'))) &&
    isLabel(value.title) &&
    typeof value.partial === 'boolean' &&
    Array.isArray(value.series) &&
    value.series.length > 0 &&
    value.series.length <= 4 &&
    value.series.every((series) => isSeries(series, value.kind === 'line', value.xAxis === 'age'))
  );
}

function isSeries(value: unknown, timeSeries: boolean, showAge: boolean): boolean {
  return (
    isObject(value) &&
    isLabel(value.label) &&
    (value.unit === undefined || isLabel(value.unit)) &&
    Array.isArray(value.points) &&
    value.points.length > 0 &&
    value.points.length <= (timeSeries ? 120 : 30) &&
    value.points.every(
      (point: unknown) =>
        isObject(point) &&
        isLabel(point.label) &&
        (!timeSeries || Number.isFinite(Date.parse(point.label))) &&
        (!showAge || (typeof point.age === 'number' && Number.isFinite(point.age) && point.age >= 0)) &&
        typeof point.value === 'number' &&
        Number.isFinite(point.value) &&
        (point.reference === undefined ||
          (typeof point.reference === 'string' &&
            point.reference.startsWith('Observation/') &&
            isUUID(point.reference.slice(12))))
    )
  );
}

export function matchesChartSources(chart: SpacesChart, resources: Resource[]): boolean {
  if (chart.kind === 'line') {
    const observations = new Map<string, Observation>(
      resources.flatMap((resource) =>
        resource.resourceType === 'Observation' ? [[`Observation/${resource.id}`, resource] as const] : []
      )
    );
    return chart.series.every(({ unit, points }) =>
      points.every(({ label, value, reference }) => {
        const observation = reference ? observations.get(reference) : undefined;
        const quantity = observation?.valueQuantity;
        return (
          quantity?.value === value &&
          (quantity.unit ?? quantity.code) === unit &&
          Date.parse(label) === Date.parse(observation?.effectiveDateTime ?? observation?.effectivePeriod?.start ?? '')
        );
      })
    );
  }
  return chart.series.every(({ label: type, points }) =>
    points.every(
      ({ label: status, value }) =>
        value > 0 &&
        resources.filter(
          (resource) => resource.resourceType === type && 'status' in resource && resource.status === status
        ).length === value
    )
  );
}

function isLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 240;
}
