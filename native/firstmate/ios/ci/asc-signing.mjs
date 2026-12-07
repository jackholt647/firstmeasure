#!/usr/bin/env node
// App Store signing for CI through the App Store Connect API, with no Mac or registered iPhone.
//
//   node asc-signing.mjs create <bundle id> <csr file> <out dir>
//     Creates an Apple Distribution certificate from the CSR and an App Store provisioning
//     profile for the bundle id. Writes <out dir>/distribution.cer, <out dir>/profile.mobileprovision
//     and <out dir>/signing.json ({ certificateId, profileId, profileName, profileUuid }).
//   node asc-signing.mjs remove <out dir>
//     Deletes the profile and revokes the certificate named in signing.json. A team may hold only a
//     few distribution certificates, so every run removes its own. Builds already uploaded stay valid.
//
// Reads ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH (the .p8 file) from the environment.
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const API = 'https://api.appstoreconnect.apple.com/v1';
const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH } = process.env;
if (!ASC_KEY_ID || !ASC_ISSUER_ID || !ASC_KEY_PATH) throw new Error('ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_PATH are required');

function token() {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: ASC_ISSUER_ID, iat: now, exp: now + 1100, aud: 'appstoreconnect-v1' })}`;
  const key = createPrivateKey(readFileSync(ASC_KEY_PATH, 'utf8'));
  return `${body}.${sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function api(method, path, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} failed with ${response.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

async function create(bundleIdentifier, csrPath, outDir) {
  const bundles = await api('GET', `/bundleIds?filter[identifier]=${encodeURIComponent(bundleIdentifier)}&limit=200`);
  const bundle = bundles.data.find((item) => item.attributes.identifier === bundleIdentifier);
  if (!bundle) throw new Error(`Bundle id ${bundleIdentifier} is not registered in Certificates, Identifiers & Profiles`);

  const csrContent = readFileSync(csrPath, 'utf8');
  const certificate = (await api('POST', '/certificates', {
    data: { type: 'certificates', attributes: { certificateType: 'DISTRIBUTION', csrContent } },
  })).data;
  const signing = { certificateId: certificate.id };
  writeFileSync(join(outDir, 'signing.json'), JSON.stringify(signing));
  writeFileSync(join(outDir, 'distribution.cer'), Buffer.from(certificate.attributes.certificateContent, 'base64'));

  const profileName = `FirstMate CI ${bundleIdentifier} ${process.env.GITHUB_RUN_ID || Date.now()}`;
  const profile = (await api('POST', '/profiles', {
    data: {
      type: 'profiles',
      attributes: { name: profileName, profileType: 'IOS_APP_STORE' },
      relationships: {
        bundleId: { data: { type: 'bundleIds', id: bundle.id } },
        certificates: { data: [{ type: 'certificates', id: certificate.id }] },
      },
    },
  })).data;
  Object.assign(signing, { profileId: profile.id, profileName, profileUuid: profile.attributes.uuid });
  writeFileSync(join(outDir, 'signing.json'), JSON.stringify(signing));
  writeFileSync(join(outDir, 'profile.mobileprovision'), Buffer.from(profile.attributes.profileContent, 'base64'));
  console.log(`Created certificate ${certificate.id} and profile "${profileName}" (${profile.attributes.uuid})`);
}

async function remove(outDir) {
  const file = join(outDir, 'signing.json');
  if (!existsSync(file)) return console.log('Nothing to remove');
  const signing = JSON.parse(readFileSync(file, 'utf8'));
  if (signing.profileId) await api('DELETE', `/profiles/${signing.profileId}`).catch((error) => console.error(error.message));
  if (signing.certificateId) await api('DELETE', `/certificates/${signing.certificateId}`).catch((error) => console.error(error.message));
  console.log('Removed the CI profile and certificate');
}

const [command, ...args] = process.argv.slice(2);
if (command === 'create') await create(...args);
else if (command === 'remove') await remove(...args);
else throw new Error('Usage: asc-signing.mjs create <bundle id> <csr> <out dir> | remove <out dir>');
