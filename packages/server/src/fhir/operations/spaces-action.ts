// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { WithId } from '@medplum/core';
import {
  AccessPolicyInteraction,
  allOk,
  badRequest,
  conflict,
  createReference,
  forbidden,
  getDisplayString,
  getExtension,
  getReferenceString,
  isNotFound,
  isObject,
  isUUID,
  OperationOutcomeError,
} from '@medplum/core';
import type { FhirRequest, FhirResponse } from '@medplum/fhir-router';
import type {
  Appointment,
  AuditEvent,
  Basic,
  ContactPoint,
  HealthcareService,
  Patient,
  Resource,
  ResourceType,
  ServiceRequest,
  Task,
} from '@medplum/fhirtypes';
import { randomUUID } from 'node:crypto';
import { hasSmartResourceScopes } from '../../auth/utils';
import { getConfig } from '../../config/loader';
import { getAuthenticatedContext } from '../../context';
import { generateJwt, verifyJwt } from '../../oauth/keys';
import { withPath } from '../../util/withpath';
import type { Repository } from '../repo';
import { bookAppointments } from './book';
import { makeOperationDefinition } from './definitions';
import { findAvailableAppointments } from './find';
import { sendSpacesSimulation, SPACES_DISPATCH_URL } from './spaces-dispatch';
import { parseInputParameters } from './utils/parameters';

const AUDIENCE = 'medplum:spaces-local-action';
const RECEIPT_SYSTEM = 'https://medplum.com/fhir/CodeSystem/spaces-action';
const REVIEW_TIME_MS = 10 * 60 * 1000;
const TRANSACTION_TYPES: ResourceType[] = [
  'Appointment',
  'AuditEvent',
  'Basic',
  'HealthcareService',
  'Location',
  'Patient',
  'Practitioner',
  'PractitionerRole',
  'Schedule',
  'ServiceRequest',
  'Slot',
  'Task',
];

type ContactField = 'phone' | 'email';
type Action = { patient: string } & (
  | { kind: 'appointment'; schedule: string; service: string; start: string; end: string }
  | { kind: 'task'; description: string }
  | { kind: 'patient-update'; field: ContactField; value: string }
  | { kind: 'service-request'; category: 'referral' | 'laboratory'; description: string }
  | { kind: 'service-request-review'; request: string }
);

interface PreparedAction {
  readonly resource: Appointment | Patient | ServiceRequest | Task;
  readonly versions: Record<string, string>;
  readonly details: Record<string, string | string[]>;
}

function operation(name: string, input: string, output: string): ReturnType<typeof makeOperationDefinition> {
  return makeOperationDefinition(
    { scope: 'system' },
    {
      id: name,
      name,
      code: name,
      parameter: [
        { name: input, use: 'in', min: 1, max: '1', type: 'string' },
        { name: output, use: 'out', min: 1, max: '1', type: 'string' },
      ],
    }
  );
}

const previewOperation = operation('spaces-preview', 'action', 'preview');
const confirmOperation = operation('spaces-confirm', 'token', 'result');
const cancelOperation = operation('spaces-cancel', 'token', 'result');

function actionContext(): ReturnType<typeof getAuthenticatedContext> {
  const ctx = getAuthenticatedContext();
  const { baseUrl, spacesStagingProjectId } = getConfig();
  const { hostname, protocol } = new URL(baseUrl);
  const allowedProject = spacesStagingProjectId
    ? protocol === 'https:' && ctx.project.id === spacesStagingProjectId
    : ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  const settingName = spacesStagingProjectId ? 'spacesStagingActions' : 'spacesLocalActions';
  if (
    !allowedProject ||
    !ctx.project.features?.includes('ai') ||
    !ctx.project.setting?.some((setting) => setting.name === settingName && setting.valueBoolean === true) ||
    !ctx.profile.reference?.startsWith('Practitioner/') ||
    ctx.login.authMethod === 'execute' ||
    hasSmartResourceScopes(ctx.login) ||
    ctx.authState.onBehalfOfMembership
  ) {
    throw new OperationOutcomeError(forbidden);
  }
  return ctx;
}

export async function spacesPreviewHandler(request: FhirRequest): Promise<FhirResponse> {
  const ctx = actionContext();
  const { action: input } = parseInputParameters<{ action: string }>(previewOperation, request);
  const action = parseAction(input);
  requireReviewPermission(ctx, action);
  const { details, versions } = await prepareAction(ctx.repo, action, ctx.profile.reference as string);
  const expiresAt = Date.now() + REVIEW_TIME_MS;
  const token = await generateJwt('1d', {
    aud: AUDIENCE,
    sub: ctx.membership.id,
    session: ctx.login.id,
    project: ctx.project.id,
    expiresAt,
    action,
    versions,
  });
  return [
    allOk,
    {
      resourceType: 'Parameters',
      parameter: [{ name: 'preview', valueString: JSON.stringify({ kind: action.kind, details, expiresAt, token }) }],
    },
  ];
}

