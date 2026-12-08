// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { MedplumClient } from '@medplum/core';
import {
  formatHumanName,
  getDisplayString,
  getReferenceString,
  hasSchedulingParameters,
  isObject,
  isUUID,
  serviceTypeOffersService,
} from '@medplum/core';
import type { Appointment, Bundle, Parameters, Resource } from '@medplum/fhirtypes';
import type { SpacesActionPreview, SpacesChart } from '../types/spaces';

interface AvailableTime {
  schedule: string;
  service: string;
  start: string;
  end: string;
}

export interface SpaceToolContext {
  slots: Map<string, AvailableTime>;
  selectedPatients: Set<string>;
  ambiguousPatients: Set<string>;
  preview?: SpacesActionPreview;
  reportChart?: SpacesChart;
  partial?: boolean;
}

interface ToolResult {
  data: unknown;
  refs?: string[];
}

const GROWTH_CODES = new Map([
  ['height', ['8302-2']],
  ['weight', ['29463-7', '3141-9']],
  ['head-circumference', ['8287-5', '9843-4']],
]);

const MAX_RESULTS = 12;
const CLINICAL_TYPES = new Set([
  'Observation',
  'Condition',
  'AllergyIntolerance',
  'MedicationRequest',
  'DiagnosticReport',
]);
const SEARCH_TYPES = [
  ...CLINICAL_TYPES,
  'Patient',
  'Practitioner',
  'Location',
  'Encounter',
  'Appointment',
  'Schedule',
  'Task',
  'ServiceRequest',
] as const;
const DATE_PARAMETERS: Record<string, string> = {
  Appointment: 'date',
  Encounter: 'date',
  Observation: 'date',
  DiagnosticReport: 'date',
  Condition: 'onset-date',
  MedicationRequest: 'authoredon',
  ServiceRequest: 'authored',
  Task: 'authored-on',
};

function text(input: unknown, max = 100): string | undefined {
  return typeof input === 'string' && input.trim() && input.length <= max ? input.trim() : undefined;
}

function requiredText(input: unknown, max?: number): string {
  const value = text(input, max);
  if (!value) {
    throw new Error('The tool is missing a required value');
  }
  return value;
}

function reference(value: unknown, type: string): value is string {
  return typeof value === 'string' && value.startsWith(`${type}/`) && isUUID(value.slice(type.length + 1));
}

function date(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return undefined;
  }
  const instant = Date.parse(value);
  return Number.isFinite(instant) && new Date(instant).toISOString().startsWith(value) ? value : undefined;
}

function summarize(records: Resource[]): ToolResult {
  return {
    data: { records, mayHaveMore: records.length === MAX_RESULTS },
    refs: records.flatMap((record) => (record.id ? [getReferenceString(record) as string] : [])),
  };
}

async function findPatients(
  medplum: MedplumClient,
  args: Record<string, unknown>,
  context: SpaceToolContext
): Promise<ToolResult> {
  const name = text(args.name);
  const identifier = text(args.identifier);
  const birthDate = date(args.birthDate);
  if (!name && !identifier && !birthDate) {
    throw new Error('Provide a patient name, birth date, or identifier');
  }
  const patients = await medplum.searchResources('Patient', {
    ...(name && { name }),
    ...(identifier && { identifier }),
    ...(birthDate && { birthdate: birthDate }),
    _count: String(MAX_RESULTS),
  });
  const candidates = patients.map((patient) => ({
    resourceType: patient.resourceType,
    id: patient.id,
    reference: getReferenceString(patient),
    name: patient.name,
    birthDate: patient.birthDate,
  }));
  let status = 'no-match';
  if (patients.length === 1) {
    context.selectedPatients.add(getReferenceString(patients[0]));
    status = 'matched';
  } else if (patients.length > 1) {
    for (const patient of patients) {
      context.ambiguousPatients.add(getReferenceString(patient));
    }
    status = 'ask-user-to-select';
  }
  return {
    ...summarize(candidates),
    data: { candidates, status },
  };
}

