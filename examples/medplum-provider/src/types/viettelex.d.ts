// SPDX-FileCopyrightText: Copyright Orangebot, Inc. and Medplum contributors
// SPDX-License-Identifier: Apache-2.0

declare module '@viettelex/core' {
  interface InputHandle {
    (): void;
    readonly engine: { reset(): void };
  }

  export function attach(
    element: HTMLTextAreaElement,
    options: { inputMethod: 'telex'; enabled: boolean; toggleKey: null }
  ): Promise<InputHandle>;
}
