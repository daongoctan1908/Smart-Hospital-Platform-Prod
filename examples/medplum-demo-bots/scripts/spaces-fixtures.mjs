// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { createReference, getReferenceString, toServiceTypeCodeableConcepts } from '@medplum/core';
import assert from 'node:assert/strict';
import { URLSearchParams } from 'node:url';

const FIXTURE = 'https://medplum.com/fhir/sid/local-spaces-fixture';
const SCHEDULING = 'https://medplum.com/fhir/StructureDefinition/SchedulingParameters';
const TZ = 'Asia/Ho_Chi_Minh';
const timezone = { url: 'http://hl7.org/fhir/StructureDefinition/timezone', valueCode: TZ };
const duration = { url: 'duration', valueDuration: { value: 30, unit: 'min' } };
const patient = {
  resourceType: 'Patient',
  active: true,
  name: [{ family: 'Phạm', given: ['Kiểm Thử'], text: 'Phạm Kiểm Thử' }],
};
export const viewerCredentials = {
  email: 'spaces-viewer@example.com',
  password: 'spaces_demo_viewer_2026',
};

export async function seedSpacesFixtures(medplum, projectId, viewer, writer) {
  async function seed(key, resource) {
    const identifier = { system: FIXTURE, value: key };
    const result = await medplum.createResourceIfNoneExist(
      { ...resource, identifier: [identifier] },
      new URLSearchParams({ identifier: `${identifier.system}|${identifier.value}` }).toString()
    );
    assert.equal(result.meta?.project, projectId);
    return result;
  }

  const primary = await seed('patient-a', { ...patient, birthDate: '1985-03-01' });
  const hidden = await seed('patient-b', { ...patient, birthDate: '1991-09-14' });
  const readings = [112, 121, 116];
  const observationCode = {
    coding: [{ system: 'http://loinc.org', code: '8480-6', display: 'Systolic blood pressure' }],
    text: 'Systolic blood pressure',
  };
  for (const [index, value] of readings.entries()) {
    await seed(`systolic-a-${index}`, {
      resourceType: 'Observation',
      status: 'final',
      code: observationCode,
      subject: createReference(primary),
      effectiveDateTime: `2026-06-0${index + 1}T10:00:00+07:00`,
      valueQuantity: { value, unit: 'mmHg', system: 'http://unitsofmeasure.org', code: 'mm[Hg]' },
    });
  }
  await seed('systolic-b', {
    resourceType: 'Observation',
    status: 'final',
    code: observationCode,
    subject: createReference(hidden),
    effectiveDateTime: '2026-06-01T10:00:00+07:00',
    valueQuantity: { value: 169, unit: 'mmHg' },
  });
  await seed('task-ops-1', {
    resourceType: 'Task',
    status: 'requested',
    intent: 'order',
    description: 'Synthetic operations fixture',
    for: createReference(primary),
  });
  await seed('task-ops-2', {
    resourceType: 'Task',
    status: 'completed',
    intent: 'order',
    description: 'Synthetic operations fixture',
    for: createReference(primary),
  });

  const facility = await seed('clinic', {
    resourceType: 'Location',
    status: 'active',
    name: 'Phòng khám Giả Lập',
    extension: [timezone],
  });
  const schedules = [];
  for (const capacity of [1, 2]) {
    const clinicianName = capacity === 1 ? 'Bác sĩ Spaces' : 'Bác sĩ Spaces Nhóm';
    const name = [{ text: clinicianName, family: capacity === 1 ? 'Spaces' : 'Spaces Nhóm', given: ['Bác sĩ'] }];
    let clinician = await seed(`practitioner-${capacity}`, {
      resourceType: 'Practitioner',
      active: true,
      name,
      extension: [timezone],
    });
    if (clinician.name?.[0]?.given?.[0] === clinicianName) {
      clinician = await medplum.updateResource({ ...clinician, name });
    }
    const service = await seed(`service-${capacity}`, {
      resourceType: 'HealthcareService',
      active: true,
      name: `Khám giả lập ${capacity}`,
      location: [createReference(facility)],
      type: [{ coding: [{ system: FIXTURE, code: `visit-${capacity}` }] }],
      extension: [{ url: SCHEDULING, extension: [duration] }],
    });
    let schedule = await seed(`schedule-${capacity}`, {
      resourceType: 'Schedule',
      active: true,
      actor: [createReference(clinician)],
      serviceType: toServiceTypeCodeableConcepts(service),
      extension: [
        {
          url: SCHEDULING,
          extension: [
            { url: 'service', valueReference: createReference(service) },
            { url: 'timezone', valueCode: TZ },
            { url: 'slotCapacity', valuePositiveInt: capacity },
            {
              url: 'availability',
              extension: [
                {
                  url: 'availableTime',
                  extension: [
                    ...['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((valueCode) => ({
                      url: 'daysOfWeek',
                      valueCode,
                    })),
                    { url: 'availableStartTime', valueTime: '10:00:00' },
                    { url: 'availableEndTime', valueTime: '12:00:00' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    if (schedule.actor.length !== 1) {
      schedule = await medplum.updateResource({ ...schedule, actor: [createReference(clinician)] });
    }
    schedules.push({ schedule, service, clinician, facility, capacity });
  }

  if (writer) {
    const { clinician } = schedules[0];
    for (const [key, start, end, status] of [
      ['first', '10:00', '10:40', 'booked'],
      ['second', '10:40', '11:20', 'booked'],
      ['overlap', '10:20', '11:00', 'booked'],
      ['cancelled', '11:20', '12:00', 'cancelled'],
    ]) {
      await seed(`report-booking-${key}`, {
        resourceType: 'Appointment',
        status,
        start: `2027-02-02T${start}:00+07:00`,
        end: `2027-02-02T${end}:00+07:00`,
        participant: [
          { actor: createReference(clinician), status: 'accepted' },
          { actor: createReference(primary), status: 'accepted' },
        ],
      });
    }
    for (let index = 0; index < 15; index++) {
      await seed(`report-lab-${index}`, {
        resourceType: 'ServiceRequest',
        intent: 'proposal',
        status: index === 14 ? 'revoked' : 'draft',
        authoredOn: '2027-02-02T10:00:00+07:00',
        category: [{ text: 'laboratory' }],
        subject: createReference(primary),
      });
    }
    const child = await seed('growth-child', {
      resourceType: 'Patient',
      active: true,
      name: [{ text: 'Nguyễn Bé Giả Lập', family: 'Nguyễn', given: ['Bé', 'Giả Lập'] }],
      birthDate: '2024-01-10',
    });
    for (const [index, [day, height]] of [
      ['2024-01-10', 51],
      ['2024-07-10', 67],
      ['2025-01-10', 76],
      ['2026-01-10', 88],
    ].entries()) {
      await seed(`growth-height-${index}`, {
        resourceType: 'Observation',
        status: 'final',
        subject: createReference(child),
        effectiveDateTime: `${day}T12:00:00+07:00`,
        code: { coding: [{ system: 'http://loinc.org', code: '8302-2', display: 'Chiều cao' }] },
        valueQuantity: { value: height, unit: 'cm', system: 'http://unitsofmeasure.org', code: 'cm' },
      });
    }
    for (let index = 0; index < 15; index++) {
      const day = new Date(Date.UTC(2025, index * 1.5, 10)).toISOString().slice(0, 10);
      await seed(`trend-hba1c-${index}`, {
        resourceType: 'Observation',
        status: 'final',
        subject: createReference(primary),
        effectiveDateTime: `${day}T10:00:00+07:00`,
        code: { coding: [{ system: 'http://loinc.org', code: '4548-4', display: 'HbA1c' }] },
        valueQuantity: { value: 5.6 + index / 10, unit: '%', system: 'http://unitsofmeasure.org', code: '%' },
      });
    }
  }

  await configureFixtureActor(medplum, projectId, primary, viewer, 'Viewer');
  if (writer) {
    await configureFixtureActor(medplum, projectId, primary, writer, 'Writer');
  }
  return { patient: primary, hidden, schedules, readings, identifierSystem: FIXTURE };
}

async function configureFixtureActor(medplum, projectId, primary, credentials, role) {
  const writer = role === 'Writer';
  const existingPractitioners = await medplum.searchResources('Practitioner', {
    email: credentials.email,
    _count: '10',
  });
  let viewerMembership;
  if (existingPractitioners.length > 0) {
    assert.equal(existingPractitioners.length, 1);
    viewerMembership = await medplum.searchOne('ProjectMembership', {
      profile: getReferenceString(existingPractitioners[0]),
    });
  }
  viewerMembership ??= await medplum.post(`admin/projects/${projectId}/invite`, {
    resourceType: 'Practitioner',
    firstName: 'Spaces',
    lastName: role,
    externalId: `local-spaces-${role.toLowerCase()}`,
    ...credentials,
    sendEmail: false,
  });
  assert.equal(viewerMembership.project?.reference, `Project/${projectId}`);
  assert(!viewerMembership.admin, 'A restricted fixture account must not have project administrator privileges');

  const ownCommunications = `Communication?sender=${viewerMembership.profile.reference}`;
  const policyBody = {
    resourceType: 'AccessPolicy',
    name: writer ? 'Staging Spaces Writer' : 'Local Spaces Viewer',
    resource: [
      { resourceType: 'Patient', criteria: `Patient?_id=${primary.id}`, readonly: !writer },
      { resourceType: 'Observation', criteria: `Observation?subject=${getReferenceString(primary)}`, readonly: true },
      ...['Appointment', 'Task', 'ServiceRequest'].map((resourceType) => ({
        resourceType,
        criteria: `${resourceType}?patient=${getReferenceString(primary)}`,
        readonly: !writer,
      })),
      ...['Bot', 'HealthcareService', 'Location', 'Practitioner', 'Schedule', 'Slot'].map((resourceType) => ({
        resourceType,
        readonly: true,
      })),
      {
        resourceType: 'Communication',
        criteria: `Communication?identifier=${encodeURIComponent('http://medplum.com/ai-spaces|')}`,
        readonly: true,
      },
      { resourceType: 'Communication', criteria: ownCommunications },
    ],
  };
  const policies = await medplum.searchResources('AccessPolicy', { _count: '100' });
  const currentPolicy = policies.find(({ name, meta }) => name === policyBody.name && meta?.project === projectId);
  let policy = currentPolicy ?? (await medplum.createResource(policyBody));
  if (currentPolicy && JSON.stringify(currentPolicy.resource) !== JSON.stringify(policyBody.resource)) {
    policy = await medplum.updateResource({ ...currentPolicy, ...policyBody });
  }
  if (viewerMembership.accessPolicy?.reference !== getReferenceString(policy)) {
    await medplum.post(`admin/projects/${projectId}/members/${viewerMembership.id}`, {
      ...viewerMembership,
      accessPolicy: createReference(policy),
    });
  }
}
