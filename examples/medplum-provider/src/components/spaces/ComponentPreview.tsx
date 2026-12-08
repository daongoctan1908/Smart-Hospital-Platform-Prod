// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0
import { Code, Stack, Text } from '@mantine/core';
import { formatDateTime } from '@medplum/core';
import type { JSX } from 'react';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { GeneratedComponent } from '../../types/spaces';
import { isSpacesChart } from '../../utils/spaceChart';
import { ResourceBox } from './ResourceBox';

interface ComponentPreviewProps extends GeneratedComponent {
  onResourceClick?: (ref: string) => void;
}

const tickDate = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

export function ComponentPreview({ code, chart, resources, onResourceClick }: ComponentPreviewProps): JSX.Element {
  return (
    <Stack gap="md">
      {isSpacesChart(chart) && (
        <>
          <Text fw={600}>{chart.title}</Text>
          {chart.partial && (
            <Text size="sm" c="dimmed">
              Chart shows a subset of matching data.
            </Text>
          )}
          {chart.series.map((series, index) => {
            const isTrend = chart.kind === 'line';
            const showAge = chart.xAxis === 'age';
            const Chart = isTrend ? LineChart : BarChart;
            const data = series.points.map(({ label, value, age }) => {
              const time = showAge ? age : Date.parse(label);
              return { label, value, ...(isTrend && { time }) };
            });
            return (
              <Stack key={index} gap="xs">
                <Text size="sm">
                  {series.label}
                  {series.unit ? ` (${series.unit})` : ''}
                </Text>
                <ResponsiveContainer width="100%" height={220}>
                  <Chart data={data}>
                    <CartesianGrid strokeDasharray="3 3" />
                    {isTrend ? (
                      <XAxis
                        dataKey="time"
                        type="number"
                        scale={showAge ? 'linear' : 'time'}
                        domain={['dataMin', 'dataMax']}
                        fontSize={11}
                        tickFormatter={(time: number) =>
                          showAge
                            ? `${time.toLocaleString(undefined, { maximumFractionDigits: 1 })} tháng`
                            : tickDate.format(time)
                        }
                      />
                    ) : (
                      <XAxis dataKey="label" fontSize={11} />
                    )}
                    <YAxis fontSize={11} width={56} />
                    <Tooltip
                      labelFormatter={(label) => {
                        if (typeof label !== 'number') {
                          return label;
                        }
                        return showAge
                          ? `${label.toLocaleString(undefined, { maximumFractionDigits: 2 })} tháng`
                          : formatDateTime(new Date(label).toISOString());
                      }}
                    />
                    {isTrend ? (
                      <Line dataKey="value" name={series.unit || 'Value'} stroke="#1971c2" />
                    ) : (
                      <Bar dataKey="value" name={series.label} fill="#1971c2" />
                    )}
                  </Chart>
                </ResponsiveContainer>
              </Stack>
            );
          })}
        </>
      )}
      {code && (
        <Code block style={{ whiteSpace: 'pre-wrap' }}>
          {code}
        </Code>
      )}
      {resources?.map((ref) => (
        <ResourceBox key={ref} resourceReference={ref} onClick={onResourceClick ?? (() => undefined)} />
      ))}
    </Stack>
  );
}
