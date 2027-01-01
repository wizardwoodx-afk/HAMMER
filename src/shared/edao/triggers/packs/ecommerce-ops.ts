/**
 * triggers/packs/ecommerce-ops.ts — The E-commerce Operations pack.
 *
 * Marketplace automation across the order-to-review lifecycle: payment
 * risk screens at checkout, replenishment decisions at the warehouse,
 * refund-fraud and defect-batch analysis on returns, checkout-friction
 * response for abandoned carts, and listing quality on negative reviews.
 *
 * Event family payload contracts (full schema on every record):
 *
 *   custom.order.placed ::
 *     { orderId, cartValue, itemCount, paymentMethod ('card'|'wallet'|
 *       'cod'|'bnpl'|'giftcard'), shippingCountry, couponApplied: boolean,
 *       newCustomer: boolean, giftMessage: string | null, title }
 *   custom.inventory.low ::
 *     { sku, productName, warehouse, onHand, reorderPoint, daysOfCover,
 *       inboundEtaDays, substituteAvailable: boolean, runbook, title }
 *   custom.return.requested ::
 *     { returnId, orderId, returnReason ('defective'|'wrong_item'|
 *       'not_as_described'|'changed_mind'|'late_delivery'),
 *       daysSinceDelivery, refundAmount, priorReturnsByCustomer,
 *       serialMismatch: boolean, title }
 *   custom.cart.abandoned_bulk ::
 *     { cohortId, cartCount, totalValue, avgCartValue, segment
 *       ('price_shoppers'|'shipping_cost'|'payment_friction'|'unknown'),
 *       checkoutStep ('shipping'|'payment'|'review'), device, runbook,
 *       title }
 *   custom.review.negative ::
 *     { reviewId, productId, productName, rating (1-5),
 *       verifiedPurchase: boolean, mentionedDefects: string[],
 *       helpfulVotes, daysSinceLaunch, runbook, title }
 *
 * Stance: stockouts and payment friction get ops runners with runbooks,
 * long-lead single-source risks get planners, fraud signals get auditors,
 * and pattern questions (coupon abuse, defect batches, win-back offers)
 * get insight miners. A morning stock-health sweep and a sustained
 * checkout-latency threshold cover the aggregate states.
 */

import type { PackExampleEvent, TriggerPack, TriggerRuleSeed } from './index';

