'use strict';

const hosts = new Map([
  ['2.9.1', require('./stock-vortex-2.9.1-admission.json')],
  ['2.10.1', require('./stock-vortex-2.10.1-admission.json')],
]);
const profileWitnessAsar = '185dd9cae0333cac0610268617601653ef9e3f0f3b5ba78d5ab4164c245b4f9f';

function officialVortexHost(version) {
  return hosts.get(version);
}

// This scopes the workflow only. The exact ASAR, extensions and live generation
// are verified separately before any operation.
const supportsPrivateCollection = version => version === '2.11.0' || version === '2.12.0';

function officialLocalInstallHost(version) {
  if (version === '2.11.0') return require('./stock-vortex-2.11.0-admission.json');
  if (version === '2.12.0') return require('./stock-vortex-2.12.0-admission.json');
  return officialVortexHost(version);
}

function reviewedProfileWitnessHost(version) {
  if (version !== '2.11.0' || process.env.NEXUS_VORTEX_PROFILE_WITNESS_CANDIDATE !== profileWitnessAsar)
    return undefined;
  return { ...officialLocalInstallHost(version), appAsarSha256:profileWitnessAsar, nativeProfileWitness:true };
}

module.exports = { supportsPrivateCollection, officialVortexHost, officialLocalInstallHost, reviewedProfileWitnessHost };