function patientContext(value: unknown, context: SpaceToolContext, requireSelected: boolean): string {
  const patient = typeof value === 'string' && isUUID(value) ? `Patient/${value}` : value;
  if (
    !reference(patient, 'Patient') ||
    (requireSelected && !context.selectedPatients.has(patient)) ||
    (context.ambiguousPatients.has(patient) && !context.selectedPatients.has(patient))
  ) {
    throw new Error('Select the patient or refine the patient search before continuing');
  }
  return patient;
}

async function searchRecords(
  medplum: MedplumClient,
  args: Record<string, unknown>,
  context: SpaceToolContext
): Promise<ToolResult> {
  const type = requiredText(args.type);
  if (!SEARCH_TYPES.includes(type)) {
    throw new Error('Unsupported record type');
  }
  const query = new URLSearchParams({ _count: String(MAX_RESULTS) });
  if (args.patient !== undefined || CLINICAL_TYPES.has(type)) {
    if (type === 'Patient' || type === 'Practitioner' || type === 'Location' || type === 'Schedule') {
      throw new Error('This record type does not support a patient filter');
    }
    query.set('patient', patientContext(args.patient, context, false));
  }
  if (args.practitioner !== undefined) {
    if (type !== 'Appointment' && type !== 'Schedule') {
      throw new Error('The practitioner filter is available for appointments and schedules');
    }
    const parameter = type === 'Appointment' ? 'practitioner' : 'actor';
    query.set(parameter, await resolvePractitioner(medplum, args.practitioner));
  }
  const name = text(args.name);
  const status = text(args.status, 40);
  const code = text(args.code);
  if (name && ['Patient', 'Practitioner', 'Location'].includes(type)) {
    query.set('name', name);
  }
  if (
    status &&
    [
      'Appointment',
      'Encounter',
      'Observation',
      'DiagnosticReport',
      'Task',
      'MedicationRequest',
      'ServiceRequest',
    ].includes(type)
  ) {
    query.set('status', status);
  }
  if (code && ['Observation', 'Condition', 'DiagnosticReport', 'AllergyIntolerance', 'ServiceRequest'].includes(type)) {
    query.set('code', code);
  }
  for (const [field, comparator] of [
    ['from', 'ge'],
    ['to', 'le'],
  ] as const) {
    if (args[field] !== undefined) {
      const bound = date(args[field]);
      if (!bound || !DATE_PARAMETERS[type]) {
        throw new Error('The requested date filter is not supported');
      }
      if (type === 'Appointment') {
        const midnight = new Date(`${bound}T00:00:00`);
        if (field === 'to') {
          midnight.setDate(midnight.getDate() + 1);
        }
        query.append('date', (field === 'to' ? 'lt' : 'ge') + midnight.toISOString());
      } else {
        query.append(DATE_PARAMETERS[type], comparator + bound);
      }
    }
  }
  const bundle = await medplum.get<Bundle>(medplum.fhirUrl(type) + '?' + query);
  const resources = (bundle.entry ?? []).flatMap(({ resource }) => (resource?.resourceType === type ? [resource] : []));
  if ((bundle.total ?? 0) > resources.length || resources.length === MAX_RESULTS) {
    context.partial = true;
  }
  return {
    ...summarize(resources),
    data: { records: resources, total: bundle.total, mayHaveMore: resources.length === MAX_RESULTS },
  };
}

async function resolvePractitioner(medplum: MedplumClient, input: unknown): Promise<string> {
  const practitioner = requiredText(input);
  if (reference(practitioner, 'Practitioner')) {
    return practitioner;
  }
  const matches: string[] = [];
  const exact: string[] = [];
  const collator = new Intl.Collator('vi', { sensitivity: 'accent' });
  for await (const page of medplum.searchResourcePages('Practitioner', { name: practitioner, _count: '100' })) {
    for (const provider of page) {
      const ref = getReferenceString(provider);
      matches.push(ref);
      if (
        provider.name?.some((name) => collator.compare((name.text || formatHumanName(name)).trim(), practitioner) === 0)
      ) {
        exact.push(ref);
      }
    }
  }
  const preferred = exact.length ? exact : matches;
  if (preferred.length !== 1) {
    throw new Error('Specify a practitioner name that matches exactly one accessible practitioner');
  }
  return preferred[0];
}

