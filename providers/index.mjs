// Manufacturer adapters use only the submitted serial for this request.
// Credentials and deployment configuration belong outside this source tree.
import { identify as identifyLenovo } from './lenovo.mjs';
import { identify as identifyHp } from './hp.mjs';
import { identify as identifyGigabyte } from './gigabyte.mjs';
import { identify as identifyDell } from './dell.mjs';
import { identify as identifyAcer } from './acer.mjs';
import { identify as identifyAsus } from './asus.mjs';

export async function identify(request) {
  if (request.brandId === 'lenovo') return identifyLenovo(request);
  if (request.brandId === 'hp') return identifyHp(request);
  if (request.brandId === 'gigabyte') return identifyGigabyte(request);
  if (request.brandId === 'dell') return identifyDell(request);
  if (request.brandId === 'acer') return identifyAcer(request);
  if (request.brandId === 'asus') return identifyAsus(request);
  return { status: 'not_configured' };
}
