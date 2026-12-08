// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { Alert, Button, Group, Paper, Stack, Text } from '@mantine/core';
import { formatDateTime, normalizeErrorString } from '@medplum/core';
import type { Parameters } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react';
import type { JSX } from 'react';
import { useRef, useState } from 'react';
import type { Message, SpacesActionPreview, SpacesSimulationDelivery } from '../../types/spaces';
import { saveActionResult } from '../../utils/spacePersistence';
import { Markdown } from './Markdown';
import classes from './SpacesInbox.module.css';

const TITLES: Record<SpacesActionPreview['kind'], string> = {
  appointment: 'Review appointment booking',
  'patient-update': 'Review patient contact update',
  task: 'Review follow-up task',
  'service-request': 'Review simulated order',
  'service-request-review': 'Clinical approval for simulation',
};

const LABELS: Record<string, string> = {
  patient: 'Patient',
  clinicians: 'Clinician',
  facilities: 'Facility',
  service: 'Service',
  start: 'Start',
  end: 'End',
  field: 'Contact field',
  before: 'Current value',
  after: 'New value',
  description: 'Description',
  status: 'Status',
  category: 'Category',
};

const CONFIRMED_LABELS: Partial<Record<SpacesActionPreview['kind'], string>> = {
  'service-request': 'Draft saved',
  'service-request-review': 'Simulation approved',
};

export function ActionPreviewCard({
  message,
  openResource,
  onDecision,
}: {
  message: Message & { actionPreview: SpacesActionPreview };
  openResource?: (reference: string) => void;
  onDecision?: (decision: NonNullable<SpacesActionPreview['result']>) => void;
}): JSX.Element {
  const { actionPreview: preview } = message;
  const medplum = useMedplum();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(preview.result);
  const [error, setError] = useState<string>();

  const finish = async (confirmed: boolean): Promise<void> => {
    if (result || busy.current) {
      return;
    }
    busy.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const output = await medplum.post<Parameters>(medplum.fhirUrl(confirmed ? '$spaces-confirm' : '$spaces-cancel'), {
        token: preview.token,
      });
      const json = output.parameter?.find(({ name }) => name === 'result')?.valueString;
      const data: { status?: string; reference?: string; delivery?: SpacesSimulationDelivery } = JSON.parse(
        json ?? '{}'
      );
      let outcome: NonNullable<SpacesActionPreview['result']>;
      if (data.status === 'confirmed' && data.reference) {
        outcome = { status: 'confirmed', reference: data.reference, ...(data.delivery && { delivery: data.delivery }) };
      } else if (data.status === 'cancelled' && !confirmed) {
        outcome = { status: 'cancelled' };
      } else {
        throw new Error('Unable to verify the decision. Try again to check its status.');
      }
      setResult(outcome);
      onDecision?.(outcome);
      try {
        await saveActionResult(medplum, message, outcome);
      } catch {
        setError('The conversation could not save this confirmation status.');
      }
    } catch (failure) {
      setError(normalizeErrorString(failure));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const summary = message.content && (
    <div className={classes.messageContent}>
      <Markdown>{message.content}</Markdown>
    </div>
  );
  return (
    <>
      {!result && summary}
      <Paper withBorder p="sm" mt="sm" role="region" aria-label={TITLES[preview.kind]}>
        <Stack gap="xs">
          <Text fw={600}>{TITLES[preview.kind]}</Text>
          {Object.entries(preview.details).flatMap(([field, value]) => {
            const label = LABELS[field];
            if (!label) {
              return [];
            }
            let formatted = Array.isArray(value) ? value.join(', ') : value;
            if (field === 'start' || field === 'end') {
              formatted = formatDateTime(formatted);
            }
            return [
              <Text key={field} size="sm">
                <strong>{label}</strong> {formatted || '—'}
              </Text>,
            ];
          })}
          {error && <Alert color="red">{error}</Alert>}
          {result?.status === 'confirmed' && (
            <Group>
              <Text size="sm" c="green.8">
                {CONFIRMED_LABELS[preview.kind] ?? 'Confirmed'}
              </Text>
              {result.delivery && <SimulationDeliveryStatus delivery={result.delivery} />}
              {openResource && (
                <Button variant="subtle" size="xs" onClick={() => openResource(result.reference)}>
                  View saved record
                </Button>
              )}
            </Group>
          )}
          {result?.status === 'cancelled' && (
            <Text size="sm" c="dimmed">
              Cancelled
            </Text>
          )}
          {!result && (
            <Group mt="xs">
              <Button size="xs" loading={saving} onClick={() => finish(true)}>
                Confirm
              </Button>
              <Button size="xs" variant="default" disabled={saving} onClick={() => finish(false)}>
                Cancel
              </Button>
            </Group>
          )}
        </Stack>
      </Paper>
      {result && summary && (
        <details className={classes.previewHistory}>
          <summary>Phản hồi ban đầu</summary>
          {summary}
        </details>
      )}
    </>
  );
}

export function SimulationDeliveryStatus({ delivery }: { delivery: SpacesSimulationDelivery }): JSX.Element {
  const { status, receipt } = delivery;
  if (status === 'retry') {
    return <Alert color="yellow">Chưa nhận phản hồi. Bạn có thể duyệt gửi lại cùng yêu cầu.</Alert>;
  }
  return (
    <Text size="sm" c={status === 'accepted' ? 'green.8' : 'red.8'}>
      {status === 'accepted' ? 'Dịch vụ giả lập đã tiếp nhận.' : 'Dịch vụ giả lập đã từ chối.'}
      {receipt && ` Mã phản hồi ${receipt}`}
    </Text>
  );
}
