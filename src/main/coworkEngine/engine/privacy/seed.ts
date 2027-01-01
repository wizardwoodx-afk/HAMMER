// Idempotent bootstrap for the privacy subsystem.
//
// Seeds the baseline privacy policies, the baseline retention policies, and two
// demo consent grants for the 'ops' principal so consent-gated paths are
// demonstrable without a live user flow. Every step checks before it writes.

import { attempt } from './types'
import type { Result } from './types'
import { privacyRepositories } from './types'
import { ensurePoliciesSeeded } from './policy-engine'
import { retention } from './retention'
import { consent } from './consent'

interface DemoGrant {
  readonly principal: string
  readonly purpose: string
  readonly grantedKinds: ['email', 'phone']
  readonly note: string
}

const DEMO_GRANTS: ReadonlyArray<DemoGrant> = [
  {
    principal: 'ops',
    purpose: 'workflow',
    grantedKinds: ['email', 'phone'],
    note: 'Demo grant: ops principal may process emails and phones for workflow purposes.',
  },
  {
    principal: 'ops',
    purpose: 'egress',
    grantedKinds: ['email', 'phone'],
    note: 'Demo grant: ops principal may send emails and phones out for egress purposes.',
  },
]

/** Seed demo grants, leaving existing live grants untouched. */
async function ensureConsentsSeeded(): Promise<{ seeded: number }> {
  let seeded = 0
  const repo = privacyRepositories().consentGrants
  for (const demo of DEMO_GRANTS) {
    const existing = await repo.findLive(demo.principal, demo.purpose)
    if (existing !== null) continue
    const granted = await consent.grant({
      principal: demo.principal,
      purpose: demo.purpose,
      grantedKinds: demo.grantedKinds,
      note: demo.note,
    })
    if (!granted.ok) throw granted.error
    seeded += 1
  }
  return { seeded }
}

/** Seed the whole subsystem; returns whether anything was created. */
export async function ensurePrivacySeeded(): Promise<Result<{ seeded: boolean }>> {
  return attempt(async () => {
    const policies = await ensurePoliciesSeeded()
    if (!policies.ok) throw policies.error
    const retentionSeeded = await retention.ensureSeeded()
    if (!retentionSeeded.ok) throw retentionSeeded.error
    const consents = await ensureConsentsSeeded()
    return {
      seeded: policies.value.seeded + retentionSeeded.value.seeded + consents.seeded > 0,
    }
  })
}
