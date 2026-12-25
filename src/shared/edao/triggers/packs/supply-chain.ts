/**
 * triggers/packs/supply-chain.ts — The Supply Chain pack.
 *
 * Logistics automation across ocean, air and road: delayed shipments,
 * missed carrier pickups, congested ports, slipping suppliers and
 * customs holds. Each rule encodes a real dispatcher reflex — reroute
 * perishables, price a sea-to-air upgrade, divert a dwelling container,
 * source around a single-point-of-failure supplier, fix customs papers
 * before demurrage compounds.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.shipment.delayed ::
 *     { shipmentId, carrier, mode ('sea'|'air'|'rail'|'road'),
 *       etaSlipHours, valueAtRisk, perishable: boolean,
 *       customerPromisedDate: boolean, region, runbook, title }
 *   custom.carrier.missed ::
 *     { pickupId, carrier, missedPickups30d, contractedOnTimeRate, lane,
 *       rootCause ('weather'|'capacity'|'driver_shortage'|'system'|
 *       'unknown'), title }
 *   custom.port.congested ::
 *     { portCode, vesselsWaiting, avgBerthWaitDays, dwellTimeDays,
 *       thresholdDays, title }
 *   custom.supplier.slipping ::
 *     { supplierId, poNumber, slipDays, criticality ('single_source'|
 *       'dual_source'|'multi_source'), alternateLeadTimeDays, orderValue,
 *       title }
 *   custom.customs.held ::
 *     { entryId, shipmentId, holdReason ('documentation'|'inspection'|
 *       'licensing'|'valuation'), hoursHeld, brokerAssigned: boolean,
 *       declaredValue, country, title }
 *
 * Stance: perishables and customs-paper emergencies get P0 runners;
 * high-value and single-source risk gets planners; carrier and port
 * pain gets audits, rankings and capacity plans. A 04:00 morning ETA
 * sweep opens the day with the at-risk shipment list.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the supply-chain domain. */
