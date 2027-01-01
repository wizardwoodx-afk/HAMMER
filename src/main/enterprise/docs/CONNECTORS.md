# Enterprise Connector Catalog

42 connectors × 8 modules each (types, client, tools, policy, register,
journal, scenarios, transforms, views) — every tool call flows through
the governed ToolGateway with OBO identity, query-time field-level
authorization, masking obligations and audit.

| Connector | Category | Entities | Analysis tools |
| --- | --- | --- | --- |
| `salesforce` | CRM & Revenue | Lead, Opportunity, Case, Account | scoreLead, findDuplicateLeads, buildDealBriefing, forecastByStage, resolveWithinEntitlement, escalationCandidates, accountsAtRenewalRisk |
| `sap` | ERP & Finance | Invoice, PurchaseOrder, JournalEntry, Supplier | threeWayMatch, agingBuckets, openPoGaps, subledgerToGlReconciliation, summarizeBreaks, supplierRiskFlags |
| `oracleEbs` | ERP & Finance | ApInvoice, GlBalance | releaseEligibleHolds, duplicateInvoiceCheck, trialBalanceDiff, periodCloseChecklist |
| `dynamics365` | ERP & Finance | VendorPayment, ExpenseReport | returnedPaymentsFollowup, paymentRunSummary, policyViolationsReport |
| `netsuite` | ERP & Finance | VendorBill, AccountReconciliation | overdueBuckets, topUnmatchedBreaks |
| `quickbooks` | ERP & Finance | Customer, RefundReceipt | customersWithOverdueBalance, entitlementCheck |
| `servicenow` | ITSM & DevOps | Incident, ChangeRequest, Problem, CmdbItem | autoTriage, reassignmentOffenders, cabReadinessCheck, problemTrend, unownedCis |
| `jira` | ITSM & DevOps | Issue, Sprint | securitySlaReport, unassignedBacklog, carryoverAnalysis |
| `workday` | HR & Legal | Worker, Position | offboardingAccessPlan, agingRequisitions |
| `docusign` | HR & Legal | Envelope, Template | stuckEnvelopes, clauseCoverage |
| `slack` | Collaboration | Channel, Message | findApprovalChannel, findApprovalReactions |
| `gmail` | Collaboration | Message, Draft | approvalRequestsInInbox, draftsAwaitingApproval |
| `gdrive` | Collaboration | File, Folder | overSharedFiles, foldersMissingLabels |
| `outlook` | Collaboration | Mail, Event | unreadImportantSummary, prepBriefingForEvent |
| `sharepoint` | Collaboration | Site, ListItem | sitesWithoutSensitivityLabels, overdueListItems |
| `okta` | Identity & NHI | OktaUser, AppAssignment, AgentIdentity | usersWithoutMfa, overprivilegedApps, agentsWithStaticKeys |
| `entraId` | Identity & NHI | EntraUser, ServicePrincipal, AccessReview | riskySignIns, expiringCredentials, leastPrivilegeDelta, overdueReviews |
| `pingIdentity` | Identity & NHI | PingUser, TokenPolicy | highRiskPopulations, policiesWithLongTtl |
| `sailpoint` | Identity & NHI | Identity, Certification | orphanedAccounts, stalledCertifications |
| `cyberarkIdira` | Identity & NHI | Safe, MachineAccount | nonCompliantSafes, standingPrivilegeList |
| `oneIdentity` | Identity & NHI | AccessRequest, BirthrightRole | pendingHighRiskRequests, unreviewedRoles |
| `aembit` | Identity & NHI | Workload, AccessPolicy | unattestedWorkloads, policiesInMonitorMode |
| `cakewalk` | Identity & NHI | AgentPolicy, AccessEvent | policiesWithAnomalies, denyBursts |
| `gitguardian` | Identity & NHI | SecretIncident, MonitoredRepo | validUnrotatedSecrets, unscannedRepos |
| `snowflake` | Data & Streaming | SnowflakeTable, Query | tablesWithoutTags, expensiveQueries |
| `databricks` | Data & Streaming | Job, UnityCatalogGrant | flakyJobs, overPrivilegedPrincipals |
| `msFabric` | Data & Streaming | Workspace, DataItem | workspacesMissingLabels, staleRefreshes |
| `mongodb` | Data & Streaming | Collection, Document | collectionsNeedingIndexes |
| `couchbase` | Data & Streaming | Bucket, Scope | bucketsBelowReplication, scopesMissingAnalytics |
| `confluent` | Data & Streaming | Topic, ConsumerGroup | topicsWithoutSchema, laggingGroups |
| `redpanda` | Data & Streaming | RedpandaTopic, Broker | topicsNearQuota, overloadedBrokers |
| `teradata` | Data & Streaming | TeradataTable, WorkloadRule | staleStats, starvedWorkloads |
| `informatica` | Data & Streaming | IntegrationTask, DataQualityRule | failedRecentRuns, columnsWithViolations |
| `cdata` | MCP Gateways | Connection, VirtualTool | nonObConnections, toolsWithoutMasks |
| `mintmcp` | MCP Gateways | McpServer, ToolInvocationPolicy | unauditedServers, unrestrictedTools |
| `truefoundry` | MCP Gateways | AgentService, RouteMetric | crossTenantServices, slosBreaching |
| `bifrost` | MCP Gateways | BifrostRoute, GatewayConfig | routesWithoutAudit, nonFipsConfigs |
| `ibmContextforge` | MCP Gateways | ContextSource, AssemblyRecipe | sourcesWithoutRls, recipesWithoutGrounding |
| `lunarMcpx` | MCP Gateways | TrafficPolicy, AbuseSignal | toolsWithoutQuota, repeatOffenders |
| `portkey` | MCP Gateways | PortkeyRoute, CacheEntry | routesWithoutGuardrails, unsafeCachedPii |
| `modal` | Compute & Sandboxes | ModalSandbox, Execution | slowColdStarts, expensiveExecutions |
| `awsFargate` | Compute & Sandboxes | TaskDefinition, FargateTask | overprivilegedTaskRoles, orphanedTasks |

## Per-connector module layout

```
src/connectors/<id>/
├── types.ts       Entity interfaces, sensitive-field registry, validators
├── client.ts      Typed client (OBO passthrough, no own credentials)
├── tools.ts       Governed ToolSetEntry definitions (MCP-ready)
├── policy.ts      Baseline RBAC/ABAC pack (read/viewer, write/approval, export/dpo)
├── register.ts    Gateway executors + business compute logic
├── journal.ts     Activity analytics (volumes, error rates, MTTRepair)
├── scenarios.ts   Seeded business scenarios + conformance assertions
├── transforms.ts  Wire → entity transforms, dedup keys, diffs
└── views.ts       Group-by / top-K / threshold / summary read models
```
