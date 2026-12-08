// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { getReferenceString, MedplumClient } from '@medplum/core';
import assert from 'node:assert/strict';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { URLSearchParams } from 'node:url';

export async function verifySpacesActions(medplum, fixtures, credentials, writerCredentials) {
  const { patient, hidden, schedules } = fixtures;
  const patientRef = getReferenceString(patient);
  const marker = `Spaces smoke ${randomUUID()}`;
  const viewer = new MedplumClient({ baseUrl: medplum.fhirUrl().origin });
  const login = await viewer.startLogin({ ...credentials, projectId: patient.meta.project });
  assert(login.code, 'Fixture viewer should have one profile');
  await viewer.processCode(login.code);
  let writer;
  if (writerCredentials) {
    writer = new MedplumClient({ baseUrl: medplum.fhirUrl().origin });
    const login = await writer.startLogin({ ...writerCredentials, projectId: patient.meta.project });
    assert(login.code, 'Fixture writer should have a profile in staging');
    await writer.processCode(login.code);
  }
  assert.equal((await viewer.readResource('Patient', patient.id)).id, patient.id);
  await assert.rejects(viewer.readResource('Patient', hidden.id));
  assert.equal((await viewer.searchResources('Observation', { patient: getReferenceString(hidden) })).length, 0);
  const adminChat = await medplum.createResource({
    resourceType: 'Communication',
    status: 'in-progress',
    sender: { reference: getReferenceString(medplum.getProfile()) },
    identifier: [{ system: 'https://medplum.com/fhir/sid/local-spaces-fixture', value: 'private-admin-chat' }],
    topic: { text: marker },
  });
  await assert.rejects(viewer.readResource('Communication', adminChat.id));

  const taskAction = { kind: 'task', patient: patientRef, description: marker };
  const abandoned = await preview(medplum, taskAction);
  assert.equal((await decide(medplum, abandoned.token, '$spaces-cancel')).status, 'cancelled');
  await assert.rejects(confirm(medplum, abandoned.token), /preview was cancelled/);
  assert(!(await taskExists()));
  const task = await preview(medplum, taskAction);
  assert(!(await taskExists()));
  await assert.rejects(preview(viewer, taskAction));
  await assert.rejects(confirm(viewer, task.token));
  await assert.rejects(confirm(medplum, task.token.split('.').slice(0, 2).join('.') + '.abc'));
  assert(!(await taskExists()));
  const createdTask = await confirm(medplum, task.token);
  assert.equal((await confirm(medplum, task.token)).reference, createdTask.reference);
  assert(await taskExists());

  const policy = (await medplum.searchResources('AccessPolicy', { _count: '100' })).find(
    ({ name }) => name === 'Local Spaces Viewer'
  );
  assert(policy, 'Missing viewer fixture policy');
  let allowedPreview;
  try {
    await medplum.updateResource({
      ...policy,
      resource: [...policy.resource, { resourceType: 'Task', interaction: ['create'] }],
    });
    allowedPreview = await preview(viewer, { ...taskAction, description: `${marker} revoked` });
  } finally {
    await medplum.updateResource(policy);
  }
  await assert.rejects(confirm(viewer, allowedPreview.token));
  assert(!(await hasPatientResource('Task', ({ description }) => description === `${marker} revoked`)));

  for (const category of ['referral', 'laboratory']) {
    const action = { kind: 'service-request', patient: patientRef, category, description: `${marker} ${category}` };
    const requestor = writer ?? medplum;
    const proposal = await preview(requestor, action);
    const exists = () => hasPatientResource('ServiceRequest', ({ code }) => code?.text === action.description);
    assert(!(await exists()));
    const confirmed = await confirm(requestor, proposal.token);
    const request = await medplum.readReference(confirmed);
    assert.equal(request.status, 'draft');
    assert.equal(request.intent, 'proposal');
    assert.equal(request.category?.[0]?.text, category);
    assert(await exists());
    const reviewAction = { kind: 'service-request-review', patient: patientRef, request: confirmed.reference };
    await assert.rejects(preview(viewer, reviewAction));
    if (writer) {
      await assert.rejects(preview(writer, reviewAction));
    }
    const review = await preview(medplum, reviewAction);
    assert.equal((await medplum.readReference(confirmed)).status, 'draft');
    const reviewed = await confirm(medplum, review.token);
    assert.equal(reviewed.reference, confirmed.reference);
    const approved = await medplum.readResource('ServiceRequest', request.id, { cache: 'no-cache' });
    assert.equal(approved.status, 'on-hold');
    assert.equal(approved.intent, 'proposal');
    assert(approved.meta?.tag?.some(({ code }) => code === 'simulation-approved'));
    if (writer) {
      assert.equal(reviewed.delivery?.status, 'accepted');
      assert(reviewed.delivery.receipt);
      assert.deepEqual((await confirm(medplum, review.token)).delivery, reviewed.delivery);
      for (const [scenario, intended] of [
        ['reject', 'rejected'],
        ['drop-response', 'accepted'],
      ]) {
        const draft = await preview(medplum, { ...action, description: `[simulation:${scenario}] ${marker}` });
        const created = await confirm(medplum, draft.token);
        const reviewAction = { kind: 'service-request-review', patient: patientRef, request: created.reference };
        const next = await preview(medplum, reviewAction);
        let delivery = (await confirm(medplum, next.token)).delivery;
        if (scenario === 'drop-response') {
          assert.equal(delivery?.status, 'retry');
          const retry = await preview(medplum, reviewAction);
          delivery = (await confirm(medplum, retry.token)).delivery;
        }
        assert.equal(delivery?.status, intended);
        assert(delivery.receipt);
        assert.deepEqual((await confirm(medplum, next.token)).delivery, delivery);
      }
    }
  }

  const contact = {
    kind: 'patient-update',
    patient: patientRef,
    field: 'email',
    value: `spaces-${randomUUID()}@example.com`,
  };
  const stale = await preview(medplum, contact);
  const currentPatient = await medplum.readResource('Patient', patient.id, { cache: 'no-cache' });
  await medplum.patchResource('Patient', patient.id, [
    { op: 'add', path: '/gender', value: currentPatient.gender === 'unknown' ? 'other' : 'unknown' },
  ]);
  await assert.rejects(confirm(medplum, stale.token), /changed after preview/);
  assert(
    !(await medplum.readResource('Patient', patient.id, { cache: 'no-cache' })).telecom?.some(
      ({ value }) => value === contact.value
    )
  );
  const current = await preview(medplum, contact);
  const updated = await confirm(medplum, current.token);
  assert.equal(updated.reference, patientRef);
  assert(
    (await medplum.readResource('Patient', patient.id, { cache: 'no-cache' })).telecom?.some(
      ({ value }) => value === contact.value
    )
  );

  for (const { schedule, service, capacity } of schedules) {
    const url = medplum.fhirUrl('Appointment', '$find');
    url.search = new URLSearchParams({
      start: new Date(Date.now() + 86_400_000).toISOString(),
      end: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      schedule: getReferenceString(schedule),
      'service-type-reference': getReferenceString(service),
      _count: '12',
    }).toString();
    const matches = await medplum.get(url);
    let time;
    for (const { resource } of matches.entry ?? []) {
      if (resource && (await bookings(resource.start)) === 0) {
        time = resource;
        break;
      }
    }
    assert(time, 'No unoccupied synthetic appointment remains in the test window');
    const action = {
      kind: 'appointment',
      patient: patientRef,
      schedule: getReferenceString(schedule),
      service: getReferenceString(service),
      start: time.start,
      end: time.end,
    };
    const first = await preview(medplum, action);
    assert(first.details.clinicians.length && first.details.facilities.length && first.details.start === time.start);
    assert.equal(await bookings(time.start), 0);
    const otherActor = capacity === 1 ? viewer : medplum;
    let attempts;
    try {
      if (capacity === 1) {
        await medplum.updateResource({
          ...policy,
          resource: [
            ...policy.resource,
            ...['Appointment', 'Slot'].map((resourceType) => ({ resourceType, interaction: ['create'] })),
          ],
        });
      }
      const other = capacity === 1 ? await preview(viewer, action) : first;
      attempts = await Promise.allSettled([confirm(medplum, first.token), confirm(otherActor, other.token)]);
    } finally {
      if (capacity === 1) {
        await medplum.updateResource(policy);
      }
    }
    const results = attempts.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    assert.equal(
      results.length,
      capacity,
      attempts.map((item) => (item.status === 'rejected' ? String(item.reason) : item.value.reference)).join(' | ')
    );
    assert.equal(new Set(results.map(({ reference }) => reference)).size, 1);
    assert.equal(await bookings(time.start), 1);
    const auditEvents = await medplum.searchResources('AuditEvent', {
      entity: results[0].reference,
      type: 'https://medplum.com/fhir/CodeSystem/spaces-action|appointment',
    });
    assert.equal(auditEvents.length, 1);
    assert.equal(
      auditEvents[0].agent[0].who.reference,
      getReferenceString((attempts[0].status === 'fulfilled' ? medplum : otherActor).getProfile())
    );

    async function bookings(instant) {
      const entries = await medplum.searchResources('Appointment', { date: instant }, { cache: 'no-cache' });
      return entries.filter(
        ({ start, participant }) =>
          start === instant && participant.some(({ actor }) => actor?.reference === schedule.actor[0].reference)
      ).length;
    }
  }
  console.log(
    'Verified local confirmation, role denial, changed records, draft orders, concurrent capacity and replay with audit.'
  );
  if (writer) {
    const range = { from: '2027-02-02', to: '2027-02-02', timezone: 'Asia/Ho_Chi_Minh' };
    const report = async (input) => {
      const output = await medplum.post(medplum.fhirUrl('$spaces-report'), { ...range, ...input });
      return JSON.parse(output.parameter.find(({ name }) => name === 'report').valueString);
    };
    const usage = await report({ kind: 'utilization', practitioner: getReferenceString(schedules[0].clinician) });
    assert.equal(usage.rows[0]?.availableMinutes, 120);
    assert.equal(usage.rows[0]?.bookedMinutes, 80);
    assert.equal(usage.rows[0]?.utilizationPercent, 66.7);
    assert.equal(usage.partial, false);
    const lab = await report({ kind: 'laboratory' });
    assert.equal(lab.total, 15);
    assert.deepEqual(
      lab.rows.map(({ status, count }) => [status, count]),
      [
        ['draft', 14],
        ['revoked', 1],
      ]
    );
    console.log('Verified staging dispatch outcomes and reports against 80/120 minutes and 15 laboratory requests.');
  }

  function taskExists() {
    return hasPatientResource('Task', ({ description }) => description === marker);
  }

  async function hasPatientResource(resourceType, predicate) {
    const options = { cache: 'no-cache' };
    for await (const page of medplum.searchResourcePages(
      resourceType,
      { patient: patientRef, _count: '10' },
      options
    )) {
      if (page.some(predicate)) {
        return true;
      }
    }
    return false;
  }
}

async function preview(medplum, action) {
  const response = await medplum.post(medplum.fhirUrl('$spaces-preview'), { action: JSON.stringify(action) });
  return JSON.parse(response.parameter.find(({ name }) => name === 'preview').valueString);
}

async function confirm(medplum, token) {
  return decide(medplum, token, '$spaces-confirm');
}

async function decide(medplum, token, operation) {
  const response = await medplum.post(medplum.fhirUrl(operation), { token });
  return JSON.parse(response.parameter.find(({ name }) => name === 'result').valueString);
}