export const supplyChainPack: TriggerPack = {
  packId: 'supply-chain',
  name: 'Supply Chain Pack',
  description:
    'Logistics automation over shipments, carriers, ports, suppliers and customs: perishable '
    + 'cargo gets rerouted, high-value slippage gets expedite plans, congested ports trigger '
    + 'diversion decisions, slipping suppliers get alternate sourcing, and customs holds get '
    + 'paperwork runners before demurrage compounds. Planners size the options, runners act, '
    + 'prioritizers rank the day\'s risk.',
  domain: 'logistics',
  tags: ['supply-chain', 'shipment', 'carrier', 'port', 'customs', 'sourcing', 'perishable'],
  rules: [
    {
      name: 'sc-perishable-reroute-runner',
      description:
        'Reefer cargo slipping twelve-plus hours risks the whole load; the reroute runner '
        + 'executes the cold-chain playbook while the cargo is still worth saving.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.shipment.delayed', tenantId: 'tenant-default' } },
      condition: 'event.payload.perishable == true and event.payload.etaSlipHours >= 12',
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.05 }],
        instructionTemplate:
          'Perishable shipment {{event.payload.shipmentId}} on {{event.payload.carrier}} '
          + '({{event.payload.mode}}) slipped {{event.payload.etaSlipHours}}h in region '
          + '{{event.payload.region}}. Execute {{event.payload.runbook}}: nearest cold storage, '
          + 'reroute options with fresh-remaining-time math, and a save-or-salvage call.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'A reroute or cold-storage plan for {{event.payload.shipmentId}} is executed with times.',
          'The save-or-salvage decision is recorded with remaining-shelf-life evidence.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 6, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-high-value-expedite-planner',
      description:
        'A quarter-million or more at risk justifies almost any expedite spend; the planner '
        + 'prices air freight against the value at risk instead of guessing.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.shipment.delayed', tenantId: 'tenant-default' } },
      condition: 'event.payload.valueAtRisk >= 250000',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Shipment {{event.payload.shipmentId}} ({{event.payload.title}}) has '
          + '{{event.payload.valueAtRisk}} at risk with a {{event.payload.etaSlipHours}}h slip. Plan '
          + 'the expedite: air upgrade cost, partial-split options, and the cheapest path that '
          + 'protects the value.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.carrier' },
        successCriteria: [
          'An expedite plan for {{event.payload.shipmentId}} exists with at least two priced options.',
          'The recommended option is justified against the value at risk.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-promised-date-comms-writer',
      description:
        'A day-plus slip on a customer-promised delivery date breaks a promise someone made '
        + 'out loud; the writer drafts the honest notification before support tickets arrive.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.shipment.delayed', tenantId: 'tenant-default' } },
      condition: 'event.payload.customerPromisedDate == true and event.payload.etaSlipHours >= 24',
      render: {
        templateSlug: 'doc-writer',
        overrides: [],
        instructionTemplate:
          'Shipment {{event.payload.shipmentId}} carries a customer-promised date and slipped '
          + '{{event.payload.etaSlipHours}}h. Draft the proactive delay notification: new realistic '
          + 'window, why it slipped, and the goodwill gesture options for region '
          + '{{event.payload.region}}.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.region' },
        successCriteria: [
          'A delay notification for {{event.payload.shipmentId}} exists with a realistic new window.',
          'Goodwill options are listed with their cost bounds.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-sea-to-air-upgrade-planner',
      description:
        'A sea container three-plus days late is a candidate for an air bridge for its hot '
        + 'items; the planner prices the split instead of letting everything float.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.shipment.delayed', tenantId: 'tenant-default' } },
      condition: "event.payload.mode == 'sea' and event.payload.etaSlipHours >= 72",
      render: {
        templateSlug: 'planner',
        overrides: [{ path: 'model.temperature', value: 0.2 }],
        instructionTemplate:
          'Sea shipment {{event.payload.shipmentId}} is {{event.payload.etaSlipHours}}h late with '
          + '{{event.payload.valueAtRisk}} aboard. Evaluate the sea-to-air upgrade: which items justify '
          + 'air, transshipment ports en route, and the break-even value per cubic meter.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.mode' },
        successCriteria: [
          'A sea-to-air split plan for {{event.payload.shipmentId}} identifies the air-worthy items.',
          'The break-even math per item class is shown.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-portfolio-risk-prioritizer',
      description:
        'Two-day slips on 50k-plus shipments stop being individual problems and become a '
        + 'portfolio problem; the prioritizer ranks them for the daily logistics call.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.shipment.delayed', tenantId: 'tenant-default' } },
      condition: 'event.payload.etaSlipHours >= 48 and event.payload.valueAtRisk >= 50000',
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Shipment {{event.payload.shipmentId}} is a portfolio-level risk: '
          + '{{event.payload.etaSlipHours}}h slip on {{event.payload.valueAtRisk}} of goods. Rank it '
          + 'against the current at-risk book — customer commitments, value, and perishability — and '
          + 'slot it into the daily logistics call agenda.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.valueAtRisk' },
        successCriteria: [
          '{{event.payload.shipmentId}} is ranked against the at-risk book with the ranking shown.',
          'The daily-call agenda slot includes the recommended decision.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-carrier-reliability-audit',
      description:
        'Three or more missed pickups in thirty days is a pattern, not bad luck; the audit '
        + 'assembles the lane evidence for the quarterly carrier review.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.carrier.missed', tenantId: 'tenant-default' } },
      condition: 'event.payload.missedPickups30d >= 3',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Carrier {{event.payload.carrier}} missed pickup {{event.payload.pickupId}} on lane '
          + '{{event.payload.lane}} — {{event.payload.missedPickups30d}} misses in 30 days. Assemble '
          + 'the reliability audit: miss pattern, root-cause mix, and the contractual remedy available.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.lane' },
        successCriteria: [
          'A reliability audit for {{event.payload.carrier}} exists covering all 30-day misses.',
          'The contractual remedy path is named with the clause.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-carrier-sla-escalation',
      description:
        'An on-time rate under 90% from non-weather causes is a contractual breach in motion; '
        + 'the escalation case gets built before the quarterly review buries it.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.carrier.missed', tenantId: 'tenant-default' } },
      condition: "event.payload.contractedOnTimeRate <= 0.9 and event.payload.rootCause != 'weather'",
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Carrier {{event.payload.carrier}} is at {{event.payload.contractedOnTimeRate}} on-time '
          + '(pickup {{event.payload.pickupId}}, cause {{event.payload.rootCause}}). Escalate: rank '
          + 'the exposure lanes, list the impacted shipments, and prepare the SLA conversation with '
          + 'numbers they cannot argue with.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.lane' },
        successCriteria: [
          'The SLA escalation case for {{event.payload.carrier}} lists impacted shipments by lane.',
          'The demanded remedy is stated with the contractual baseline.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-carrier-capacity-backup-plan',
      description:
        'Capacity-caused misses mean the carrier is overbooked and it will happen again; the '
        + 'planner lines up backup capacity before the next pickup window.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.carrier.missed', tenantId: 'tenant-default' } },
      condition: "event.payload.rootCause == 'capacity' and event.payload.missedPickups30d >= 2",
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Carrier {{event.payload.carrier}} missed pickup {{event.payload.pickupId}} on capacity '
          + 'grounds — twice or more this month. Plan the backup: alternate carriers for lane '
          + '{{event.payload.lane}}, split-volume allocation, and trigger thresholds for shifting '
          + 'volume permanently.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.lane' },
        successCriteria: [
          'A backup-carrier plan for lane {{event.payload.lane}} exists with two alternates.',
          'Volume-shift trigger thresholds are defined in numbers.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-port-dwell-divert-runner',
      description:
        'A container dwelling 1.5x its port threshold is burning demurrage by the hour; the '
        + 'runner diverts or transships before the fee meter outruns the cargo value.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.port.congested', tenantId: 'tenant-default' } },
      condition: 'event.payload.dwellTimeDays >= event.payload.thresholdDays * 1.5',
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Port {{event.payload.portCode}} is holding containers {{event.payload.dwellTimeDays}} days '
          + 'against a {{event.payload.thresholdDays}}-day threshold. Execute the diversion runbook: '
          + 'alternate ports with current berth availability, inland-transshipment options, and the '
          + 'demurrage clock per option.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.portCode' },
        successCriteria: [
          'A diversion decision for {{event.payload.portCode}} traffic is executed or explicitly declined.',
          'Demurrage math per option is recorded.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-port-queue-watcher',
      description:
        'Forty-plus vessels at anchor is a port on the edge of a multi-week meltdown; the '
        + 'watcher tracks the queue so diversions happen before the peak, not after.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.port.congested', tenantId: 'tenant-default' } },
      condition: 'event.payload.vesselsWaiting >= 40',
      render: {
        templateSlug: 'watcher',
        overrides: [],
        instructionTemplate:
          'Port {{event.payload.portCode}} has {{event.payload.vesselsWaiting}} vessels waiting with '
          + '{{event.payload.avgBerthWaitDays}}-day average berth wait. Watch the queue curve: '
          + 'project when our booked vessels would berth and flag bookings worth re-routing.',
        contextPaths: { mission: 'event.payload.title', watch_scope: 'event.payload.portCode' },
        successCriteria: [
          'A queue-trend projection for {{event.payload.portCode}} is maintained.',
          'Our bookings at risk are flagged with re-route recommendations.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-port-berth-prioritizer',
      description:
        'Berth waits over five days turn every scheduled arrival into a gamble; the '
        + 'prioritizer ranks which of our port calls deserve premium berthing slots.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.port.congested', tenantId: 'tenant-default' } },
      condition: 'event.payload.avgBerthWaitDays >= 5',
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Port {{event.payload.portCode}} averages {{event.payload.avgBerthWaitDays}}-day berth '
          + 'waits. Rank our inbound port calls by cargo value, customer promise and perishability, '
          + 'and recommend which ones justify premium berthing or queue-jumping fees.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.portCode' },
        successCriteria: [
          'All inbound calls at {{event.payload.portCode}} are ranked with the criteria shown.',
          'Premium-slot recommendations include the fee and the time saved.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-single-source-alternate-planner',
      description:
        'A single-source supplier slipping a week or more threatens an entire BOM line; the '
        + 'planner sources alternates with qualification timelines attached.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.supplier.slipping', tenantId: 'tenant-default' } },
      condition: "event.payload.criticality == 'single_source' and event.payload.slipDays >= 7",
      render: {
        templateSlug: 'planner',
        overrides: [{ path: 'model.temperature', value: 0.15 }],
        instructionTemplate:
          'Single-source supplier {{event.payload.supplierId}} slipped PO {{event.payload.poNumber}} '
          + 'by {{event.payload.slipDays}} days ({{event.payload.orderValue}} at stake). Plan the '
          + 'alternate sourcing immediately: qualified alternates, requalification timelines, and '
          + 'the exposure date when lines stop.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.poNumber' },
        successCriteria: [
          'An alternate-sourcing plan for {{event.payload.supplierId}} exists with qualification dates.',
          'The production exposure date is computed and communicated.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 60_000, dedupWindowMs: 240_000, maxFiresPerMinute: 12, maxActiveAgents: 4, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-supplier-reliability-ranker',
      description:
        'Ten-plus-day slips earn a permanent mark; the ranker folds this supplier into the '
        + 'reliability table that drives next quarter\'s award decisions.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.supplier.slipping', tenantId: 'tenant-default' } },
      condition: 'event.payload.slipDays >= 10',
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Supplier {{event.payload.supplierId}} slipped PO {{event.payload.poNumber}} by '
          + '{{event.payload.slipDays}} days. Update the reliability ranking: their trailing slip '
          + 'record against peers, the criticality mix of what they supply, and whether they keep '
          + 'their award share next quarter.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.supplierId' },
        successCriteria: [
          'The updated reliability ranking for {{event.payload.supplierId}} is published.',
          'A keep/reduce/replace recommendation is recorded.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 1_800_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-alternate-faster-planner',
      description:
        'When an alternate source beats the slip, waiting is just loyalty to a problem; the '
        + 'planner prices the switch while the original date is still fiction.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.supplier.slipping', tenantId: 'tenant-default' } },
      condition: "event.payload.criticality != 'multi_source' and event.payload.alternateLeadTimeDays < event.payload.slipDays",
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Supplier {{event.payload.supplierId}} slipped {{event.payload.slipDays}} days on PO '
          + '{{event.payload.poNumber}}, but the alternate source delivers in '
          + '{{event.payload.alternateLeadTimeDays}} days. Plan the switch: split price, tooling or '
          + 'qualification costs, and the net days saved.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.poNumber' },
        successCriteria: [
          'A switch plan for {{event.payload.poNumber}} shows full landed-cost comparison.',
          'The net days-saved figure is computed and defensible.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-customs-docs-runner',
      description:
        'A documentation hold without a broker assigned is free money for the customs yard; '
        + 'the runner fixes the papers or gets a broker on it within the hour.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.customs.held', tenantId: 'tenant-default' } },
      condition: "event.payload.holdReason == 'documentation' and event.payload.brokerAssigned == false",
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Entry {{event.payload.entryId}} (shipment {{event.payload.shipmentId}}) is held in '
          + '{{event.payload.country}} for DOCUMENTATION with no broker assigned after '
          + '{{event.payload.hoursHeld}}h. Execute the documentation remediation now: assemble the '
          + 'missing papers, assign a broker, and get the release timeline in writing.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.holdReason' },
        successCriteria: [
          'A broker is assigned to {{event.payload.entryId}} or the papers are filed directly.',
          'A written release timeline from customs exists.',
        ],
        priority: 'P0',
      },
      firePolicy: { cooldownMs: 30_000, dedupWindowMs: 120_000, maxFiresPerMinute: 20, maxActiveAgents: 5, maxPending: 8 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-customs-licensing-planner',
      description:
        'Licensing holds need an application, not a phone call; the planner maps the permit '
        + 'path and the fastest legal route through it.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.customs.held', tenantId: 'tenant-default' } },
      condition: "event.payload.holdReason == 'licensing'",
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'Entry {{event.payload.entryId}} (shipment {{event.payload.shipmentId}}) is held in '
          + '{{event.payload.country}} for LICENSING. Plan the release: which permit authority, '
          + 'application requirements and fees, expedite options, and the legal fallback if the '
          + 'permit timeline exceeds the demurrage budget.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.country' },
        successCriteria: [
          'A permit plan for {{event.payload.entryId}} names the authority and requirements.',
          'An expedite or fallback path is specified with timelines.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-customs-long-hold-prioritizer',
      description:
        'High-value entries held past 48 hours are a finance event as much as a logistics '
        + 'one; the prioritizer escalates them over everything else in the customs queue.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.customs.held', tenantId: 'tenant-default' } },
      condition: 'event.payload.hoursHeld >= 48 and event.payload.declaredValue >= 100000',
      render: {
        templateSlug: 'prioritizer',
        overrides: [],
        instructionTemplate:
          'Entry {{event.payload.entryId}} ({{event.payload.declaredValue}} declared) has been held '
          + '{{event.payload.hoursHeld}}h in {{event.payload.country}}. Escalate it to the top of the '
          + 'customs queue: duty exposure, demurrage accrued, and the senior broker or authority '
          + 'contact that moves it.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.country' },
        successCriteria: [
          'The escalation for {{event.payload.entryId}} reaches a named authority contact.',
          'Demurrage and duty exposure are quantified in the case.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'sc-morning-eta-sweep',
      description:
        'At 04:00 the at-risk shipment count gets its morning sweep so the logistics day '
        + 'starts with a ranked board, not an inbox.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '0 4 * * *', timezone: 'UTC' } },
      condition: 'metrics.sc_at_risk_shipments > 0',
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Morning ETA sweep: {{metrics.sc_at_risk_shipments}} shipments are at risk. Produce the '
          + 'ranked board for the day — slips worsening, promises breaking, customs aging — with the '
          + 'first three actions the day team should take.',
        contextPaths: { mission: 'rule.description', runbook: 'rule.name' },
        successCriteria: [
          'The ranked at-risk board exists with all worsening slips listed.',
          'The first three actions are concrete and assigned.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'reefer-day-slip',
      description: 'A perishable sea container slips 30 hours against a promised delivery date.',
      name: 'custom.shipment.delayed',
      priority: 'urgent',
      payload: {
        shipmentId: 'SH-66001',
        carrier: 'OceanFreightCo',
        mode: 'sea',
        etaSlipHours: 30,
        valueAtRisk: 84000,
        perishable: true,
        customerPromisedDate: true,
        region: 'apac',
        runbook: 'rb-perishable-reroute',
        title: 'Reefer container slipping past its window',
      },
      mustMatch: ['sc-perishable-reroute-runner', 'sc-promised-date-comms-writer'],
      mustNotMatch: [
        'sc-high-value-expedite-planner',
        'sc-sea-to-air-upgrade-planner',
        'sc-portfolio-risk-prioritizer',
      ],
    },
    {
      exampleId: 'mega-value-sea-slip',
      description: 'A 460k sea container four days late with no promise attached.',
      name: 'custom.shipment.delayed',
      priority: 'urgent',
      payload: {
        shipmentId: 'SH-66002',
        carrier: 'OceanFreightCo',
        mode: 'sea',
        etaSlipHours: 96,
        valueAtRisk: 460000,
        perishable: false,
        customerPromisedDate: false,
        region: 'eu',
        runbook: 'rb-high-value-expedite',
        title: 'Mega-value container four days late',
      },
      mustMatch: [
        'sc-high-value-expedite-planner',
        'sc-sea-to-air-upgrade-planner',
        'sc-portfolio-risk-prioritizer',
      ],
      mustNotMatch: ['sc-perishable-reroute-runner', 'sc-promised-date-comms-writer'],
    },
    {
      exampleId: 'carrier-capacity-miss',
      description: 'A fourth capacity-caused missed pickup on the eu-north lane.',
      name: 'custom.carrier.missed',
      payload: {
        pickupId: 'PK-221',
        carrier: 'SwiftRoad',
        missedPickups30d: 4,
        contractedOnTimeRate: 0.84,
        lane: 'eu-north',
        rootCause: 'capacity',
        title: 'Repeated missed pickups on eu-north',
      },
      mustMatch: [
        'sc-carrier-reliability-audit',
        'sc-carrier-sla-escalation',
        'sc-carrier-capacity-backup-plan',
      ],
      mustNotMatch: [],
    },
    {
      exampleId: 'carrier-weather-miss',
      description: 'A single weather-caused missed pickup — excusable, nothing should spawn.',
      name: 'custom.carrier.missed',
      payload: {
        pickupId: 'PK-222',
        carrier: 'SwiftRoad',
        missedPickups30d: 1,
        contractedOnTimeRate: 0.95,
        lane: 'eu-north',
        rootCause: 'weather',
        title: 'Weather-caused missed pickup',
      },
      mustMatch: [],
      mustNotMatch: [
        'sc-carrier-reliability-audit',
        'sc-carrier-sla-escalation',
        'sc-carrier-capacity-backup-plan',
      ],
    },
    {
      exampleId: 'shanghai-berth-queue',
      description: 'Shanghai with 52 vessels at anchor and container dwell deep past threshold.',
      name: 'custom.port.congested',
      priority: 'urgent',
      payload: {
        portCode: 'CNSHA',
        vesselsWaiting: 52,
        avgBerthWaitDays: 6.5,
        dwellTimeDays: 9,
        thresholdDays: 5,
        title: 'Shanghai berth queue deepening',
      },
      mustMatch: [
        'sc-port-dwell-divert-runner',
        'sc-port-queue-watcher',
        'sc-port-berth-prioritizer',
      ],
      mustNotMatch: [],
    },
    {
      exampleId: 'single-source-week-slip',
      description: 'A single-source supplier slipping nine days on a 210k purchase order.',
      name: 'custom.supplier.slipping',
      priority: 'urgent',
      payload: {
        supplierId: 'SUP-77',
        poNumber: 'PO-99123',
        slipDays: 9,
        criticality: 'single_source',
        alternateLeadTimeDays: 14,
        orderValue: 210000,
        title: 'Single-source supplier slipping a week-plus',
      },
      mustMatch: ['sc-single-source-alternate-planner'],
      mustNotMatch: ['sc-supplier-reliability-ranker', 'sc-alternate-faster-planner'],
    },
    {
      exampleId: 'dual-source-faster-alternate',
      description: 'A dual-source supplier two weeks late while the alternate delivers in six days.',
      name: 'custom.supplier.slipping',
      payload: {
        supplierId: 'SUP-81',
        poNumber: 'PO-99187',
        slipDays: 12,
        criticality: 'dual_source',
        alternateLeadTimeDays: 6,
        orderValue: 38000,
        title: 'Dual-source supplier two weeks late',
      },
      mustMatch: ['sc-supplier-reliability-ranker', 'sc-alternate-faster-planner'],
      mustNotMatch: ['sc-single-source-alternate-planner'],
    },
    {
      exampleId: 'customs-docs-no-broker',
      description: 'A documentation hold in Germany with no broker assigned after six hours.',
      name: 'custom.customs.held',
      priority: 'urgent',
      payload: {
        entryId: 'ENT-4402',
        shipmentId: 'SH-66001',
        holdReason: 'documentation',
        hoursHeld: 6,
        brokerAssigned: false,
        declaredValue: 48000,
        country: 'DE',
        title: 'Customs hold for missing invoices',
      },
      mustMatch: ['sc-customs-docs-runner'],
      mustNotMatch: ['sc-customs-licensing-planner', 'sc-customs-long-hold-prioritizer'],
    },
    {
      exampleId: 'customs-valuation-long-hold',
      description: 'A high-value valuation dispute held for 52 hours in Brazil.',
      name: 'custom.customs.held',
      payload: {
        entryId: 'ENT-4403',
        shipmentId: 'SH-66002',
        holdReason: 'valuation',
        hoursHeld: 52,
        brokerAssigned: true,
        declaredValue: 310000,
        country: 'BR',
        title: 'High-value valuation dispute hold',
      },
      mustMatch: ['sc-customs-long-hold-prioritizer'],
      mustNotMatch: ['sc-customs-docs-runner', 'sc-customs-licensing-planner'],
    },
    {
      exampleId: 'customs-licensing-hold',
      description: 'An export-license hold on component shipments to Japan.',
      name: 'custom.customs.held',
      payload: {
        entryId: 'ENT-4404',
        shipmentId: 'SH-66003',
        holdReason: 'licensing',
        hoursHeld: 30,
        brokerAssigned: true,
        declaredValue: 22000,
        country: 'JP',
        title: 'Export license hold on components',
      },
      mustMatch: ['sc-customs-licensing-planner'],
      mustNotMatch: ['sc-customs-docs-runner', 'sc-customs-long-hold-prioritizer'],
    },
  ],
};