export async function spacesConfirmHandler(request: FhirRequest): Promise<FhirResponse> {
  return decideAction(request, false);
}

export async function spacesCancelHandler(request: FhirRequest): Promise<FhirResponse> {
  return decideAction(request, true);
}

async function decideAction(request: FhirRequest, cancel: boolean): Promise<FhirResponse> {
  const ctx = actionContext();
  const { token } = parseInputParameters<{ token: string }>(cancel ? cancelOperation : confirmOperation, request);
  const claims = await verifyJwt(token)
    .then(({ payload }) => payload)
    .catch(() => undefined);
  if (
    claims?.aud !== AUDIENCE ||
    claims.sub !== ctx.membership.id ||
    claims.project !== ctx.project.id ||
    claims.session !== ctx.login.id ||
    !claims.jti ||
    typeof claims.expiresAt !== 'number'
  ) {
    throw new OperationOutcomeError(forbidden);
  }
  const { jti: id, expiresAt } = claims;
  const action = claims.action as Action;
  requireReviewPermission(ctx, action);
  const expectedVersions = claims.versions as Record<string, string>;
  const actor = ctx.profile.reference as string;

  const decision = await ctx.repo.withTransaction(
    async (repo) => {
      const systemRepo = repo.getSystemRepo();
      const coding = [{ system: RECEIPT_SYSTEM, code: action.kind }];
      const receipt = await systemRepo.readResource<Basic>('Basic', id).catch((error: unknown) => {
        if (!(error instanceof OperationOutcomeError) || !isNotFound(error.outcome)) {
          throw error;
        }
        return undefined;
      });
      if (receipt) {
        if (
          !receipt.identifier?.some(({ system, value }) => system === RECEIPT_SYSTEM && value === ctx.project.id) ||
          receipt.author?.reference !== actor ||
          !receipt.code.coding?.some(({ system, code }) => system === RECEIPT_SYSTEM && code === action.kind)
        ) {
          throw new OperationOutcomeError(forbidden);
        }
        if (receipt.subject?.reference) {
          await repo.readReference(receipt.subject);
          return { status: 'confirmed', reference: receipt.subject.reference };
        }
        if (!cancel) {
          throw new OperationOutcomeError(conflict('This Spaces preview was cancelled. Create a new preview.'));
        }
        return { status: 'cancelled' };
      }
      const receiptFields: Basic = {
        resourceType: 'Basic',
        id,
        code: { coding },
        identifier: [{ system: RECEIPT_SYSTEM, value: ctx.project.id }],
        author: { reference: actor },
        created: new Date().toISOString().slice(0, 10),
      };
      if (cancel) {
        await systemRepo.createResource(receiptFields, { assignedId: true });
        return { status: 'cancelled' };
      }
      if (Date.now() >= expiresAt) {
        throw new OperationOutcomeError(conflict('This Spaces preview expired. Create a new preview.'));
      }

      const { resource, versions } = await prepareAction(repo, action, actor);
      const versionEntries = Object.entries(expectedVersions);
      if (
        versionEntries.length !== Object.keys(versions).length ||
        versionEntries.some(([ref, version]) => versions[ref] !== version)
      ) {
        throw new OperationOutcomeError(
          conflict('The records changed after preview. Reload and review a new proposal.')
        );
      }

      let result: WithId<Resource>;
      if (resource.resourceType === 'Appointment') {
        const bundle = await bookAppointments(repo, resource);
        const appointment = bundle.entry?.find(({ resource }) => resource?.resourceType === 'Appointment')?.resource;
        if (!appointment?.id) {
          throw new Error('Booking returned no appointment');
        }
        result = appointment as WithId<Appointment>;
      } else if (resource.id) {
        result = await repo.updateResource(resource);
      } else {
        result = await repo.createResource(resource);
      }

      const subject = createReference(result);
      await systemRepo.createResource<Basic>({ ...receiptFields, subject }, { assignedId: true });
      await systemRepo.createResource<AuditEvent>({
        resourceType: 'AuditEvent',
        meta: { project: ctx.project.id },
        type: coding[0],
        action: resource.id ? 'U' : 'C',
        recorded: new Date().toISOString(),
        outcome: '0',
        agent: [{ who: { reference: actor }, requestor: true }],
        source: { observer: { reference: actor } },
        entity: [{ what: subject }, { what: { reference: `Basic/${id}` } }],
      });
      return { status: 'confirmed', reference: subject.reference };
    },
    { serializable: true, resourceTypes: TRANSACTION_TYPES, source: 'spaces.confirm' }
  );

  const delivery =
    !cancel && action.kind === 'service-request-review' && decision.reference && getConfig().spacesStagingProjectId
      ? await sendSpacesSimulation(ctx.repo, ctx.project.id, decision.reference)
      : undefined;
  return [
    allOk,
    {
      resourceType: 'Parameters',
      parameter: [{ name: 'result', valueString: JSON.stringify({ ...decision, ...(delivery && { delivery }) }) }],
    },
  ];
}

