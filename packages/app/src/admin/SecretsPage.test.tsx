// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { Notifications } from '@mantine/notifications';
import { MockClient } from '@medplum/mock';
import { MedplumProvider } from '@medplum/react';
import { MemoryRouter } from 'react-router';
import { AppRoutes } from '../AppRoutes';
import { act, fireEvent, render, screen } from '../test-utils/render';

let medplum: MockClient;

async function setup(url: string): Promise<void> {
  await act(async () => {
    render(
      <MedplumProvider medplum={medplum}>
        <MemoryRouter initialEntries={[url]} initialIndex={0}>
          <Notifications />
          <AppRoutes />
        </MemoryRouter>
      </MedplumProvider>
    );
  });
}

describe('SecretsPage', () => {
  beforeEach(async () => {
    medplum = new MockClient();
    medplum.setActiveLoginOverride({
      accessToken: '123',
      refreshToken: '456',
      profile: {
        reference: 'Practitioner/124',
      },
      project: {
        reference: 'Project/123',
      },
    });
    const project = await medplum.readResource('Project', '123');
    await medplum.updateResource(project);
  });

  test('Renders', async () => {
    await setup('/admin/secrets');
    expect(await screen.findByText('Project Secrets')).toBeInTheDocument();
  });

  test('Add and submit', async () => {
    await setup('/admin/secrets');
    expect(await screen.findByTitle('Add Secret')).toBeInTheDocument();

    // Click the "Add" button
    await act(async () => {
      fireEvent.click(screen.getByTitle('Add Secret'));
    });

    // Enter the secret name
    await act(async () => {
      fireEvent.change(screen.getByTestId('name'), { target: { value: 'foo' } });
    });

    // Enter the secret value
    await act(async () => {
      fireEvent.change(screen.getByTestId('value[x]'), { target: { value: 'bar' } });
    });

    // Click the "Save" button
    await act(async () => {
      fireEvent.click(screen.getByText('Save'));
    });

    // Wait for the toast
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    const updated = await medplum.readResource('Project', '123', { cache: 'no-cache' });
    expect(updated.secret).toEqual([{ name: 'foo', valueString: 'bar' }]);
  });

  test('Keeps a newer secret when a form opened on the previous version is submitted', async () => {
    const project = await medplum.readResource('Project', '123');
    await medplum.updateResource({ ...project, secret: [{ name: 'OLD_NAME', valueString: 'test-value' }] });
    await setup('/admin/secrets');
    const save = await screen.findByRole('button', { name: 'Save' });

    const concurrent = await medplum.readResource('Project', '123', { cache: 'no-cache' });
    await medplum.updateResource({ ...concurrent, secret: [{ name: 'OPENAI_API_KEY', valueString: 'test-value' }] });
    fireEvent.click(save);

    expect(await screen.findByText(/This project changed after you opened Secrets\./)).toBeInTheDocument();
    expect(save).toBeDisabled();
    const latest = await medplum.readResource('Project', '123', { cache: 'no-cache' });
    expect(latest.secret).toEqual([{ name: 'OPENAI_API_KEY', valueString: 'test-value' }]);
  });
});
