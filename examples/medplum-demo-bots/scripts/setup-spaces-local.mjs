// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
/* global AbortController, AbortSignal */
import { ContentType, MedplumClient } from '@medplum/core';
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import console from 'node:console';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import { seedSpacesFixtures, viewerCredentials } from './spaces-fixtures.mjs';
import { verifySpacesActions } from './verify-spaces-actions.mjs';

const staging = process.argv.includes('--staging');
const createProject = process.argv.includes('--create-project');
const provisionFixtures = ['--fixtures', '--verify-actions', '--activate'].some((flag) => process.argv.includes(flag));
const prefix = staging ? 'SPACES_STAGING' : 'SPACES_LOCAL';
const settingName = staging ? 'spacesStagingActions' : 'spacesLocalActions';
const endpoint = process.env[`${prefix}_URL`] ?? (staging ? undefined : 'http://localhost:8103/');
assert(endpoint, `Set ${prefix}_URL to the staging API URL`);
const baseUrl = new URL(endpoint);
assert(!baseUrl.username && !baseUrl.password && !baseUrl.search && !baseUrl.hash && baseUrl.pathname === '/');
assert(
  staging
    ? baseUrl.protocol === 'https:'
    : baseUrl.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(baseUrl.hostname)
);
let projectId = process.env[`${prefix}_PROJECT_ID`];
assert(!createProject || (staging && !projectId), 'Use --staging --create-project without an existing project ID');
assert(projectId || createProject, `Set ${prefix}_PROJECT_ID to the ID of the synthetic project`);

const medplum = new MedplumClient({ baseUrl: baseUrl.href });
const credentials = {
  email: process.env[`${prefix}_EMAIL`] ?? (staging ? undefined : 'admin@example.com'),
  password: process.env[`${prefix}_PASSWORD`] ?? (staging ? undefined : 'medplum_admin'),
};
assert(credentials.email && credentials.password, `Set ${prefix}_EMAIL and ${prefix}_PASSWORD`);
const viewer = staging
  ? {
      email: process.env.SPACES_STAGING_VIEWER_EMAIL ?? viewerCredentials.email,
      password: process.env.SPACES_STAGING_VIEWER_PASSWORD,
    }
  : viewerCredentials;
const writer = staging
  ? {
      email: process.env.SPACES_STAGING_WRITER_EMAIL ?? 'spaces-writer@example.com',
      password: process.env.SPACES_STAGING_WRITER_PASSWORD,
    }
  : undefined;
if (provisionFixtures) {
  assert(viewer.password, 'Set SPACES_STAGING_VIEWER_PASSWORD before creating the staging viewer');
  assert(!writer || writer.password, 'Set SPACES_STAGING_WRITER_PASSWORD before creating the staging writer');
  assert(!writer || writer.email !== viewer.email, 'Use different email addresses for the staging roles');
}

if (createProject || process.argv.includes('--enable-features')) {
  const superAdmin = new MedplumClient({ baseUrl: baseUrl.href });
  let login = await superAdmin.startLogin(credentials);
  if (!login.code) {
    const membership = login.memberships?.find((candidate) => candidate.project?.display === 'Super Admin');
    assert(membership?.id, 'This login needs the Super Admin profile to provision the project');
    login = await superAdmin.post('auth/profile', { login: login.login, profile: membership.id });
  }
  await superAdmin.processCode(login.code);
  assert((await superAdmin.get('auth/me')).project.superAdmin);
  if (createProject) {
    const name = process.env.SPACES_STAGING_PROJECT_NAME ?? 'Spaces Synthetic Staging';
    const matches = (await superAdmin.searchResources('Project', { name })).filter((p) => p.name === name);
    assert(matches.length <= 1, 'Select the staging project by ID when project names are duplicated');
    const target =
      matches[0] ??
      (await superAdmin.post(superAdmin.fhirUrl('Project', '$init'), { name, ownerEmail: credentials.email }));
    assert(target.id && !target.superAdmin, 'Expected a synthetic staging project');
    projectId = target.id;
  }
  const target = await superAdmin.readResource('Project', projectId);
  assert(!target.superAdmin, 'Choose a synthetic project other than Super Admin');
  const features = [...new Set([...(target.features ?? []), 'ai', 'bots', ...(staging ? ['ai-realtime'] : [])])];
  if (features.length !== target.features?.length) {
    await superAdmin.patchResource('Project', projectId, [{ op: 'add', path: '/features', value: features }]);
  }
}
let login = await medplum.startLogin({ ...credentials, projectId });
if (!login.code) {
  const membership = login.memberships?.find((candidate) => candidate.project?.reference === `Project/${projectId}`);
  assert(membership?.id, 'The login does not have access to the requested local project');
  login = await medplum.post('auth/profile', { login: login.login, profile: membership.id });
}
assert(login.code, 'Project login did not provide an authorization code');
await medplum.processCode(login.code);
const { project, membership } = await medplum.get('auth/me');
assert.equal(project.id, projectId);
assert(!project.superAdmin && membership.admin, 'Provisioning requires a synthetic project administrator');
assert(project.features?.includes('ai') && project.features?.includes('bots'), 'Enable ai and bots on the project');
console.log(`Spaces project ${projectId}`);

