// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { Alert, Button, Stack, Text } from '@mantine/core';
import { getExtension, getReferenceString, normalizeErrorString } from '@medplum/core';
import type { Parameters, ServiceRequest } from '@medplum/fhirtypes';
import { useMedplum } from '@medplum/react';
import type { JSX } from 'react';
import { useState } from 'react';
import type { SpacesActionPreview, SpacesSimulationDelivery } from '../../types/spaces';
import { ActionPreviewCard, SimulationDeliveryStatus } from './ActionPreviewCard';

const SIMULATION_TAG = 'https://medplum.com/fhir/CodeSystem/spaces-action';
const DISPATCH_URL = 'https://medplum.com/fhir/StructureDefinition/spaces-simulation-dispatch';

export function SimulatedOrderReview({ order }: { order: ServiceRequest }): JSX.Element | null {
  const medplum = useMedplum();
  const [preview, setPreview] = useState<SpacesActionPreview>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [decision, setDecision] = useState<SpacesSimulationDelivery>();
  const codes = order.meta?.tag?.filter(({ system }) => system === SIMULATION_TAG).map(({ code }) => code);
  if (!codes?.includes('simulation')) {
    return null;
  }
  const dispatch = getExtension(order, DISPATCH_URL)?.extension;
  const status = dispatch?.find(({ url }) => url === 'status')?.valueCode;
  const receipt = dispatch?.find(({ url }) => url === 'receipt')?.valueString;
  let delivery = decision;
  if (!delivery && (status === 'accepted' || status === 'rejected')) {
    delivery = { status, receipt };
  }
  if (!delivery && status === 'pending') {
    delivery = { status: 'retry' };
  }
  if (delivery?.status === 'accepted' || delivery?.status === 'rejected') {
    return <SimulationDeliveryStatus delivery={delivery} />;
  }
  if (codes.includes('simulation-approved') && !delivery) {
    return (
      <Text size="sm" c="green.8">
        Approved for local simulation
      </Text>
    );
  }
  if (order.status !== 'draft' && delivery?.status !== 'retry') {
    return null;
  }

  const review = async (): Promise<void> => {
    setLoading(true);
    setError(undefined);
    try {
      const response = await medplum.post<Parameters>(medplum.fhirUrl('$spaces-preview'), {
        action: JSON.stringify({
          kind: 'service-request-review',
          patient: order.subject?.reference,
          request: getReferenceString(order),
        }),
      });
      const data = response.parameter?.find(({ name }) => name === 'preview')?.valueString;
      if (!data) {
        throw new Error('No clinical review is available');
      }
      setPreview(JSON.parse(data) as SpacesActionPreview);
    } catch (failure) {
      setError(normalizeErrorString(failure));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Stack gap="xs">
      {error && <Alert color="red">{error}</Alert>}
      {preview ? (
        <ActionPreviewCard
          message={{ role: 'assistant', content: null, actionPreview: preview }}
          onDecision={(result) => {
            if (result.status === 'cancelled') {
              setPreview(undefined);
            } else if (result.delivery) {
              setDecision(result.delivery);
              setPreview(undefined);
            }
          }}
        />
      ) : (
        <>
          {delivery && <SimulationDeliveryStatus delivery={delivery} />}
          <Button variant="light" size="xs" loading={loading} onClick={review}>
            {delivery?.status === 'retry' ? 'Duyệt gửi lại' : 'Review simulated order'}
          </Button>
        </>
      )}
    </Stack>
  );
}
