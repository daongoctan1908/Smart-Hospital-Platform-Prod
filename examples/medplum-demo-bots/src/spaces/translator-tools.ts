// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0

const string = { type: 'string' };
const date = { ...string, description: 'Date in YYYY-MM-DD format' };
const patient = { ...string, description: 'Patient/id from the selected patients or a tool result' };

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[]): unknown {
  return {
    type: 'function',
    function: {
      name,
      description,
      strict: false,
      parameters: { type: 'object', properties, required, additionalProperties: false },
    },
  };
}

export const translatorTools = [
  tool(
    'find_patient',
    'Find matching patients by name, optional birth date or medical-record identifier.',
    {
      name: string,
      birthDate: date,
      identifier: string,
    },
    []
  ),
  tool(
    'find_appointments',
    'Find available slots in the requested date range. Dates are inclusive.',
    {
      from: date,
      to: date,
      practitioner: string,
      location: string,
      service: string,
    },
    ['from', 'to']
  ),
  tool(
    'search_records',
    'Read accessible clinical or operational records. Supply a patient for individual clinical records. For booked appointments and schedules, filter by practitioner and the requested dates.',
    {
      type: {
        type: 'string',
        enum: [
          'Patient',
          'Practitioner',
          'Location',
          'Observation',
          'Condition',
          'Encounter',
          'MedicationRequest',
          'AllergyIntolerance',
          'DiagnosticReport',
          'Appointment',
          'Schedule',
          'Task',
          'ServiceRequest',
        ],
      },
      patient,
      practitioner: { ...string, description: 'Practitioner reference or name for booked appointments and schedules' },
      name: string,
      code: string,
      status: string,
      from: date,
      to: date,
    },
    ['type']
  ),
  tool(
    'plot_observations',
    'Plot observation values for a named patient over the complete requested date range. Use growth for weight, height or head circumference by age. Use a specific LOINC code for a trend such as HbA1c.',
    {
      patient,
      kind: { type: 'string', enum: ['trend', 'growth'] },
      code: {
        ...string,
        description:
          'For growth, use height, weight, or head-circumference; omit to show all three. Otherwise use an exact Observation code such as 4548-4 or http://loinc.org|4548-4.',
      },
      from: date,
      to: date,
    },
    ['patient', 'kind']
  ),
  tool(
    'run_report',
    'Calculate a complete operational report for a date range. Utilization measures booked minutes divided by open minutes. Laboratory counts orders by status. Use for clinic-wide totals, not search_records.',
    {
      kind: { type: 'string', enum: ['utilization', 'laboratory'] },
      from: date,
      to: date,
      timezone: { ...string, description: 'Use the requested IANA timezone, such as Asia/Ho_Chi_Minh, if specified' },
      practitioner: { ...string, description: 'Optional unique practitioner name or reference for utilization' },
    },
    ['kind', 'from', 'to']
  ),
  tool(
    'preview_appointment',
    'Draft an appointment using a slot returned by find_appointments. This does not book the appointment.',
    {
      patient,
      slot: { ...string, description: 'The option key returned by find_appointments' },
    },
    ['patient', 'slot']
  ),
  tool(
    'preview_task',
    'Draft an administrative follow-up task for a selected patient.',
    {
      patient,
      description: string,
    },
    ['patient', 'description']
  ),
  tool(
    'preview_patient_update',
    'Draft a change to one allowed patient contact field after the user specifies the new value.',
    {
      patient,
      field: { type: 'string', enum: ['phone', 'email'] },
      value: string,
    },
    ['patient', 'field', 'value']
  ),
  tool(
    'preview_service_request',
    'Draft a local simulated referral or lab order for a selected patient.',
    {
      patient,
      category: { type: 'string', enum: ['referral', 'laboratory'] },
      description: string,
    },
    ['patient', 'category', 'description']
  ),
  tool(
    'set_visualization',
    'Visualize returned observations as a time series or operational records as counts.',
    {},
    []
  ),
];