const definitions = [
  {
    identifier: 'ai-fhir-request-tools',
    streamingEnabled: false,
    prompt: [
      'Trợ giúp nghiệp vụ cho nhóm khám chữa bệnh. Tra cứu hồ sơ đúng bệnh nhân. Nếu có nhiều người trùng tên, yêu cầu người dùng chọn. Tạo bản xem trước cho mọi thay đổi.',
      'Người yêu cầu đang đăng nhập bằng hồ sơ {{ref}}.',
    ],
  },
  {
    identifier: 'ai-resource-summary-sse',
    streamingEnabled: true,
    prompt: [
      'Tóm tắt ngắn gọn kết quả tra cứu, kèm nguồn FHIR. Nêu rõ khi dữ liệu thiếu, bị giới hạn hoặc cần xác nhận.',
    ],
  },
  {
    identifier: 'ai-component-generator-sse',
    streamingEnabled: true,
    prompt: ['Vẽ chuỗi thời gian của kết quả định lượng hoặc thống kê trạng thái từ những bản ghi đã tra cứu.'],
  },
];

const installed = new Map();
for (const { identifier, streamingEnabled, prompt } of definitions) {
  const botIdentifier = { system: 'https://www.medplum.com/bots', value: identifier };
  const promptIdentifier = { system: 'http://medplum.com/ai-spaces', value: identifier };
  const promptQuery = identifierQuery(promptIdentifier);
  const ownPrompt = await findOwn('Communication', promptQuery);
  if (!ownPrompt) {
    const created = await medplum.createResourceIfNoneExist(
      {
        resourceType: 'Communication',
        status: 'completed',
        identifier: [promptIdentifier],
        payload: prompt.map((contentString) => ({ contentString })),
      },
      promptQuery.toString()
    );
    assert.equal(created.meta?.project, projectId);
  }

  const botProperties = { name: identifier, runtimeVersion: 'vmcontext', runAsUser: true, streamingEnabled };
  const botQuery = identifierQuery(botIdentifier);
  let bot = await findOwn('Bot', botQuery);
  bot ??= await medplum.createResourceIfNoneExist(
    {
      resourceType: 'Bot',
      identifier: [botIdentifier],
      ...botProperties,
    },
    botQuery.toString()
  );
  assert.equal(bot.meta?.project, projectId);
  const propertyChanges = Object.entries(botProperties)
    .filter(([key, value]) => bot[key] !== value)
    .map(([key, value]) => ({ op: 'add', path: `/${key}`, value }));
  if (propertyChanges.length) {
    bot = await medplum.patchResource('Bot', bot.id, propertyChanges);
  }

  const filename = `${identifier}.js`;
  const {
    outputFiles: [output],
  } = await build({
    entryPoints: [fileURLToPath(new URL(`../src/spaces/${identifier}.ts`, import.meta.url))],
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    bundle: true,
    write: false,
    footer: { js: 'Object.assign(exports, module.exports);' },
  });
  const fingerprintSystem = 'https://www.medplum.com/bots/local-source-sha256';
  const fingerprint = createHash('sha256').update(output.contents).digest('hex');
  if (
    process.argv.includes('--redeploy') ||
    !bot.executableCode?.url ||
    !bot.identifier?.some(({ system, value }) => system === fingerprintSystem && value === fingerprint)
  ) {
    await medplum.post(medplum.fhirUrl('Bot', bot.id, '$deploy'), { code: output.text, filename });
    bot = await medplum.readResource('Bot', bot.id, { cache: 'no-cache' });
    await medplum.patchResource('Bot', bot.id, [
      {
        op: 'add',
        path: '/identifier',
        value: [
          ...(bot.identifier ?? []).filter(({ system }) => system !== fingerprintSystem),
          { system: fingerprintSystem, value: fingerprint },
        ],
      },
    ]);
  }
  installed.set(identifier, bot.id);
  console.log(`${identifier} → ${bot.id}`);
}