async function runReport(
  medplum: MedplumClient,
  args: Record<string, unknown>,
  context: SpaceToolContext
): Promise<ToolResult> {
  const { kind } = args;
  const from = date(args.from);
  const to = date(args.to);
  if ((kind !== 'utilization' && kind !== 'laboratory') || !from || !to) {
    throw new Error('Select a report and valid start and end dates');
  }
  const practitioner =
    kind === 'utilization' && args.practitioner !== undefined
      ? await resolvePractitioner(medplum, args.practitioner)
      : undefined;
  const response = await medplum.post<Parameters>(medplum.fhirUrl('$spaces-report'), {
    kind,
    from,
    to,
    timezone: text(args.timezone) ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(practitioner && { practitioner }),
  });
  const value = response.parameter?.find((parameter) => parameter.name === 'report')?.valueString;
  if (!value) {
    throw new Error('No report was returned');
  }
  const report: {
    rows: { name?: string; status?: string; count?: number; utilizationPercent?: number | null }[];
    partial?: boolean;
    references: string[];
  } = JSON.parse(value);
  const points = report.rows.flatMap((row) => {
    const label = kind === 'utilization' ? row.name : row.status;
    const value = kind === 'utilization' ? row.utilizationPercent : row.count;
    return label && typeof value === 'number' ? [{ label, value }] : [];
  });
  if (points.length) {
    const label = kind === 'utilization' ? 'Tỷ lệ sử dụng lịch' : 'Số yêu cầu xét nghiệm';
    context.reportChart = {
      kind: 'bar',
      title: `${label} (${from} – ${to})`,
      partial: !!report.partial || points.length > 30,
      series: [{ label, ...(kind === 'utilization' && { unit: '%' }), points: points.slice(0, 30) }],
    };
  }
  return { data: report, refs: report.references };
}

