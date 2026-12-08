// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0

import type { Patient, Reference } from '@medplum/fhirtypes';

export interface SpacesActionPreview {
  kind: 'appointment' | 'patient-update' | 'task' | 'service-request' | 'service-request-review';
  details: Record<string, string | string[]>;
  expiresAt: number;
  token: string;
  result?: { status: 'confirmed'; reference: string; delivery?: SpacesSimulationDelivery } | { status: 'cancelled' };
}

export interface SpacesSimulationDelivery {
  status: 'accepted' | 'rejected' | 'retry';
  receipt?: string;
}

export interface SpacesChart {
  kind: 'line' | 'bar';
  title: string;
  xAxis?: 'date' | 'age';
  series: {
    label: string;
    unit?: string;
    points: { label: string; value: number; reference?: string; age?: number }[];
  }[];
  partial: boolean;
}

export interface Message {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  resources?: string[];
  componentCode?: string;
  chart?: SpacesChart;
  actionPreview?: SpacesActionPreview;
  communicationId?: string;
  selectedPatients?: (Patient | Reference<Patient>)[];
}

export interface GeneratedComponent {
  code?: string;
  chart?: SpacesChart;
  resources?: string[];
}
