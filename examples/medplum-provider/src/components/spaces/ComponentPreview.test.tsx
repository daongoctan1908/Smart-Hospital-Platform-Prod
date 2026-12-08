// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { HomerSimpson, MockClient } from '@medplum/mock';
import { MedplumProvider } from '@medplum/react';
import type { JSX } from 'react';
import { expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '../../test-utils/render';
import { ComponentPreview } from './ComponentPreview';

function setup(ui: JSX.Element): ReturnType<typeof render> {
  return render(<MedplumProvider medplum={new MockClient()}>{ui}</MedplumProvider>);
}

test('displays historical JSX as source text without running it', () => {
  const code = `function Demo() {
  document.body.setAttribute('data-spaces-test', 'ran');
  return <div>Live preview</div>;
}`;
  setup(<ComponentPreview code={code} />);
  expect(screen.getByText(/document.body.setAttribute/)).toBeInTheDocument();
  expect(document.body).not.toHaveAttribute('data-spaces-test');
  expect(screen.queryByText('Live preview', { exact: true })).not.toBeInTheDocument();
});

test('renders validated chart labels, units and the partial-data notice', () => {
  setup(
    <ComponentPreview
      chart={{
        kind: 'line',
        title: 'Observation trends',
        partial: true,
        series: [
          {
            label: 'Systolic blood pressure',
            unit: 'mmHg',
            points: [{ label: '2026-06-03T03:00:00.000Z', value: 116 }],
          },
        ],
      }}
    />
  );
  expect(screen.getByText('Observation trends')).toBeInTheDocument();
  expect(screen.getByText('Systolic blood pressure (mmHg)')).toBeInTheDocument();
  expect(screen.getByText('Chart shows a subset of matching data.')).toBeInTheDocument();
});

test('opens the selected source resource', async () => {
  const reference = `Patient/${HomerSimpson.id}`;
  const onResourceClick = vi.fn();
  setup(<ComponentPreview resources={[reference]} onResourceClick={onResourceClick} />);
  const box = await screen.findByTestId('resource-box');
  expect(box).toHaveTextContent('Patient');
  fireEvent.click(box);
  expect(onResourceClick).toHaveBeenCalledWith(reference);
});