async function plotObservations(
  medplum: MedplumClient,
  args: Record<string, unknown>,
  context: SpaceToolContext
): Promise<ToolResult> {
  const patient = patientContext(args.patient, context, false);
  const growth = args.kind === 'growth';
  const code = text(args.code);
  const from = date(args.from);
  const to = date(args.to);
  if (
    (!growth && (args.kind !== 'trend' || !code)) ||
    (args.from !== undefined && !from) ||
    (args.to !== undefined && !to) ||
    (from && to && from > to)
  ) {
    throw new Error('Provide a growth or trend request with a valid code and dates');
  }
  const birthDate = growth ? (await medplum.readResource('Patient', patient.slice(8))).birthDate : undefined;
  if (growth && !date(birthDate)) {
    throw new Error('The patient needs a complete birth date to plot growth');
  }
  const growthCodes = code
    ? GROWTH_CODES.get(code.toLowerCase().replace(/\s+/g, '-'))
    : [...GROWTH_CODES.values()].flat();
  const query = new URLSearchParams({
    patient,
    code: growth && growthCodes ? growthCodes.map((value) => `http://loinc.org|${value}`).join(',') : (code ?? ''),
    _count: '100',
    _sort: 'date',
  });
  if (from) {
    query.append('date', `ge${from}`);
  }
  if (to) {
    query.append('date', `le${to}`);
  }
  const series = new Map<string, SpacesChart['series'][number]>();
  let matched = 0;
  let plotted = 0;
  let partial = false;
  for await (const page of medplum.searchResourcePages('Observation', query)) {
    for (const observation of page) {
      matched++;
      const label = observation.effectiveDateTime ?? observation.effectivePeriod?.start;
      const time = Date.parse(label ?? '');
      const quantity = observation.valueQuantity;
      const value = quantity?.value;
      const coding = observation.code.coding?.[0];
      const age = growth && birthDate ? (time - Date.parse(birthDate)) / 2629746000 : undefined;
      if (
        !label ||
        !Number.isFinite(time) ||
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        quantity?.comparator ||
        (age !== undefined && age < 0)
      ) {
        partial = true;
        continue;
      }
      const unit = quantity?.unit ?? quantity?.code;
      const name = observation.code.text ?? coding?.display ?? coding?.code ?? 'Chỉ số';
      const key = JSON.stringify([coding?.system, coding?.code ?? name, quantity?.system, unit]);
      const existing = series.get(key);
      if ((!existing && series.size >= 4) || (existing && existing.points.length >= 120)) {
        partial = true;
        continue;
      }
      const group = existing ?? { label: name, unit, points: [] };
      group.points.push({ label, value, age, reference: getReferenceString(observation) });
      series.set(key, group);
      plotted++;
    }
    if (matched >= 5000) {
      partial = true;
      break;
    }
  }
  const refs = [...series.values()].flatMap(({ points }) =>
    points.slice(-6).map(({ reference }) => reference as string)
  );
  if (series.size) {
    context.reportChart = {
      kind: 'line',
      title: growth ? 'Tăng trưởng theo tuổi của bệnh nhân' : 'Xu hướng chỉ số',
      xAxis: growth ? 'age' : 'date',
      partial,
      series: [...series.values()],
    };
  }
  return {
    data: {
      patient,
      matched,
      plotted,
      partial,
      from,
      to,
      measures: [...series.values()].map(({ label, unit, points }) => ({
        label,
        unit,
        first: points[0],
        last: points.at(-1),
      })),
    },
    refs,
  };
}

async function findAppointments(
  medplum: MedplumClient,
  args: Record<string, unknown>,
  context: SpaceToolContext
): Promise<ToolResult> {
  const from = date(args.from);
  const to = date(args.to);
  if (!from || !to || to < from || Date.parse(to) - Date.parse(from) > 13 * 86_400_000) {
    throw new Error('Search for availability over at most fourteen days');
  }
  const practitionerArg = text(args.practitioner);
  const locationArg = text(args.location);
  const clinicians =
    practitionerArg && !reference(practitionerArg, 'Practitioner')
      ? await medplum.searchResources('Practitioner', { name: practitionerArg, _count: '5' })
      : [];
  const facilities =
    locationArg && !reference(locationArg, 'Location')
      ? await medplum.searchResources('Location', { name: locationArg, _count: '5' })
      : [];
  if (clinicians.length > 1 || facilities.length > 1) {
    return {
      data: {
        status: 'ask-user-to-select',
        clinicians: clinicians.map(createLabel),
        facilities: facilities.map(createLabel),
      },
    };
  }
  const clinician = reference(practitionerArg, 'Practitioner')
    ? practitionerArg
    : clinicians[0] && getReferenceString(clinicians[0]);
  const location = reference(locationArg, 'Location')
    ? locationArg
    : facilities[0] && getReferenceString(facilities[0]);
  if ((practitionerArg && !clinician) || (locationArg && !location)) {
    return { data: { status: 'no-match', times: [] } };
  }
  const serviceName = text(args.service);
  const [schedules, services] = await Promise.all([
    medplum.searchResources('Schedule', { active: 'true', ...(clinician && { actor: clinician }), _count: '6' }),
    medplum.searchResources('HealthcareService', {
      active: 'true',
      ...(location && { location }),
      ...(serviceName && { name: serviceName }),
      _count: '6',
    }),
  ]);

  const start = new Date(Math.max(Date.now(), new Date(`${from}T00:00:00`).getTime()));
  const end = new Date(`${to}T00:00:00`);
  end.setDate(end.getDate() + 1);
  const candidates = schedules.flatMap((schedule) =>
    services.flatMap((service) =>
      hasSchedulingParameters(service) && serviceTypeOffersService(schedule.serviceType, service)
        ? [{ schedule, service }]
        : []
    )
  );
  const times = [];
  for (const { schedule, service } of candidates.slice(0, 6)) {
    if (start >= end || times.length >= MAX_RESULTS) {
      break;
    }
    const url = medplum.fhirUrl('Appointment', '$find');
    url.search = new URLSearchParams({
      start: start.toISOString(),
      end: end.toISOString(),
      schedule: getReferenceString(schedule),
      'service-type-reference': getReferenceString(service),
      _count: String(MAX_RESULTS - times.length),
    }).toString();
    const bundle = await medplum.get<Bundle<Appointment>>(url);
    for (const { resource: appointment } of bundle.entry ?? []) {
      if (!appointment?.start || !appointment.end) {
        continue;
      }
      const slot = `option-${context.slots.size + 1}`;
      const time = {
        schedule: getReferenceString(schedule),
        service: getReferenceString(service),
        start: appointment.start,
        end: appointment.end,
      };
      context.slots.set(slot, time);
      times.push({
        slot,
        ...time,
        serviceName: getDisplayString(service),
        participants: appointment.participant.map(({ actor }) => actor),
        facilities: service.location,
      });
    }
  }
  return { data: { times, mayHaveMore: candidates.length > 6 || times.length === MAX_RESULTS } };
}

