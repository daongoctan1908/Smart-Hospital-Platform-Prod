// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { ContentType } from '@medplum/core';
import express from 'express';
import request from 'supertest';
import { initApp, shutdownApp } from '../../app';
import { loadTestConfig } from '../../config/loader';
import { addTestUser, createTestProject } from '../../test.setup';
import { getProjectSystemRepo } from '../repo';

const app = express();
let allowedToken: string;
let otherToken: string;
let action: string;

beforeAll(async () => {
  const config = await loadTestConfig();
  config.baseUrl = 'https://spaces.example.com/';
  await initApp(app, config);
  const project = {
    features: ['ai' as const],
    setting: [{ name: 'spacesStagingActions', valueBoolean: true }],
  };
  const allowed = await createTestProject({ project });
  const other = await createTestProject({ project });
  config.spacesStagingProjectId = allowed.project.id;
  allowedToken = (await addTestUser(allowed.project)).accessToken;
  otherToken = (await addTestUser(other.project)).accessToken;
  const repo = await getProjectSystemRepo(allowed.project);
  const patient = await repo.createResource({
    resourceType: 'Patient',
    active: true,
    meta: { project: allowed.project.id },
  });
  action = JSON.stringify({ kind: 'task', patient: `Patient/${patient.id}`, description: 'Synthetic task' });
});

afterAll(async () => {
  await shutdownApp();
});

test('refuses staging writes for a project outside the server configuration', async () => {
  const response = await request(app)
    .post('/fhir/R4/$spaces-preview')
    .set('Authorization', 'Bearer ' + otherToken)
    .type(ContentType.FHIR_JSON)
    .send({ action });
  expect(response.status).toBe(403);
});

test('rejects an expired confirmation without creating the task', async () => {
  const auth = 'Bearer ' + allowedToken;
  const preview = await request(app)
    .post('/fhir/R4/$spaces-preview')
    .set('Authorization', auth)
    .type(ContentType.FHIR_JSON)
    .send({ action });
  expect(preview.status).toBe(200);
  const { token, expiresAt } = JSON.parse(preview.body.parameter[0].valueString);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(expiresAt + 1);
  try {
    const result = await request(app)
      .post('/fhir/R4/$spaces-confirm')
      .set('Authorization', auth)
      .type(ContentType.FHIR_JSON)
      .send({ token });
    expect(result.status).toBe(409);
    expect(result.body.issue[0].details.text).toContain('preview expired');
  } finally {
    clock.mockRestore();
  }
  const tasks = await request(app).get('/fhir/R4/Task').set('Authorization', auth);
  expect(tasks.status).toBe(200);
  expect(tasks.body.entry ?? []).toHaveLength(0);
});
