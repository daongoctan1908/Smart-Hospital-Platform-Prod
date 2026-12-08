// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { WithId } from '@medplum/core';
import {
  allOk,
  badRequest,
  forbidden,
  getDisplayString,
  getExtension,
  getReferenceString,
  isDefined,
  isUUID,
  OperationOutcomeError,
  parseSearchRequest,
  serviceTypeOffersService,
} from '@medplum/core';
import type { FhirRequest, FhirResponse } from '@medplum/fhir-router';
import type {
  Appointment,
  HealthcareService,
  Practitioner,
  Resource,
  Schedule,
  ServiceRequest,
  Slot,
} from '@medplum/fhirtypes';
import { Temporal } from 'temporal-polyfill';
import { hasSmartResourceScopes } from '../../auth/utils';
import { getAuthenticatedContext } from '../../context';
import type { Interval } from '../../util/date';
import { withPath } from '../../util/withpath';
import type { Repository } from '../repo';
import { makeOperationDefinition } from './definitions';
import { SPACES_DISPATCH_URL } from './spaces-dispatch';
import { parseInputParameters } from './utils/parameters';
import {
  getSchedulingParametersGroup,
  intersectIntervals,
  normalizeIntervals,
  pairWithOverlaps,
  removeAvailability,
  resolveAvailability,
} from './utils/scheduling';

const spacesReportOperation = makeOperationDefinition(
  { scope: 'system' },
  {
    id: 'spaces-report',
    name: 'spaces-report',
    code: 'spaces-report',
    parameter: [
      { name: 'kind', use: 'in', min: 1, max: '1', type: 'code' },
      { name: 'from', use: 'in', min: 1, max: '1', type: 'date' },
      { name: 'to', use: 'in', min: 1, max: '1', type: 'date' },
      { name: 'timezone', use: 'in', min: 1, max: '1', type: 'string' },
      { name: 'practitioner', use: 'in', min: 0, max: '1', type: 'string' },
      { name: 'report', use: 'out', min: 1, max: '1', type: 'string' },
    ],
  }
);

interface Parameters {
  kind: string;
  from: string;
  to: string;
  timezone: string;
  practitioner?: string;
}

const BOOKED = new Set<Appointment['status']>(['booked', 'arrived', 'checked-in', 'fulfilled', 'noshow']);
const LAB_CODES = new Set(['lab', 'laboratory', '108252007']);
const MAX_RECORDS = 10000;

export async function spacesReportHandler(request: FhirRequest): Promise<FhirResponse> {
  const ctx = getAuthenticatedContext();
  if (
    !ctx.project.features?.includes('ai') ||
    !ctx.profile.reference?.startsWith('Practitioner/') ||
    hasSmartResourceScopes(ctx.login)
  ) {
    return [forbidden];
  }
  const input = parseInputParameters<Parameters>(spacesReportOperation, request);
  const range = reportRange(input);
  let report: object;
  switch (input.kind) {
    case 'utilization':
      report = await utilization(ctx.repo, range, input.practitioner);
      break;
    case 'laboratory':
      report = await laboratory(ctx.repo, range);
      break;
    default:
      return [badRequest('Unsupported Spaces report')];
  }
  return [
    allOk,
    {
      resourceType: 'Parameters',
      parameter: [{ name: 'report', valueString: JSON.stringify({ ...report, ...input }) }],
    },
  ];
}

function reportRange({ from, to, timezone }: Parameters): Interval {
  try {
    const first = Temporal.PlainDate.from(from);
    const last = Temporal.PlainDate.from(to);
    const days = first.until(last).days;
    if (first.toString() !== from || last.toString() !== to || !Number.isInteger(days) || days < 0 || days >= 366) {
      throw new RangeError();
    }
    return {
      start: new Date(first.toZonedDateTime(timezone).epochMilliseconds),
      end: new Date(last.add({ days: 1 }).toZonedDateTime(timezone).epochMilliseconds),
    };
  } catch {
    throw new OperationOutcomeError(badRequest('Use a valid timezone and a date range of at most 366 days'));
  }
}

async function fetchAll<T extends Resource>(repo: Repository, query: string): Promise<WithId<T>[]> {
  const resources: WithId<T>[] = [];
  await repo.processAllResources(parseSearchRequest<T>(query), async (resource) => {
    if (resources.length >= MAX_RECORDS) {
      throw new OperationOutcomeError(
        badRequest('Too many records to complete this report. Narrow the reporting period or select a practitioner.')
      );
    }
    resources.push(resource);
  });
  return resources;
}