/** Every rule and example event of the e-commerce operations domain. */
export const ecommerceOpsPack: TriggerPack = {
  packId: 'ecommerce-ops',
  name: 'E-commerce Operations Pack',
  description:
    'Marketplace automation over orders, inventory, returns, abandoned carts and negative '
    + 'reviews: payment-risk screens route to auditors, replenishment decisions route to ops '
    + 'runners and planners, return-fraud and defect-batch signals get mined, and checkout '
    + 'friction triggers a payment-health runner before revenue leaks. A morning stock-health '
    + 'sweep and a sustained checkout-latency threshold watch the aggregates.',
  domain: 'ecommerce',
  tags: ['ecommerce', 'orders', 'inventory', 'returns', 'cart-abandonment', 'reviews', 'fraud'],
  rules: [
    {
      name: 'eco-bnpl-large-screen',
      description:
        'Buy-now-pay-later orders at 800 or more carry the chargeback and identity risk of '
        + 'credit without the underwriting; the auditor screens before the goods ship.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.order.placed', tenantId: 'tenant-default' } },
      condition: "event.payload.paymentMethod == 'bnpl' and event.payload.cartValue >= 800",
      render: {
        templateSlug: 'auditor',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'Order {{event.payload.orderId}} is a BNPL order at {{event.payload.cartValue}} '
          + '({{event.payload.itemCount}} items, {{event.payload.title}}). Screen it before '
          + 'fulfilment: identity verification status, BNPL provider approval, and chargeback '
          + 'history of the buyer.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.paymentMethod' },
        successCriteria: [
          'A screen verdict for {{event.payload.orderId}} exists with identity and approval status.',
          'A hold-or-ship recommendation is recorded.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 120_000, dedupWindowMs: 300_000, maxFiresPerMinute: 12, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-giftcard-reseller-pattern',
      description:
        'Ten or more items on a single giftcard order is the classic reseller arbitrage '
        + 'pattern that drains promotional inventory from real customers.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.order.placed', tenantId: 'tenant-default' } },
      condition: "event.payload.paymentMethod == 'giftcard' and event.payload.itemCount >= 10",
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Order {{event.payload.orderId}} paid by giftcard with {{event.payload.itemCount}} items '
          + 'looks like reseller arbitrage. Audit it: giftcard purchase trail, buyer order history, '
          + 'and whether the items are promotion-funded — then recommend fulfilment hold or release.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.paymentMethod' },
        successCriteria: [
          'The giftcard trail behind {{event.payload.orderId}} is documented.',
          'A hold-or-release decision is recorded with reasoning.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 600_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-new-coupon-abuse-mining',
      description:
        'New customers stacking coupons on 200+ carts are usually deal hunters with a script; '
        + 'the miner quantifies the abuse pattern before the promotion budget is gone.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.order.placed', tenantId: 'tenant-default' } },
      condition: 'event.payload.newCustomer == true and event.payload.couponApplied == true and event.payload.cartValue >= 200',
      render: {
        templateSlug: 'insight-miner',
        overrides: [{ path: 'model.temperature', value: 0.4 }],
        instructionTemplate:
          'New customer {{event.payload.orderId}} used a coupon on a {{event.payload.cartValue}} cart '
          + '(shipping {{event.payload.shippingCountry}}). Mine the cohort: how many of today\'s '
          + 'coupon orders trace to fresh accounts, and does the pattern match the known '
          + 'multi-account abuse signature?',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.shippingCountry' },
        successCriteria: [
          'The fresh-account coupon cohort around {{event.payload.orderId}} is sized.',
          'A match/no-match verdict against known abuse signatures is produced.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-intl-customs-doc-writer',
      description:
        'International orders at 1000 or more need correct customs paperwork or they rot in a '
        + 'bonded warehouse; the doc writer prepares it while the parcel is still being picked.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.order.placed', tenantId: 'tenant-default' } },
      condition: "event.payload.shippingCountry != 'US' and event.payload.cartValue >= 1000",
      render: {
        templateSlug: 'doc-writer',
        overrides: [],
        instructionTemplate:
          'Order {{event.payload.orderId}} ships to {{event.payload.shippingCountry}} at '
          + '{{event.payload.cartValue}} declared value. Draft the customs documentation pack: HS '
          + 'codes per item, declared value statement, and the recipient-facing duty explanation '
          + 'for {{event.payload.shippingCountry}}.',
        contextPaths: { mission: 'event.payload.title', audience: 'event.payload.shippingCountry' },
        successCriteria: [
          'A customs pack for {{event.payload.orderId}} exists with HS codes per item.',
          'The duty explanation names the destination rules it follows.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-stockout-expedite-runner',
      description:
        'Stock under the reorder point with under two days of cover is days from an empty '
        + 'shelf; the runner expedites replenishment before the listing dims.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.inventory.low', tenantId: 'tenant-default' } },
      condition: 'event.payload.onHand <= event.payload.reorderPoint and event.payload.daysOfCover <= 2',
      render: {
        templateSlug: 'ops-runner',
        overrides: [{ path: 'model.temperature', value: 0.1 }],
        instructionTemplate:
          'SKU {{event.payload.sku}} ("{{event.payload.productName}}") at {{event.payload.warehouse}} '
          + 'has {{event.payload.onHand}} on hand (reorder at {{event.payload.reorderPoint}}) and only '
          + '{{event.payload.daysOfCover}} days of cover. Execute {{event.payload.runbook}}: expedite '
          + 'the inbound, rebalance from sister warehouses, and protect the buy-box.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'An expedited inbound exists for {{event.payload.sku}} with a confirmed arrival date.',
          'Rebalance or demand-dampening actions are logged with their effect.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-long-lead-alternate-planner',
      description:
        'A two-week-plus inbound with no substitute is a single point of failure; the planner '
        + 'sources alternates before the stockout, not after.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.inventory.low', tenantId: 'tenant-default' } },
      condition: 'event.payload.inboundEtaDays >= 14 and event.payload.substituteAvailable == false',
      render: {
        templateSlug: 'planner',
        overrides: [],
        instructionTemplate:
          'SKU {{event.payload.sku}} ("{{event.payload.productName}}") has a '
          + '{{event.payload.inboundEtaDays}}-day inbound ETA and NO substitute on the listing. '
          + 'Plan alternate sourcing: equivalent SKUs, transferable stock, or a supplier bridge '
          + 'until the inbound lands.',
        contextPaths: { mission: 'event.payload.title', task_context: 'event.payload.productName' },
        successCriteria: [
          'An alternate-sourcing plan for {{event.payload.sku}} exists with at least two options.',
          'Each option has cost, lead time and listing-impact estimates.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-cover-trend-analyst',
      description:
        'Days of cover shrinking while stock sits above the reorder point is the quiet signal '
        + 'that demand shifted; the analyst confirms the trend before it becomes a stockout.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.inventory.low', tenantId: 'tenant-default' } },
      condition: 'event.payload.daysOfCover <= 5 and event.payload.onHand > event.payload.reorderPoint',
      render: {
        templateSlug: 'data-analyst',
        overrides: [],
        instructionTemplate:
          'SKU {{event.payload.sku}} still sits above its reorder point '
          + '({{event.payload.onHand}} vs {{event.payload.reorderPoint}}) but only has '
          + '{{event.payload.daysOfCover}} days of cover. Analyze the demand trend: velocity change, '
          + 'seasonality, and whether the reorder point itself needs moving.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.sku' },
        successCriteria: [
          'A velocity trend for {{event.payload.sku}} is quantified over the recent window.',
          'A reorder-point recommendation is made with numbers.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-return-fraud-screen',
      description:
        'Serial mismatches and five-plus prior returns are the two strongest refund-fraud '
        + 'signals in the book; the auditor screens before the refund lands.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.return.requested', tenantId: 'tenant-default' } },
      condition: 'event.payload.serialMismatch == true or event.payload.priorReturnsByCustomer >= 5',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Return {{event.payload.returnId}} on order {{event.payload.orderId}} shows fraud signals: '
          + 'serial mismatch = {{event.payload.serialMismatch}}, prior returns = '
          + '{{event.payload.priorReturnsByCustomer}}. Screen it: verify serial chain, compare '
          + 'returned-item photos against the shipped record, and hold the '
          + '{{event.payload.refundAmount}} refund pending verdict.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.returnReason' },
        successCriteria: [
          'A fraud screen verdict for {{event.payload.returnId}} exists with the serial-chain check.',
          'The refund hold is confirmed in place.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 120_000, dedupWindowMs: 300_000, maxFiresPerMinute: 12, maxActiveAgents: 5, maxPending: 6 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-refund-abuse-audit',
      description:
        'Large changed-mind refunds are where wardrobing lives; the audit checks whether the '
        + 'customer makes a habit of free rentals.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.return.requested', tenantId: 'tenant-default' } },
      condition: "event.payload.returnReason == 'changed_mind' and event.payload.refundAmount >= 400",
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Return {{event.payload.returnId}} is a changed-mind return at '
          + '{{event.payload.refundAmount}} on order {{event.payload.orderId}}. Audit for wardrobing '
          + 'and refund abuse: return frequency, category pattern, and whether restocking fees have '
          + 'ever been applied to this customer.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.returnReason' },
        successCriteria: [
          'An abuse-pattern verdict for the customer behind {{event.payload.returnId}} is recorded.',
          'A restocking-fee or restriction recommendation is made where warranted.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-defective-batch-mining',
      description:
        'Defective returns inside two weeks of delivery usually trace to one production batch; '
        + 'the miner finds the batch before the reviews do.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.return.requested', tenantId: 'tenant-default' } },
      condition: "event.payload.returnReason == 'defective' and event.payload.daysSinceDelivery <= 14",
      render: {
        templateSlug: 'insight-miner',
        overrides: [{ path: 'model.temperature', value: 0.3 }],
        instructionTemplate:
          'Defective return {{event.payload.returnId}} on order {{event.payload.orderId}} arrived '
          + '{{event.payload.daysSinceDelivery}} days after delivery. Mine the batch: production lot, '
          + 'warehouse path, and sibling orders from the same lot — is this one bad unit or a '
          + 'batch-level defect?',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.returnReason' },
        successCriteria: [
          'A batch-level verdict for {{event.payload.returnId}} names the production lot.',
          'Sibling orders from the same lot are flagged for proactive outreach.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-payment-friction-runner',
      description:
        'Five hundred or more carts dying at the payment step is a payments incident wearing '
        + 'a marketing costume; the runner checks the gateway before anyone tunes a checkout pixel.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.cart.abandoned_bulk', tenantId: 'tenant-default' } },
      condition: "event.payload.checkoutStep == 'payment' and event.payload.cartCount >= 500",
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Cohort {{event.payload.cohortId}} shows {{event.payload.cartCount}} carts abandoned at the '
          + 'payment step ({{event.payload.device}}, {{event.payload.title}}). Execute '
          + '{{event.payload.runbook}}: gateway health, 3DS failure rates, and error telemetry — '
          + 'fix the payments path before touching checkout design.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'Gateway health for the cohort window is reported with failure rates.',
          'The dominant failure mode is named and a fix or workaround is in flight.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 300_000, dedupWindowMs: 900_000, maxFiresPerMinute: 10, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-shipping-cost-winback-mining',
      description:
        'Shipping-cost abandonment clusters are the highest-conversion win-back segment; the '
        + 'miner designs the offer instead of blasting a generic coupon.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.cart.abandoned_bulk', tenantId: 'tenant-default' } },
      condition: "event.payload.segment == 'shipping_cost' and event.payload.totalValue >= 5000",
      render: {
        templateSlug: 'insight-miner',
        overrides: [{ path: 'model.temperature', value: 0.45 }],
        instructionTemplate:
          'Cohort {{event.payload.cohortId}} abandoned {{event.payload.cartCount}} carts worth '
          + '{{event.payload.totalValue}} citing shipping cost. Mine the win-back: threshold analysis '
          + 'against free-shipping cost, competitor shipping offers, and design the smallest offer '
          + 'that recovers the cohort.',
        contextPaths: { mission: 'event.payload.title', dataset: 'event.payload.segment' },
        successCriteria: [
          'A free-shipping threshold analysis for the cohort exists with margin math.',
          'A concrete win-back offer with expected recovery is proposed.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-review-defect-listing-fix',
      description:
        'A one-or-two-star review naming two or more defects is a product-quality incident '
        + 'with a public evidence trail; the runner fixes the listing and checks the stock.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.review.negative', tenantId: 'tenant-default' } },
      condition: 'event.payload.rating <= 2 and len(event.payload.mentionedDefects) >= 2',
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Review {{event.payload.reviewId}} on {{event.payload.productName}} rates it '
          + '{{event.payload.rating}}/5 citing {{event.payload.mentionedDefects}}. Execute '
          + '{{event.payload.runbook}}: correct or annotate the listing, check whether the reviewed '
          + 'batch matches current stock, and open the quality trace.',
        contextPaths: { mission: 'event.payload.title', runbook: 'event.payload.runbook' },
        successCriteria: [
          'The listing for {{event.payload.productName}} is corrected or annotated.',
          'A batch-match verdict against current stock is recorded.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 1_200_000, maxFiresPerMinute: 8, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-review-launch-fail-watch',
      description:
        'Verified negative reviews inside launch week mean the launch itself is failing; the '
        + 'watcher tracks whether to pull the product or fix it fast.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.review.negative', tenantId: 'tenant-default' } },
      condition: 'event.payload.rating <= 2 and event.payload.daysSinceLaunch <= 7 and event.payload.verifiedPurchase == true',
      render: {
        templateSlug: 'watcher',
        overrides: [],
        instructionTemplate:
          'Verified review {{event.payload.reviewId}} rates {{event.payload.productName}} '
          + '{{event.payload.rating}}/5 at day {{event.payload.daysSinceLaunch}} of launch. Watch the '
          + 'review and return velocity on this product: is this launch recoverable or does the '
          + 'product need pausing?',
        contextPaths: { mission: 'event.payload.title', watch_scope: 'event.payload.productName' },
        successCriteria: [
          'A recoverable-or-pause verdict for {{event.payload.productName}} is posted with data.',
          'Review and return velocity are tracked through the watch window.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 3, maxPending: 4 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-review-bombing-audit',
      description:
        'Unverified one-star reviews with suspicious helpful-vote velocity are bombing, not '
        + 'feedback; the auditor builds the takedown case with the platform rules.',
      enabled: true,
      kind: 'event',
      match: { kind: 'event', event: { pattern: 'custom.review.negative', tenantId: 'tenant-default' } },
      condition: 'event.payload.rating <= 2 and event.payload.verifiedPurchase == false and event.payload.helpfulVotes >= 20',
      render: {
        templateSlug: 'auditor',
        overrides: [],
        instructionTemplate:
          'Review {{event.payload.reviewId}} on {{event.payload.productName}} is unverified, rates '
          + '{{event.payload.rating}}/5, and already has {{event.payload.helpfulVotes}} helpful votes — '
          + 'a bombing signature. Audit the vote graph: coordinated voters, account ages, and build '
          + 'the platform-rules case for removal.',
        contextPaths: { mission: 'event.payload.title', compliance_standard: 'event.payload.productName' },
        successCriteria: [
          'The vote-graph audit for {{event.payload.reviewId}} identifies coordination or its absence.',
          'A removal case citing the exact platform rules is filed or explicitly declined.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 900_000, dedupWindowMs: 1_800_000, maxFiresPerMinute: 6, maxActiveAgents: 4, maxPending: 5 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-stock-health-sweep',
      description:
        'Every morning at 06:15 the low-stock SKU count gets a health sweep: the day team '
        + 'should open with a replenishment plan, not a stockout list.',
      enabled: true,
      kind: 'cron',
      match: { kind: 'cron', cron: { expression: '15 6 * * *', timezone: 'UTC' } },
      condition: 'metrics.eco_low_stock_skus > 0',
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Morning stock-health sweep: {{metrics.eco_low_stock_skus}} SKUs are below their reorder '
          + 'points. Produce the replenishment plan for the day — expedite list, rebalance list, and '
          + 'anything that needs a buyer decision.',
        contextPaths: { mission: 'rule.description', runbook: 'rule.name' },
        successCriteria: [
          'The day\'s replenishment plan covers every low-stock SKU.',
          'Buyer-decision items are flagged with a deadline.',
        ],
        priority: 'P2',
      },
      firePolicy: { cooldownMs: 3_600_000, dedupWindowMs: 3_600_000, maxFiresPerMinute: 1, maxActiveAgents: 1, maxPending: 1 },
      tenantId: 'tenant-default',
    },
    {
      name: 'eco-checkout-latency-threshold',
      description:
        'Checkout p95 held above 2.5 seconds for two minutes converts directly to abandoned '
        + 'revenue; the threshold rule catches what cohort events report too late.',
      enabled: true,
      kind: 'threshold',
      match: {
        kind: 'threshold',
        threshold: { metric: 'eco.checkout_latency_p95', comparator: '>', threshold: 2500, sustainedMs: 120_000, resetThreshold: 1500 },
      },
      condition: 'true',
      render: {
        templateSlug: 'ops-runner',
        overrides: [],
        instructionTemplate:
          'Checkout p95 latency is {{metrics.eco_checkout_latency_p95}}ms and has held above 2500ms '
          + 'for two minutes. Execute the checkout performance runbook: identify the slow step, '
          + 'shed third-party scripts, and report the revenue-at-risk estimate.',
        contextPaths: { mission: 'rule.description', runbook: 'rule.name' },
        successCriteria: [
          'The slow checkout step is identified with its latency contribution.',
          'Revenue-at-risk for the degraded window is estimated and reported.',
        ],
        priority: 'P1',
      },
      firePolicy: { cooldownMs: 600_000, dedupWindowMs: 900_000, maxFiresPerMinute: 4, maxActiveAgents: 3, maxPending: 3 },
      tenantId: 'tenant-default',
    },
  ],
  exampleEvents: [
    {
      exampleId: 'bnpl-gaming-laptop',
      description: 'A 1240 BNPL order for a gaming laptop from a brand-new customer.',
      name: 'custom.order.placed',
      payload: {
        orderId: 'OD-77001',
        cartValue: 1240,
        itemCount: 6,
        paymentMethod: 'bnpl',
        shippingCountry: 'US',
        couponApplied: false,
        newCustomer: true,
        giftMessage: null,
        title: 'BNPL order for a gaming laptop',
      },
      mustMatch: ['eco-bnpl-large-screen'],
      mustNotMatch: [
        'eco-giftcard-reseller-pattern',
        'eco-new-coupon-abuse-mining',
        'eco-intl-customs-doc-writer',
      ],
    },
    {
      exampleId: 'giftcard-bulk-intl',
      description: 'A 12-item giftcard order with a coupon shipping to Germany.',
      name: 'custom.order.placed',
      payload: {
        orderId: 'OD-77002',
        cartValue: 1180,
        itemCount: 12,
        paymentMethod: 'giftcard',
        shippingCountry: 'DE',
        couponApplied: true,
        newCustomer: true,
        giftMessage: 'Happy birthday, enjoy!',
        title: 'Bulk giftcard order shipping to Germany',
      },
      mustMatch: [
        'eco-giftcard-reseller-pattern',
        'eco-new-coupon-abuse-mining',
        'eco-intl-customs-doc-writer',
      ],
      mustNotMatch: ['eco-bnpl-large-screen'],
    },
    {
      exampleId: 'trail-runner-stockout',
      description: 'A bestseller shoe under its reorder point with barely a day of cover.',
      name: 'custom.inventory.low',
      priority: 'urgent',
      payload: {
        sku: 'SKU-5541',
        productName: 'Trail Runner X2',
        warehouse: 'wh-eu-2',
        onHand: 18,
        reorderPoint: 40,
        daysOfCover: 1.2,
        inboundEtaDays: 3,
        substituteAvailable: true,
        runbook: 'rb-stockout-expedite',
        title: 'Trail Runner X2 nearly out in EU',
      },
      mustMatch: ['eco-stockout-expedite-runner'],
      mustNotMatch: ['eco-long-lead-alternate-planner', 'eco-cover-trend-analyst'],
    },
    {
      exampleId: 'water-bottle-long-lead',
      description: 'A bottle with a 21-day inbound, no substitute, and shrinking cover.',
      name: 'custom.inventory.low',
      payload: {
        sku: 'SKU-5542',
        productName: 'Alloy Water Bottle',
        warehouse: 'wh-us-1',
        onHand: 120,
        reorderPoint: 90,
        daysOfCover: 4.5,
        inboundEtaDays: 21,
        substituteAvailable: false,
        runbook: 'rb-alt-sourcing',
        title: 'Alloy Water Bottle long lead time',
      },
      mustMatch: ['eco-long-lead-alternate-planner', 'eco-cover-trend-analyst'],
      mustNotMatch: ['eco-stockout-expedite-runner'],
    },
    {
      exampleId: 'serial-returner',
      description: 'A sixth return from a customer with a serial-mismatch-free but long return history.',
      name: 'custom.return.requested',
      payload: {
        returnId: 'RT-3310',
        orderId: 'OD-76012',
        returnReason: 'not_as_described',
        daysSinceDelivery: 9,
        refundAmount: 620,
        priorReturnsByCustomer: 6,
        serialMismatch: false,
        title: 'Sixth return from a serial returner',
      },
      mustMatch: ['eco-return-fraud-screen'],
      mustNotMatch: ['eco-refund-abuse-audit', 'eco-defective-batch-mining'],
    },
    {
      exampleId: 'defective-serial-mismatch',
      description: 'A quick defective return whose serial does not match the shipped unit.',
      name: 'custom.return.requested',
      priority: 'urgent',
      payload: {
        returnId: 'RT-3311',
        orderId: 'OD-76015',
        returnReason: 'defective',
        daysSinceDelivery: 5,
        refundAmount: 45,
        priorReturnsByCustomer: 1,
        serialMismatch: true,
        title: 'Serial-mismatched defective return',
      },
      mustMatch: ['eco-return-fraud-screen', 'eco-defective-batch-mining'],
      mustNotMatch: ['eco-refund-abuse-audit'],
    },
    {
      exampleId: 'expensive-changed-mind',
      description: 'A 540 changed-mind refund request three weeks after delivery.',
      name: 'custom.return.requested',
      payload: {
        returnId: 'RT-3312',
        orderId: 'OD-76018',
        returnReason: 'changed_mind',
        daysSinceDelivery: 20,
        refundAmount: 540,
        priorReturnsByCustomer: 2,
        serialMismatch: false,
        title: 'Expensive changed-mind return',
      },
      mustMatch: ['eco-refund-abuse-audit'],
      mustNotMatch: ['eco-return-fraud-screen', 'eco-defective-batch-mining'],
    },
    {
      exampleId: 'payment-step-abandonment',
      description: 'A mobile cohort of 820 carts abandoned at the payment step.',
      name: 'custom.cart.abandoned_bulk',
      priority: 'urgent',
      payload: {
        cohortId: 'CO-2026-0212',
        cartCount: 820,
        totalValue: 61000,
        avgCartValue: 74.4,
        segment: 'payment_friction',
        checkoutStep: 'payment',
        device: 'mobile',
        runbook: 'rb-checkout-payments',
        title: 'Mobile payment-step abandonment spike',
      },
      mustMatch: ['eco-payment-friction-runner'],
      mustNotMatch: ['eco-shipping-cost-winback-mining'],
    },
    {
      exampleId: 'shipping-cost-abandonment',
      description: 'A desktop cohort abandoning at shipping over cost, worth 8900 in carts.',
      name: 'custom.cart.abandoned_bulk',
      payload: {
        cohortId: 'CO-2026-0213',
        cartCount: 320,
        totalValue: 8900,
        avgCartValue: 27.8,
        segment: 'shipping_cost',
        checkoutStep: 'shipping',
        device: 'desktop',
        runbook: 'rb-checkout-payments',
        title: 'Shipping-cost abandonment cluster',
      },
      mustMatch: ['eco-shipping-cost-winback-mining'],
      mustNotMatch: ['eco-payment-friction-runner'],
    },
    {
      exampleId: 'verified-two-defect-review',
      description: 'A verified two-star review naming two defects three days into a launch.',
      name: 'custom.review.negative',
      payload: {
        reviewId: 'RV-8811',
        productId: 'P-4402',
        productName: 'Alloy Water Bottle',
        rating: 2,
        verifiedPurchase: true,
        mentionedDefects: ['leaks at seam', 'strap broke'],
        helpfulVotes: 3,
        daysSinceLaunch: 3,
        runbook: 'rb-listing-quality',
        title: 'Verified review reports two defects',
      },
      mustMatch: ['eco-review-defect-listing-fix', 'eco-review-launch-fail-watch'],
      mustNotMatch: ['eco-review-bombing-audit'],
    },
    {
      exampleId: 'unverified-review-burst',
      description: 'An unverified one-star review with 34 suspicious helpful votes.',
      name: 'custom.review.negative',
      payload: {
        reviewId: 'RV-8812',
        productId: 'P-4402',
        productName: 'Alloy Water Bottle',
        rating: 1,
        verifiedPurchase: false,
        mentionedDefects: [],
        helpfulVotes: 34,
        daysSinceLaunch: 3,
        runbook: 'rb-listing-quality',
        title: 'Unverified one-star burst',
      },
      mustMatch: ['eco-review-bombing-audit'],
      mustNotMatch: ['eco-review-defect-listing-fix', 'eco-review-launch-fail-watch'],
    },
  ],
};
