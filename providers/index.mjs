// Manufacturer adapters use only the submitted serial for this request.
// Credentials and deployment configuration belong outside this source tree.
import { identify as identifyLenovo } from './lenovo.mjs';

export async function identify(request) {
  if (request.brandId === 'lenovo') return identifyLenovo(request);
  return { status: 'not_configured' };
}