function requireReviewPermission(ctx: ReturnType<typeof getAuthenticatedContext>, action: Action): void {
  if (
    action.kind === 'service-request-review' &&
    getConfig().spacesStagingProjectId &&
    !ctx.membership.admin &&
    !ctx.project.setting?.some(
      ({ name, valueString }) => name === 'spacesStagingReviewer' && valueString === ctx.profile.reference
    )
  ) {
    throw new OperationOutcomeError(forbidden);
  }
}

function parseAction(input: string): Action {
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    throw new OperationOutcomeError(badRequest('Invalid Spaces action JSON'));
  }
  if (isObject(value) && isTypedReference(value.patient, 'Patient')) {
    const { kind, patient, schedule, service, start, end, description, field, category } = value;
    if (
      kind === 'appointment' &&
      isTypedReference(schedule, 'Schedule') &&
      isTypedReference(service, 'HealthcareService') &&
      isExactInstant(start) &&
      isExactInstant(end) &&
      end > start &&
      Date.parse(end) - Date.parse(start) <= 24 * 60 * 60 * 1000
    ) {
      return { kind, patient, schedule, service, start, end };
    }
    if (kind === 'task' && isShortText(description, 500)) {
      return { kind, patient, description: description.trim() };
    }
    if (
      kind === 'service-request' &&
      (category === 'referral' || category === 'laboratory') &&
      isShortText(description, 500)
    ) {
      return { kind, patient, category, description: description.trim() };
    }
    if (kind === 'service-request-review' && isTypedReference(value.request, 'ServiceRequest')) {
      return { kind, patient, request: value.request };
    }
    if (
      kind === 'patient-update' &&
      (field === 'phone' || field === 'email') &&
      isShortText(value.value, 254) &&
      isValidContact(field, value.value.trim())
    ) {
      return { kind, patient, field, value: value.value.trim() };
    }
  }
  throw new OperationOutcomeError(badRequest('Invalid or unsupported Spaces action'));
}

function isTypedReference(value: unknown, type: ResourceType): value is string {
  return typeof value === 'string' && value.startsWith(`${type}/`) && isUUID(value.slice(type.length + 1));
}

function isExactInstant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 24 &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

function isShortText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0;
}

