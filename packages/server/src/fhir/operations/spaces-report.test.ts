// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import type { Interval } from '../../util/date';
import { utilizationMinutes } from './spaces-report';

function interval(start: string, end: string): Interval {
  return { start: new Date(`2027-02-02T${start}:00+07:00`), end: new Date(`2027-02-02T${end}:00+07:00`) };
}

test('counts overlapping bookings once and clips them to open minutes', () => {
  expect(
    utilizationMinutes(
      [interval('10:00', '11:00'), interval('10:30', '12:00')],
      [interval('09:30', '10:35'), interval('10:15', '11:20'), interval('12:00', '12:30')]
    )
  ).toEqual({ availableMinutes: 120, bookedMinutes: 80, utilizationPercent: 66.7 });
});

test('has no utilization percentage for a practitioner with no open minutes', () => {
  expect(utilizationMinutes([], [interval('10:00', '11:00')])).toEqual({
    availableMinutes: 0,
    bookedMinutes: 0,
    utilizationPercent: null,
  });
});