async function utilization(repo: Repository, range: Interval, practitioner?: string): Promise<object> {
  if (practitioner !== undefined && (!practitioner.startsWith('Practitioner/') || !isUUID(practitioner.slice(13)))) {
    throw new OperationOutcomeError(badRequest('Use a Practitioner reference in the report'));
  }
  const [providers, schedules, services] = await Promise.all([
    practitioner
      ? repo.readReference<Practitioner>({ reference: practitioner }).then((provider) => [provider])
      : fetchAll<Practitioner>(repo, 'Practitioner?_count=250'),
    fetchAll<Schedule>(
      repo,
      `Schedule?active=true&_count=250${practitioner ? `&actor=${encodeURIComponent(practitioner)}` : ''}`
    ),
    fetchAll<HealthcareService>(repo, 'HealthcareService?_count=250'),
  ]);
  const byPractitioner = Map.groupBy(schedules, (schedule) => schedule.actor[0]?.reference);
  const rows = [];
  const references = new Set<string>();
  let partial = false;
  for (const provider of providers) {
    const ref = getReferenceString(provider);
    const own = byPractitioner.get(ref) ?? [];
    if (!own.length && !practitioner) {
      continue;
    }
    const appointmentQuery = new URLSearchParams({
      practitioner: ref,
      _count: '250',
      date: `lt${range.end.toISOString()}`,
      status: [...BOOKED].join(','),
    });
    const appointments = await fetchAll<Appointment>(repo, `Appointment?${appointmentQuery}`);
    const bookingSlots = new Set(appointments.flatMap(({ slot }) => slot?.map(({ reference }) => reference) ?? []));
    const available: Interval[] = [];
    for (const schedule of own) {
      const window = intersectIntervals(range, {
        start: schedule.planningHorizon?.start ? new Date(schedule.planningHorizon.start) : range.start,
        end: schedule.planningHorizon?.end ? new Date(schedule.planningHorizon.end) : range.end,
      });
      if (!window) {
        continue;
      }
      const offered = services.filter(
        (service) => service.active !== false && serviceTypeOffersService(schedule.serviceType, service)
      );
      if (schedule.actor.length !== 1 || !offered.length) {
        partial = true;
        continue;
      }
      const scheduled = withPath(schedule, getReferenceString(schedule));
      const scheduleWindows = [];
      for (const service of offered) {
        try {
          const group = await getSchedulingParametersGroup(
            repo,
            [scheduled],
            withPath(service, getReferenceString(service))
          );
          const parameters = group.get(scheduled);
          if (parameters) {
            scheduleWindows.push(...resolveAvailability(parameters, window, parameters.get('timezone')));
          }
        } catch (error) {
          if (!(error instanceof OperationOutcomeError)) {
            throw error;
          }
          partial = true;
        }
      }
      const slotQuery = new URLSearchParams({ schedule: getReferenceString(schedule), _count: '250' });
      slotQuery.append('start', `lt${window.end.toISOString()}`);
      slotQuery.append('end', `gt${window.start.toISOString()}`);
      const overrides = await fetchAll<Slot>(repo, `Slot?${slotQuery}&status=free,busy-unavailable`);
      const free = overrides.filter((slot) => slot.status === 'free').map(asInterval);
      const blocked = overrides
        .filter((slot) => slot.status === 'busy-unavailable' && !bookingSlots.has(getReferenceString(slot)))
        .map(asInterval)
        .filter(isDefined);
      const open = normalizeIntervals(
        [...scheduleWindows, ...free.filter(isDefined)]
          .map((period) => intersectIntervals(period, window))
          .filter(isDefined)
      );
      available.push(...removeAvailability(open, normalizeIntervals(blocked)));
      references.add(getReferenceString(schedule));
    }
    const booked = appointments.flatMap((appointment) => {
      const interval = asInterval(appointment);
      if (!interval || !BOOKED.has(appointment.status) || !intersectIntervals(interval, range)) {
        return [];
      }
      references.add(getReferenceString(appointment));
      return [interval];
    });
    references.add(ref);
    rows.push({ practitioner: ref, name: getDisplayString(provider), ...utilizationMinutes(available, booked) });
  }
  return { rows, partial, references: [...references].slice(0, 24) };
}

function asInterval({ start, end }: { start?: string; end?: string }): Interval | undefined {
  const first = new Date(start ?? '');
  const last = new Date(end ?? '');
  return first < last ? { start: first, end: last } : undefined;
}

export function utilizationMinutes(
  available: Interval[],
  booked: Interval[]
): {
  availableMinutes: number;
  bookedMinutes: number;
  utilizationPercent: number | null;
} {
  const normalized = normalizeIntervals(available);
  const duration = (periods: Interval[]): number =>
    periods.reduce((sum, { start, end }) => sum + (end.valueOf() - start.valueOf()) / 60000, 0);
  const availableMinutes = duration(normalized);
  const bookedMinutes = duration(
    pairWithOverlaps(normalized, normalizeIntervals(booked)).flatMap(([open, periods]) =>
      periods.map((period) => intersectIntervals(open, period)).filter(isDefined)
    )
  );
  return {
    availableMinutes,
    bookedMinutes,
    utilizationPercent: availableMinutes ? Math.round((bookedMinutes * 1000) / availableMinutes) / 10 : null,
  };
}

async function laboratory(repo: Repository, range: Interval): Promise<object> {
  const query = new URLSearchParams({ _count: '12' });
  query.append('authored', `ge${range.start.toISOString()}`);
  query.append('authored', `lt${range.end.toISOString()}`);
  const requests = (await fetchAll<ServiceRequest>(repo, `ServiceRequest?${query}`)).filter((request) =>
    request.category?.some(
      (category) =>
        LAB_CODES.has(category.text?.trim().toLowerCase() ?? '') ||
        category.coding?.some(({ code }) => LAB_CODES.has(code?.toLowerCase() ?? ''))
    )
  );
  const counts = new Map<string, number>();
  for (const request of requests) {
    const status =
      getExtension(request, SPACES_DISPATCH_URL)?.extension?.find(({ url }) => url === 'status')?.valueCode ??
      request.status;
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  return {
    total: requests.length,
    rows: [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([status, count]) => ({ status, count })),
    references: requests.slice(0, 24).map((request) => getReferenceString(request)),
  };
}