function isValidContact(field: ContactField, value: string): boolean {
  return field === 'phone' ? /^\+?[\d ()-]{6,25}$/.test(value) : /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

async function prepareAction(repo: Repository, action: Action, actor: string): Promise<PreparedAction> {
  const versions: Record<string, string> = {};
  const remember = <R extends Resource>(resource: WithId<R>): WithId<R> => {
    versions[getReferenceString(resource)] = resource.meta?.versionId ?? '';
    return resource;
  };
  const patient = remember(await repo.readReference<Patient>({ reference: action.patient }));
  if (patient.active === false) {
    throw new OperationOutcomeError(conflict('The patient record is inactive'));
  }
  const details: PreparedAction['details'] = { patient: getDisplayString(patient), patientReference: action.patient };
  let resource: PreparedAction['resource'];
  if (action.kind === 'appointment') {
    if (Date.parse(action.start) <= Date.now()) {
      throw new OperationOutcomeError(conflict('This appointment time has passed'));
    }
    const schedule = remember(await repo.readReference({ reference: action.schedule }));
    const service = remember(await repo.readReference<HealthcareService>({ reference: action.service }));
    const appointments = await findAvailableAppointments(repo, {
      schedules: [withPath({ reference: action.schedule }, 'Parameters.schedule')],
      healthcareService: { reference: action.service },
      searchRange: { start: new Date(action.start), end: new Date(action.end) },
      pageSize: 1,
    });
    const appointment = appointments.find(({ start, end }) => start === action.start && end === action.end);
    if (!appointment || schedule.resourceType !== 'Schedule' || schedule.active === false || service.active === false) {
      throw new OperationOutcomeError(
        conflict('The selected time is no longer available. Search for another appointment.')
      );
    }
    const providers = appointment.participant.flatMap(({ actor }) =>
      actor?.reference?.match(/^Practitioner(?:Role)?\//) ? [actor] : []
    );
    const locations = appointment.participant.flatMap(({ actor }) =>
      actor?.reference?.startsWith('Location/') ? [actor] : []
    );
    const facilities = locations.length > 0 ? locations : (service.location ?? []);
    if (!providers.length || !facilities.length) {
      throw new OperationOutcomeError(badRequest('The selected appointment needs a clinician and a facility'));
    }
    const labels = async (refs: typeof facilities): Promise<string[]> => {
      const names: string[] = [];
      for (const ref of refs) {
        const record = remember(await repo.readReference(ref));
        names.push(getDisplayString(record));
      }
      return names;
    };
    Object.assign(details, {
      clinicians: await labels(providers),
      facilities: await labels(facilities),
      service: getDisplayString(service),
      start: action.start,
      end: action.end,
    });
    resource = {
      ...appointment,
      status: 'booked',
      participant: [
        ...appointment.participant,
        ...facilities
          .filter((ref) => !locations.includes(ref))
          .map((actor) => ({ actor, status: 'needs-action' as const, required: 'information-only' as const })),
        { actor: createReference(patient), status: 'accepted', required: 'required' },
      ],
    };
  } else if (action.kind === 'patient-update') {
    const current = patient.telecom?.find((contact) => contact.system === action.field);
    if (current?.value === action.value) {
      throw new OperationOutcomeError(badRequest('The patient already has this contact value'));
    }
    Object.assign(details, { field: action.field, before: current?.value ?? '', after: action.value });
    const updated: ContactPoint = { ...current, system: action.field, value: action.value };
    resource = {
      ...patient,
      telecom: current
        ? patient.telecom?.map((entry) => (entry === current ? updated : entry))
        : [...(patient.telecom ?? []), updated],
    };
  } else if (action.kind === 'task') {
    details.description = action.description;
    resource = {
      resourceType: 'Task',
      status: 'requested',
      intent: 'order',
      for: createReference(patient),
      requester: { reference: actor },
      description: action.description,
    };
  } else if (action.kind === 'service-request') {
    Object.assign(details, { category: action.category, description: action.description, status: 'simulated draft' });
    resource = {
      resourceType: 'ServiceRequest',
      status: 'draft',
      intent: 'proposal',
      authoredOn: new Date().toISOString(),
      subject: createReference(patient),
      requester: { reference: actor },
      category: [{ text: action.category }],
      code: { text: action.description },
      meta: { tag: [{ system: RECEIPT_SYSTEM, code: 'simulation' }] },
    };
  } else {
    const request = remember(await repo.readReference<ServiceRequest>({ reference: action.request }));
    const staging = !!getConfig().spacesStagingProjectId;
    const dispatch = getExtension(request, SPACES_DISPATCH_URL);
    const retry =
      staging &&
      request.status === 'on-hold' &&
      dispatch?.extension?.some(({ url, valueCode }) => url === 'status' && valueCode === 'pending');
    if (
      request.subject?.reference !== action.patient ||
      (request.status !== 'draft' && !retry) ||
      request.intent !== 'proposal' ||
      !request.meta?.tag?.some(({ system, code }) => system === RECEIPT_SYSTEM && code === 'simulation')
    ) {
      throw new OperationOutcomeError(conflict('This simulated order is no longer awaiting clinical review'));
    }
    let reviewStatus = 'approve for local simulation';
    if (staging) {
      reviewStatus = retry ? 'retry delivery to the staging simulation' : 'approve and send to the staging simulation';
    }
    Object.assign(details, {
      category: request.category?.[0]?.text ?? '',
      description: request.code?.text ?? '',
      status: reviewStatus,
    });
    resource = {
      ...request,
      status: 'on-hold',
      ...(!retry && {
        meta: {
          ...request.meta,
          tag: [...(request.meta?.tag ?? []), { system: RECEIPT_SYSTEM, code: 'simulation-approved' }],
        },
      }),
      ...(staging &&
        !retry && {
          extension: [
            ...(request.extension ?? []).filter(({ url }) => url !== SPACES_DISPATCH_URL),
            {
              url: SPACES_DISPATCH_URL,
              extension: [
                { url: 'requestId', valueString: randomUUID() },
                { url: 'status', valueCode: 'pending' },
              ],
            },
          ],
        }),
    };
  }
  const permitted = resource.id
    ? await repo.canPerformInteractionById(AccessPolicyInteraction.UPDATE, resource.resourceType, resource.id)
    : repo.canPerformInteraction(AccessPolicyInteraction.CREATE, {
        ...resource,
        meta: { ...resource.meta, project: repo.currentProject()?.id },
      });
  if (!permitted) {
    throw new OperationOutcomeError(forbidden);
  }
  return { resource, versions, details };
}