if (process.argv.includes('--verify')) {
  const translator = await medplum.executeBot(
    installed.get('ai-fhir-request-tools'),
    aiInput('Tìm bệnh nhân giả lập tên Phạm Kiểm Thử. Phải dùng công cụ tìm bệnh nhân.')
  );
  const calls = JSON.parse(translator.parameter?.find(({ name }) => name === 'tool_calls')?.valueString ?? '[]');
  assert(
    calls.some((call) => call.function?.name === 'find_patient'),
    'GPT-6 Luna did not return a find_patient tool call'
  );

  const summaryId = installed.get('ai-resource-summary-sse');
  const summaryInput = aiInput(
    'Trả lời bằng tiếng Việt rằng phiên nghiệm thu đang hoạt động. Chỉ trả lời một câu ngắn.'
  );
  const summary = await runStreaming(summaryId, summaryInput);
  assert(
    summary.some((frame) => frame.content?.trim()) && summary.at(-1) === '[DONE]',
    'Missing summary SSE content or terminator'
  );
  assert(!summary.some((frame) => frame.error), 'Model summary returned an error');
  const failedSummary = await runStreaming(summaryId, { resourceType: 'Parameters' });
  assert(
    failedSummary.some((frame) => frame.error) && failedSummary.at(-1) === '[DONE]',
    'Missing error SSE frame or terminator'
  );

  const controller = new AbortController();
  const disconnectedResponse = await requestStream(summaryId, summaryInput, controller.signal);
  assert(disconnectedResponse.ok && disconnectedResponse.headers.get('Content-Type')?.startsWith('text/event-stream'));
  controller.abort();
  await assert.rejects(disconnectedResponse.text(), { name: 'AbortError' });
  const chartInput = aiInput('Vẽ biểu đồ cột cho số lượng công việc theo trạng thái.');
  chartInput.parameter.push({
    name: 'fhirData',
    valueString: JSON.stringify([
      { resourceType: 'Task', id: 'synthetic-chart-task', status: 'requested', intent: 'order' },
    ]),
  });
  const chartFrames = await runStreaming(installed.get('ai-component-generator-sse'), chartInput);
  const chart = chartFrames.find((frame) => frame.chart)?.chart;
  assert.equal(chart?.kind, 'bar');
  assert.deepEqual(chart.series[0].points, [{ label: 'requested', value: 1 }]);
  assert.equal(chartFrames.at(-1), '[DONE]');
  console.log('Verified GPT-6 Luna tool selection, summary SSE, chart data, errors and client disconnect.');
}

if (provisionFixtures) {
  const settings = await medplum.get(`admin/projects/${projectId}`);
  assert.equal(settings.project.id, projectId);
  const setting = settings.project.setting ?? [];
  if (!setting.some((current) => current.name === settingName && current.valueBoolean === true)) {
    await medplum.post(`admin/projects/${projectId}/settings`, [
      ...setting.filter((current) => current.name !== settingName),
      { name: settingName, valueBoolean: true },
    ]);
  }
  const fixtures = await seedSpacesFixtures(medplum, projectId, viewer, writer);
  console.log(`Synthetic patient ${fixtures.patient.id}, restricted patient ${fixtures.hidden.id}.`);
  if (process.argv.includes('--verify-actions')) {
    await verifySpacesActions(medplum, fixtures, viewer, writer);
  }
  if (process.argv.includes('--activate')) {
    const current = await medplum.get(`admin/projects/${projectId}`, { cache: 'no-cache' });
    const settings = current.project.setting ?? [];
    if (settings.some((setting) => setting.name === 'spacesDirectAi')) {
      await medplum.post(
        `admin/projects/${projectId}/settings`,
        settings.filter((setting) => setting.name !== 'spacesDirectAi')
      );
    }
    console.log('Enabled the three-bot workflow in Provider.');
  }
}

function identifierQuery({ system, value }) {
  return new URLSearchParams({ identifier: `${system}|${value}`, _count: '50' });
}

async function findOwn(type, query) {
  const owned = (await medplum.searchResources(type, query, { cache: 'no-cache' })).filter(
    ({ meta }) => meta?.project === projectId
  );
  assert(owned.length <= 1, `Resolve duplicate project-owned ${type} resources for ${query.get('identifier')}`);
  return owned[0];
}

function aiInput(content) {
  return {
    resourceType: 'Parameters',
    parameter: [
      { name: 'messages', valueString: JSON.stringify([{ role: 'user', content }]) },
      { name: 'model', valueString: 'gpt-6-luna' },
      { name: 'reasoning_effort', valueString: 'low' },
    ],
  };
}

function requestStream(id, input, signal) {
  return medplum.wrappedFetch(medplum.fhirUrl('Bot', id, '$execute').toString(), {
    method: 'POST',
    headers: { 'Content-Type': ContentType.FHIR_JSON, Accept: 'text/event-stream' },
    body: JSON.stringify(input),
    signal,
  });
}

async function runStreaming(id, input) {
  const response = await requestStream(id, input, AbortSignal.timeout(60000));
  assert(response.ok && response.headers.get('Content-Type')?.startsWith('text/event-stream'), 'Expected SSE');
  return (await response.text())
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => {
      const frame = line.slice(5).trim();
      return frame === '[DONE]' ? frame : JSON.parse(frame);
    });
}
