import { enrichLenovoThermal, PROVIDER_VERSION } from './lenovo-thermal.mjs';

export const ENRICHMENT_VERSION = `repair-enrichment-v1:${PROVIDER_VERSION}`;

// This boundary deliberately accepts product identity only, never a serial,
// warranty response, individual configuration, or user-supplied URL.
export async function enrich({ brandId, device, signal }) {
  if (brandId !== 'lenovo') return { status: 'unsupported', fields: {}, sources: [], providerVersion: ENRICHMENT_VERSION };
  return enrichLenovoThermal({ brandId, device: {
    modelCode: device?.modelCode || null,
    manufacturerSku: device?.manufacturerSku || null,
    machineType: device?.machineType || null
  }, signal });
}
