// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { Alert, Button, Title } from '@mantine/core';
import { showNotification } from '@mantine/notifications';
import type { InternalSchemaElement, WithId } from '@medplum/core';
import { deepClone, getElementDefinition, OperationOutcomeError, preconditionFailed } from '@medplum/core';
import type { Project, ProjectSetting } from '@medplum/fhirtypes';
import { ResourcePropertyInput, useMedplum } from '@medplum/react';
import type { FormEvent, JSX } from 'react';
import { useEffect, useState } from 'react';
import { getProjectId } from '../utils';

export function SecretsPage(): JSX.Element {
  const medplum = useMedplum();
  const projectId = getProjectId(medplum);
  const project = medplum.readResource('Project', projectId).read();
  const [schemaLoaded, setSchemaLoaded] = useState(false);

  useEffect(() => {
    medplum
      .requestSchema('Project')
      .then(() => setSchemaLoaded(true))
      .catch(console.log);
  }, [medplum]);

  if (!schemaLoaded) {
    return <div>Loading...</div>;
  }

  return <ProjectSecretsForm key={projectId} project={project} />;
}

function ProjectSecretsForm({ project }: { readonly project: WithId<Project> }): JSX.Element {
  const medplum = useMedplum();
  const [secrets, setSecrets] = useState<ProjectSetting[]>(() => deepClone(project.secret ?? []));
  const [version, setVersion] = useState(project.meta?.versionId);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saveError, setSaveError] = useState<string>();

  async function saveSecrets(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (saving || conflict) {
      return;
    }
    if (!version) {
      setSaveError('Reload this page before saving project secrets.');
      return;
    }

    setSaving(true);
    setSaveError(undefined);
    try {
      const updated = await medplum.patchResource(
        'Project',
        project.id,
        [{ op: 'add', path: '/secret', value: secrets }],
        {
          headers: { 'If-Match': `W/"${version}"` },
        }
      );
      setVersion(updated.meta?.versionId);
      showNotification({ color: 'green', message: 'Saved' });
    } catch (err) {
      if (err instanceof OperationOutcomeError && err.outcome.id === preconditionFailed.id) {
        setConflict(true);
        setSaveError(
          'This project changed after you opened Secrets. Reload the page and review the latest secrets before saving.'
        );
      } else {
        setSaveError('Could not save project secrets. Check the secret name and value, then try again.');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form noValidate autoComplete="off" onSubmit={saveSecrets}>
      <Title>Project Secrets</Title>
      <p>Use project secrets to store sensitive information such as API keys or other access credentials.</p>
      <p>
        For Spaces, use <code>OPENAI_API_KEY</code> as the secret name and select the <code>string</code> value type.
      </p>
      {saveError && (
        <Alert color="red" role="alert">
          {saveError}
        </Alert>
      )}
      <ResourcePropertyInput
        property={getElementDefinition('Project', 'secret') as InternalSchemaElement}
        name="secret"
        path="Project.secret"
        defaultValue={secrets}
        onChange={setSecrets}
        outcome={undefined}
      />
      <Button type="submit" loading={saving} disabled={conflict}>
        Save
      </Button>
    </form>
  );
}
