/**
 * SelfImpulse gateway seam: there is no hosted gateway.
 *
 * A resolver here would read SELFTRACE_GATEWAY, SELFTRACE_GATEWAY_API_KEY and
 * SELFTRACE_API_KEY from the environment and produce a base URL for a hosted
 * service, so a model class in this tree could be pointed at a remote gateway
 * with a key read out of the owner's environment.
 *
 * SelfImpulse has no hosted gateway and no reason to want one: every provider
 * call in this product goes through src/engine/providers.ts, which owns the
 * key, the redaction and the token ledger. A second path to a provider is a
 * second path that is not receipted.
 *
 * So the resolver refuses in words. The export names stay as they are, so
 * core/load/import_map.js needs no change.
 */
export const DEFAULT_SELFTRACE_GATEWAY = null;

export const gateway_exports = {
	DEFAULT_SELFTRACE_GATEWAY: () => DEFAULT_SELFTRACE_GATEWAY,
	resolveSelfTraceGatewayConfig: () => resolveSelfTraceGatewayConfig,
};

export function resolveSelfTraceGatewayConfig() {
	throw new Error(
		"the hosted SelfTrace gateway is not available in SelfImpulse — every provider call goes through the engine's own provider seam (src/engine/providers.ts), which owns the key and the receipt.",
	);
}
