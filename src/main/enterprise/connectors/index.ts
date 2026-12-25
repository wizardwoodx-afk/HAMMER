/**
 * SelfImpulse Enterprise Agent Platform
 * src/connectors/index.ts
 *
 * Connector registry bootstrap: enumerates all 42 enterprise connectors
 * and wires them into the governed ToolGateway with one call.
 */

import type { ToolGateway } from '../agents/tool-gateway.js';
import type { PolicyEngine } from '../security/authz/policy-engine.js';
import type { AuditLog } from '../security/audit/audit-log.js';

import { registerSalesforce } from './salesforce/register.js';
import { registerSap } from './sap/register.js';
import { registerOracleEbs } from './oracleEbs/register.js';
import { registerDynamics365 } from './dynamics365/register.js';
import { registerNetsuite } from './netsuite/register.js';
import { registerQuickbooks } from './quickbooks/register.js';
import { registerServicenow } from './servicenow/register.js';
import { registerJira } from './jira/register.js';
import { registerWorkday } from './workday/register.js';
import { registerDocusign } from './docusign/register.js';
import { registerSlack } from './slack/register.js';
import { registerGmail } from './gmail/register.js';
import { registerGdrive } from './gdrive/register.js';
import { registerOutlook } from './outlook/register.js';
import { registerSharepoint } from './sharepoint/register.js';
import { registerOkta } from './okta/register.js';
import { registerEntraId } from './entraId/register.js';
import { registerPingIdentity } from './pingIdentity/register.js';
import { registerSailpoint } from './sailpoint/register.js';
import { registerCyberarkIdira } from './cyberarkIdira/register.js';
import { registerOneIdentity } from './oneIdentity/register.js';
import { registerAembit } from './aembit/register.js';
import { registerCakewalk } from './cakewalk/register.js';
import { registerGitguardian } from './gitguardian/register.js';
import { registerSnowflake } from './snowflake/register.js';
import { registerDatabricks } from './databricks/register.js';
import { registerMsFabric } from './msFabric/register.js';
import { registerMongodb } from './mongodb/register.js';
import { registerCouchbase } from './couchbase/register.js';
import { registerConfluent } from './confluent/register.js';
import { registerRedpanda } from './redpanda/register.js';
import { registerTeradata } from './teradata/register.js';
import { registerInformatica } from './informatica/register.js';
import { registerCdata } from './cdata/register.js';
import { registerMintmcp } from './mintmcp/register.js';
import { registerTruefoundry } from './truefoundry/register.js';
import { registerBifrost } from './bifrost/register.js';
import { registerIbmContextforge } from './ibmContextforge/register.js';
import { registerLunarMcpx } from './lunarMcpx/register.js';
import { registerPortkey } from './portkey/register.js';
import { registerModal } from './modal/register.js';
import { registerAwsFargate } from './awsFargate/register.js';

/** All connector ids, ordered by category. */
export const CONNECTOR_IDS: readonly string[] = [
  'salesforce', 'sap', 'oracleEbs', 'dynamics365', 'netsuite', 'quickbooks',
  'servicenow', 'jira',
  'workday', 'docusign',
  'slack', 'gmail', 'gdrive', 'outlook', 'sharepoint',
  'okta', 'entraId', 'pingIdentity', 'sailpoint', 'cyberarkIdira', 'oneIdentity', 'aembit', 'cakewalk', 'gitguardian',
  'snowflake', 'databricks', 'msFabric', 'mongodb', 'couchbase', 'confluent', 'redpanda', 'teradata', 'informatica',
  'cdata', 'mintmcp', 'truefoundry', 'bifrost', 'ibmContextforge', 'lunarMcpx', 'portkey',
  'modal', 'awsFargate',
] as const;

/** Register every connector on the gateway (platform boot). */
export function registerAllConnectors(gateway: ToolGateway, policyEngine: PolicyEngine, audit: AuditLog): void {
  registerSalesforce(gateway, policyEngine, audit);
  registerSap(gateway, policyEngine, audit);
  registerOracleEbs(gateway, policyEngine, audit);
  registerDynamics365(gateway, policyEngine, audit);
  registerNetsuite(gateway, policyEngine, audit);
  registerQuickbooks(gateway, policyEngine, audit);
  registerServicenow(gateway, policyEngine, audit);
  registerJira(gateway, policyEngine, audit);
  registerWorkday(gateway, policyEngine, audit);
  registerDocusign(gateway, policyEngine, audit);
  registerSlack(gateway, policyEngine, audit);
  registerGmail(gateway, policyEngine, audit);
  registerGdrive(gateway, policyEngine, audit);
  registerOutlook(gateway, policyEngine, audit);
  registerSharepoint(gateway, policyEngine, audit);
  registerOkta(gateway, policyEngine, audit);
  registerEntraId(gateway, policyEngine, audit);
  registerPingIdentity(gateway, policyEngine, audit);
  registerSailpoint(gateway, policyEngine, audit);
  registerCyberarkIdira(gateway, policyEngine, audit);
  registerOneIdentity(gateway, policyEngine, audit);
  registerAembit(gateway, policyEngine, audit);
  registerCakewalk(gateway, policyEngine, audit);
  registerGitguardian(gateway, policyEngine, audit);
  registerSnowflake(gateway, policyEngine, audit);
  registerDatabricks(gateway, policyEngine, audit);
  registerMsFabric(gateway, policyEngine, audit);
  registerMongodb(gateway, policyEngine, audit);
  registerCouchbase(gateway, policyEngine, audit);
  registerConfluent(gateway, policyEngine, audit);
  registerRedpanda(gateway, policyEngine, audit);
  registerTeradata(gateway, policyEngine, audit);
  registerInformatica(gateway, policyEngine, audit);
  registerCdata(gateway, policyEngine, audit);
  registerMintmcp(gateway, policyEngine, audit);
  registerTruefoundry(gateway, policyEngine, audit);
  registerBifrost(gateway, policyEngine, audit);
  registerIbmContextforge(gateway, policyEngine, audit);
  registerLunarMcpx(gateway, policyEngine, audit);
  registerPortkey(gateway, policyEngine, audit);
  registerModal(gateway, policyEngine, audit);
  registerAwsFargate(gateway, policyEngine, audit);
}

/** Category map used by docs and the governed gateway UI. */
export const CONNECTOR_CATEGORIES: Readonly<Record<string, readonly string[]>> = {
  'CRM & Revenue': ['salesforce'],
  'ERP & Finance': ['sap', 'oracleEbs', 'dynamics365', 'netsuite', 'quickbooks'],
  'ITSM & DevOps': ['servicenow', 'jira'],
  'HR & Legal': ['workday', 'docusign'],
  'Collaboration': ['slack', 'gmail', 'gdrive', 'outlook', 'sharepoint'],
  'Identity & NHI': ['okta', 'entraId', 'pingIdentity', 'sailpoint', 'cyberarkIdira', 'oneIdentity', 'aembit', 'cakewalk', 'gitguardian'],
  'Data & Streaming': ['snowflake', 'databricks', 'msFabric', 'mongodb', 'couchbase', 'confluent', 'redpanda', 'teradata', 'informatica'],
  'MCP Gateways': ['cdata', 'mintmcp', 'truefoundry', 'bifrost', 'ibmContextforge', 'lunarMcpx', 'portkey'],
  'Compute & Sandboxes': ['modal', 'awsFargate'],
};