function createLabel(record: Resource): { reference: string | undefined; name: string } {
  return { reference: getReferenceString(record), name: getDisplayString(record) };
}

async function previewAction(
  medplum: MedplumClient,
  args: Record<string, unknown>,
  name: string,
  context: SpaceToolContext
): Promise<ToolResult> {
  if (context.preview) {
    throw new Error('A change is already awaiting review in this turn');
  }
  const patient = patientContext(args.patient, context, true);
  let action;
  switch (name) {
    case 'preview_appointment': {
      const time = context.slots.get(requiredText(args.slot));
      if (!time) {
        throw new Error('Search for an available time in this turn before previewing an appointment');
      }
      action = { kind: 'appointment', patient, ...time };
      break;
    }
    case 'preview_task':
      action = { kind: 'task', patient, description: requiredText(args.description, 500) };
      break;
    case 'preview_patient_update':
      action = { kind: 'patient-update', patient, field: args.field, value: requiredText(args.value, 254) };
      break;
    default:
      action = {
        kind: 'service-request',
        patient,
        category: args.category,
        description: requiredText(args.description, 500),
      };
      break;
  }
  const output = await medplum.post<Parameters>(medplum.fhirUrl('$spaces-preview'), { action: JSON.stringify(action) });
  context.preview = JSON.parse(
    output.parameter?.find(({ name }) => name === 'preview')?.valueString ?? ''
  ) as SpacesActionPreview;
  return {
    data: { status: 'pending-user-confirmation', kind: context.preview.kind, details: context.preview.details },
    refs: [patient],
  };
}

export async function runSpaceTool(
  medplum: MedplumClient,
  name: string,
  input: unknown,
  context: SpaceToolContext
): Promise<ToolResult> {
  const args: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  if (!isObject(args)) {
    throw new Error('Invalid tool arguments');
  }
  switch (name) {
    case 'find_patient':
      return findPatients(medplum, args, context);
    case 'search_records':
      return searchRecords(medplum, args, context);
    case 'find_appointments':
      return findAppointments(medplum, args, context);
    case 'run_report':
      return runReport(medplum, args, context);
    case 'plot_observations':
      return plotObservations(medplum, args, context);
    case 'preview_appointment':
    case 'preview_task':
    case 'preview_patient_update':
    case 'preview_service_request':
      return previewAction(medplum, args, name, context);
    case 'set_visualization':
      return { data: { acknowledged: true } };
    default:
      throw new Error('Unsupported Spaces tool');
  }
}
