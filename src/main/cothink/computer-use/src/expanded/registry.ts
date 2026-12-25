/**
 * ComputeruseZonePatterns Registry
 *
 * Registry for the computeruseZonePatterns expansion family.
 *
 */

import { CuZoneAuthDialogsPattern_SPEC, cuZoneAuthDialogsMeta } from './cu-zone-auth-dialogs';
import { CuZoneDeleteConfirmPattern_SPEC, cuZoneDeleteConfirmMeta } from './cu-zone-delete-confirm';
import { CuZonePaymentFormsPattern_SPEC, cuZonePaymentFormsMeta } from './cu-zone-payment-forms';
import { CuZoneFilePermsPattern_SPEC, cuZoneFilePermsMeta } from './cu-zone-file-perms';
import { CuZoneMailSendPattern_SPEC, cuZoneMailSendMeta } from './cu-zone-mail-send';
import { CuZonePrivacyIncognitoPattern_SPEC, cuZonePrivacyIncognitoMeta } from './cu-zone-privacy-incognito';

export const ComputeruseZonePatternsRegistry: Readonly<Record<string, { readonly spec: unknown; readonly meta: { readonly key: string; readonly family: string; readonly module: string; readonly version: number } }>> = {
  'cu-zone-auth-dialogs': { spec: CuZoneAuthDialogsPattern_SPEC, meta: cuZoneAuthDialogsMeta },
  'cu-zone-delete-confirm': { spec: CuZoneDeleteConfirmPattern_SPEC, meta: cuZoneDeleteConfirmMeta },
  'cu-zone-payment-forms': { spec: CuZonePaymentFormsPattern_SPEC, meta: cuZonePaymentFormsMeta },
  'cu-zone-file-perms': { spec: CuZoneFilePermsPattern_SPEC, meta: cuZoneFilePermsMeta },
  'cu-zone-mail-send': { spec: CuZoneMailSendPattern_SPEC, meta: cuZoneMailSendMeta },
  'cu-zone-privacy-incognito': { spec: CuZonePrivacyIncognitoPattern_SPEC, meta: cuZonePrivacyIncognitoMeta },
};

export function computeruseZonePatternsKeys(): readonly string[] {
  return Object.keys(ComputeruseZonePatternsRegistry).sort();
}

export function computeruseZonePatternsCount(): number {
  return Object.keys(ComputeruseZonePatternsRegistry).length;
}
